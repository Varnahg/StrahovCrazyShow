import assert from "node:assert/strict";
import test from "node:test";
import { fakeGpu } from "./fake-gpu.mjs";

const { WebGPUTimestampQuery } = await import("@babylonjs/core/Engines/WebGPU/webgpuTimestampQuery.js");
const { WebGPUEngine } = await import("@babylonjs/core/Engines/webgpuEngine.pure.js");
const { ThinWebGPUEngine } = await import("@babylonjs/core/Engines/thinWebGPUEngine.js");
const { WebGPUPerfCounter } = await import("@babylonjs/core/Engines/WebGPU/webgpuPerfCounter.js");
const { RegisterEnginesWebGPUExtensionsEngineComputeShader } = await import("@babylonjs/core/Engines/WebGPU/Extensions/engine.computeShader.pure.js");
RegisterEnginesWebGPUExtensionsEngineComputeShader();

function fixture(whole = false) {
  const gpu = fakeGpu({ whole });
  const noop = () => {}, engine = {
    _frameId: 71, get frameId() { return this._frameId; }, uniqueId: 1, isDisposed: false, compatibilityMode: true,
    _device: gpu.device, _timestampIndex: 0, _internalFrameCounter: 0, _commandBuffers: [],
    _uploadEncoderDescriptor: { label: "upload" }, _renderEncoderDescriptor: { label: "render" },
    _debugMarkersEncoderGroups: [], _debugMarkersPassGroups: [], _currentRenderPass: null, _currentRenderTarget: null,
    _bundleList: { reset: noop }, _snapshotRendering: { endRenderPass: noop, endFrame: noop },
    _textureHelper: { setCommandEncoder: noop, destroyDeferredTextures: noop }, _bufferManager: { destroyDeferredBuffers: noop },
    _debugPushAfterStartOfEncoder: noop, _debugPopBeforeEndOfEncoder: noop, _debugPendingPop: noop,
    _cacheRenderPipeline: { endFrame: noop }, _cacheBindGroups: { endFrame: noop }, countersLastFrame: {}, _counters: {},
    onEndFrameObservable: { notifyObservers: noop }, onBeginFrameObservable: { notifyObservers: noop },
    beginFrame: WebGPUEngine.prototype.beginFrame, _measureFps: noop,
    _submissionCount: 0, _notifySubmitted: noop,
    _flushRenderPassCommands: ThinWebGPUEngine.prototype._flushRenderPassCommands,
    _endCurrentRenderPass: ThinWebGPUEngine.prototype._endCurrentRenderPass,
    _currentPassIsMainPass: ThinWebGPUEngine.prototype._currentPassIsMainPass,
    flushFramebuffer: WebGPUEngine.prototype.flushFramebuffer, endFrame: WebGPUEngine.prototype.endFrame,
  };
  engine._renderEncoder = gpu.device.createCommandEncoder(engine._renderEncoderDescriptor);
  engine._uploadEncoder = gpu.device.createCommandEncoder(engine._uploadEncoderDescriptor);
  const query = engine._timestampQuery = new WebGPUTimestampQuery(engine, gpu.device, gpu.manager);
  const enable = Object.getOwnPropertyDescriptor(ThinWebGPUEngine.prototype, "enableGPUTimingMeasurements").set.bind(engine);
  enable(true);
  engine.beginFrame();
  function draw(ns, target = null) {
    const descriptor = {};
    query.startPass(descriptor, engine._timestampIndex);
    engine._currentRenderTarget = target;
    engine._renderEncoder.pass(descriptor.timestampWrites, ns);
    engine._currentRenderPass = { end: noop };
    engine._endCurrentRenderPass();
  }
  function compute(counter) {
    WebGPUEngine.prototype._computeDispatch.call(engine, { _pipelineContext: { computePipeline: {} } },
      { bindGroupsToPass: noop }, {}, 1, 1, 1, undefined, undefined, undefined, counter);
  }
  return { gpu, query, engine, draw, compute, enable, snapshot: () => query.orderedSnapshot() };
}
const project = snapshot => snapshot.samples.map(s => [s.scope, s.frameId, s.passIndex, s.submitId, s.durationNs]);

test("native endFrame writes → resolves → submits once → maps, with source frame even for reversed asynchronous completion", async () => {
  const { gpu, engine, draw, snapshot } = fixture();
  draw(11_000_000); engine.endFrame();
  draw(53_000_000); engine.endFrame();
  assert.equal(gpu.waiting.length, 2);
  assert.deepEqual(gpu.order.map(s => s.startsWith("submit") ? "submit" : s), ["submit", "resolve", "map", "submit", "resolve", "map"]);
  assert(gpu.order.filter(s => s.startsWith("submit")).every(s => s.includes("+")));
  await gpu.settle(1); await gpu.settle();
  assert.deepEqual(project(snapshot()), [["main",72,0,2,53_000_000], ["main",71,0,1,11_000_000]]);
  assert.equal(engine.gpuTimeInFrameForMainPass.counter.current, 53_000_000);
});

test("a native mid-frame flush and multiple render/compute passes preserve owners, whole-frame index zero and original submission", async () => {
  const { gpu, engine, draw, compute, snapshot } = fixture(true);
  const rtt = new WebGPUPerfCounter(), kernel = new WebGPUPerfCounter();
  draw(30); draw(50, { gpuTimeInFrame: rtt }); engine.flushFramebuffer(false);
  draw(70, {}); compute(kernel); compute(undefined); draw(90);
  engine.endFrame();
  await gpu.settle(); await gpu.settle();
  assert.deepEqual(project(snapshot()), [
    ["main",71,0,1,30], ["rtt",71,1,1,50],
    ["compute",71,3,2,7000], ["main",71,4,2,90], ["frame",71,null,2,14240],
  ]);
  assert.deepEqual(gpu.computeTimed, [true, false], "untimed dispatch cannot inherit the shared compute descriptor");
  assert.equal(rtt.counter.current, 50); assert.equal(kernel.counter.current, 7000);
  assert.equal(engine.gpuTimeInFrameForMainPass.counter.current, 120);
  engine.beginFrame(); draw(110); engine.endFrame(); await gpu.settle();
  assert.deepEqual(project(snapshot()).slice(-2), [["main",72,0,3,110],["frame",72,null,3,110]]);
});

test("sixteen lazy slots cover outstanding timestamps, signal capacity loss and resume without an extra submit", async () => {
  const { gpu, engine, draw, snapshot } = fixture();
  for (let i = 0; i < 17; i++) { draw(10+i); draw(20+i); engine.endFrame(); }
  const first = snapshot().stats;
  assert.equal(first.readbackPoolLimit, 16);
  assert.equal(first.maxBusySlots, 16); assert.equal(first.busySlots, 16);
  assert.equal(first.droppedFlushes, 1); assert.equal(first.capacityDroppedSamples, 2);
  assert.equal(first.invalid, 0); assert.equal(first.submissions, 17);
  assert.deepEqual(first.occupancyAtAcquire, [0, ...new Array(16).fill(1)]);
  assert.equal(gpu.waiting.length, 16); assert.equal(gpu.buffers.length, 17);
  assert.equal(gpu.buffers.filter(b=>b.label==="Ordered timestamp staging").reduce((n,b)=>n+b.size,0),256000);
  await gpu.settle(15); draw(91); draw(92); engine.endFrame();
  while (gpu.waiting.length) await gpu.settle();
  const result = snapshot();
  assert.equal(result.stats.busySlots, 0); assert.equal(result.stats.mapLatency.completed, 17);
  assert.equal(result.stats.mapLatency.counts.reduce((a,b)=>a+b),17);
  for (let i = 0; i < 18; i++) {
    const rows = result.samples.filter(row => row.submitId === i + 1);
    if (i === 16) { assert.equal(rows.length, 0); continue; }
    assert.deepEqual(rows.map(row=>row.frameId), [71+i,71+i]);
    assert.deepEqual(rows.map(row=>row.durationNs), i===17?[91,92]:[10+i,20+i]);
    assert.deepEqual(rows.map(row=>row.passIndex), [0,1]);
    assert(rows.every(row=>Number.isFinite(row.mapDeliveryMs) && row.mapDeliveryMs>=0));
    assert.equal(rows[0].mapDeliveryMs,rows[1].mapDeliveryMs);
  }
  assert.equal(gpu.order.filter(s=>s.startsWith("submit")).length,18);
});

test("mapped equal, unavailable and reversed tick pairs remain distinct from true coverage loss", async () => {
  const {gpu,engine,draw,snapshot} = fixture();
  for (const ns of [5,0,3,7]) draw(ns);
  engine.endFrame();
  const ticks = gpu.waiting[0].buf.data;
  ticks[4] = 0n; ticks[5] = 0n; ticks[6] = 501n; ticks[7] = 497n;
  await gpu.settle();
  const {samples,stats} = snapshot();
  assert.deepEqual(samples.map(row=>row.durationNs),[5]);
  assert.equal(stats.invalid,3); assert.equal(stats.zeroDurationSamples,1);
  assert.equal(stats.unavailablePairs,1); assert.equal(stats.invalidPairs,1);
  assert.equal(stats.capacityDroppedSamples,0); assert.equal(stats.dropped,0);
});

test("toggling between writes and submission preserves GPU resources and invalidates outstanding epochs", async () => {
  const { gpu, engine, query, draw, enable, snapshot } = fixture();
  draw(10); engine.endFrame(); draw(100);
  enable(false); enable(true); draw(300); engine.endFrame();
  await gpu.settle(); await gpu.settle();
  assert.deepEqual(project(snapshot()), [["main",72,1,2,300]]);
  const allocated = gpu.queries.length;
  enable(false); enable(true); assert.equal(gpu.queries.length, allocated);
  draw(9); query.dispose();
  assert(!gpu.queries[0].destroyed, "a live unsubmitted timestamp write still owns its query set");
  engine.endFrame();
  assert(gpu.queries[0].destroyed && gpu.buffers.every(b=>b.destroyed));
});

test("a failed native submit keeps its exception; live map failures are visible and slot reuse stays bounded", async () => {
  const { gpu, engine, draw, snapshot } = fixture();
  draw(10); gpu.failNextSubmit();
  assert.throws(() => engine.endFrame(), /native submit failed/);
  assert.equal(gpu.waiting.length, 0); assert.equal(snapshot().stats.busySlots, 0);
  // The concrete native encoder finishes before submit and cannot be reused.
  // A fresh usable encoder is required for subsequent work, as on replacement.
  engine._uploadEncoder = gpu.device.createCommandEncoder({ label: "upload" });
  engine._renderEncoder = gpu.device.createCommandEncoder({ label: "render" });
  draw(12); engine.endFrame(); await gpu.settle(0, true);
  assert.equal(snapshot().stats.errors, 1); assert.equal(snapshot().stats.busySlots, 0);
  draw(15); engine.endFrame(); await gpu.settle();
  assert.equal(snapshot().samples[0].durationNs, 15);
});

test("device loss and engine disposal reclaim borrowed buffers and ignore late completions", async () => {
  for (const reason of ["device", "engine"]) {
    const { gpu, engine, query, draw, snapshot } = fixture();
    draw(80); engine.endFrame(); draw(90);
    if (reason === "device") { gpu.lose({ reason: "destroyed" }); await new Promise(done=>setImmediate(done)); }
    else { engine.isDisposed = true; query.dispose(); }
    await gpu.settle();
    assert.equal(snapshot().samples.length, 0); assert.equal(snapshot().stats.errors, 0);
    assert(gpu.buffers.every(b=>b.destroyed) && gpu.queries.every(q=>q.destroyed));
  }
});

test("incomplete allocation and a map from a replaced device cannot fabricate a sample or strand a slot", async () => {
  const { gpu, engine, draw, snapshot, query } = fixture();
  const original = gpu.device.createBuffer.bind(gpu.device);
  let first = true;
  gpu.device.createBuffer = descriptor => {
    if (first && descriptor.label === "Ordered timestamp resolve") { first = false; throw Error("allocation failed"); }
    return original(descriptor);
  };
  draw(400); engine.endFrame();
  assert.equal(snapshot().stats.errors, 1); assert.equal(snapshot().stats.busySlots, 0);
  assert.equal(snapshot().stats.maps, 0); assert.equal(gpu.waiting.length, 0);
  draw(350); engine.endFrame();
  engine._device = {}; // Replacement can precede this object's loss reaction.
  await gpu.settle();
  assert.equal(snapshot().stats.samples, 0); assert.equal(snapshot().stats.busySlots, 0);
  query.retireDevice();
  assert(gpu.buffers.every(b=>b.destroyed));
});

test("an RTT without a time owner does not create an auxiliary submission or a main-pass reading", async () => {
  const { gpu, engine, draw, snapshot } = fixture();
  draw(9999, {}); engine.endFrame();
  assert.equal(gpu.waiting.length, 0); assert.equal(snapshot().stats.samples, 0);
  assert.equal(snapshot().stats.submissions, 1); assert.equal(snapshot().stats.submittedReadbacks, 0);
  assert.equal(snapshot().stats.slots, 0); assert.equal(engine.gpuTimeInFrameForMainPass.counter.count, 0);
});

test("the generic Babylon occlusion QuerySet keeps its existing ordered-after-write caller contract", async () => {
  const { WebGPUQuerySet } = await import("@babylonjs/core/Engines/WebGPU/webgpuQuerySet.js");
  const { gpu, engine } = fixture();
  const q = new WebGPUQuerySet(engine, 2, "occlusion", gpu.device, gpu.manager);
  q.querySet.data[1] = 9n; // Equivalent to previously submitted occlusion work.
  const pending = q.readValue(1);
  await gpu.settle(); assert.equal(await pending, 9);
  q.dispose();
});
