import assert from "node:assert/strict";
import test from "node:test";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Constants } from "@babylonjs/core/Engines/constants";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { SceneFrameMetrics } from "../client/scene-frame-metrics";
import { sanitizeDiagnosticsData } from "../shared/session-diagnostics";

test("camera and all-pass counters stay separate and reset with the scene frame", () => {
  const engine = new NullEngine(), scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const camera = new FreeCamera("main", new Vector3(3, 4, 5), scene);
  camera.setTarget(new Vector3(3, 4, 4));
  scene.activeCamera = camera;
  const calls = { current: 0 }, counter = scene.totalActiveIndicesPerfCounter;
  const beforeObservers = scene.onBeforeDrawPhaseObservable.hasObservers();
  const metrics = new SceneFrameMetrics(scene, camera, calls);
  assert.equal(metrics.mainTriangleReadout(), undefined);
  try {
    counter.fetchNewFrame();
    scene.onBeforeRenderObservable.notifyObservers(scene);
    counter.addCount(30, false); calls.current += 2;
    scene.onBeforeDrawPhaseObservable.notifyObservers(scene);
    counter.addCount(60, false); calls.current += 3;
    scene.onAfterDrawPhaseObservable.notifyObservers(scene);
    counter.addCount(15, false); calls.current += 1;
    const result = metrics.snapshot(42, 125);
    assert.equal(result.frameId, 42);
    assert.equal(result.renderCompletedAtMs, 125);
    assert.equal(result.geometry.indicesMainCamera, 60);
    assert.equal(result.geometry.indicesAllPasses, 105);
    assert.equal(result.geometry.triangleEquivalentMainCamera, 20);
    assert.equal(result.geometry.triangleEquivalentAllPasses, 35);
    assert.equal(result.geometry.drawCallsMainCamera, 3);
    assert.equal(result.geometry.drawCallsAllPasses, 6);
    assert.equal(result.geometry.valid, true);
    assert.deepEqual(result.camera.position, { x: 3, y: 4, z: 5 });
    assert.ok(Math.abs(result.camera.forward.x) < 1e-6 && Math.abs(result.camera.forward.y) < 1e-6);
    assert.equal(result.camera.forward.z, -1);
    assert.equal(result.camera.viewMatrix.length, 16);
    assert.equal(result.camera.projectionMatrix.length, 16);
    scene.fogStart=64;
    scene.fogEnd=88;
    const adjusted=metrics.snapshot(42,125);
    assert.deepEqual([adjusted.camera.fogStart,adjusted.camera.fogEnd],[64,88]);
    assert.deepEqual(sanitizeDiagnosticsData(adjusted), adjusted);
    assert.deepEqual(sanitizeDiagnosticsData(result), result);
    counter.fetchNewFrame(); calls.current = 0;
    scene.onBeforeRenderObservable.notifyObservers(scene);
    assert.equal(metrics.snapshot(43, 140).geometry.valid, false);
    assert.equal(metrics.snapshot(43, 140).geometry.triangleEquivalentMainCamera, 0);
    metrics.dispose(); metrics.dispose();
    assert.equal(scene.onBeforeDrawPhaseObservable.hasObservers(), beforeObservers);
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test("the opt-in counter counts color submissions, instances and the exact boundary", () => {
  const engine = new NullEngine(), scene = new Scene(engine);
  const camera = new FreeCamera("main", Vector3.Zero(), scene);
  scene.activeCamera = camera;
  const metrics = new SceneFrameMetrics(scene, camera, { current: 0 }, true);
  const original = engine.drawElementsType, originalRender = Mesh.prototype.render;
  const mode = Constants.MATERIAL_TriangleFillMode;
  function drawFrame(indices: number, arrays: number) {
    metrics.startColorFrame();
    scene.onBeforeRenderObservable.notifyObservers(scene);
    engine.currentRenderPassId = camera.renderPassId;
    scene.onBeforeDrawPhaseObservable.notifyObservers(scene);
    engine.setColorWrite(false);
    engine.drawElementsType(mode, 0, 3_000_000);
    engine.setColorWrite(true);
    engine.currentRenderPassId = camera.renderPassId + 1;
    engine.drawArraysType(mode, 0, 3_000_000);
    engine.currentRenderPassId = camera.renderPassId;
    engine.drawElementsType(mode, 40, indices, 2);
    engine.drawArraysType(mode, 0, arrays);
    engine.drawArraysType(Constants.MATERIAL_LineListDrawMode, 0, 32);
    scene.onAfterDrawPhaseObservable.notifyObservers(scene);
    scene.onAfterRenderObservable.notifyObservers(scene);
    metrics.finishColorFrame(true);
    return metrics.snapshot(1, 200).geometry.colorSubmission!;
  }
  try {
    const exact = drawFrame(749_997, 6);
    assert.deepEqual(metrics.mainTriangleReadout(), { current: 500_000, maximum: 500_000 });
    assert.equal(exact.triangles, 500_000);
    assert.equal(exact.exceedsLimit, false);
    assert.equal(exact.draws, 3);
    assert.deepEqual(exact.models.map(row => [row.triangles, row.instancesAcrossDraws]), [[500_000, 4]]);
    const over = drawFrame(749_997, 9);
    assert.deepEqual(metrics.mainTriangleReadout(), { current: 500_001, maximum: 500_001 });
    assert.equal(over.triangles, 500_001);
    assert.equal(over.exceedsLimit, true);
    assert.deepEqual(over.coverage, {
      attemptedFrames: 2, invalidFrames: 0, framesOverLimit: 1, maxTriangles: 500_001,
      triangleSum: 1_000_001, meanTriangles: 500_000.5,
    });

    metrics.startColorFrame();
    scene.onBeforeRenderObservable.notifyObservers(scene);
    scene.onBeforeDrawPhaseObservable.notifyObservers(scene);
    engine.drawElementsType(Constants.MATERIAL_TriangleStripDrawMode, 0, 10);
    scene.onAfterDrawPhaseObservable.notifyObservers(scene);
    scene.onAfterRenderObservable.notifyObservers(scene);
    metrics.finishColorFrame(true);
    const invalid = metrics.snapshot(3, 250).geometry.colorSubmission!;
    assert.equal(invalid.valid, false);
    assert.equal(invalid.triangles, null);
    assert.equal(invalid.unresolvedDraws, 1);
    assert.equal(invalid.coverage.invalidFrames, 1);
    assert.equal(invalid.coverage.meanTriangles, 500_000.5);
    assert.equal(invalid.trianglesByGroup, null);
    assert.equal(invalid.peakTrianglesByGroup?.other, 500_001);
    assert.deepEqual(metrics.mainTriangleReadout(), { current: null, maximum: null });

    scene.render();
    assert.equal(metrics.snapshot(3, 250).geometry.colorSubmission!.coverage.attemptedFrames, 3,
      "startup and quality preparation renders do not enter gameplay coverage");

    const failing = scene.onBeforeDrawPhaseObservable.add(() => { throw new Error("failed draw"); });
    metrics.startColorFrame();
    try { assert.throws(() => scene.render(), /failed draw/); }
    finally { metrics.finishColorFrame(); scene.onBeforeDrawPhaseObservable.remove(failing); }
    const aborted = metrics.snapshot(4, 300).geometry.colorSubmission!;
    assert.equal(aborted.valid, false);
    assert.equal(aborted.coverage.attemptedFrames, 4);
    assert.equal(aborted.coverage.invalidFrames, 2);

    scene.onAfterRenderObservable.addOnce(() => { throw new Error("failed after draw"); });
    metrics.startColorFrame();
    try { assert.throws(() => scene.render(), /failed after draw/); }
    finally { metrics.finishColorFrame(); }
    assert.equal(metrics.snapshot(4, 310).geometry.colorSubmission!.coverage.invalidFrames, 3,
      "a late failed scene render does not count as a valid gameplay frame");
    assert.equal(engine.drawElementsType, original);
    assert.equal(Mesh.prototype.render, originalRender);
  } finally {
    scene.dispose();
    engine.dispose();
  }
});

test("the largest complete image includes every model below the per-frame list cutoff", async t => {
  const engine = new NullEngine(), scene = new Scene(engine);
  const camera = new FreeCamera("main", Vector3.Zero(), scene);
  scene.activeCamera = camera;
  const metrics = new SceneFrameMetrics(scene, camera, { current: 0 }, true);
  t.after(() => { metrics.dispose(); scene.dispose(); engine.dispose(); });
  const material = new StandardMaterial("single opaque pass", scene);
  const boxes = Array.from({ length: 28 }, (_, i) => {
    const box = MeshBuilder.CreateBox("tree" + i, {}, scene);
    box.position.z = 5;
    box.material = material;
    box.metadata = { sourceTreeModel: "tree-" + i, detailLevel: 2, treeBudgetVariant: i > 0 };
    return box;
  });
  for (const name of ["source-dmr5g-terrain", "central-asphalt-court:0", "central-silicon-hill-ground-paint", "Body:89"]) {
    const mesh = MeshBuilder.CreateBox(name, {}, scene);
    mesh.position.z = 7;
    mesh.material = material;
    if (name.startsWith("Body:")) mesh.metadata = { assetId: "strahov-city-bus", lod: "low" };
  }
  const render = (frameId: number) => {
    metrics.startColorFrame();
    scene.render();
    metrics.finishColorFrame(true);
    return metrics.snapshot(frameId, frameId * 10).geometry.colorSubmission!;
  };
  await scene.whenReadyAsync();
  const large = render(1);
  assert.equal(large.models.length, 24);
  assert.equal(large.omittedModels, 8);
  assert.equal(large.trianglesByGroup?.trees, 28 * 12);
  assert.equal(large.budgetTreeTriangles, 27 * 12);
  assert.equal(large.trianglesByGroup?.ground, 36);
  assert.equal(large.trianglesByGroup?.vehicles, 12);
  assert.equal(Object.values(large.trianglesByGroup!).reduce((a,b) => a + b, 0), large.triangles);
  for (const box of boxes) box.setEnabled(false);
  const small = render(2);
  assert.equal(small.trianglesByGroup?.trees, 0);
  assert.deepEqual(small.peakTrianglesByGroup, large.trianglesByGroup);
  assert.deepEqual(sanitizeDiagnosticsData(small), small);
});
