type GameState = "running" | "graphics-applying";
type Scope = "main" | "rtt" | "compute" | "frame" | "other";
type GpuReason = "awaiting-readback" | "ordered-readback" | "unsupported" | "timer-disabled"
  | "no-submit" | "no-records" | "missing-pairs" | "readback-timeout" | "epoch-changed" | "capacity" | "disposed"
  | "invalid-pairs" | "pass-order";

interface PassKey { frameId: number; passIndex: number | null; scope: Scope }
interface NativeSample extends PassKey { epoch: number; submitId: number; durationNs: number; mapDeliveryMs: number }
interface NativePair extends PassKey { hitchBeginNs?: bigint; hitchEndNs?: bigint }
interface Ticket {
  epoch: number; slot: { busy: boolean }; records: NativePair[];
  hitchFrameId?: number; hitchSubmitId?: number; hitchMapDeliveryMs?: number;
}
// Internal, version-pinned Babylon interface. The normal renderer owns the query and its readback.
interface OrderedTimer {
  epoch: number; submission: number; enabled: boolean; retired: boolean;
  history: NativeSample[];
  stats: { capacityDroppedSamples: number; encodeFailedSamples: number };
  submitted(ticket: Ticket | null): void;
}
interface Engine { readonly frameId: number; beginFrame(): void; endFrame(): void }
interface NativeEngine extends Engine { _renderLoop(timestamp?: number): void; _timestampQuery?: OrderedTimer }
interface Pass { submitId: number; passIndex: number | null; scope: Scope; durationMs: number; mapDeliveryMs: number }
type PairStatus = "positive" | "equal" | "zero-begin" | "zero-end" | "zero-both" | "inverted" | "unsafe-duration" | "unavailable";
interface Pair {
  submitId: number; passIndex: number | null; scope: Scope; status: PairStatus;
  beginNs: string | null; endNs: string | null; mapDeliveryMs: number | null;
}
interface Gpu {
  status: "pending" | "ready" | "partial" | "unavailable"; reason: GpuReason; epoch: number | null;
  submitIds: number[]; hostSubmittedAtMs: number[]; expectedPasses: number | null; receivedPasses: number; passes: Pass[]; droppedPasses: number | null;
  pairs: Pair[]; validPairs: number; coverageComplete: boolean; passSumMs: number | null; passSpanMs: number | null;
}
const MAX_SUBMITS = 4, MAX_PASSES = 16, MAX_WAIT_MS = 1500, MAX_PENDING = 32;
const boundary = () => ({
  rafStartMs: null as number | null, rafEndMs: null as number | null, engineBeginMs: null as number | null,
  engineEndMs: null as number | null, gameStartMs: null as number | null, gameEndMs: null as number | null,
  gameState: null as GameState | null,
});
const frame = () => ({
  host: boundary(), id: -1, timer: undefined as OrderedTimer | undefined, epoch: null as number | null,
  submitCount: 0, submitIds: new Float64Array(MAX_SUBMITS), hostSubmittedAtMs: new Float64Array(MAX_SUBMITS),
  tickets: Array<Ticket | null>(MAX_SUBMITS).fill(null),
  lossesBefore: 0, losses: 0,
});
type Frame = ReturnType<typeof frame>;
type Interval = {
  schema: 1; stage: "detected" | "gpu-update"; rendererId: number; sourceEngineFrameId: number; nextEngineFrameId: number;
  intervalStartMs: number; intervalEndMs: number; intervalMs: number; reportedAtMs: number;
  previous: Frame["host"]; next: Pick<Frame["host"], "rafStartMs" | "engineBeginMs" | "gameStartMs" | "gameState">;
  afterGameMs: number | null; afterEngineMs: number | null; outsideRafMs: number | null; gpu: Gpu;
};
type Pending = { event: Interval; timer: OrderedTimer; tickets: (Ticket | null)[]; deadline: number };
const elapsed = (end: number | null, start: number | null) => start !== null && end !== null && end >= start ? end - start : null;
const synchronousLosses = (timer?: OrderedTimer) => (timer?.stats?.capacityDroppedSamples ?? 0) + (timer?.stats?.encodeFailedSamples ?? 0);
const MAX_EXACT_NS = BigInt(Number.MAX_SAFE_INTEGER);

function classifyPair(begin?: bigint, end?: bigint): PairStatus {
  if (begin === undefined || end === undefined) return "unavailable";
  if (begin === 0n) return end === 0n ? "zero-both" : "zero-begin";
  if (end === 0n) return "zero-end";
  if (end < begin) return "inverted";
  if (end === begin) return "equal";
  return end - begin > MAX_EXACT_NS ? "unsafe-duration" : "positive";
}

// Only called for a severe interval, after the normal asynchronous readback. Original ticket order
// is submission and pass order. Subtract uint64 GPU ticks before converting a safe difference to ms.
function collectPairs(pending: Pending, stale: boolean) {
  const { event, timer, tickets } = pending, { gpu, sourceEngineFrameId } = event;
  const pairs: Pair[] = [], passes: Pass[] = [];
  let validPairs = 0, invalid = false, ordered = true, known = false, sum = 0n;
  let first: bigint | undefined, last: bigint | undefined;
  for (const [j, ticket] of tickets.entries()) {
    if (!ticket || ticket.epoch !== gpu.epoch) continue;
    const submitId = gpu.submitIds[j];
    const raw = !stale && ticket.hitchFrameId === sourceEngineFrameId && ticket.hitchSubmitId === submitId;
    for (const rec of ticket.records) {
      if (rec.frameId !== sourceEngineFrameId || pairs.length >= MAX_PASSES) continue;
      const { passIndex, scope } = rec;
      if (pairs.some(p => p.submitId === submitId && p.passIndex === passIndex && p.scope === scope)) continue;
      const begin = raw ? rec.hitchBeginNs : undefined, end = raw ? rec.hitchEndNs : undefined;
      const status = classifyPair(begin, end);
      const observed = ticket.hitchMapDeliveryMs;
      const mapDeliveryMs = status !== "unavailable" && observed !== undefined && Number.isFinite(observed) && observed >= 0 ? observed : null;
      pairs.push({ submitId, passIndex, scope, status, beginNs: begin?.toString() ?? null, endNs: end?.toString() ?? null, mapDeliveryMs });
      if (begin !== undefined && end !== undefined && (status === "positive" || status === "equal")) {
        validPairs++;
        const ns = end - begin;
        if (scope !== "frame") {
          if (last !== undefined && begin < last) ordered = false;
          first ??= begin;
          last = end;
          sum += ns;
          known = true;
        }
        if (ns > 0n && mapDeliveryMs !== null)
          passes.push({ submitId, passIndex, scope, durationMs: Number(ns) / 1e6, mapDeliveryMs });
      } else if (status !== "unavailable") {
        invalid = true;
      } else if (!stale) {
        // An older timer may have a positive duration but no raw endpoints. Preserve it without
        // promoting the pair to measured or putting it on the common GPU clock.
        const s = timer.history.find(s => s && s.epoch === gpu.epoch && s.submitId === submitId &&
          s.frameId === sourceEngineFrameId && s.scope === scope && s.passIndex === passIndex);
        if (s && Number.isSafeInteger(s.durationNs) && s.durationNs > 0 && Number.isFinite(s.mapDeliveryMs) && s.mapDeliveryMs >= 0) {
          passes.push({ submitId, passIndex, scope, durationMs: s.durationNs / 1e6, mapDeliveryMs: s.mapDeliveryMs });
          if (scope !== "frame") { sum += BigInt(s.durationNs); known = true; }
        }
      }
    }
  }
  const coverageComplete = !stale && !gpu.droppedPasses && pairs.length === gpu.expectedPasses &&
    pairs.length > 0 && pairs.every(p => p.status !== "unavailable");
  const complete = coverageComplete && validPairs === pairs.length;
  const span = complete && ordered && first !== undefined && last !== undefined ? last - first : null;
  if (span !== null && span > MAX_EXACT_NS) ordered = false;
  return { pairs, validPairs, coverageComplete, passes, invalid, ordered,
    passSumMs: known && sum <= MAX_EXACT_NS ? Number(sum) / 1e6 : null,
    passSpanMs: ordered && span !== null ? Number(span) / 1e6 : null };
}

// Keep invocation and restoration on the engine instance. Removing a monitor never replaces a newer hook.
function replaceMethod<T, K extends keyof T>(owner: T, key: K, replacement: T[K]) {
  const descriptor = Object.getOwnPropertyDescriptor(owner, key);
  owner[key] = replacement;
  return () => {
    if (owner[key] !== replacement) return;
    if (descriptor) Object.defineProperty(owner, key, descriptor);
    else delete owner[key];
  };
}

export class GameplayHitchTiming {
  private readonly engine: NativeEngine;
  private traceSubmits = false;
  private readonly restore: (() => void)[] = [];
  private timer?: OrderedTimer;
  private restoreTimer?: () => void;
  private previous = frame();
  private current = frame();
  private rafStart: number | null = null;
  private active = false;
  private readonly slots = new WeakMap<Ticket["slot"], number>();
  private readonly pending: Pending[] = [];
  private wake?: ReturnType<typeof setTimeout>;

  constructor(engine: Engine, private readonly rendererId: number, private readonly emit: (row: Interval) => void,
    private readonly recording: () => boolean, private readonly now = () => performance.now()) {
    this.engine = engine as NativeEngine;
    if (typeof location !== "undefined" && ["127.0.0.1", "localhost", "[::1]"].includes(location.hostname) &&
        new URLSearchParams(location.search).get("hitchTrace") === "1") {
      const anchor = performance.now();
      this.traceSubmits = true;
      this.markTrace(`StrahovClock/${rendererId}/${Math.round(performance.timeOrigin * 1000)}/${Math.round(anchor * 1000)}`, anchor);
    }
    try { this.installFrameHooks(); }
    catch { this.dispose(); }
  }

  private markTrace(name: string, startTime: number) {
    try {
      performance.mark(name, { startTime });
      performance.clearMarks(name);
    } catch { this.traceSubmits = false; }
  }

  private installFrameHooks() {
    const native = this.engine, loop = native._renderLoop, begin = native.beginFrame, end = native.endFrame;
    this.restore.push(replaceMethod(native, "_renderLoop", (timestamp?: number) => {
      this.rafStart = this.recording() ? this.now() : null;
      try { return loop.call(native, timestamp); }
      finally {
        if (this.rafStart !== null && this.current.host.rafStartMs === this.rafStart) this.current.host.rafEndMs = this.now();
        this.rafStart = null;
      }
    }));
    this.restore.push(replaceMethod(native, "beginFrame", () => {
      this.active = this.recording() && this.rafStart !== null;
      if (this.active) {
        try { this.begin(); } catch { this.active = false; }
      }
      return begin.call(native);
    }));
    this.restore.push(replaceMethod(native, "endFrame", () => {
      const source = this.active ? this.current : undefined;
      try { return end.call(native); }
      finally {
        // Babylon increments frameId inside the original endFrame, after submitting WebGPU work.
        if (source && native.frameId === source.id + 1) {
          source.host.engineEndMs = this.now();
          source.losses = Math.max(0, synchronousLosses(source.timer) - source.lossesBefore);
        }
        this.active = false;
      }
    }));
  }

  private begin() {
    const reusable = this.previous;
    this.previous = this.current;
    this.current = reusable;
    const source = this.current, host = source.host;
    host.engineBeginMs = this.now();
    host.rafStartMs = this.rafStart;
    host.engineEndMs = host.rafEndMs = host.gameStartMs = host.gameEndMs = null;
    host.gameState = null;
    source.id = this.engine.frameId;
    const native = this.engine._timestampQuery;
    let timer = native && typeof native.submitted === "function" && Array.isArray(native.history) ? native : undefined;
    if (timer !== this.timer) this.observeTimer(timer);
    if (!this.restoreTimer) timer = undefined;
    source.timer = timer;
    source.epoch = timer?.epoch ?? null;
    source.tickets.fill(null, 0, Math.min(source.submitCount, MAX_SUBMITS));
    source.submitCount = source.losses = 0;
    source.lossesBefore = synchronousLosses(timer);
  }

  private observeTimer(timer?: OrderedTimer) {
    this.restoreTimer?.();
    this.restoreTimer = undefined;
    this.timer = timer;
    if (!timer) return;
    const submitted = timer.submitted;
    const observed = (ticket: Ticket | null) => {
      // The pinned engine calls submitted() immediately after queue.submit returns. This is a host
      // observation of issuance; neither GPU completion nor display presentation happens at this boundary.
      const observedAt = this.active ? this.now() : null;
      if (observedAt !== null && ticket && ticket.epoch === timer.epoch &&
        this.current.id === this.engine.frameId && this.current.submitCount < MAX_SUBMITS) {
        try { ticket.hitchFrameId = this.current.id; } catch { /* Older or immutable adapter: keep positive history. */ }
      }
      submitted.call(timer, ticket);
      if (observedAt === null || this.current.id !== this.engine.frameId) return;
      if (this.traceSubmits) {
        this.markTrace(`StrahovSubmit/${this.rendererId}/${timer.epoch}/${this.current.id}/${timer.submission}`, observedAt);
      }
      if (ticket && Array.isArray(ticket.records) && ticket.slot && typeof ticket.slot === "object") {
        this.slots.set(ticket.slot, timer.submission);
      } else ticket = null;
      const index = this.current.submitCount++;
      if (index < MAX_SUBMITS) {
        this.current.submitIds[index] = timer.submission;
        this.current.hostSubmittedAtMs[index] = observedAt;
        this.current.tickets[index] = ticket;
      }
    };
    try { this.restoreTimer = replaceMethod(timer, "submitted", observed); }
    catch { /* Unsupported/immutable timer. Preserve CPU boundaries. */ }
  }

  gameStart(at: number, state: GameState) {
    if (!this.active || this.current.id !== this.engine.frameId) return;
    const next = this.current.host;
    next.gameStartMs = at;
    next.gameState = state;
    const source = this.previous, previous = source.host, start = previous.gameStartMs;
    if (source.id + 1 !== this.current.id || start === null || at - start <= 100) return;
    // History/recorder failure must never abort the current Game callback.
    try { this.detect(source, start, at, state); } catch { /* Optional local diagnostics. */ }
  }

  private detect(source: Frame, start: number, at: number, state: GameState) {
    const previous = source.host, next = this.current.host;
    const { gpu, tickets } = this.sourceGpu(source);
    const event: Interval = {
      schema: 1, stage: "detected", rendererId: this.rendererId, sourceEngineFrameId: source.id,
      nextEngineFrameId: this.current.id, intervalStartMs: start, intervalEndMs: at, intervalMs: at - start,
      previous: { ...previous }, next: { rafStartMs: next.rafStartMs, engineBeginMs: next.engineBeginMs, gameStartMs: at, gameState: state },
      afterGameMs: elapsed(previous.engineEndMs, previous.gameEndMs),
      afterEngineMs: elapsed(next.engineBeginMs, previous.engineEndMs), outsideRafMs: elapsed(next.rafStartMs, previous.rafEndMs),
      reportedAtMs: this.now(), gpu,
    };
    this.emit(event);
    if (gpu.status === "pending" && source.timer) {
      // >3 s worth of consecutive severe intervals means the host starved our timer.
      // Keep the new hitch, close the oldest unresolved join and expose the loss.
      if (this.pending.length === MAX_PENDING) {
        const oldest = this.pending.shift()!.event;
        this.emit({ ...oldest, stage: "gpu-update", reportedAtMs: event.reportedAtMs,
          gpu: { ...oldest.gpu, status: "unavailable", reason: "capacity", droppedPasses: null } });
      }
      this.pending.push({ event, timer: source.timer, tickets, deadline: event.reportedAtMs + MAX_WAIT_MS });
      this.schedule(0);
    }
  }

  gameEnd(at: number) {
    if (this.active && this.current.id === this.engine.frameId && this.current.host.gameStartMs !== null)
      this.current.host.gameEndMs = at;
  }

  private sourceGpu(source: Frame) {
    const count = Math.min(source.submitCount, MAX_SUBMITS), tickets = source.tickets.slice(0, count);
    const submitIds = Array.from(source.submitIds.subarray(0, count));
    const hostSubmittedAtMs = Array.from(source.hostSubmittedAtMs.subarray(0, count));
    let expected = 0;
    for (const ticket of tickets)
      for (const record of ticket?.records ?? []) if (record.frameId === source.id && ticket?.epoch === source.epoch) expected++;
    const timer = source.timer;
    let reason: GpuReason = "awaiting-readback";
    if (!timer) reason = "unsupported";
    else if (timer !== this.engine._timestampQuery || timer.epoch !== source.epoch || timer.retired) reason = "epoch-changed";
    else if (!timer.enabled) reason = "timer-disabled";
    else if (!count) reason = "no-submit";
    else if (!expected) reason = source.losses || source.submitCount > MAX_SUBMITS ? "capacity" : "no-records";
    const gpu: Gpu = { status: reason === "awaiting-readback" ? "pending" : "unavailable", reason,
      epoch: source.epoch, submitIds, hostSubmittedAtMs, expectedPasses: timer && source.submitCount <= MAX_SUBMITS ? expected + source.losses : null,
      receivedPasses: 0, passes: [], droppedPasses: timer && source.submitCount <= MAX_SUBMITS ? source.losses : null,
      pairs: [], validPairs: 0, coverageComplete: false, passSpanMs: null, passSumMs: null };
    return { gpu, tickets };
  }

  private schedule(delay: number) {
    if (this.wake === undefined) this.wake = setTimeout(() => { this.wake = undefined; this.drain(); }, delay);
  }

  private drain(disposed = false) {
    const at = this.now();
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const { event, timer, tickets, deadline } = this.pending[i], gpu = event.gpu;
      const stale = timer !== this.engine._timestampQuery || timer.epoch !== gpu.epoch || timer.retired || !timer.enabled;
      const busy = tickets.some((ticket, j) => ticket && ticket.slot.busy && this.slots.get(ticket.slot) === gpu.submitIds[j]);
      if (!disposed && !stale && busy && at < deadline) continue;
      const { ordered, invalid, ...result } = collectPairs(this.pending[i], stale);
      const capacity = gpu.expectedPasses === null || gpu.expectedPasses > MAX_PASSES || !!gpu.droppedPasses;
      const ready = result.coverageComplete && ordered && !invalid;
      const reason: GpuReason = ready ? "ordered-readback" : stale ? "epoch-changed" : disposed ? "disposed"
        : capacity ? "capacity" : busy ? "readback-timeout" : invalid ? "invalid-pairs" : !ordered ? "pass-order" : "missing-pairs";
      this.pending.splice(i, 1);
      try {
        this.emit({ ...event, stage: "gpu-update", reportedAtMs: at,
          gpu: { ...gpu, ...result, receivedPasses: result.passes.length, reason,
            status: ready ? "ready" : result.validPairs || result.passes.length ? "partial" : "unavailable" } });
      } catch { /* Also allow teardown to finish when the recorder is closed. */ }
    }
    if (this.pending.length) this.schedule(50);
  }

  dispose() {
    if (this.traceSubmits) {
      this.markTrace(`StrahovDispose/${this.rendererId}`, this.now());
      this.traceSubmits = false;
    }
    clearTimeout(this.wake);
    this.wake = undefined;
    this.drain(true);
    this.restoreTimer?.();
    for (const undo of this.restore.reverse()) undo();
    this.restore.length = 0;
    this.active = false;
  }
}
