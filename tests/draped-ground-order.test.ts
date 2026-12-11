import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Material } from "@babylonjs/core/Materials/material";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import { Scene } from "@babylonjs/core/scene";
import { registerDrapedGround, type createDrapedGroundOrder } from "../client/draped-ground-order";
import { createSkyFirstMaterialComparator } from "../client/opaque-sort";
import { initializeSelectedRenderEngine } from "../client/render-engine";
import { RenderFallbackSession } from "../client/render-fallback";
import { chunkStaticMesh } from "../client/static-submesh-chunks";
import { SurfacePack } from "../client/surface-pack";

class FixtureEngine extends NullEngine {
  override get isWebGPU() { return true; }
  override get compatibilityMode() { return this._compatibilityMode; }
  override set compatibilityMode(value: boolean) { this._compatibilityMode = value; }
}

const webgpuModes = [
  {label:"automatic WebGPU", search:"", compatibility:true},
  {label:"native bundles", search:"?renderBackend=webgpu-fast", compatibility:false},
];

function assertSequence(actual: SubMesh[], expected: SubMesh[]) {
  assert.equal(actual.length, expected.length);
  assert.ok(actual.every((sub,i) => sub === expected[i]), "original draw references in queue order");
}

async function fixture(t: TestContext, search = "") {
  const selection = new RenderFallbackSession().select({hostname:"localhost", search});
  const engine = await initializeSelectedRenderEngine({} as HTMLCanvasElement, selection, {
    createWebGL: () => { throw Error("Unexpected WebGL fallback"); },
    createWebGPU: async () => ({engine:new FixtureEngine(), initialize:async () => {}}),
  });
  const scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const camera = new FreeCamera("camera", Vector3.Zero(), scene);
  camera.minZ = .08; camera.maxZ = 1100; scene.activeCamera = camera;
  engine.currentRenderPassId = camera.renderPassId;
  engine.setDepthBuffer(true); engine.setDepthWrite(true); engine.setDepthFunctionToLessOrEqual();
  engine.setColorWrite(true); engine.setStencilBuffer(false);
  const sky = new Mesh("sky", scene);
  const make = (name: "terrain" | "grass" | "asphalt", bias: number, registered = true) => {
    const mesh = new Mesh(name, scene);
    const data = new VertexData();
    data.positions = [0,0,1,1,0,1,0,0,2, 8,0,1,9,0,1,8,0,2];
    data.indices = [0,1,2,3,4,5]; data.applyToMesh(mesh);
    const source = new StandardMaterial(name, scene);
    source.metadata = {surfaceKind:name === "asphalt" ? "asphalt" : "grass", uvMetresPerRepeat:4};
    source.zOffset = source.zOffsetUnits = bias;
    mesh.material = source; mesh.freezeWorldMatrix();
    chunkStaticMesh(mesh, 4);
    if (registered) registerDrapedGround(mesh, name);
    return mesh;
  };
  const terrain = make("terrain", 0), grass = make("grass", -1), road = make("asphalt", -2);
  const pack = new SurfacePack(scene);
  t.after(() => { pack.dispose(); scene.dispose(); engine.dispose(); });
  pack.update(1, "medium", 0);
  assert(terrain.material instanceof PBRMaterial);
  const nativeSort = createSkyFirstMaterialComparator(scene, sky);
  assert("prepareDrapedTerrainOrder" in nativeSort && typeof nativeSort.prepareDrapedTerrainOrder === "function");
  const compare = nativeSort as typeof nativeSort & {prepareDrapedTerrainOrder: ReturnType<typeof createDrapedGroundOrder>};
  const submeshes = [terrain,grass,road].flatMap(mesh => mesh.subMeshes);
  // Only the native sort dispatch is under test here. No hardware effect
  // compilation is claimed by this NullEngine fixture.
  for (const sub of submeshes) {
    Object.defineProperty(sub, "effect", {get:()=>({isReady:()=>true}), configurable:true});
    Object.defineProperty(sub, "materialDefines", {get:()=>({isDirty:false}), configurable:true});
  }
  const ordered = () => [...submeshes].sort(compare);
  const apply = (array: SubMesh[]) => {
    compare.prepareDrapedTerrainOrder(array,camera); return array;
  };
  return {scene,engine,camera,terrain,grass,road,submeshes,compare,ordered,apply,make};
}

for (const {label, search, compatibility} of webgpuModes) {
  test(`${label} rotates only the native opaque queue after owned PBR conversion`, async t => {
    const f = await fixture(t, search);
    assert.equal(f.engine.compatibilityMode, compatibility);
    for (const key of ["getIndexedRangeEnd","chooseVisibleCadRange"]) {
      assert.equal(Object.hasOwn(f.compare, key), compatibility, key);
      if (compatibility) assert.equal(typeof Reflect.get(f.compare, key), "function", key);
    }
    // Install the same comparator for both queues. The native entry alone
    // decides which queue receives the terrain callback.
    f.scene.setRenderingOrder(0, f.compare, f.compare);
    const group = f.scene.renderingManager.getRenderingGroup(0);
    const sent: SubMesh[] = [];
    for (const sub of f.submeshes) t.mock.method(sub, "render", () => { sent.push(sub); });
    const ran = t.mock.method(f.compare, "prepareDrapedTerrainOrder");
    const alphaTest = new StandardMaterial("alpha classifier", f.scene);
    alphaTest.transparencyMode = Material.MATERIAL_ALPHATEST;
    for (const classifier of [undefined,alphaTest]) {
      group.prepare();
      sent.length = 0;
      for (const sub of [...f.submeshes].reverse()) group.dispatch(sub, sub.getMesh(), classifier ?? sub.getMesh().material);
      group.render(null, false, false, null);
      const expected = classifier ? f.ordered() : [...f.grass.subMeshes, ...f.road.subMeshes, ...f.terrain.subMeshes];
      assertSequence(sent, expected);
      assert.equal(ran.mock.callCount(), 1, "only the opaque queue calls the terrain hook");
    }
  });
}

test("WebGL omits terrain and both native indexed range selectors", t => {
  const engine = new NullEngine(), scene = new Scene(engine);
  t.after(() => { scene.dispose(); engine.dispose(); });
  const compare = createSkyFirstMaterialComparator(scene, new Mesh("sky", scene));
  for (const key of ["prepareDrapedTerrainOrder","getIndexedRangeEnd","chooseVisibleCadRange"]) {
    assert.equal(Object.hasOwn(compare,key),false,key);
  }
});

for (const {label, search} of webgpuModes) test(`${label} preserves native order for changed ownership, render state, transform or pass`, async t => {
  const f = await fixture(t,search), material = f.terrain.material!;
  const initial = f.ordered();
  const unchanged = (items=initial) => {
    assertSequence(f.apply([...items]), items);
  };
  material.disableDepthWrite=true; unchanged(); material.disableDepthWrite=false;
  material.disableColorWrite=true; unchanged(); material.disableColorWrite=false;
  material.zOffset=1; unchanged(); material.zOffset=0;
  material.stencil.enabled=true; unchanged(); material.stencil.enabled=false;
  material.fillMode=Material.WireFrameFillMode; unchanged(); material.fillMode=Material.TriangleFillMode;
  f.terrain.unfreezeWorldMatrix(); f.terrain.position.x=2; f.terrain.freezeWorldMatrix(); unchanged();
  f.terrain.unfreezeWorldMatrix(); f.terrain.position.x=0; f.terrain.freezeWorldMatrix();
  f.terrain.scaling.x=2; unchanged(); f.terrain.scaling.x=1;
  f.scene._activeMeshesFrozen=true; unchanged(); f.scene._activeMeshesFrozen=false;
  const snapshot = t.mock.getter(f.engine,"snapshotRendering",()=>true); unchanged(); snapshot.mock.restore();
  const intermediate = t.mock.method(f.scene,"_isInIntermediateRendering",()=>true); unchanged(); intermediate.mock.restore();
  f.engine.currentRenderPassId=f.camera.renderPassId+10; unchanged(); f.engine.currentRenderPassId=f.camera.renderPassId;
  const foreign=f.make("grass",-1,false), chunk=foreign.subMeshes[0];
  unchanged([...initial.slice(0,4),chunk,...initial.slice(4)]);
  f.terrain.material = new PBRMaterial(material.name, f.scene); unchanged();
  f.terrain.material = material;
  const duplicate = f.make("terrain",0); unchanged(); duplicate.dispose();
  const copied = Object.assign((a:SubMesh,b:SubMesh)=>f.compare(a,b), f.compare);
  const retained=[...initial]; copied.prepareDrapedTerrainOrder(retained,f.camera);
  assertSequence(retained, initial);
  assertSequence(f.apply([...initial]), [...f.grass.subMeshes, ...f.road.subMeshes, ...f.terrain.subMeshes]);
});
