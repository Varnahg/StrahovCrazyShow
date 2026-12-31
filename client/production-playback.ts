import {
  PLAYBACK_BUILD_PATTERN,
  PLAYBACK_INTERVAL_MS,
  PLAYBACK_MAX_FRAMES,
  PLAYBACK_MAX_PROBES,
  PLAYBACK_MAX_WINDOW_MS,
  type PlaybackFrameGaps,
  type PlaybackFramePhases,
  type PlaybackJoinTiming,
  type PlaybackSummary,
} from "../shared/production-playback";
import type { ProbeMeasurement } from "./network-probe";
import { JoinTiming } from "./join-timing";
import { FrameGapStats } from "./frame-gap-stats";

type PlaybackReport = {
  playback: PlaybackSummary;
  joinTiming?: PlaybackJoinTiming;
  frameGaps?: PlaybackFrameGaps;
};

/** One foreground playback window per Game. Existing probes own delivery. */
export class ProductionPlayback {
  private readonly buildId: string | null;
  private windowStartedAt: number | null = null;
  private lastFrameAt: number | null = null;
  private lastReportAt = -Infinity;
  private readonly joins = new JoinTiming();
  private readonly gaps = new FrameGapStats();
  private frames = 0;
  private maxFrameMs = 0;
  private readonly maxFramePhases: PlaybackFramePhases = {
    beforeRenderMs: 0, renderMs: 0, afterRenderMs: 0, pipelineCacheMisses: null,
  };
  private hasMaxPhases = false;
  private renderStarted = 0;
  private renderEnded = 0;
  private completedAt: number | null = null;
  private pipelineCacheMisses: number | null = null;
  private gapTimerCalls: number | null = 0;
  private lastGapTimerAt = 0;
  private rttSamples = 0;
  private maxRttMs = 0;
  private overlapSamples = 0;
  private incompleteCoverageSamples = 0;
  private timeouts = 0;
  private lastServerTick: number | null = null;

  constructor(buildId: string, private readonly isPlaying: () => boolean) {
    this.buildId = PLAYBACK_BUILD_PATTERN.test(buildId) ? buildId : null;
  }

  recordAdditions(at: number, count: number | null): void {
    if (this.lastFrameAt === null) return;
    if (!this.isPlaying()) return this.reset();
    this.joins.record(this.lastFrameAt, at, count);
  }

  /** The existing input timer can run after finishFrame, even across a probe. */
  recordGapTimer(now: number): void {
    if (this.lastFrameAt === null) return;
    if (!this.isPlaying()) return this.reset();
    if (this.completedAt === null || this.gapTimerCalls === null) return;
    if (!Number.isFinite(now) || now < this.completedAt ||
        (this.gapTimerCalls > 0 && now <= this.lastGapTimerAt)) {
      this.gapTimerCalls = null;
      return;
    }
    this.lastGapTimerAt = now;
    this.gapTimerCalls++;
  }

  frame(now: number, visible: boolean): void {
    if (!visible || !Number.isFinite(now) || !this.isPlaying()) {
      if (this.windowStartedAt !== null) this.reset();
      return;
    }
    const start = this.windowStartedAt;
    const previous = this.lastFrameAt;
    if (
      start === null || previous === null || now < previous ||
      now - start > PLAYBACK_MAX_WINDOW_MS || this.frames === PLAYBACK_MAX_FRAMES
    ) {
      this.reset();
      this.windowStartedAt = this.lastFrameAt = now;
      return;
    }
    const completedAt = this.completedAt;
    this.completedAt = null;
    if (now === previous) {
      this.joins.close(this.frames, previous, now, false);
      this.gaps.breakHistory();
      return;
    }
    this.lastFrameAt = now;
    const interval = now - previous;
    this.frames++;
    const isMaximum = interval > this.maxFrameMs;
    const measured = completedAt !== null && completedAt <= now;
    this.joins.close(this.frames, previous, now, isMaximum);
    this.gaps.close(interval, measured ? completedAt - previous : null,
      measured ? this.pipelineCacheMisses : null, isMaximum,
      this.gapTimerCalls && this.lastGapTimerAt >= now ? null : this.gapTimerCalls);
    if (!isMaximum) return;
    this.maxFrameMs = interval;
    this.hasMaxPhases = false;
    if (interval < 100 || !measured) return;
    // Round cumulative boundaries so all four parts share the same millisecond grid.
    const phases = this.maxFramePhases;
    const renderEndMs = Math.floor(this.renderEnded - previous);
    phases.beforeRenderMs = Math.floor(this.renderStarted - previous);
    phases.renderMs = renderEndMs - phases.beforeRenderMs;
    phases.afterRenderMs = Math.floor(completedAt - previous) - renderEndMs;
    phases.pipelineCacheMisses = this.pipelineCacheMisses;
    this.hasMaxPhases = true;
  }

  /** The next frame start closes this interval, even if a probe took the previous window. */
  finishFrame(start: number, renderStarted: number, renderEnded: number, end: number,
    missesBefore?: number, missesAfter?: number): void {
    if (start !== this.lastFrameAt || this.completedAt !== null ||
      !(start <= renderStarted && renderStarted <= renderEnded && renderEnded <= end)) return;
    this.renderStarted = renderStarted;
    this.renderEnded = renderEnded;
    this.completedAt = end;
    this.gapTimerCalls = 0;
    this.pipelineCacheMisses =
      missesBefore !== undefined && missesAfter !== undefined &&
      Number.isSafeInteger(missesBefore) && Number.isSafeInteger(missesAfter) &&
      missesBefore >= 0 && missesAfter >= missesBefore ? missesAfter - missesBefore : null;
  }

  recordRoundTrip(measurement: ProbeMeasurement): void {
    if (
      this.rttSamples === PLAYBACK_MAX_PROBES ||
      !this.coversProbe(measurement.measuredAt, measurement.rawRoundTripMs)
    ) return;
    this.rttSamples++;
    this.maxRttMs = Math.max(
      this.maxRttMs,
      Math.min(PLAYBACK_MAX_WINDOW_MS, Math.round(measurement.rawRoundTripMs)),
    );
    if (measurement.blockedOverlapMs > 0) this.overlapSamples++;
    if (measurement.longTaskCoverage !== "available") this.incompleteCoverageSamples++;
    this.lastServerTick = measurement.serverTick;
  }

  recordTimeout(now: number, pendingMs: number): void {
    if (this.timeouts < PLAYBACK_MAX_PROBES && this.coversProbe(now, pendingMs)) this.timeouts++;
  }

  private coversProbe(now: number, roundTripMs: number): boolean {
    const start = this.windowStartedAt;
    return start !== null && now - start <= PLAYBACK_MAX_WINDOW_MS && now - roundTripMs >= start;
  }

  take(now: number): PlaybackSummary | undefined {
    return this.takeProbe(now)?.playback;
  }

  takeProbe(now: number): PlaybackReport | undefined {
    if (!this.isPlaying()) {
      this.reset();
      return;
    }
    const start = this.windowStartedAt;
    const end = this.lastFrameAt;
    if (
      start === null || end === null || !Number.isFinite(now) || now < end ||
      now - start > PLAYBACK_MAX_WINDOW_MS ||
      now - this.lastReportAt < PLAYBACK_INTERVAL_MS || end - start < PLAYBACK_INTERVAL_MS
    ) return;
    const summary: PlaybackSummary = {
      v: 1,
      windowMs: Math.floor(end - start),
      frames: this.frames,
      hitch100: this.gaps.hitch100,
      hitch500: this.gaps.hitch500,
      maxFrameMs: Math.floor(this.maxFrameMs),
      rttSamples: this.rttSamples,
      maxRttMs: this.maxRttMs,
      overlapSamples: this.overlapSamples,
      incompleteCoverageSamples: this.incompleteCoverageSamples,
      timeouts: this.timeouts,
      lastServerTick: this.lastServerTick,
      buildId: this.buildId,
    };
    if (this.hasMaxPhases) summary.maxFramePhases = { ...this.maxFramePhases };
    const report: PlaybackReport = { playback: summary };
    const joinTiming = this.joins.take(this.frames, summary.maxFrameMs);
    if (joinTiming) report.joinTiming = joinTiming;
    const frameGaps = this.gaps.take();
    if (frameGaps) report.frameGaps = frameGaps;
    this.lastReportAt = now;
    this.clearCounters();
    // The next measured interval begins at this completed frame boundary.
    this.windowStartedAt = end;
    return report;
  }

  reset(): void {
    this.windowStartedAt = this.lastFrameAt = null;
    this.completedAt = null;
    this.joins.reset();
    this.gaps.reset();
    this.clearCounters();
  }

  private clearCounters(): void {
    this.hasMaxPhases = false;
    this.frames = this.maxFrameMs = 0;
    this.rttSamples = this.maxRttMs = this.overlapSamples = this.incompleteCoverageSamples = this.timeouts = 0;
    this.lastServerTick = null;
  }
}
