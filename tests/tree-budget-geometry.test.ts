import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { Scene } from "@babylonjs/core/scene";
import { SceneFrameMetrics } from "../client/scene-frame-metrics";
import { TreeRenderer } from "../client/tree-renderer";
import { budgetTreeGeometry } from "../client/tree-budget-geometry";
import type { DetailParts } from "../client/tree-detail-prepare";
import treeCatalog from "../shared/data/assets/tree-quarter-rollout-20261113.json";
import { getTreeSeasonState } from "../shared/tree-season";
import { groundHeight } from "../shared/terrain";
import { TREES } from "../shared/world";

const limit = 95_000;

function referencedBounds(mesh: AbstractMesh) {
  const positions = mesh.getVerticesData("position")!;
  const result = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const index of mesh.getIndices()!) for (let axis = 0; axis < 3; axis++) {
    const value = positions[index * 3 + axis];
    result[axis] = Math.min(result[axis], value);
    result[axis + 3] = Math.max(result[axis + 3], value);
  }
  assert.ok(result.every(Number.isFinite));
  return result;
}

test("the complete pinned catalogue stays below its share even when every tree draws", async t => {
  const engine = new NullEngine({ renderWidth: 1020, renderHeight: 493, textureSize: 512,
    deterministicLockstep: false, lockstepMaxSteps: 4 });
  const scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  scene.skipFrustumClipping = true;
  const camera = new FreeCamera("all trees", new Vector3(110, 6, -75), scene);
  scene.activeCamera = camera;
  const metrics = new SceneFrameMetrics(scene, camera, { current: 0 }, true);
  const renderer = new TreeRenderer(scene, { treeCatalog, treeTriangleLimit: limit });
  assert.equal(renderer.minimumTriangles, 0);
  t.after(() => { metrics.dispose(); renderer.dispose(); scene.dispose(); engine.dispose(); });

  const requested: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.match(url, /^\/models\/vegetation\//);
    requested.push(url);
    const bytes = await readFile("public" + url);
    return new Response(Uint8Array.from(bytes));
  });
  // Keep the actual loader, SHA checks, geometry, material plugins and draw
  // dispatch. The CPU engine only substitutes the GPU upload of image data.
  const textures: RawTexture[] = [];
  t.mock.method(renderer as any, "texture", async (_asset: unknown, gamma: boolean) => {
    const texture = RawTexture.CreateRGBATexture(Uint8Array.of(128, 128, 255, 255), 1, 1, scene);
    texture.getInternalTexture()!.isReady = true;
    texture.gammaSpace = gamma;
    textures.push(texture);
    (renderer as any).textures.add(texture);
    return texture;
  });
  const loading = renderer.load();
  assert.equal(loading, renderer.load());
  const update = (time: number, x: number, z: number, month: number) => {
    const y = groundHeight(x, z) + 2;
    camera.position.set(x, y, z);
    renderer.update({ time, quality: "high", player: { x, y, z },
      wind: { x: 1, z: 0, speed: 6 }, season: getTreeSeasonState(Date.UTC(2026, month, 17)) });
  };
  update(0, 0, 0, 6);
  await loading;
  assert.equal(renderer.stats.loadError, undefined);
  assert.equal(renderer.stats.treeInstances, 110);
  assert.equal(renderer.stats.treeInstances, TREES.length);
  assert.equal(renderer.stats.treeTriangleLimit, limit);
  const minimum = renderer.minimumTriangles;
  assert.ok(minimum > 0 && minimum < 30_000);
  assert.equal(renderer.stats.legacyTreeInstances, 0);
  assert.equal(requested.filter(url => url.endsWith(".glb")).length, TREES.length);
  assert.equal(requested.filter(url => url.endsWith(".bin")).length, 107);
  const requests = requested.length;

  for (const tree of TREES) {
    const meshes = scene.meshes.filter(mesh => mesh.metadata?.sourceTreeModel === tree.osmId);
    assert.ok(meshes.length > 0);
    const source = meshes[0].parent;
    assert.equal(source?.metadata.sourceTreeId, tree.osmId);
    for (const mesh of meshes) {
      assert.equal(mesh.parent, source);
      assert.equal(mesh.metadata.treeBudgetVariant, true);
      assert.equal(mesh.metadata.shadowCaster, true);
      const position = mesh.computeWorldMatrix(true).getTranslation();
      assert.ok(Vector3.Distance(position, new Vector3(tree.x, groundHeight(tree.x, tree.z), tree.z)) < 1e-4);
      if (mesh.metadata.detailLevel !== 0) {
        const detail = meshes.find(candidate => candidate.metadata.detailLevel === 0 &&
          candidate.metadata.treeRole === mesh.metadata.treeRole &&
          candidate.metadata.treeClusterBank === mesh.metadata.treeClusterBank)!;
        const bounds = referencedBounds(detail);
        assert.ok(referencedBounds(mesh).every((v, i) => Math.abs(v - bounds[i]) < 1e-5), mesh.name);
      }
    }
    const wood = meshes.filter(mesh => mesh.metadata.treeRole === "wood");
    assert.deepEqual(wood.map(mesh => mesh.metadata.detailLevel).sort(), [0, 1, 2]);
    const horizon = wood.find(mesh => mesh.metadata.detailLevel === 2)!;
    const intermediate = wood.find(mesh => mesh.metadata.detailLevel === 1)!;
    assert.ok(horizon.getTotalIndices() < intermediate.getTotalIndices());
    assert.equal(wood.filter(mesh => mesh.isEnabled()).length, 1);
  }
  const measure = () => {
    const active = scene.meshes.filter(mesh => mesh.isEnabled());
    const triangles = active.reduce((sum, mesh) => sum + mesh.subMeshes[0].indexCount / 3, 0);
    assert.equal(triangles, renderer.stats.activeTreeTriangles);
    assert.ok(triangles <= renderer.stats.treeTriangleLimit!);
    assert.equal(new Set(active.map(mesh => mesh.metadata.sourceTreeModel)).size, TREES.length);
    return { draws: active.length, triangles };
  };
  const verifyAllDraws = async () => {
    const expected = measure();
    for (let frame = 0; frame < 16; frame++) {
      metrics.startColorFrame();
      scene.render();
      metrics.finishColorFrame(true);
      const color = metrics.snapshot(frame, 0).geometry.colorSubmission!;
      assert.ok(color.valid);
      assert.ok(color.triangles! <= renderer.stats.treeTriangleLimit!);
      if (color.draws === expected.draws) {
        assert.equal(color.triangles, expected.triangles);
        assert.ok(color.models.every(model => model.source === "trees"));
        return;
      }
      await setImmediate();
    }
    assert.fail("The engine never submitted all visible tree meshes");
  };
  let time = 0;
  // Recorded frame 15664 (source 79f53a58), eastern approach looking west.
  // Use full leaves even though the recorded drive was outside high summer.
  camera.position.set(351.5143737792969, -1.8612498044967651, 91.62267303466797);
  const forward = new Vector3(-0.9249925288918239, -0.24620213337341992, -0.289436229620075);
  camera.setTarget(camera.position.add(forward));
  camera.fov = 0.85;
  camera.minZ = 0.08;
  camera.maxZ = 1100;
  const player = { x: 336.854736328125, y: -6.442307186126709, z: 87.02550506591797 };
  renderer.update({ time: ++time, quality: "low", player, wind: { x: 1, z: 0, speed: 6 },
    season: getTreeSeasonState(Date.UTC(2026, 6, 17)) });
  assert.deepEqual(renderer.stats.treeDetailCounts, [0, 3, 107]);
  const eastern = measure();
  assert.ok(eastern.triangles < 30_000);
  await verifyAllDraws();
  scene.skipFrustumClipping = false;
  for (const quality of ["low", "medium", "high"]) {
    if (quality !== "low") renderer.update({ time: ++time, quality, player,
      wind: { x: 1, z: 0, speed: 6 }, season: getTreeSeasonState(Date.UTC(2026, 6, 17)) });
    const enabled = measure().triangles;
    metrics.startColorFrame();
    scene.render();
    metrics.finishColorFrame(true);
    const recorded = metrics.snapshot(15664, 0);
    assert.ok(Math.abs(recorded.camera.projectionMatrix[0] - 1.0679436922073364) < 1e-6);
    assert.ok(Vector3.Distance(forward, new Vector3(recorded.camera.forward.x,
      recorded.camera.forward.y, recorded.camera.forward.z)) < 1e-5);
    const draw = recorded.geometry.colorSubmission!;
    const active = scene.getActiveMeshes();
    const submitted = active.data.slice(0, active.length)
      .reduce((sum, mesh) => sum + mesh.subMeshes[0].indexCount / 3, 0);
    assert.ok(draw.valid && submitted > 0 && submitted < 30_000);
    assert.equal(draw.triangles, submitted);
    t.diagnostic(`minimum=${minimum}, frame=15664, quality=${quality}, enabled=${enabled}, submitted=${submitted}`);
  }
  scene.skipFrustumClipping = true;
  for (const month of [6, 9, 0]) {
    let peak = 0;
    for (const tree of TREES) {
      update(++time, tree.x, tree.z, month);
      peak = Math.max(peak, measure().triangles);
      assert.ok(renderer.stats.treeDetailCounts![0] > 0);
    }
    t.diagnostic(`month=${month + 1} maximum=${peak}`);
    await verifyAllDraws();
    const detail = measure().triangles;
    renderer.setTriangleLimit(minimum);
    assert.deepEqual(renderer.stats.treeDetailCounts, [0, 0, TREES.length]);
    assert.ok(measure().triangles <= minimum);
    await verifyAllDraws();
    for (const invalid of [minimum - 1, limit + 1, NaN, minimum + 0.5])
      assert.throws(() => renderer.setTriangleLimit(invalid), RangeError);
    assert.equal(renderer.stats.treeTriangleLimit, minimum);
    assert.deepEqual(renderer.stats.treeDetailCounts, [0, 0, TREES.length]);
    renderer.setTriangleLimit(minimum + 1500);
    measure();
    renderer.setTriangleLimit(limit);
    assert.equal(measure().triangles, detail);
  }
  for (const mesh of scene.meshes.filter(mesh => mesh.metadata.treeRole === "foliage")) {
    const evergreen = mesh.metadata.treeSeason.family === "evergreen-conifer";
    assert.equal(mesh.subMeshes[0].indexCount > 0, evergreen);
  }
  renderer.setDetailMode("far-only");
  update(++time, 0, 0, 6);
  assert.deepEqual(renderer.stats.treeDetailCounts, [0, 0, TREES.length]);
  assert.equal(measure().triangles, minimum);
  const summer = (level: number) => scene.meshes.filter(mesh => mesh.metadata.detailLevel === level)
    .reduce((sum, mesh) => sum + mesh.getTotalIndices() / 3, 0);
  assert.equal(summer(1), 88_687);
  assert.equal(summer(2), minimum);
  renderer.setDetailMode("normal");
  const id = TREES[0].osmId;
  assert.ok(renderer.setTreeTransform(id, { x: 7, y: 3, z: 11 }, Math.PI / 2));
  update(++time, 7, 11, 6);
  for (const mesh of scene.meshes.filter(mesh => mesh.metadata.sourceTreeModel === id)) {
    const point = Vector3.TransformCoordinates(new Vector3(1, 0, 0), mesh.getWorldMatrix());
    assert.ok(Vector3.Distance(point, new Vector3(7, 3, 10)) < 1e-5);
  }
  await verifyAllDraws();
  assert.equal(requested.length, requests);
  assert.equal(renderer.stats.pendingTreeLoads, 0);
  assert.equal(renderer.stats.treeDetailCacheEntries, 0);
  renderer.dispose();
  assert.equal(renderer.minimumTriangles, 0);
  assert.equal(scene.meshes.length, 0);
  assert.equal(scene.transformNodes.length, 0);
  assert.equal(scene.geometries.length, 0);
  assert.ok(textures.every(texture => !scene.textures.includes(texture)));
});

test("budget source rejects an unpaired foliage triangle before allocating a partial crown", () => {
  const source: DetailParts = [{
    name: "unpaired", lod: 2, role: "foliage", materialKey: "LeafSet024",
    positions: Float32Array.of(0,0,0, 1,0,0, 1,1,0), normals: new Float32Array(9),
    uvs: Float32Array.of(0,0, 1,0, 1,1), indices: Uint16Array.of(0,1,2), colors: new Float32Array(12),
  }];
  assert.throws(() => budgetTreeGeometry(source), /photographic quads/);
});

test("a broken bounded catalogue reports the failure and never activates an unbounded legacy model", async t => {
  const engine = new NullEngine(), scene = new Scene(engine);
  const renderer = new TreeRenderer(scene, { treeCatalog, treeTriangleLimit: limit });
  t.after(() => { renderer.dispose(); scene.dispose(); engine.dispose(); });
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url);
    return new Response(null, { status: 404 });
  });
  await renderer.load();
  assert.match(renderer.stats.loadError!, /404/);
  assert.deepEqual(requests, [treeCatalog.url]);
  assert.equal(scene.meshes.length, 0);
});
