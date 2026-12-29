import test from "node:test";
import assert from "node:assert/strict";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { WebGPUTimestampQuery } from "@babylonjs/core/Engines/WebGPU/webgpuTimestampQuery";
import { GameplayHitchTiming } from "../client/gameplay-hitch-timing";

type Event = Parameters<ConstructorParameters<typeof GameplayHitchTiming>[2]>[0];
type Key = { frameId: number; passIndex: number | null; scope: "rtt" | "main" | "frame"; hitchBeginNs?: bigint; hitchEndNs?: bigint };
type Ticket = { epoch: number; slot: { busy: boolean }; records: Key[]; hitchSubmitId?: number; hitchFrameId?: number; hitchMapDeliveryMs?: number };
type Sample = Key & { epoch: number; submitId: number; durationNs: number; mapDeliveryMs: number };
const timerFactory = () => ({
  epoch: 1, submission: 0, enabled: true, retired: false, history: [] as Sample[],
  stats: { capacityDroppedSamples: 0, encodeFailedSamples: 0 },
  submitted(_ticket: Ticket | null) { ++this.submission; },
  orderedSnapshot() { throw Error("Full history copied"); },
});
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test("per-submit trace tags are local, opt-in and cleared after emission", t => {
  const savedLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
  t.after(() => {
    if (savedLocation) Object.defineProperty(globalThis, "location", savedLocation);
    else Reflect.deleteProperty(globalThis, "location");
  });
  const names: string[] = [], cleared: string[] = [];
  const mark = performance.mark.bind(performance);
  const clear = performance.clearMarks.bind(performance);
  t.mock.method(performance, "mark", (name: string, options?: PerformanceMarkOptions) => {
    names.push(name); return mark(name, options);
  });
  t.mock.method(performance, "clearMarks", (name: string) => { cleared.push(name); clear(name); });
  for (const address of ["https://example.test/?hitchTrace=1", "http://127.0.0.1:4305/", "http://127.0.0.1:4305/?hitchTrace=1"]) {
    Object.defineProperty(globalThis, "location", { configurable: true, value: new URL(address) });
    const f = fixture();
    f.run(0, () => f.submit([0]));
    f.monitor.dispose();
  }
  assert.equal(names.length, 3);
  assert.match(names[0], /^StrahovClock\/42\/\d+\/\d+$/);
  assert.equal(names[1], "StrahovSubmit/42/1/8/1");
  assert.equal(names[2], "StrahovDispose/42");
  assert.deepEqual(cleared, names);
});

function fixture(withGpu = true, profile?: ConstructorParameters<typeof GameplayHitchTiming>[5], measureLag = false) {
  const timer = timerFactory(), events: Event[] = [];
  let time = 0, record = true;
  const engine = { frameId: 8, _timestampQuery: withGpu ? timer : undefined,
    _renderLoop() { this.beginFrame(); draw(); this.endFrame(); time += 2; },
    beginFrame() { time += 1; }, endFrame() { time += 4; this.frameId++; } };
  const monitor = new GameplayHitchTiming(engine, 42, event => events.push(event), () => record, () => time, profile, measureLag);
  let draw = () => {};
  function run(rafStart: number, duringGame?: () => void, running = false, visible = true) {
    time = rafStart;
    draw = () => {
      monitor.gameStart(time, running || engine.frameId === 8 ? "running" : "graphics-applying", visible);
      duringGame?.();
      time += 3;
      monitor.gameEnd(time);
    };
    engine._renderLoop();
  }
  function submit(indices: number[], slot = { busy: true }) {
    const ticket: Ticket = { epoch: timer.epoch, slot,
      records: indices.map(passIndex => ({ frameId: engine.frameId, scope: passIndex === 0 ? "main" : "rtt", passIndex })) };
    timer.submitted(ticket);
    return ticket;
  }
  function publish(ticket: Ticket, submitId: number, ticks?: [bigint, bigint][]) {
    ticket.hitchSubmitId = submitId;
    ticket.hitchMapDeliveryMs = 27;
    for (const [i, key] of ticket.records.entries()) {
      const base = (1n << 58n) + BigInt(submitId) * 10000000n + BigInt(i) * 1000000n;
      const [begin, end] = ticks?.[i] ?? [base, base + 123000n];
      if (ticket.hitchFrameId === key.frameId && i < 16) { key.hitchBeginNs = begin; key.hitchEndNs = end; }
      if (begin > 0n && end > begin && Number.isSafeInteger(Number(end - begin))) {
        timer.history.push({ ...key, epoch: ticket.epoch, submitId, durationNs: Number(end - begin), mapDeliveryMs: 27 });
      }
    }
    ticket.slot.busy = false;
  }
  return { timer, engine, events, monitor, run, submit, publish, recording: (v: boolean) => { record = v; },
    setTime: (t: number) => { time = t; } };
}

test("true Babylon RAF and engine boundaries pair the exact Game callback stamps; unavailable GPU has no fabricated time", () => {
  const engine = new NullEngine();
  const original = engine._renderLoop;
  const events: Event[] = [];
  let time = 5, frames = 0;
  const monitor = new GameplayHitchTiming(engine, 7, e => events.push(e), () => true, () => time++);
  const babylon = engine as unknown as { _activeRenderLoops: (() => void)[]; _queueNewFrameForRenderLoop(): void };
  const queue = babylon._queueNewFrameForRenderLoop;
  babylon._queueNewFrameForRenderLoop = () => {};
  babylon._activeRenderLoops.push(() => {
    const start = frames++ === 0 ? 21 : 141;
    time = start;
    monitor.gameStart(start, "running");
    monitor.gameEnd(++time);
  });
  try {
    engine._renderLoop(0);
    time = 135;
    engine._renderLoop(120);
    assert.equal(events.length, 1);
    const e = events[0];
    assert.deepEqual([e.sourceEngineFrameId, e.nextEngineFrameId, e.intervalStartMs, e.intervalEndMs], [0, 1, 21, 141]);
    assert.equal(e.gpu.reason, "unsupported");
    assert.equal(e.gpu.expectedPasses, null);
    assert.ok(e.previous.rafStartMs! < e.previous.engineBeginMs!);
    assert.ok(e.previous.engineEndMs! <= e.previous.rafEndMs!);
  } finally {
    monitor.dispose();
    assert.equal(engine._renderLoop, original);
    babylon._queueNewFrameForRenderLoop = queue;
    engine.dispose();
  }
});

test("a late GPU receipt keeps all four earlier frames, including a fast request two frames before the gap", async t => {
  const observed = {generation:2, sync:90, async:8, modules:210};
  const f=fixture(true,{readPipelineCalls(out){ Object.assign(out, observed);return true; }});
  t.after(()=>f.monitor.dispose());
  let ticket!: Ticket;
  f.run(0,()=>observed.async++);
  f.run(12,()=>{observed.sync+=3;observed.modules+=2;});
  observed.sync+=8; // Outside of any engine frame.
  f.run(24);
  f.run(36,()=>{ ticket=f.submit([0]); });
  f.run(600,()=>observed.sync++);
  for(let i=1;i<=5;i++)f.run(600+i*15,()=>observed.sync++);
  const expected={complete:true,frames:Array.from({length:4},(_,i)=>({
    frameId:8+i,fromMs:12*i,toMs:12*i+8,generation:2,sync:i===1?3:0,async:i===0?1:0,modules:i===1?2:0,
  }))};
  assert.deepEqual(f.events[0].pipelineHistory,expected);
  f.publish(ticket,1);
  await pause(65);
  assert.equal(f.events[1]?.stage,"gpu-update");
  assert.deepEqual(f.events[1]?.pipelineHistory,expected);
});

test("the optional N-2 denominator includes smooth intervals and excludes missing or mixed generations", t => {
  const observed = {generation:1, sync:0, async:0, modules:0};
  let valid = true;
  const owner = {readPipelineCalls(out: typeof observed) { Object.assign(out, observed); return valid; }};
  const f = fixture(false, owner, true), ordinary = fixture(false, owner);
  t.after(() => { f.monitor.dispose(); ordinary.monitor.dispose(); });
  assert.equal(ordinary.monitor.pipelineLag(), undefined);
  f.run(0, () => observed.sync += 21, true);
  f.run(15, undefined, true);
  f.run(30, () => observed.sync++, true);
  f.run(160, undefined, true);
  f.run(310, undefined, true);
  f.run(330, undefined, true);
  const before = f.monitor.pipelineLag();
  assert.deepEqual(before, { frameId:12, unknown:2, withSync:2, withoutSync:1,
    hitchesWithSync:1, hitchesWithoutSync:1, calls:22 });
  observed.generation++;
  f.run(345, undefined, true);
  f.run(360, () => { valid = false; }, true);
  valid = true;
  f.run(375, undefined, true);
  f.run(390);
  f.run(405, undefined, true);
  f.run(420, undefined, true);
  f.run(435, undefined, true);
  assert.equal(f.monitor.pipelineLag()?.unknown, 9);
  f.run(450, undefined, true);
  assert.equal(f.monitor.pipelineLag()?.withoutSync, 2);
  assert.equal(before.unknown, 2);
});

test("visibility boundaries never count a hidden pause as a gameplay hitch in the N-2 sample", t => {
  const f = fixture(false, {readPipelineCalls(out) {
    Object.assign(out, { generation:1, sync:0, async:0, modules:0 }); return true;
  }}, true);
  t.after(() => f.monitor.dispose());
  for (const ms of [0, 15, 30, 45]) f.run(ms, undefined, true);
  f.monitor.visibilityChanged();
  for (const ms of [900, 915, 930, 945]) f.run(ms, undefined, true);
  f.run(1200, undefined, true, false);
  for (const ms of [1500, 1515, 1530, 1545]) f.run(ms, undefined, true);
  assert.deepEqual(f.monitor.pipelineLag(), { frameId:19, unknown:9, withSync:0, withoutSync:3,
    hitchesWithSync:0, hitchesWithoutSync:0, calls:0 });
});

test("discontinuous, reset or unreadable counters cannot supply a full history", t=>{
  for (const reason of ["pause","generation","decrease","unowned","unreadable","skip"]) {
    let active=true;
    const observed={generation:1,sync:3,async:1,modules:1};
    const f=fixture(false,{readPipelineCalls(out){
      if(!active && reason==="unreadable")throw Error("broken profile");
      Object.assign(out,observed);return active;
    }});
    t.after(()=>f.monitor.dispose());
    f.run(0);f.run(12);f.run(24);
    if(reason==="pause")f.recording(false);
    if(reason==="skip")f.engine.frameId++;
    f.run(36,()=>{
      if(reason==="unowned" || reason==="unreadable")active=false;
      if(reason==="generation")observed.generation++;
      if(reason==="decrease")observed.sync--;
    });
    active=true;
    f.recording(true);
    f.run(48);
    f.run(300);
    assert.equal(f.events.length,1,reason);
    const history=f.events[0].pipelineHistory!;
    assert.equal(history.complete,false,reason);
    assert.equal(history.frames.length,reason==="skip"?2:1,reason);
    assert.equal(history.frames.at(-1)?.frameId,f.events[0].sourceEngineFrameId);
  }
});

test("late readback uses actual frame + submit + epoch + pass, never the latest counter", async () => {
  const f = fixture();
  let a!: Ticket, b!: Ticket;
  f.run(10, () => { a = f.submit([0]); f.setTime(12); b = f.submit([2]); });
  f.run(120, () => f.submit([0]));
  const e = f.events[0];
  assert.deepEqual([e.intervalStartMs, e.intervalEndMs, e.afterGameMs, e.afterEngineMs, e.outsideRafMs], [11, 121, 4, 101, 99]);
  assert.deepEqual(e.gpu.hostSubmittedAtMs, [11, 12]);
  assert.deepEqual([e.previous.gameState, e.next.gameState, e.gpu.status, e.gpu.submitIds], ["running", "graphics-applying", "pending", [1, 2]]);
  f.timer.history.push({ ...a.records[0], epoch: 99, submitId: 1, durationNs: 4000, mapDeliveryMs: 300 },
    { ...a.records[0], frameId: 9, epoch: 1, submitId: 1, durationNs: 3000, mapDeliveryMs: 300 });
  f.publish(b, 2);
  await pause(5);
  assert.equal(f.events.length, 1);
  f.publish(a, 1);
  await pause(65);
  assert.deepEqual(f.events.map(x => x.stage), ["detected", "gpu-update"]);
  const update = f.events[1];
  assert.equal(update.gpu.status, "ready");
  assert.deepEqual([update.gpu.coverageComplete, update.gpu.validPairs, update.gpu.passSumMs, update.gpu.passSpanMs],
    [true, 2, .246, 10.123]);
  assert.deepEqual(update.gpu.passes.map(p => [p.submitId, p.passIndex, p.durationMs, p.mapDeliveryMs]), [[1, 0, .123, 27], [2, 2, .123, 27]]);
  assert.equal(update.intervalEndMs, e.intervalEndMs);
  assert.deepEqual(update.gpu.hostSubmittedAtMs, [11, 12]);
  f.monitor.dispose();
});

test("source with an unpublished pair closes partial when the native staging slot is reused", async () => {
  const f = fixture();
  const slot = { busy: true };
  f.run(10, () => {
    const t = f.submit([0, 1], slot);
    f.timer.history.push({ ...t.records[1], epoch: 1, submitId: 1, durationNs: 2000, mapDeliveryMs: 2 });
  });
  f.run(150, () => f.submit([0], slot));
  await pause(5);
  const { gpu } = f.events[1];
  assert.deepEqual([gpu.status, gpu.reason, gpu.receivedPasses, gpu.expectedPasses], ["partial", "missing-pairs", 1, 2]);
  assert.equal(gpu.passes[0].passIndex, 1);
  assert.deepEqual(gpu.pairs.map(p => p.mapDeliveryMs), [null, null]);
  assert.deepEqual([gpu.passSumMs, gpu.passSpanMs, gpu.validPairs, gpu.coverageComplete], [.002, null, 0, false]);
  f.monitor.dispose();
});

test("stale epoch, bounded readback deadline and disposal close their own pending records", async () => {
  for (const reason of ["epoch-changed", "readback-timeout", "disposed"]) {
    const f = fixture();
    f.run(0, () => f.submit([0]));
    f.run(102);
    if (reason === "disposed") f.monitor.dispose();
    else if (reason === "epoch-changed") f.timer.epoch++;
    else f.setTime(3000);
    await pause(5);
    assert.equal(f.events.length, 2);
    assert.deepEqual([f.events[1].gpu.status, f.events[1].gpu.reason, f.events[1].gpu.passes], ["unavailable", reason, []]);
    f.monitor.dispose();
  }
});

test("absent submits, dropped queries and capped submissions never pass as complete", async () => {
  const f = fixture();
  f.run(0);
  f.run(101, () => { f.timer.stats.capacityDroppedSamples += 3; f.timer.submitted(null); });
  f.run(202, () => { for (let i = 0; i < 5; i++) { const t = f.submit([0]); f.publish(t, f.timer.submission); } });
  f.run(303);
  await pause(5);
  assert.deepEqual(f.events.map(e => e.gpu.reason), ["no-submit", "capacity", "awaiting-readback", "capacity"]);
  assert.equal(f.events[1].gpu.droppedPasses, 3);
  assert.equal(f.events[3].gpu.submitIds.length, 4);
  assert.equal(f.events[3].gpu.expectedPasses, null);
  f.monitor.dispose();
});

test("six consecutive 120 ms hitches cannot suppress a following 500 ms hitch; disabled recorder breaks the chain", () => {
  const f = fixture(false);
  f.run(0); f.run(100);
  for (let n = 1; n <= 6; n++) f.run(100 + n * 120);
  f.run(1320);
  assert.deepEqual(f.events.map(e => e.intervalMs), [120, 120, 120, 120, 120, 120, 500]);
  f.recording(false);
  f.run(2000);
  f.recording(true);
  f.run(2200);
  assert.equal(f.events.length, 7);
  f.run(2400);
  assert.equal(f.events.length, 8);
  f.monitor.dispose();
});

test("unhookable GPU telemetry and recorder failure preserve the original game and engine callbacks", () => {
  const timer = Object.freeze(timerFactory());
  let time = 0, renders = 0, reports = 0;
  const engine = { frameId: 0, _timestampQuery: timer,
    _renderLoop() { this.beginFrame(); monitor.gameStart(time, "running"); renders++; monitor.gameEnd(time); this.endFrame(); },
    beginFrame() {}, endFrame() { this.frameId++; } };
  const monitor = new GameplayHitchTiming(engine, 1, e => {
    reports++;
    assert.equal(e.gpu.reason, "unsupported");
    throw Error("Recorder offline");
  }, () => true, () => time);
  engine._renderLoop();
  time = 120;
  engine._renderLoop();
  assert.deepEqual([renders, reports, engine.frameId], [2, 1, 2]);
  monitor.dispose();
});

test("starved delivery is bounded while every severe interval keeps its source", () => {
  const f = fixture();
  for (let n = 0; n < 36; n++) f.run(n * 120, () => f.submit([0]));
  assert.equal(f.events.filter(e => e.stage === "detected").length, 35);
  assert.deepEqual(f.events.filter(e => e.stage === "gpu-update").map(e => [e.sourceEngineFrameId, e.gpu.reason]),
    [[8, "capacity"], [9, "capacity"], [10, "capacity"]]);
  f.monitor.dispose();
  assert.equal(f.events.filter(e => e.stage === "gpu-update").length, 35);
});

test("exact uint64 endpoints distinguish equal, zero, inverted and unsafe durations even after native history eviction", async () => {
  const f = fixture();
  const big = (1n << 64n) - 100000n;
  f.run(0, () => {
    const t = f.submit([0, 1, 2, 3, 4, 5, 6]);
    f.publish(t, 1, [[big, big], [big, big + 11n], [0n, big], [big, 0n], [0n, 0n], [big, big - 1n], [1n, big]]);
    f.timer.history.length = 0;
  });
  f.run(150);
  await pause(5);
  const { gpu } = f.events[1];
  assert.deepEqual([gpu.status, gpu.reason, gpu.validPairs, gpu.receivedPasses, gpu.coverageComplete, gpu.passSpanMs, gpu.passSumMs],
    ["partial", "invalid-pairs", 2, 1, true, null, 11e-6]);
  assert.deepEqual(gpu.pairs.map(p => p.status), ["equal", "positive", "zero-begin", "zero-end", "zero-both", "inverted", "unsafe-duration"]);
  assert.ok(gpu.pairs.every(p => p.mapDeliveryMs === 27));
  assert.equal(gpu.pairs[1].endNs, String(big + 11n));
  assert.equal(gpu.pairs[2].beginNs, "0");
  assert.equal(gpu.passes[0].durationMs, 11e-6);
  assert.doesNotThrow(() => JSON.stringify(gpu));
  f.monitor.dispose();
});

test("nonzero equal ticks are complete observations; legacy whole frame never doubles the span or known pass sum", async () => {
  const f = fixture();
  f.run(0, () => {
    const t = f.submit([0, 1, 2]);
    t.records[2].scope = "frame"; t.records[2].passIndex = null;
    f.publish(t, 1, [[80n, 80n], [90n, 103n], [72n, 110n]]);
  });
  f.run(150);
  await pause(5);
  const { gpu } = f.events[1];
  assert.deepEqual([gpu.status, gpu.expectedPasses, gpu.validPairs, gpu.receivedPasses, gpu.passSumMs, gpu.passSpanMs],
    ["ready", 3, 3, 2, 13e-6, 23e-6]);
  f.monitor.dispose();
});

test("truncated source keys, wrong raw receipt, duplicate keys and reversed inter-pass order never claim a complete span", async () => {
  const f = fixture();
  f.run(0, () => f.publish(f.submit(Array.from({ length: 19 }, (_, i) => i)), 1));
  f.run(120, () => { const t = f.submit([0]); f.publish(t, 2); t.hitchSubmitId = 999; });
  f.run(240, () => f.publish(f.submit([0, 0]), 3));
  f.run(360, () => f.publish(f.submit([0, 1]), 4, [[15n, 40n], [38n, 43n]]));
  f.run(480);
  await pause(5);
  const updates = f.events.filter(e => e.stage === "gpu-update").sort((a, b) => a.sourceEngineFrameId - b.sourceEngineFrameId);
  assert.deepEqual(updates.map(({ gpu }) => [gpu.status, gpu.reason, gpu.coverageComplete, gpu.passSpanMs]),
    [["partial", "capacity", false, null], ["partial", "missing-pairs", false, null],
      ["partial", "missing-pairs", false, null], ["partial", "pass-order", true, null]]);
  assert.equal(updates[0].gpu.pairs.length, 16);
  assert.equal(updates[0].gpu.expectedPasses, 19);
  assert.deepEqual(updates[1].gpu.pairs.map(p => p.status), ["unavailable"]);
  f.monitor.dispose();
});

test("installed Babylon reads the source range once; opt-in preserves all native pairs without changing legacy counters", async () => {
  const high = (1n << 60n) + 77n;
  const ticks = new BigUint64Array([high, high, high, high + 12n, 0n, high, high, high - 2n]);
  for (const observe of [false, true]) {
    let maps = 0, reads = 0, unmaps = 0, resolves = 0, copies = 0;
    const device = {
      createQuerySet: () => ({ destroy() {} }),
      createBuffer: () => ({ async mapAsync() { maps++; }, getMappedRange(offset: number, bytes: number) {
        reads++; assert.deepEqual([offset, bytes], [0, ticks.byteLength]); return ticks.buffer;
      }, unmap() { unmaps++; }, destroy() {} }),
    };
    const native = new WebGPUTimestampQuery({ _device: device, frameId: 29 } as never, device as never, {} as never);
    native.enable = true;
    const durations: [number, number][] = [];
    for (let i = 0; i < 4; i++) {
      native.startPass({} as never, i * 2);
      native.endPass(i * 2, { _addDuration: (frame: number, ns: number) => durations.push([frame, ns]) } as never, "rtt");
    }
    const ticket = native.encode({ resolveQuerySet() { resolves++; }, copyBufferToBuffer() { copies++; } } as never)!;
    const actual = ticket as unknown as Ticket;
    if (observe) actual.hitchFrameId = 29;
    native.submitted(ticket);
    await pause(1);
    const { samples, stats } = native.orderedSnapshot();
    assert.deepEqual([resolves, copies, maps, reads, unmaps, stats.submissions], [1, 1, 1, 1, 1, 1]);
    assert.deepEqual([stats.zeroDurationSamples, stats.unavailablePairs, stats.invalidPairs, durations, samples.map(s => s.durationNs)],
      [1, 1, 1, [[29, 12]], [12]]);
    assert.equal(actual.hitchSubmitId, observe ? 1 : undefined);
    assert.deepEqual(actual.records.flatMap(rec => [rec.hitchBeginNs, rec.hitchEndNs]),
      observe ? Array.from(ticks) : Array(8).fill(undefined));
    native.dispose();
  }
});

test("a fifth submit after four empty submissions has an explicitly unknown expected count", () => {
  const f = fixture();
  f.run(0, () => {
    for (let i = 0; i < 4; i++) f.timer.submitted(null);
    const fifth = f.submit([0]);
    assert.equal(fifth.hitchFrameId, undefined);
  });
  f.run(120);
  const { gpu } = f.events[0];
  assert.deepEqual([gpu.status, gpu.reason, gpu.expectedPasses, gpu.coverageComplete, gpu.passSpanMs],
    ["unavailable", "capacity", null, false, null]);
  f.monitor.dispose();
});

test("two quantized passes retain their own readback host latency without producing positive-duration rows", async () => {
  const f = fixture();
  f.run(0, () => {
    const first = f.submit([0]), second = f.submit([1]);
    f.publish(second, 2, [[91n, 91n]]); second.hitchMapDeliveryMs = 180.5;
    f.publish(first, 1, [[91n, 91n]]); first.hitchMapDeliveryMs = 0;
  });
  f.run(140);
  await pause(5);
  const { gpu } = f.events[1];
  assert.deepEqual([gpu.status, gpu.passSpanMs, gpu.passSumMs, gpu.passes.length], ["ready", 0, 0, 0]);
  assert.deepEqual(gpu.pairs.map(p => [p.submitId, p.status, p.mapDeliveryMs]), [[1, "equal", 0], [2, "equal", 180.5]]);
  f.monitor.dispose();
});
