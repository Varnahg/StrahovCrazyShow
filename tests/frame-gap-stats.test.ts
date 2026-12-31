import assert from "node:assert/strict";
import test from "node:test";
import { FrameGapStats } from "../client/frame-gap-stats";
import { readPlaybackFrameGaps, type PlaybackSummary } from "../shared/production-playback";

type Sample = { ms: number; callback: number | null; misses: number | null };

function reference(frames: Sample[]) {
  const measured = frames.filter(f => f.callback !== null);
  const sum = (pick: (f: Sample) => number) => frames.reduce((s, f) => s + pick(f), 0);
  return {
    totalUs: sum(f => f.ms * 1000),
    callbackUs: sum(f => (f.callback ?? 0) * 1000),
    outsideUs: sum(f => f.callback === null ? 0 : (f.ms - f.callback) * 1000),
    callbackMajority: measured.filter(f => f.callback! > f.ms / 2).length,
    outsideMajority: measured.filter(f => f.callback! < f.ms / 2).length,
    unmeasured: frames.length - measured.length,
  };
}

test("gap totals and first maximum match a per-interval reference across both thresholds", () => {
  const gaps = new FrameGapStats();
  const durations = [99.75, 100, 100.25, 499.75, 500, 500.5, 500.5, 16];
  for (let mask = 0; mask < 256; mask++) {
    gaps.breakHistory();
    const samples = durations.map((ms, index) => {
      const callback = mask & (1 << index) ? null : [ms / 2, 0, ms, 12.25][index % 4];
      return { ms, callback, misses: callback === null || index === 4 ? null : index };
    });
    let longest = 0;
    for (const { ms, callback, misses } of samples) {
      gaps.close(ms, callback, misses, ms > longest, 0);
      longest = Math.max(longest, ms);
    }
    const all = samples.filter(f => f.ms >= 100);
    const severe = samples.filter(f => f.ms >= 500);
    assert.deepEqual([gaps.hitch100, gaps.hitch500], [all.length, severe.length]);
    const report = gaps.take();
    assert.deepEqual(report, {
      from100: reference(all), from500: reference(severe), maxGapTimerCalls: samples[5].callback === null ? null : 0,
      pipelineN3: samples[2].misses,
      pipelineN2: samples[3].misses, pipelineN1: samples[4].misses, pipelineN: samples[5].misses,
    });
    const peak = samples[5];
    const playback: PlaybackSummary = {
      v: 1, windowMs: 15_000, frames: 900, hitch100: all.length, hitch500: severe.length, maxFrameMs: 500,
      rttSamples: 0, maxRttMs: 0, overlapSamples: 0, incompleteCoverageSamples: 0, timeouts: 0,
      lastServerTick: null, buildId: null,
    };
    if (peak.callback !== null) playback.maxFramePhases = {
      beforeRenderMs: 0, renderMs: Math.floor(peak.callback), afterRenderMs: 0, pipelineCacheMisses: peak.misses,
    };
    assert.deepEqual(readPlaybackFrameGaps(report, playback), report, String(mask));
    assert.deepEqual([gaps.hitch100, gaps.hitch500, gaps.take()], [0, 0, undefined]);
  }
});

test("fractions are retained below a millisecond and the callback boundary shares the interval origin", () => {
  const gaps = new FrameGapStats();
  gaps.close(100.8759, 50.4371, 0, true, 0);
  gaps.close(499.9999, 499.9999, 1, true, 0);
  gaps.close(500.0001, 250, null, true, 0);
  const report = gaps.take();
  assert.deepEqual(report?.from100, {
    totalUs: 1_100_874, callbackUs: 800_436, outsideUs: 300_438,
    callbackMajority: 1, outsideMajority: 1, unmeasured: 0,
  });
  assert.deepEqual(report?.from500, {
    totalUs: 500_000, callbackUs: 250_000, outsideUs: 250_000,
    callbackMajority: 0, outsideMajority: 0, unmeasured: 0,
  });
});
