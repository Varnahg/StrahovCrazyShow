/** Timer delivery shows when the main thread could run another task during a
 * gap between animation callbacks. Silence alone does not identify its cause. */
export class HitchEventLoop {
  private readonly times = new Float64Array(128);
  private next = 0;
  private count = 0;
  private coverageFromMs: number | undefined;

  reset(startedAtMs?: number): void {
    this.next = 0;
    this.count = 0;
    this.coverageFromMs = Number.isFinite(startedAtMs) ? startedAtMs : undefined;
  }

  tick(atMs: number): void {
    if (!Number.isFinite(atMs) || atMs < 0) return;
    const capacity = this.times.length;
    const latest = (this.next + capacity - 1) % capacity;
    if (this.count && atMs <= this.times[latest]) return;
    this.coverageFromMs ??= atMs;
    if (this.count === capacity) {
      // We can still classify the time after the last evicted observation.
      this.coverageFromMs = this.times[this.next];
    } else {
      this.count++;
    }
    this.times[this.next] = atMs;
    this.next = (this.next + 1) % capacity;
  }

  interval(fromMs: number, toMs: number) {
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs < 0 ||
      toMs <= fromMs || this.coverageFromMs === undefined || this.coverageFromMs >= toMs) return null;
    const observedFromMs = Math.max(this.coverageFromMs, fromMs);
    let last = observedFromMs;
    let deliveries = 0;
    let longestGap = 0;
    const capacity = this.times.length;
    const oldest = (this.next + capacity - this.count) % capacity;
    for (let i = 0; i < this.count; i++) {
      const observed = this.times[(oldest + i) % capacity];
      if (observed >= toMs) break;
      if (observed <= observedFromMs) continue;
      longestGap = Math.max(longestGap, observed - last);
      last = observed;
      deliveries++;
    }
    return {
      fromMs: observedFromMs, toMs, complete: observedFromMs === fromMs, deliveries,
      maxSilenceMs: Math.max(longestGap, toMs - last),
    };
  }
}
