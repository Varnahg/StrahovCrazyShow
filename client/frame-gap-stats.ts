import type { PlaybackFrameGaps, PlaybackGapTotals } from "../shared/production-playback";

function emptyTotals(): PlaybackGapTotals {
  return { totalUs: 0, callbackUs: 0, outsideUs: 0, callbackMajority: 0, outsideMajority: 0, unmeasured: 0 };
}

function add(totals: PlaybackGapTotals, intervalUs: number, callbackUs: number | null): void {
  totals.totalUs += intervalUs;
  if (callbackUs === null) {
    totals.unmeasured++;
    return;
  }
  const outsideUs = intervalUs - callbackUs;
  totals.callbackUs += callbackUs;
  totals.outsideUs += outsideUs;
  if (callbackUs > outsideUs) totals.callbackMajority++;
  if (outsideUs > callbackUs) totals.outsideMajority++;
}

/** Only closed, contiguous foreground intervals enter the three-frame history. */
export class FrameGapStats {
  hitch100 = 0;
  hitch500 = 0;
  private previous: number | null = null;
  private previous2: number | null = null;
  private previous3: number | null = null;
  private report?: PlaybackFrameGaps;

  close(interval: number, callbackMs: number | null, misses: number | null, isMaximum: boolean,
    timerCalls: number | null): void {
    if (interval >= 100) {
      const report = this.report ??= {
        from100: emptyTotals(), from500: emptyTotals(),
        maxGapTimerCalls: null,
        pipelineN3: null, pipelineN2: null, pipelineN1: null, pipelineN: null,
      };
      // Use the same origin for both boundaries, as in playback.maxFramePhases.
      const intervalUs = Math.floor(interval * 1000);
      const callbackUs = callbackMs === null ? null : Math.floor(callbackMs * 1000);
      this.hitch100++;
      add(report.from100, intervalUs, callbackUs);
      if (interval >= 500) {
        this.hitch500++;
        add(report.from500, intervalUs, callbackUs);
      }
      if (isMaximum) {
        report.maxGapTimerCalls = callbackMs === null ? null : timerCalls;
        report.pipelineN3 = this.previous3;
        report.pipelineN2 = this.previous2;
        report.pipelineN1 = this.previous;
        report.pipelineN = misses;
      }
    }
    this.previous3 = this.previous2;
    this.previous2 = this.previous;
    this.previous = misses;
  }

  breakHistory(): void {
    this.previous3 = this.previous2 = this.previous = null;
  }

  /** Transferring ownership preserves the history and detaches the completed report. */
  take(): PlaybackFrameGaps | undefined {
    const report = this.report;
    this.clearWindow();
    return report;
  }

  reset(): void {
    this.breakHistory();
    this.clearWindow();
  }

  private clearWindow(): void {
    this.report = undefined;
    this.hitch100 = this.hitch500 = 0;
  }
}
