import { PLAYBACK_MAX_ADDITIONS, type PlaybackJoinTiming } from "../shared/production-playback";

/** Counts membership additions, never identities. A presence callback belongs to
 * the open interval even when a probe takes the preceding closed intervals. */
export class JoinTiming {
  private pending = 0;
  private firstAt = 0;
  private lastAt = 0;
  private additions = 0;
  private lastIndex: number | null = null;
  private maxIndex = 0;
  private atMax = 0;
  private firstMs: number | null = null;
  private beforeFrames: number | null = null;
  private afterFrames: number | null = null;
  private valid = true;

  record(start: number, at: number, count: number | null): void {
    if (this.pending < 0) return;
    if (count === null || !Number.isSafeInteger(count) || count < 0 || count > PLAYBACK_MAX_ADDITIONS - this.pending ||
        !Number.isFinite(at) || at < start || (this.pending && at < this.lastAt)) {
      this.pending = -1;
      return;
    }
    if (!count) return;
    if (!this.pending) this.firstAt = at;
    this.lastAt = at;
    this.pending += count;
  }

  close(index: number, start: number, end: number, isMaximum: boolean): void {
    if (!this.pending && !isMaximum && end > start) return;
    const count = this.pending;
    this.pending = 0;
    if (count < 0 || end <= start || (count > 0 && this.lastAt > end) ||
        this.additions + count > PLAYBACK_MAX_ADDITIONS) this.valid = false;
    if (!this.valid) return;
    if (isMaximum) {
      this.maxIndex = index;
      this.atMax = count;
      this.firstMs = count ? Math.floor(this.firstAt - start) : null;
      this.beforeFrames = this.lastIndex === null ? null : index - this.lastIndex;
      this.afterFrames = null;
    } else if (count && this.afterFrames === null) {
      this.afterFrames = index - this.maxIndex;
    }
    if (count) {
      this.lastIndex = index;
      this.additions += count;
    }
  }

  take(frames: number, maxFrameMs: number): PlaybackJoinTiming | undefined {
    const result = this.valid && (this.additions || maxFrameMs >= 100) ? {
      additions: this.additions, maxIndex: this.maxIndex, atMax: this.atMax,
      firstMs: this.firstMs, beforeFrames: this.beforeFrames, afterFrames: this.afterFrames,
    } : undefined;
    // Keep at most one preceding window. Its final interval is now index 0.
    this.lastIndex = this.valid && this.lastIndex !== null && this.lastIndex > 0
      ? this.lastIndex - frames : null;
    this.clearWindow();
    return result;
  }

  reset(): void {
    this.pending = 0;
    this.lastIndex = null;
    this.clearWindow();
  }

  private clearWindow(): void {
    this.valid = true;
    this.additions = this.maxIndex = this.atMax = 0;
    this.beforeFrames = this.afterFrames = this.firstMs = null;
  }
}
