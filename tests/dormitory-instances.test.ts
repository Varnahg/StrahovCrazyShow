import assert from "node:assert/strict";
import test from "node:test";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { Scene } from "@babylonjs/core/scene";
import { architectureEdges, Batch, buildArchitectureReality } from "../client/architecture-reality";
import { createDormitoryInstances } from "../client/dormitory-instances";
import { getWorldAssetRoot } from "../client/world-asset-identity";
import { cadWorldToLocal } from "../shared/cad-building-geometry";
import { CAD_BUILDINGS, CAD_B6_ENTRY, hasCadBuilding } from "../shared/cad-buildings";
import { DORM_COPIES_ENABLED } from "../shared/dorm-mode";
import { COMMON_DORM_ENTRANCES, LANDMARK_BUILDING_REPLACEMENTS } from "../shared/landmark-reality";
import { buildingBaseHeight } from "../shared/terrain";
import type { Building } from "../shared/types";
import { BUILDINGS, buildingArchitecture } from "../shared/world";

const dorms = BUILDINGS.filter(b => COMMON_DORM_ENTRANCES.some(e => e.buildingId === b.id));
const baseElevation = (_x: number, _z: number, b: Building) => buildingBaseHeight(b.points);
const triangles = (meshes: AbstractMesh[]) => meshes.reduce((sum, mesh) => sum + mesh.getTotalIndices() / 3, 0);
const visible = (scene: Scene) => scene.meshes.filter(m => m.isVisible && m.isEnabled());
const vertex = (mesh: AbstractMesh, offset: number) => Vector3.TransformCoordinates(
  Vector3.FromArray(mesh.getVerticesData("position")!, offset), mesh.computeWorldMatrix(true));

// Count the actual indexed arguments of Babylon's CPU dispatch. NullEngine
// needs the explicit capability flag and has no GPU, time or pixel evidence.
async function dispatch(instanceDormBlocks: boolean) {
  const engine = new NullEngine(), scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  scene.skipFrustumClipping = true;
  engine.getCaps().instancedArrays = true;
  const camera = new FreeCamera("all façades", new Vector3(110, 40, -160), scene);
  camera.setTarget(Vector3.Zero());
  const model = buildArchitectureReality({ scene, buildings: dorms, baseElevation, instanceDormBlocks });
  let draws = 0, submitted = 0, grouped = 0;
  engine.drawElementsType = (_mode, _start, count, instances) => {
    draws++;
    submitted += count / 3 * (instances || 1);
    if (instances && instances > 1) grouped++;
  };
  const render = async (x: number, z: number) => {
    model.update({ x, z }, "high");
    await scene.whenReadyAsync();
    scene.render();
    draws = submitted = grouped = 0;
    scene.render();
    const active = visible(scene);
    assert.equal(submitted, triangles(active));
    assert.equal(new Set(active.map(m => m.parent)).size, 8);
    assert.ok(submitted <= 60_000);
    const near = new Set(active.filter(m => m.metadata.lod === "near").map(m => m.metadata.sourceId));
    return { draws, submitted, grouped, near: near.size };
  };
  try {
    model.setTriangleLimit(60_000);
    const far = await render(-1000, -1000);
    assert.equal(far.submitted, model.metrics.farTriangles);
    const mixed = await render(120, 32);
    return { far, mixed };
  } finally {
    model.dispose();
    assert.equal(scene.meshes.length, 0);
    assert.equal(scene.geometries.length, 0);
    assert.equal(scene.transformNodes.length, 0);
    assert.ok(!scene.materials.some(m => m.metadata?.templateBlock));
    scene.dispose();
    engine.dispose();
  }
}

test("the optional B6 exterior reduces Babylon dispatches and makes near detail affordable", { skip: DORM_COPIES_ENABLED }, async t => {
  const before = await dispatch(false), after = await dispatch(true);
  assert.equal(before.far.grouped, 0);
  assert.equal(before.mixed.near, 0);
  assert.equal(after.far.grouped, 5);
  assert.ok(after.far.draws < before.far.draws && after.far.submitted < before.far.submitted);
  assert.ok(after.mixed.draws < before.mixed.draws && after.mixed.grouped > 0);
  assert.ok(after.mixed.near > 0 && after.mixed.near < dorms.length);
  t.diagnostic(JSON.stringify({ before, after }));
});

test("native instances follow each OSM wall in both levels, with independently movable numbered roots", { skip: DORM_COPIES_ENABLED }, () => {
  const engine = new NullEngine(), scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const model = buildArchitectureReality({ scene, buildings: dorms, baseElevation, instanceDormBlocks: true });
  try {
    const instances = scene.meshes.filter((mesh): mesh is InstancedMesh => mesh instanceof InstancedMesh);
    const sources = new Set(instances.map(instance => instance.sourceMesh));
    assert.equal(sources.size, 10);
    for (const source of sources) {
      assert.equal(source.isVisible, false);
      assert.equal(source.instances.length, dorms.length);
      assert.equal(new Set(source.instances.map(instance => instance.parent)).size, dorms.length);
      assert.ok(source.material?.metadata.simulatedOccupancy && source.material.metadata.nightWindows);
    }
    for (const b of dorms) {
      const owner = model.assetRoots.find(root => root.metadata.sourceId === b.id)!;
      const edges = architectureEdges(b.points), base = buildingBaseHeight(b.points);
      for (const lod of ["near", "far"]) {
        const parts = instances.filter(m => m.parent === owner && m.metadata.lod === lod);
        assert.equal(parts.length, 5);
        for (const m of parts) {
          assert.equal(m.metadata.block, buildingArchitecture(b)?.block);
          assert.equal(m.metadata.sourceId, b.id);
          assert.ok(!m.isPickable && m.getWorldMatrix().determinant() > 0);
          const a = vertex(m, 0), bWorld = vertex(m, 3);
          const n = Vector3.TransformNormal(new Vector3(0,0,-1), m.getWorldMatrix()).normalize();
          const edge = edges.find(e => {
            const distance = (p: Vector3) => (p.x - e.a[0]) * e.nx + (p.z - e.a[1]) * e.nz;
            return Math.abs(distance(a)) < 0.00005 && Math.abs(distance(bWorld)) < 0.00005 &&
              e.nx * n.x + e.nz * n.z > 0.99999;
          });
          assert.ok(edge, m.name);
          assert.ok(Math.abs(a.y - base) < 0.00005 && Math.abs(bWorld.y - base) < 0.00005);
          assert.ok(Math.abs(m.getBoundingInfo().boundingBox.maximumWorld.y - base - b.height) < 0.00005);
        }
        const numbers = owner.getChildMeshes().filter(mesh => mesh.metadata.lod === lod && mesh.metadata.wallNumber);
        assert.equal(numbers.length, 1);
        const sign = numbers[0], uvs = sign.getVerticesData("uv")!;
        assert.equal(sign.metadata.wallNumber, buildingArchitecture(b)?.block);
        assert.ok(uvs.at(-8)! > uvs.at(-6)! && uvs.at(-7)! < uvs.at(-3)!, "upright number faces outward");
        const entry = COMMON_DORM_ENTRANCES.find(e => e.buildingId === b.id)!;
        const left = vertex(sign, sign.getTotalVertices() * 3 - 12);
        const right = vertex(sign, sign.getTotalVertices() * 3 - 9);
        assert.ok(Math.abs((left.x + right.x) / 2 - entry.x - 0.025 * entry.nx) < 0.00005);
        assert.ok(Math.abs((left.z + right.z) / 2 - entry.z - 0.025 * entry.nz) < 0.00005);
        assert.ok(left.y > entry.baseY + entry.rise + 2.65);
      }
    }
    const [a, b] = [...sources][0].instances;
    const before = vertex(a, 0), other = vertex(b, 0);
    const root = model.assetRoots.find(r => r === a.parent)!;
    root.position.x += 3;
    root.computeWorldMatrix(true);
    assert.ok(Math.abs(vertex(a,0).x - before.x - 3) < 0.00005);
    assert.deepEqual(vertex(b, 0), other);
  } finally {
    model.dispose();
    scene.dispose();
    engine.dispose();
  }
});

test("the ordinary world keeps the CAD original, special blocks and 60,000 triangle budget", () => {
  const engine = new NullEngine(), scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const b6 = CAD_BUILDINGS.find(asset => asset.id === "b06")!;
  const root = getWorldAssetRoot(scene, b6.identity, b6.placement.translation);
  const buildings = BUILDINGS.filter(b => !LANDMARK_BUILDING_REPLACEMENTS.has(b.id) && !hasCadBuilding(b.id));
  const model = buildArchitectureReality({ scene, buildings, baseElevation, instanceDormBlocks: true,
    blockSixNumberRoot: root });
  try {
    if (DORM_COPIES_ENABLED) {
      assert.equal(model.metrics.dormitoryInstances, undefined);
      assert.equal(scene.meshes.filter(m => m.metadata?.wallNumber).length, 9);
    } else {
      assert.equal(model.metrics.dormitoryInstances?.buildings, 8);
      assert.equal(model.metrics.dormitoryInstances?.instances, 80);
    }
    assert.ok(model.assetRoots.every(r => !hasCadBuilding(r.metadata.sourceId)));
    assert.equal(root.getChildMeshes().length, 1);
    const sign = root.getChildMeshes()[0];
    assert.equal(sign.metadata.wallNumber, 6);
    assert.equal(sign.getTotalIndices(), 6);
    for (let i = 0; i < 12; i += 3) {
      const p = vertex(sign, i), local = cadWorldToLocal(p, b6.placement);
      assert.ok(p.y > CAD_B6_ENTRY.y + 3);
      const gap = ((local.x - 13.77) * 0.678 + (local.z - 21.943) * 5.527) / Math.hypot(0.678, 5.527);
      assert.ok(Math.abs(gap - 0.025) < 0.00005);
    }
    const special = buildings.filter(b => [11,12].includes(buildingArchitecture(b)?.block ?? 0));
    assert.equal(special.length, 2);
    for (const b of special) {
      const own = scene.meshes.filter(mesh => mesh.metadata.sourceId === b.id);
      assert.ok(own.length > 0 && own.every(mesh => !mesh.metadata.templateBlock && !(mesh instanceof InstancedMesh)));
    }
    model.setTriangleLimit(60_000);
    assert.equal(triangles(visible(scene)), model.metrics.farTriangles);
    for (const b of dorms) {
      model.update(buildingArchitecture(b)!.footprint.center, "high");
      const active = visible(scene);
      assert.ok(triangles(active) <= 60_000);
      if (DORM_COPIES_ENABLED) {
        const own = active.filter(m => m.metadata.sourceId === b.id);
        assert.equal(own.length, 1);
        assert.equal(own[0].metadata.wallNumber, buildingArchitecture(b)!.block);
      } else {
        assert.ok(active.some(m => m.metadata.sourceId === b.id && m.metadata.lod === "near"));
        assert.ok(active.every(m => m.metadata.sourceId !== b.id || m.metadata.lod === "near"));
      }
      assert.ok(active.includes(sign));
    }
    model.setTriangleLimit(model.metrics.farTriangles);
    model.update({ x: 120, z: 32 }, "high");
    assert.equal(triangles(visible(scene)), model.metrics.farTriangles);
  } finally {
    model.dispose();
    assert.equal(root.getChildMeshes().length, 0);
    assert.equal(scene.meshes.length, 0);
    scene.dispose();
    engine.dispose();
  }
});

test("the shared daylight atlas paints a separate number for every block and no lettering in the night mask", () => {
  const engine = new NullEngine(), scene = new Scene(engine);
  const b6 = CAD_BUILDINGS.find(asset => asset.id === "b06")!;
  const root = getWorldAssetRoot(scene, b6.identity, b6.placement.translation);
  const calls: string[][] = [];
  const dormitories = createDormitoryInstances(scene, (_scene, _name, width, height, paint) => {
    const labels: string[] = [];
    paint({
      fillRect(x: number, y: number, w: number, h: number) {
        assert.ok(x >= 0 && y >= 0 && x + w <= width && y + h <= height && w > 0 && h > 0);
      },
      fillText(text: string) { labels.push(text); },
    } as unknown as CanvasRenderingContext2D);
    calls.push(labels);
    return null;
  }, (name, material) => new Batch(name, material, true, false));
  try {
    const sign = dormitories.numberOriginal(root);
    assert.deepEqual(calls, [["2","3","4","5","6","7","8","9","10"], []]);
    sign.dispose();
  } finally {
    dormitories.dispose();
    scene.dispose();
    engine.dispose();
  }
});
