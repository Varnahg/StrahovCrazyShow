import assert from "node:assert/strict";
import test from "node:test";
import { selectTriangleUpgrades } from "../client/scene-triangle-budget";
import { MAIN_SCENE_TRIANGLE_LIMIT } from "../shared/render-quality";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Scene } from "@babylonjs/core/scene";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial";
import { SceneObjectBudget } from "../client/scene-object-budget";
import { SceneFrameMetrics } from "../client/scene-frame-metrics";
import { EnabledMeshCandidates } from "../client/active-mesh-candidates";

test("the scene budget accepts exactly 500,000 and keeps the larger variant out", () => {
  const upgrades = [
    { id: "too large", distance: 0, additionalTriangles: 2 },
    { id: "within budget", distance: 1, additionalTriangles: 1 },
  ];
  assert.deepEqual(selectTriangleUpgrades(MAIN_SCENE_TRIANGLE_LIMIT - 1, upgrades), {
    selected: new Set(["within budget"]), triangles: MAIN_SCENE_TRIANGLE_LIMIT,
  });
  assert.throws(() => selectTriangleUpgrades(MAIN_SCENE_TRIANGLE_LIMIT + 1, []), RangeError);
});

test("mandatory geometry fits first and tied detail selection has a stable order", () => {
  const props = [
    { id: "B", distance: 2, additionalTriangles: 36 },
    { id: "A", distance: 2, additionalTriangles: 36 },
    { id: "C", distance: 6, additionalTriangles: 24 },
  ];
  const expected = { selected: new Set(["A", "C"]), triangles: 100 };
  assert.deepEqual(selectTriangleUpgrades(40, props, 100), expected);
  assert.deepEqual(selectTriangleUpgrades(40, [...props].reverse(), 100), expected);
  assert.throws(() => selectTriangleUpgrades(101, [], 100), RangeError);
});

test("unknown distances cannot influence the order of valid models", () => {
  const props = [
    { id: "C", distance: 1, additionalTriangles: 60 },
    { id: "B", distance: NaN, additionalTriangles: 60 },
    { id: "A", distance: 100, additionalTriangles: 60 },
  ];
  const expected = { selected: new Set(["C"]), triangles: 80 };
  assert.deepEqual(selectTriangleUpgrades(20, props, 100), expected);
  assert.deepEqual(selectTriangleUpgrades(20, [...props].reverse(), 100), expected);
});

function fixture(t: import("node:test").TestContext, filterDisabled = true) {
  const engine = new NullEngine(), scene = new Scene(engine);
  const camera = new FreeCamera("main", Vector3.Zero(), scene);
  scene.activeCamera = camera;
  const enabled = filterDisabled ? new EnabledMeshCandidates(scene, scene.getActiveMeshCandidates) : null;
  const metrics = new SceneFrameMetrics(scene, camera, { current: 0 }, true);
  const material = new StandardMaterial("single opaque pass", scene);
  const make = (name: string, triangles: number, z: number) => {
    const mesh = new Mesh(name, scene);
    mesh.setVerticesData("position", [-1,0,0, 0,1,0, 1,0,0]);
    const indices = new Uint16Array(triangles * 3);
    for (let i = 0; i < indices.length; i++) indices[i] = i % 3;
    mesh.setIndices(indices);
    mesh.material = material;
    mesh.position.z = z;
    return mesh;
  };
  const draw = () => {
    metrics.startColorFrame();
    scene.render();
    metrics.finishColorFrame(true);
    const result = metrics.snapshot(0,0).geometry.colorSubmission!;
    assert.ok(result.valid);
    return result;
  };
  t.after(() => { metrics.dispose(); enabled?.dispose(); scene.dispose(); engine.dispose(); });
  return { scene, camera, make, draw };
}

test("the camera charges all visible instances and exchanges tree detail before the first over-limit draw", async t => {
  const { scene, camera, make, draw } = fixture(t);
  const source = make("shared", 240_000, 10);
  const second = source.createInstance("second");
  second.position.z = 12;
  const full = make("full tree", 20_001, 15), low = make("reduced tree", 20_000, 15);
  full.metadata = low.metadata = { treeBudgetVariant: true, sourceTreeModel: "fixture-tree" };
  low.setEnabled(false);
  const previous = scene.getActiveMeshCandidates;
  const selection = new SceneObjectBudget(scene, camera, () => ({
    minimumTreeTriangles: 20_000,
    setTreeTriangleLimit(limit) {
      full.setEnabled(limit > 20_000);
      low.setEnabled(limit === 20_000);
    },
  }));
  await scene.whenReadyAsync();
  assert.equal(draw().triangles, 500_000);
  assert.equal(selection.stats.estimatedTriangles, 500_000);
  assert.equal(selection.stats.distanceLimitedObjects, 0);
  second.position.z = -5;
  assert.equal(draw().triangles, 260_001);
  second.position.z = 12;
  assert.equal(draw().triangles, 500_000);
  selection.dispose();
  assert.equal(scene.getActiveMeshCandidates, previous);
  selection.dispose();
});

test("the unfiltered provider activates only the replacement tree when the budget shrinks", async t=>{
  const {scene,camera,make,draw}=fixture(t,false);
  make("base",480_000,8);
  const full=make("full",20_001,12), low=make("low",20_000,12);
  full.metadata=low.metadata={treeBudgetVariant:true};
  low.setEnabled(false);
  const selection=new SceneObjectBudget(scene,camera,()=>({
    minimumTreeTriangles:20_000,
    setTreeTriangleLimit(limit) {
      full.setEnabled(limit>20_000);
      low.setEnabled(limit===20_000);
    }
  }));
  await scene.whenReadyAsync();
  assert.equal(draw().triangles,500_000);
  assert.deepEqual(scene.getActiveMeshes().data.slice(0,scene.getActiveMeshes().length).map(m=>m.name),["base","low"]);
  selection.dispose();
});

test("when every LOD is exhausted distant parts stay together and become visible again after camera motion", async t => {
  const { scene, camera, make, draw } = fixture(t);
  const near = make("near", 480_000, 6);
  const distant = new TransformNode("mapped object", scene);
  distant.position.z = 130;
  make("base", 10_000, 0).parent = distant;
  make("roof", 10_001, 0).parent = distant;
  const selection = new SceneObjectBudget(scene, camera, () => undefined);
  await scene.whenReadyAsync();
  assert.equal(draw().triangles, 480_000);
  assert.equal(selection.stats.distanceLimitedObjects, 1);
  assert.ok(selection.stats.nearestLimitedMetres > 120);
  assert.ok(near.isEnabled() && distant.isEnabled());
  camera.position.z = 110;
  assert.equal(draw().triangles, 20_001);
  assert.equal(selection.stats.distanceLimitedObjects, 0);
  camera.position.z = 0;
  assert.equal(draw().triangles, 480_000);
  const other = new FreeCamera("auxiliary", Vector3.Zero(), scene);
  scene.activeCamera = other;
  scene.render();
  assert.equal(scene.getActiveMeshes().length, 3);
  selection.dispose();
});

test("the cost includes a forced instance count and the active submaterial's second color pass", async t => {
  const { scene, camera, make, draw } = fixture(t);
  const source = make("instances", 12, 8);
  source.forcedInstanceCount = 20_000;
  const material = source.material!;
  material.backFaceCulling = false;
  material.separateCullingPass = true;
  source.material = new MultiMaterial("two-sided", scene);
  (source.material as MultiMaterial).subMaterials.push(material);
  const selection = new SceneObjectBudget(scene, camera, () => undefined);
  await scene.whenReadyAsync();
  assert.equal(draw().triangles, 480_000);
  assert.equal(selection.stats.estimatedTriangles, 480_000);
  source.forcedInstanceCount = 21_000;
  assert.equal(draw().triangles, 0);
  assert.equal(selection.stats.distanceLimitedObjects, 1);
  source.forcedInstanceCount = 1;
  assert.equal(draw().triangles, 24);
  source.forcedInstanceCount = 0;
  source.overridenInstanceCount = 20_000;
  source.material = new StandardMaterial("single pass", scene);
  source.setMaterialForRenderPass(camera.renderPassId, material);
  assert.equal(draw().triangles, 480_000);
  assert.equal(selection.stats.estimatedTriangles, 480_000);
  source.overridenInstanceCount = 21_000;
  assert.equal(draw().triangles, 0);
  selection.dispose();
});

test("the base of an outdoor object survives when only its ornament is over budget", async t => {
  const { scene, camera, make, draw } = fixture(t);
  make("near", 499_980, 6);
  const item = new TransformNode("bench", scene);
  item.position.z = 49;
  for (const lod of ["near", "both"]) {
    const part = make("bench-" + lod, 12, 0);
    part.metadata = { sourcePack: "outdoor-artifacts", lod };
    part.parent = item;
  }
  const selection = new SceneObjectBudget(scene, camera, () => undefined);
  await scene.whenReadyAsync();
  const result = draw();
  assert.equal(result.triangles, 499_992);
  assert.ok(result.models.some(row => row.model === "bench-both"));
  assert.equal(selection.stats.reducedDetails, 1);
  assert.equal(selection.stats.distanceLimitedObjects, 0);
  selection.dispose();
});

test("mirrored instances can draw the original mesh even when its native LOD is cheaper", async t => {
  const { scene, camera, make, draw } = fixture(t);
  const source = make("original", 12, 10), low = make("low", 2, 10);
  source.addLODLevel(3, low);
  let nativeDecisions = 0;
  source.onLODLevelSelection = () => { nativeDecisions++; };
  source.isVisible = low.isVisible = false;
  const instance = source.createInstance("instance");
  instance.isVisible = true;
  const selection = new SceneObjectBudget(scene, camera, () => undefined);
  await scene.whenReadyAsync();
  nativeDecisions = 0;
  assert.equal(draw().triangles, 2);
  assert.equal(nativeDecisions, 2, "one native decision per source and per instance");
  assert.equal(selection.stats.estimatedTriangles, 2);
  instance.scaling.x = -1;
  assert.equal(draw().triangles, 12);
  assert.equal(selection.stats.estimatedTriangles, 12);
  selection.dispose();
});

// Babylon 9.30 declares the callback unconditionally, but only calls it
// when the application has installed one (Scene._evaluateActiveMeshes).
test("a custom LOD selector always stays in charge of the native selection",async t=>{
  const {scene,camera,make,draw}=fixture(t);
  const mesh=make("custom",12,10);
  const budget=new SceneObjectBudget(scene,camera,()=>undefined);
  await scene.whenReadyAsync();
  let calls=0;
  scene.customLODSelector=m=>{ if(m===mesh) calls++; return m; };
  const state=globalThis as typeof globalThis & {selectionHit?:number};
  state.selectionHit=0;
  assert.equal(draw().triangles,12);
  assert.equal(calls,1);
  assert.equal(state.selectionHit,0);
  budget.dispose();
});

test("deferred selection keeps a single native LOD decision under pressure and clears on failure", async t => {
  const {scene,camera,make,draw}=fixture(t);
  const root=make("expensive",470_000,6);
  const distant=make("lod source",3,100),far=make("lod target",40_000,100);
  distant.addLODLevel(10,far);
  const budget=new SceneObjectBudget(scene,camera,()=>undefined);
  await scene.whenReadyAsync();
  let decisions=0;
  distant.onLODLevelSelection=()=>decisions++;
  const state=globalThis as typeof globalThis & {selectionHit?:number;selectionTrial?:boolean};
  if (!state.selectionTrial) {
    assert.equal(draw().triangles,470_000);
    assert.equal(budget.stats.distanceLimitedObjects,1);
    budget.dispose();
    return;
  }
  state.selectionHit=0;
  assert.equal(draw().triangles,470_000);
  assert.equal(state.selectionHit,-1);
  assert.equal(decisions,1);
  assert.equal(budget.pendingMeshes.length,0);
  assert.equal(budget.pendingLods.length,0);
  root.setEnabled(false);
  assert.equal(draw().triangles,40_000);
  assert.equal(decisions,2);
  assert.equal(state.selectionHit,1);
  assert.equal(budget.stats.estimatedTriangles,40_000);
  const original=distant._activate;
  distant._activate=()=>{throw Error("selection interruption");};
  assert.throws(()=>scene.render(),/interruption/);
  assert.equal(budget.pendingMeshes.length,0);
  assert.equal(budget.pendingLods.length,0);
  distant._activate=original;
  budget.dispose();
});
