import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { Geometry } from "@babylonjs/core/Meshes/geometry";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { GLTFLoader } from "@babylonjs/loaders/glTF/2.0/glTFLoader.js";
import { registerGLTFExtension, unregisterGLTFExtension } from "@babylonjs/loaders/glTF/2.0/glTFLoaderExtensionRegistry.js";
import { SmartArray } from "@babylonjs/core/Misc/smartArray";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import type { PackedComparator } from "../client/static-packed-ranges.mjs";
import { createSkyFirstMaterialComparator } from "../client/opaque-sort";
import { loadCadBuildings } from "../client/cad-buildings";
import { logicalCadSource } from "../client/cad-shared-geometry.mjs";
import { captureModelReview } from "../client/model-review";
import { CAD_BUILDINGS } from "../shared/cad-buildings";
import shared from "../shared/data/assets/cad-shared-static-20261122.json";
import repair from "../shared/data/assets/cad-surface-repair-20261114.json";

const extension = "STRAHOV_shared_cad_ranges";
const asset = { ...CAD_BUILDINGS.find(b => b.id === "b06")!, site: undefined, model: undefined };
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
class Engine extends NullEngine {
  native = true;
  direct = true;
  snap = false;
  override get isWebGPU() { return this.native; }
  override get compatibilityMode() { return this.direct; }
  override get snapshotRendering() { return this.snap; }
}

function fixture(t: TestContext) {
  const engine = new Engine(), scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const camera = new FreeCamera("construction camera", new Vector3(0, 1, -10), scene);
  scene.activeCamera = camera; engine.currentRenderPassId = camera.renderPassId;
  const sky = new Mesh("sky sort sentinel", scene); sky.setEnabled(false);
  t.after(() => { scene.dispose(); engine.dispose(); });
  return { engine, scene, camera, sky };
}

// A real glTF holds two ranged meshes and a third, ordinary mesh. Only the
// release byte pin is replaced in this process; the original source pin and
// all loader/placement/selection entry points are used unchanged.
function smallAsset() {
  const pos = new Float32Array([0,0,0, 1,0,0, 0,1,0, 2,0,0, 3,0,0, 2,1,0]);
  const normals = new Float32Array(18); normals.fill(1);
  const uvs = new Float32Array(12), indices = new Uint16Array([0,2,1,3,5,4]);
  const arrays = [pos, normals, uvs, indices];
  let length = 0;
  const views = arrays.map((a, i) => {
    const v = { buffer: 0, byteOffset: length, byteLength: a.byteLength, target: i === 3 ? 34963 : 34962 };
    length += a.byteLength; return v;
  });
  const attributes = { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 };
  const groups = [{ attributes, indices: 3 }];
  const meshes = [0,1,2].map(i => ({ name: "part" + i, primitives: [{
    attributes, indices: i === 1 ? 5 : 4, material: i === 2 ? 1 : 0,
    ...(i < 2 ? { extensions: { [extension]: { group: 0, vertexStart: 3*i, vertexCount: 3,
      indexStart: 3*i, indexCount: 3, min: [2*i,0,0], max: [2*i+1,1,0] } } } : {}),
  }] }));
  const doc = {
    asset: { version: "2.0" }, extensionsUsed: [extension],
    extensions: { [extension]: { version: 1, sourceSha256: repair.b06.sha256, groups } },
    scene: 0, scenes: [{ nodes: [3] }],
    nodes: [...meshes.map((m,i) => ({ name: m.name, mesh: i, extras: { role: i===2 ? "interior-fixture" : "wall", buildingId: "b06" } })),
      { name: asset.identity.key, children: [0,1,2], extras: { buildingId: "b06", sourceRecipeSha256: asset.sourceRecipeSha256 } }],
    meshes, materials: [{ name: "wall", doubleSided: true }, { name: "ordinary fixture material" }],
    buffers: [{ byteLength: length }], bufferViews: views, accessors: [
      { bufferView:0, componentType:5126, type:"VEC3", count:6, min:[0,0,0], max:[3,1,0] },
      { bufferView:1, componentType:5126, type:"VEC3", count:6 },
      { bufferView:2, componentType:5126, type:"VEC2", count:6 },
      ...[6,3,3].map((count,i) => ({ bufferView:3, componentType:5123, type:"SCALAR", count, byteOffset:i===2?6:0 })),
    ],
  };
  const json = Buffer.from(JSON.stringify(doc)), jl = Math.ceil(json.length / 4) * 4;
  const data = Buffer.alloc(28 + jl + length);
  data.write("glTF"); data.writeUInt32LE(2,4); data.writeUInt32LE(data.length,8);
  data.writeUInt32LE(jl,12); data.write("JSON",16); data.fill(32,20,20+jl); json.copy(data,20);
  data.writeUInt32LE(length,20+jl); data.write("BIN\0",24+jl);
  arrays.forEach((a,i) => Buffer.from(a.buffer).copy(data,28+jl+views[i].byteOffset));
  return data;
}

function serveFixture(t: TestContext) {
  const bytes = smallAsset(), pin = shared.b06, saved = { ...pin };
  pin.sha256 = sha(bytes); pin.bytes = bytes.length;
  t.after(() => Object.assign(pin, saved));
  return t.mock.method(globalThis, "fetch", async () => new Response(bytes));
}

test("normal load fetches and hashes the B6 release once and discovers eligible sources for both early and late comparators", async t => {
  const { scene, sky } = fixture(t);
  const early = createSkyFirstMaterialComparator(scene, sky) as PackedComparator;
  const served = serveFixture(t);
  const hash = t.mock.method(globalThis.crypto.subtle, "digest");
  const controller = await loadCadBuildings(scene, [asset]);
  assert.equal(served.mock.callCount(), 1);
  assert.equal(String(served.mock.calls[0].arguments[0]), shared.b06.url + "?v=" + shared.b06.sha256);
  assert.equal(hash.mock.callCount(), 1);
  const sources = scene.meshes.filter(mesh => logicalCadSource(mesh));
  assert.equal(sources.length, 2);
  assert.equal((sources[0] as Mesh).geometry, (sources[1] as Mesh).geometry);
  assert.ok(sources.every(mesh => mesh.metadata.sourceGlbSha256 === asset.glbSha256 &&
    mesh.metadata.renderGlbSha256 === shared.b06.sha256 && mesh.metadata.cadPackedSourceSha256 === repair.b06.sha256));
  assert.deepEqual(captureModelReview(scene).filter(r => sources.some(m => m.name===r.name)).map(r => r.triangles), [1, 1]);
  const ordinary = scene.getMeshByName("part2")!;
  assert.ok(ordinary && !logicalCadSource(ordinary));
  const queue = new SmartArray<SubMesh>(2);
  for (const source of sources) queue.push(source.subMeshes[0]);
  const group = scene.renderingManager.getRenderingGroup(0);
  for (const cmp of [early, createSkyFirstMaterialComparator(scene, sky) as PackedComparator]) {
    scene.setRenderingOrder(0, cmp);
    const chosen = cmp.chooseVisibleCadRange!(group, queue, cmp.getIndexedRangeEnd);
    assert.ok(chosen && chosen !== cmp.getIndexedRangeEnd);
    assert.equal(chosen(queue.data, 0), 0, "cold physical groups retain individual renders");
  }
  controller.dispose();
  assert.ok(sources.every(mesh => mesh.isDisposed() && !logicalCadSource(mesh)));
  scene.setRenderingOrder(0, early);
  assert.equal(early.chooseVisibleCadRange!(group, queue, early.getIndexedRangeEnd), early.getIndexedRangeEnd);
});

test("native bundles load the single pinned B6 asset with fixed per-owner ranges and no CAD or ground coalescing", async t => {
  const { scene, engine, sky } = fixture(t);
  engine.direct = false;
  const served = serveFixture(t);
  const controller = await loadCadBuildings(scene, [asset]);
  const owners = scene.meshes.filter(mesh => logicalCadSource(mesh));
  assert.equal(served.mock.callCount(), 1);
  assert.equal(String(served.mock.calls[0].arguments[0]), shared.b06.url + "?v=" + shared.b06.sha256);
  assert.equal(owners.length, 2);
  assert.equal((owners[0] as Mesh).geometry, (owners[1] as Mesh).geometry);
  assert.deepEqual(owners.map(mesh => [mesh.subMeshes[0].indexStart, mesh.subMeshes[0].indexCount]), [[0, 3], [3, 3]]);
  const sorter = createSkyFirstMaterialComparator(scene, sky) as Partial<PackedComparator>;
  assert.equal(sorter.getIndexedRangeEnd, undefined);
  assert.equal(sorter.chooseVisibleCadRange, undefined);
  controller.dispose();
  assert.ok(owners.every(mesh => mesh.isDisposed() && !logicalCadSource(mesh)));
});

test("WebGL2, snapshot, conflicting extension, custom loader and historical asset identity retain their original URLs", async t => {
  const { scene, engine } = fixture(t);
  const served = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  async function checkRepair() {
    await assert.rejects(loadCadBuildings(scene, [asset]), /503/);
    assert.equal(String(served.mock.calls.at(-1)!.arguments[0]), repair.b06.url + "?v=" + repair.b06.sha256);
  }
  engine.native = false; await checkRepair(); engine.native = true;
  engine.snap = true; await checkRepair(); engine.snap = false;
  registerGLTFExtension(extension, true, () => ({ name: extension, enabled: false, dispose() {} }));
  try { await checkRepair(); engine.direct = false; await checkRepair(); } finally { unregisterGLTFExtension(extension); }
  const before = served.mock.callCount();
  for (const [descriptor, expected] of [[asset, repair.b06.url + "?v=" + repair.b06.sha256],
    [{ ...asset, glbSha256: "unrecognized" }, asset.url]] as const) {
    await assert.rejects(loadCadBuildings(scene, [descriptor], { loadContainer: async url => {
      assert.equal(url, expected); throw Error("custom loader observed");
    } }), /custom loader observed/);
  }
  assert.equal(served.mock.callCount(), before);
});

test("cancellation after an ordinary GLB primitive starts releases the whole native container without publication", async t => {
  const { scene } = fixture(t);
  serveFixture(t);
  const abort = new AbortController(), ordinary: Mesh[] = [];
  const native = GLTFLoader.prototype as unknown as {
    _loadVertexDataAsync(context: string, primitive: unknown, mesh: Mesh): Promise<Geometry>;
  };
  const load = native._loadVertexDataAsync;
  t.mock.method(native, "_loadVertexDataAsync", function (this: typeof native, ...args: Parameters<typeof load>) {
    if (args[2].name === "part2") {
      ordinary.push(args[2]);
      abort.abort();
    }
    return load.apply(this, args);
  });
  const disposed = t.mock.method(Geometry.prototype, "dispose");
  const materials = t.mock.method(PBRMaterial.prototype, "dispose");
  await assert.rejects(loadCadBuildings(scene, [asset], { signal: abort.signal }), /inactive loader|zrušeno/);
  assert.equal(ordinary.length, 1);
  assert.ok(ordinary[0].isDisposed(), "the untagged native mesh was released");
  assert.ok(disposed.mock.calls.some(call => call.this instanceof Geometry && call.this.id === "part2"));
  assert.ok(materials.mock.calls.some(call => call.this instanceof PBRMaterial && call.this.name === "ordinary fixture material"));
  assert.ok(!scene.meshes.some(mesh => mesh.metadata?.cadBuilding));
});
