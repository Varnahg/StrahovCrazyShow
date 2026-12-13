import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Scene } from "@babylonjs/core/scene";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Material } from "@babylonjs/core/Materials/material";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial";
import { createCadCandidateFilter, installCadFacingRanges } from "../client/cad-facing-ranges";
import { orderCadPlanes } from "../client/cad-plane-order";
import { chunkStaticMesh } from "../client/static-submesh-chunks";
import { cadNearPlanesRequested, defaultCadExteriorLods, loadCadBuildings } from "../client/cad-buildings";
import { SceneFrameMetrics } from "../client/scene-frame-metrics";
import { SceneObjectBudget } from "../client/scene-object-budget";
import { createSkyFirstOpaqueComparator } from "../client/opaque-sort";
import { CAD_BUILDINGS } from "../shared/cad-buildings";

test("the near CAD experiment requires one explicit local switch", () => {
  const search = "?cadNearPlanes=1";
  assert.equal(cadNearPlanesRequested(), false);
  assert.equal(cadNearPlanesRequested({hostname:"localhost",search:""}), false);
  assert.equal(cadNearPlanesRequested({hostname:"localhost",search:search+"&cadNearPlanes=1"}), false);
  assert.equal(cadNearPlanesRequested({hostname:"example.org",search}), false);
  assert.equal(cadNearPlanesRequested({hostname:"127.0.0.1",search}), true);
});

test("a shared door slice keeps its exact oriented triangles after plane ordering", t => {
  const engine = new NullEngine(), scene = new Scene(engine);
  t.after(() => { scene.dispose(); engine.dispose(); });
  const parent = MeshBuilder.CreateBox("source", {size:4}, scene);
  const slice = parent.clone("door slice", null, true);
  slice.releaseSubMeshes();
  const sub = new SubMesh(0,0,slice.getTotalVertices(),6,18,slice);
  const before = Array.from(parent.getIndices()!);
  const faces = (indices: number[], start: number, length: number) => {
    const result = [];
    for (let i=start; i<start+length; i+=3) result.push(indices.slice(i,i+3).join(","));
    return result.sort();
  };
  assert.equal(parent.geometry, slice.geometry);
  assert(orderCadPlanes(parent, []));
  assert.equal(slice.subMeshes[0], sub);
  assert.deepEqual([sub.indexStart,sub.indexCount], [6,18]);
  const after = Array.from(slice.getIndices()!);
  assert.notDeepEqual(after,before);
  for (const [start, length] of [[0,6],[6,18],[24,12]])
    assert.deepEqual(faces(after,start,length), faces(before,start,length));
});

test("independent CAD loaders cannot leave a detached candidate provider after evaluation", t => {
  const engine = new NullEngine(), scene = new Scene(engine);
  t.after(() => { scene.dispose(); engine.dispose(); });
  const meshes = ["b01","b06"].map(cadBuilding => {
    const mesh = MeshBuilder.CreateBox(cadBuilding,{},scene);
    mesh.metadata = { cadBuilding };
    mesh.subMeshes[0].indexCount = 0;
    return mesh;
  });
  const original = scene.getActiveSubMeshCandidates;
  const a = createCadCandidateFilter(scene), b = createCadCandidateFilter(scene);
  const [sa,sb] = meshes.map(m=>m.subMeshes[0]);
  a.omit(sa); b.omit(sb);
  for (const mesh of meshes) assert.equal(scene.getActiveSubMeshCandidates(mesh).length,0);
  a.restore(sa);
  assert.equal(scene.getActiveSubMeshCandidates(meshes[1]).length,0);
  b.restore(sb);
  assert.equal(scene.getActiveSubMeshCandidates,original);
  assert.equal(scene.getActiveSubMeshCandidates(meshes[0]).length,1);
  a.omit(sa);
  const delegated = scene.getActiveSubMeshCandidates;
  const newer: typeof delegated = mesh => delegated(mesh);
  scene.getActiveSubMeshCandidates = newer;
  a.restore(sa);
  assert.equal(scene.getActiveSubMeshCandidates,newer);
  assert.equal(scene.getActiveSubMeshCandidates(meshes[0]).length,1);
});

test("removing the empty part of a two-cell mesh cannot force the hidden neighbour into the frame", t => {
  const engine = new NullEngine(), scene = new Scene(engine);
  t.after(() => { scene.dispose(); engine.dispose(); });
  const camera = new FreeCamera("cells", new Vector3(0,0,-6), scene);
  camera.setTarget(Vector3.Zero());
  scene.activeCamera = camera;
  scene.updateTransformMatrix(true);
  const mesh = MeshBuilder.CreateBox("split", {}, scene);
  mesh.metadata = { cadBuilding:"b06" };
  mesh.releaseSubMeshes();
  const zero = new SubMesh(0,0,mesh.getTotalVertices(),0,0,mesh);
  const other = new SubMesh(0,0,mesh.getTotalVertices(),6,30,mesh);
  t.mock.method(other,"isInFrustum",()=>false);
  const original = scene.getActiveSubMeshCandidates;
  const filter = createCadCandidateFilter(scene);
  filter.omit(zero);
  assert.equal(scene.getActiveSubMeshCandidates(mesh).length,0);
  scene.skipFrustumClipping = true;
  const kept = scene.getActiveSubMeshCandidates(mesh);
  assert.equal(kept.length,1);
  assert.equal(kept.data[0],other);
  assert.deepEqual(mesh.subMeshes,[zero,other]);
  filter.restore(zero);
  assert.equal(scene.getActiveSubMeshCandidates,original);
  assert.equal(scene.getActiveSubMeshCandidates(mesh).length,2);
});

test("inside the bounds, axial strips respect the camera margin and every level cut", t => {
  const engine = new NullEngine(), scene = new Scene(engine);
  t.after(() => { scene.dispose(); engine.dispose(); });
  for (const axis of [0,1,2]) {
    const mesh = new Mesh("sections",scene);
    const vertices: number[] = [], original: number[] = [];
    for (const base of [0,10]) for (const value of [2,0,1]) {
      const start = vertices.length / 3;
      for (const [u,v] of [[0,0],[1,0],[0,1]]) {
        const xyz = [0,0,0];
        xyz[axis] = value + base;
        xyz[(axis+1)%3] = u;
        xyz[(axis+2)%3] = v;
        vertices.push(...xyz);
      }
      original.push(start,start+1,start+2,start,start+2,start+1);
    }
    mesh.setVerticesData("position",new Float32Array(vertices));
    mesh.setIndices(Uint16Array.from(original));
    const choose = orderCadPlanes(mesh,[18])!;
    const faces = (indices: ArrayLike<number>, start: number) => {
      const out: string[] = [];
      for (let i=start; i<start+18; i+=3) out.push([indices[i],indices[i+1],indices[i+2]].join("/"));
      return out.sort();
    };
    const indices = mesh.getIndices()!;
    for (const start of [0,18]) assert.deepEqual(faces(indices,start),faces(original,start));
    const select = (value: number, start: number, end: number) => {
      const range = { selectedStart:start, selectedEnd:end };
      choose(new Vector3(value,value,value),start,end,range);
      return [range.selectedStart,range.selectedEnd];
    };
    assert.deepEqual(select(1,0,18),[3,15]);
    assert.deepEqual(select(11,18,36),[21,33]);
    assert.deepEqual(select(1,0,36),[3,27]);
    assert.deepEqual(select(.1,0,18),[0,12]);
    assert.deepEqual(select(1.9,0,18),[6,18]);
    // Unknown partial intervals must not be expanded or cross a section.
    assert.deepEqual(select(100,3,15),[3,15]);
  }
});

test("reordering near cells preserves every oriented source triangle and its original chunk", t => {
  const engine = new NullEngine(), scene = new Scene(engine);
  t.after(() => { scene.dispose(); engine.dispose(); });
  const mesh = MeshBuilder.CreateBox("partitioned box",{ size:6 },scene);
  const chunk = chunkStaticMesh(mesh,2)!;
  assert(chunk.ranges.length > 1);
  const ids = chunk.sourceTriangles.slice(), submeshes = mesh.subMeshes.slice();
  assert(orderCadPlanes(mesh,[]));
  const indices = mesh.getIndices()!;
  for (const [i,range] of chunk.ranges.entries()) {
    const start = range.indexStart / 3, end = start + range.indexCount / 3;
    assert.equal(mesh.subMeshes[i],submeshes[i]);
    assert.deepEqual(chunk.sourceTriangles.slice(start,end).sort(),ids.slice(start,end).sort());
    for (let j=start; j<end; j++) for (let k=0; k<3; k++)
      assert.equal(indices[3*j+k],chunk.indices[3*chunk.sourceTriangles[j]+k]);
  }
});

function assertOnlyBackFacesOmitted(mesh: Mesh, eye: Vector3) {
  const { indexStart, indexCount } = mesh.subMeshes[0];
  const vertices = mesh.getVerticesData("position")!, indices = mesh.getIndices()!;
  const local = Vector3.TransformCoordinates(eye, Matrix.Invert(mesh.getWorldMatrix()));
  const a = Vector3.Zero(), b = Vector3.Zero(), c = Vector3.Zero(), normal = Vector3.Zero();
  for (let i = 0; i < indices.length; i += 3) {
    if (i >= indexStart && i < indexStart + indexCount) continue;
    Vector3.FromArrayToRef(vertices, indices[i] * 3, a);
    Vector3.FromArrayToRef(vertices, indices[i+1] * 3, b);
    Vector3.FromArrayToRef(vertices, indices[i+2] * 3, c);
    Vector3.CrossToRef(b.subtractInPlace(a), c.subtractInPlace(a), normal);
    assert.ok(Vector3.Dot(normal, local.subtract(a)) < 0, mesh.name + " lost a front face");
  }
}

test("both real exterior kits keep every front face, original shadow ranges and camera estimates", async t => {
  const engine = new NullEngine(), scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  scene.skipFrustumClipping = true;
  const camera = new FreeCamera("main", new Vector3(-500, 8, -270), scene);
  scene.activeCamera = camera;
  const metrics = new SceneFrameMetrics(scene, camera, {current: 0}, true);
  const budget = new SceneObjectBudget(scene, camera, () => undefined);
  const sky = new Mesh("hidden sky", scene);
  sky.isVisible = false;
  scene.setRenderingOrder(0, createSkyFirstOpaqueComparator(scene, sky));
  t.after(() => { budget.dispose(); metrics.dispose(); scene.dispose(); engine.dispose(); });
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.match(url, /^\/(?:models\/cad-buildings\/key79|cad-budget\/v1)\/[^/]+\.glb\?v=[a-f0-9]{64}$/);
    return new Response(new Uint8Array(await readFile("public" + url.split("?")[0])));
  });
  const cad = await loadCadBuildings(scene, CAD_BUILDINGS, { compactCad: true, exteriorLods: defaultCadExteriorLods });
  const meshes = scene.meshes.filter((m): m is Mesh =>
    m instanceof Mesh && m.metadata?.cadRenderLod === "budget-exterior");
  assert.equal(meshes.length, 187);
  const buffers = meshes.map(mesh => mesh.geometry!.getIndexBuffer());
  const count = () => meshes.reduce((n, mesh) => n + mesh.subMeshes[0].indexCount / 3, 0);
  assert.equal(count(), 80_364);
  let observed = 0;
  scene.onAfterActiveMeshesEvaluationObservable.add(() => {
    assert.equal(count(), 80_364, "render targets require the full caster ranges");
  });
  scene.onBeforeDrawPhaseObservable.add(() => {
    observed = count();
    if (scene.activeCamera === camera)
      for (const mesh of meshes) assertOnlyBackFacesOmitted(mesh, camera.globalPosition);
  });
  cad.updateVisibility(camera.position, true);
  await scene.whenReadyAsync();
  for (const [i, [x,z]] of [[-500,-270],[440,340],[-470,310],[440,-270],[5,330]].entries()) {
    camera.position.set(x,8,z);
    camera.setTarget(Vector3.Zero());
    cad.updateVisibility(camera.position);
    metrics.startColorFrame();
    scene.render();
    metrics.finishColorFrame(true);
    const color = metrics.snapshot(i+1,i+1).geometry.colorSubmission!;
    assert.ok(color.valid);
    assert.equal(color.triangles, observed);
    assert.equal(budget.stats.estimatedTriangles, observed);
    assert.ok(observed < 80_364 && observed > 0);
    if (Math.abs(x) > 400) assert.ok(observed < 65_000);
    assert.equal(count(), 80_364);
    meshes.forEach((mesh,j) => assert.equal(mesh.geometry!.getIndexBuffer(), buffers[j]));
  }
  scene.activeCamera = new FreeCamera("secondary", camera.position.clone(), scene);
  scene.render();
  assert.equal(observed, 80_364);
  cad.dispose();
  sky.dispose();
  assert.equal(scene.meshes.length, 0);
});

test("after a failed near render, changing floors must not restore the interrupted floor's prefixes", async t => {
  const engine = new NullEngine(), scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const camera = new FreeCamera("interrupted", Vector3.Zero(), scene);
  scene.activeCamera = camera;
  t.after(() => { scene.dispose(); engine.dispose(); });
  t.mock.method(globalThis, "fetch", async (url: string) =>
    new Response(new Uint8Array(await readFile("public" + url.split("?")[0]))));
  const cad = await loadCadBuildings(scene, [CAD_BUILDINGS[1]], {
    compactCad: true, nearFacingRanges: true, partitionB6Interior: true, exteriorLods: defaultCadExteriorLods,
  });
  const floor = (y: number, z: number) => {
    camera.position.copyFromFloats(6.53, y, z);
    cad.updateVisibility(camera.position);
  };
  const prefixes = () => scene.meshes
    .filter(m => m.metadata?.cadRenderLod === "budget-surface" && m.isEnabled())
    .map(m => [m.name, m.subMeshes[0].indexStart, m.subMeshes[0].indexCount]);
  floor(17.33756,-34.10628);
  const top = prefixes();
  floor(5.33733,-70.74886);
  const lower = prefixes();
  assert.notDeepEqual(top, lower);
  await scene.whenReadyAsync();
  const failure = scene.onBeforeDrawPhaseObservable.add(() => {
    assert.notDeepEqual(prefixes(), lower);
    throw Error("interrupted near");
  });
  assert.throws(() => scene.render(), /interrupted near/);
  scene.onBeforeDrawPhaseObservable.remove(failure);
  floor(17.33756,-34.10628);
  scene.render();
  assert.deepEqual(prefixes(), top);
  cad.dispose();
});

test("two-sided materials, edited transforms and orthographic cameras retain full geometry", async t => {
  const engine = new NullEngine(), scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const camera = new FreeCamera("main", new Vector3(5,2,5), scene);
  camera.setTarget(Vector3.Zero());
  scene.activeCamera = camera;
  const root = new TransformNode("root", scene);
  const mesh = MeshBuilder.CreateBox("source", {size:2}, scene);
  mesh.parent = root;
  mesh.sideOrientation = Material.CounterClockWiseSideOrientation;
  const material = new StandardMaterial("single-sided", scene);
  mesh.material = material;
  const ranges = installCadFacingRanges(scene, root, [mesh])!;
  t.after(() => { ranges.dispose(); scene.dispose(); engine.dispose(); });
  let indices = 0;
  scene.onBeforeDrawPhaseObservable.add(() => { indices = mesh.subMeshes[0].indexCount; });
  await scene.whenReadyAsync();
  scene.render();
  assert.equal(indices, 30);
  scene.forceWireframe = true;
  scene.render();
  assert.equal(indices, 36);
  scene.forceWireframe = false;
  mesh.overrideRenderingFillMode = Material.WireFrameFillMode;
  scene.render();
  assert.equal(indices, 36);
  mesh.overrideRenderingFillMode = null;
  const multi = new MultiMaterial("two sided", scene);
  multi.subMaterials.push(material);
  mesh.material = multi;
  material.backFaceCulling = false;
  scene.render();
  assert.equal(indices, 36);
  mesh.material = material;
  material.backFaceCulling = true;
  scene.onAfterActiveMeshesEvaluationObservable.addOnce(() => { material.backFaceCulling = false; });
  scene.render();
  assert.equal(indices, 30, "the current draw cannot exceed its camera selection");
  scene.render();
  assert.equal(indices, 36, "the next selection honors the changed material");
  material.backFaceCulling = true;
  root.rotation.y = Math.PI;
  scene.render();
  assert.equal(indices, 36);
  root.rotation.y = 0;
  camera.mode = FreeCamera.ORTHOGRAPHIC_CAMERA;
  scene.render();
  assert.equal(indices, 36);
  camera.mode = FreeCamera.PERSPECTIVE_CAMERA;
  const failure = scene.onBeforeDrawPhaseObservable.add(() => { throw Error("interrupted"); });
  assert.throws(() => scene.render(), /interrupted/);
  scene.onBeforeDrawPhaseObservable.remove(failure);
  ranges.dispose();
  assert.equal(mesh.subMeshes[0].indexCount, 36);
  scene.render();
  assert.equal(indices, 36);
  const sub = mesh.subMeshes[0];
  sub.indexStart = 6;
  sub.indexCount = 18;
  assert.equal(installCadFacingRanges(scene, root, [mesh]), undefined);
  assert.deepEqual([sub.indexStart, sub.indexCount], [6, 18]);
});
