import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import type { PointLight } from "@babylonjs/core/Lights/pointLight";
import type { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { buildStreets, streetTransitionSegments, streetTransitionVertexData } from "../client/streets-renderer";
import { buildRoadDetails, roadPaintVertexData } from "../client/road-details";
import { compactStreetQuad, trimLampFaces } from "../client/compact-street-details";
import { staticChunkSource } from "../client/static-submesh-chunks";
import { SceneFrameMetrics } from "../client/scene-frame-metrics";
import { applyArtLighting } from "../client/art-lighting";
import { buildRoadDetailPlan } from "../shared/road-details";
import { LAMP_PLACEMENTS, STREET_COLLISIONS, STREET_SURFACE_Y } from "../shared/streets";
import { groundHeight, TERRAIN } from "../shared/terrain";

function footprint(positions: ArrayLike<number>, indices: ArrayLike<number>) {
  let area = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    const twice = (positions[b] - positions[a]) * (positions[c + 2] - positions[a + 2])
      - (positions[b + 2] - positions[a + 2]) * (positions[c] - positions[a]);
    assert.ok(twice > 0, "positive terrain winding");
    area += twice / 2;
  }
  return area;
}

test("compact paint and joints keep every individual footprint, UV and source sample", () => {
  const { paint } = buildRoadDetailPlan(), joints = streetTransitionSegments();
  assert.equal(paint.length, 914);
  assert.equal(joints.length, 819);
  for (const row of paint) {
    const source = roadPaintVertexData([row]), compact = roadPaintVertexData([row], true);
    assert.deepEqual(compact.positions, source.positions);
    assert.deepEqual(compact.normals, source.normals);
    assert.deepEqual(compact.uvs, source.uvs);
    const area = footprint(source.positions, source.indices);
    assert.ok(area > 0 && Math.abs(footprint(compact.positions, compact.indices) - area) < 1e-8, row.id);
  }
  for (const joint of joints) {
    const source = streetTransitionVertexData([joint]);
    const compact = streetTransitionVertexData([joint], 0.035, true);
    assert.deepEqual(compact.positions, source.positions);
    assert.deepEqual(compact.normals, source.normals);
    assert.deepEqual(compact.uvs, source.uvs);
    const area = footprint(source.positions!, source.indices!);
    assert.ok(area > 0 && Math.abs(footprint(compact.positions!, compact.indices!) - area) < 1e-8);
  }
});

test("a missing region inside one terrain face cannot be filled by the hull", () => {
  const { minX, minZ } = TERRAIN.grid;
  const points = [[0, 0], [1, 0], [0, 1], [1, 0], [1, 1], [0, 1], [2, 0], [3, 0], [2, 1]];
  const positions = points.flatMap(([x, z]) => [x + minX, 0, z + minZ]);
  const indices = points.map((_, i) => i);
  assert.equal(compactStreetQuad({ positions, indices, normals: points.flatMap(() => [0, 1, 0]), uvs: [] }), indices);
});

test("all exposed lamp panels retain their original winding, attributes and area", t => {
  const engine = new NullEngine(), scene = new Scene(engine);
  t.after(() => { scene.dispose(); engine.dispose(); });
  for (const role of ["pole", "arm", "lens"] as const) {
    const mesh = MeshBuilder.CreateBox(role, {}, scene);
    const original = Array.from(mesh.getIndices()!);
    const positions = Array.from(mesh.getVerticesData("position")!);
    const normals = Array.from(mesh.getVerticesData("normal")!);
    trimLampFaces(mesh, role);
    const exposed: number[] = [];
    for (let i = 0; i < original.length; i += 3) {
      const triangle = original.slice(i, i + 3);
      const axis = role === "arm" ? 2 : 1;
      const center = triangle.reduce((sum, index) => sum + positions[index * 3 + axis], 0) / 3;
      const enclosed = role === "arm" ? Math.abs(center) === 0.5 : center === (role === "pole" ? -0.5 : 0.5);
      if (!enclosed) exposed.push(...triangle);
    }
    assert.deepEqual(Array.from(mesh.getIndices()!), exposed);
    assert.deepEqual(Array.from(mesh.getVerticesData("position")!), positions);
    assert.deepEqual(Array.from(mesh.getVerticesData("normal")!), normals);
  }
});

test("compact street batches preserve lights, offsets, active ranges and native colour submissions", async t => {
  const engine = new NullEngine(), scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  scene.skipFrustumClipping = true;
  scene.useDelayedTextureLoading = true;
  scene.texturesEnabled = false;
  const camera = new FreeCamera("street observer", new Vector3(110, 6, 12), scene);
  camera.maxZ = 1100;
  scene.activeCamera = camera;
  const metrics = new SceneFrameMetrics(scene, camera, { current: 0 }, true);
  t.after(() => { metrics.dispose(); scene.dispose(); engine.dispose(); });
  const lights: PointLight[] = [];
  const street = buildStreets({ scene, lights, compactGround: true });
  const road = buildRoadDetails(scene, true);
  assert.deepEqual([street.lamps, street.transitions, street.crossings, road.signs.length], [38, 819, 6, 8]);
  const batches = new Map([...street.meshes, ...road.meshes].map(mesh => [mesh.name, mesh]));
  for (const mesh of street.meshes) if (mesh.name.startsWith("mapped-surfaces:")) mesh.setEnabled(false);
  const fixtures = batches.get("mapped-lamp-fixtures")!;
  const pools = batches.get("mapped-lamp-pools")!;
  const lenses = batches.get("mapped-lamp-lenses")!;
  assert.equal(fixtures.getTotalIndices() / 3, 42 * 38);
  assert.equal(lenses.getTotalIndices() / 3, 10 * 38);
  assert.equal(fixtures.metadata.depthCaster, "opaque");
  assert.equal(lenses.metadata.depthCaster, false);
  assert.ok((fixtures.material as MultiMaterial).subMaterials.some(m => m?.name === "street:photo white parking poles"));
  const offsets = [
    ["mapped-flush-material-joints", 2493, 0.001, 21],
    ["mapped-road-paint:line", 3085, 0.006, 6],
    ["mapped-road-paint:bicycle", 102, 0.006, 1],
    ["mapped-road-paint:bus", 17, 0.006, 1],
    ["mapped-crossing-markings", 232, 0.005, 1],
    ["mapped-lamp-pools", 1694, 0.014, 10],
  ] as const;
  for (const [name, triangles, gap, cells] of offsets) {
    const mesh = batches.get(name)!;
    assert.equal(mesh.getTotalIndices() / 3, triangles);
    assert.equal(mesh.subMeshes.length, cells);
    const positions = Float32Array.from(mesh.getVerticesData("position")!);
    const indices = mesh.getIndices()!;
    const master = staticChunkSource(mesh);
    assert.ok(footprint(positions, indices) > 0);
    if (cells > 1) {
      assert.equal(master!.cellSizeMetres, 192);
      assert.equal(new Set(master!.sourceTriangles).size, triangles);
      for (let i = 0; i < indices.length; i++)
        assert.equal(indices[i], master!.indices[master!.sourceTriangles[Math.floor(i / 3)] * 3 + i % 3]);
    }
    for (let i = 0; i < indices.length; i += 3) {
      const a = 3 * indices[i], b = 3 * indices[i + 1], c = 3 * indices[i + 2];
      const center = (axis: number) => (positions[a + axis] + positions[b + axis] + positions[c + axis]) / 3;
      assert.ok(Math.abs(center(1) - groundHeight(center(0), center(2)) - STREET_SURFACE_Y - gap) < 1e-5, name);
    }
  }
  const lamps = scene.getMaterialByName("street:glow") as StandardMaterial;
  const pool = scene.getMaterialByName("art:lamp-pool") as StandardMaterial;
  const context = {
    scene, lights, lamps, clouds: [], quality: "low",
    sun: new DirectionalLight("sun", Vector3.Down(), scene),
    ambient: new HemisphericLight("ambient", Vector3.Up(), scene),
  };
  const setTime = (altitude: number, index = 0) => {
    const lamp = LAMP_PLACEMENTS[index];
    return applyArtLighting(context, {
      sun: { x: 0, y: altitude, z: 1, altitude, daylight: Number(altitude > 0) },
      player: { x: lamp.x, y: lamp.groundY, z: lamp.z }, instant: Date.UTC(2026, 11, 13, 12), dt: 0.1,
    });
  };
  const render = () => {
    metrics.startColorFrame();
    scene.render();
    metrics.finishColorFrame(true);
    const color = metrics.snapshot(0, 0).geometry.colorSubmission!;
    assert.ok(color.valid);
    return color;
  };
  setTime(0.8);
  scene.getMeshByName("atmosphere backdrop")!.setEnabled(false);
  const verifyAll = async (night: boolean) => {
    const expected = night ? 9967 : 8273;
    let result = render();
    for (let i = 0; i < 12 && result.triangles !== expected; i++) {
      await setImmediate();
      result = render();
    }
    assert.equal(result.triangles, expected);
    assert.equal(result.models.find(row => row.model === pools.name)?.triangles ?? 0, night ? 1694 : 0);
    assert.equal(result.models.find(row => row.model === lenses.name)!.triangles, 380);
    assert.equal(result.models.find(row => row.model === fixtures.name)!.triangles, 1596);
    assert.equal(result.models.find(row => row.model === "sign source pole")!.triangles, 256);
  };
  assert.equal(pool.alpha, 0);
  assert.equal(pool.disableDepthWrite, true);
  assert.ok(lights.every(light => !light.isEnabled()));
  await verifyAll(false);
  pool.alpha = 0.00001;
  assert.equal(render().models.find(row => row.model === pools.name)!.triangles, 1694);
  for (const [index, lamp] of LAMP_PLACEMENTS.entries()) {
    for (let frame = 0; frame < 5; frame++) setTime(-0.8, index);
    const light = lights[index];
    assert.equal(light.name, "mapped-lamp:" + lamp.id);
    assert.equal(light.range, lamp.lightRangeMetres);
    assert.equal(light.metadata.source, lamp.source);
    assert.ok(light.isEnabled() && light.intensity === 0.7);
    assert.equal(lights.filter(candidate => candidate.isEnabled()).length, 1);
    const collision = STREET_COLLISIONS.find(row => row.id === "lamp:" + lamp.id + ":pole")!;
    assert.equal(collision.x, lamp.x);
    assert.equal(collision.z, lamp.z);
    assert.ok(Math.abs(collision.y - collision.h / 2 - lamp.groundY) < 1e-8);
    const centre = new Vector3(lamp.x + Math.sin(lamp.yaw) * 0.8, lamp.groundY + lamp.height - 0.3,
      lamp.z + Math.cos(lamp.yaw) * 0.8);
    assert.ok(Vector3.Distance(centre, light.position) < 1e-8);
  }
  assert.equal(pool.alpha, 0.72);
  assert.ok(lamps.emissiveColor.r > 0.9);
  await verifyAll(true);
  scene.skipFrustumClipping = false;
  camera.setTarget(new Vector3(200, 3, 10));
  const cropped = render();
  for (const [name, , , count] of offsets) if (count > 1) {
    const mesh = batches.get(name)!;
    const expected = mesh.subMeshes.filter(sub => sub.isInFrustum(scene.frustumPlanes))
      .reduce((sum, sub) => sum + sub.indexCount / 3, 0);
    const actual = cropped.models.find(row => row.model === name)?.triangles ?? 0;
    assert.equal(actual, expected, name);
    assert.ok(actual < mesh.getTotalIndices() / 3);
  }
  t.diagnostic(`street details in a bounded view: ${cropped.triangles} triangles in ${cropped.draws} draws`);
  scene.skipFrustumClipping = true;
  setTime(0.8);
  await verifyAll(false);
  assert.equal(pools.isVisible, false);
  pools.dispose();
  assert.equal(staticChunkSource(pools), undefined);
  pool.alpha = 0.72;
  scene.onBeforeRenderObservable.notifyObservers(scene);
  assert.equal(pools.isVisible, false, "disposed pool observer has been removed");
});
