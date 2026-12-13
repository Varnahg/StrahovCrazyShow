import assert from "node:assert/strict";
import test from "node:test";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Scene } from "@babylonjs/core/scene";
import { createOutdoorArtifacts } from "../client/outdoor-artifacts";
import { outdoorBudgetParts, OUTDOOR_PROXY_DISTANCE_METRES } from "../client/outdoor-budget-geometry";
import { buildOutdoorWorldPlan } from "../shared/outdoor-world";
import type { OutdoorArtifactPart } from "../shared/outdoor-artifacts";

class TriangleEngine extends NullEngine {
  drawn = 0;
  override drawElementsType(...args: Parameters<NullEngine["drawElementsType"]>) {
    this.drawn += args[2] * (args[3] ?? 1) / 3;
    return super.drawElementsType(...args);
  }
}

const triangleCount = (parts: OutdoorArtifactPart[]) =>
  parts.reduce((sum, part) => sum + part.indices.length / 3, 0);

function bounds(parts: OutdoorArtifactPart[]) {
  const result = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (const part of parts) for (const index of part.indices) for (let k = 0; k < 3; k++) {
    const p = part.positions[index * 3 + k];
    result[k] = Math.min(result[k], p);
    result[k + 3] = Math.max(result[k + 3], p);
  }
  return result;
}

test("the complete distant catalog preserves 202 source identities, bounds and materials", () => {
  const plan = buildOutdoorWorldPlan(), baseline = plan.parts.filter(p => p.lod !== "near");
  const sourceColliders = JSON.stringify(plan.colliders);
  const reduced = outdoorBudgetParts(plan);
  assert.equal(new Set(reduced.map(part => part.artifactId)).size, 202);
  assert.equal(triangleCount(baseline), 58_076);
  assert(triangleCount(reduced) < 40_000);
  for (const part of reduced) {
    assert.ok(part.indices.length > 0 && part.indices.length % 3 === 0);
    assert.equal(part.positions.length, part.normals.length);
    assert.equal(part.uvs.length * 3, part.positions.length * 2);
    assert.ok(part.positions.every(Number.isFinite));
    assert.ok(part.normals.every(Number.isFinite));
    assert.ok(part.indices.every(i => i >= 0 && i < part.positions.length / 3));
  }
  for (const artifact of plan.artifacts) {
    const before = baseline.filter(p => p.artifactId === artifact.id);
    const after = reduced.filter(p => p.artifactId === artifact.id);
    assert(triangleCount(after) < triangleCount(before), artifact.id + " has a cheaper base");
    assert.deepEqual(new Set(after.map(p => p.material)), new Set(before.map(p => p.material)));
    assert.deepEqual(bounds(after), bounds(before), artifact.id + " source bounds");
  }
  assert.equal(triangleCount(reduced.filter(p => p.artifactId === "petrin-tower")), 4_284);
  assert.equal(triangleCount(reduced.filter(p => p.artifactId === "punk-tractor")), 3_320);
  assert.equal(JSON.stringify(plan.colliders), sourceColliders);
});

test("a distant lookout draws its complete cheaper geometry and restores the original with hysteresis", async () => {
  const engine = new TriangleEngine(), scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const plan = buildOutdoorWorldPlan(), tower = plan.artifacts.find(artifact => artifact.id === "petrin-tower")!;
  const original = plan.parts.filter(part => part.artifactId === tower.id);
  const summary = { artifactCount: 1, colliderCount: 0, triangleCount: 10_368, byKind: { tower: 1 } };
  const controller = createOutdoorArtifacts(scene, {
    parts: original, artifacts: [tower], colliders: [], audit: [], stats: summary,
  }, true);
  const meshBounds = bounds(original);
  const camera = new FreeCamera("lookout camera", new Vector3(tower.x - 240, meshBounds[1] + 30, tower.z + 60), scene);
  camera.setTarget(new Vector3(tower.x, meshBounds[1] + 30, tower.z));
  scene.activeCamera = camera;
  new HemisphericLight("day", Vector3.Up(), scene);
  const root = controller.assetRoots[0], draw = async (count: number, lod: "far" | "both") => {
    for (let i = 0; i < 3; i++) {
      engine.drawn = 0;
      scene.render();
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(engine.drawn, count);
    assert.equal(controller.stats.enabledTriangles, count);
    assert.equal(controller.stats.visibleArtifacts, 1);
    assert(root.isEnabled());
    const active = controller.meshes.filter(mesh => mesh.isEnabled());
    assert(active.every(mesh => mesh.parent === root && mesh.metadata.lod === lod));
    assert(active.every(mesh => mesh.metadata.sourceId === tower.osmId && mesh.metadata.provenance === tower));
  };
  const radius = Math.hypot(Math.max(tower.x - meshBounds[0], meshBounds[3] - tower.x),
    Math.max(tower.z - meshBounds[2], meshBounds[5] - tower.z));
  const threshold = OUTDOOR_PROXY_DISTANCE_METRES + radius;
  const update = (distance: number) => controller.update(tower.x + distance, tower.z, "high");
  try {
    update(500);
    const material = controller.meshes.find(m => m.metadata.lod === "far" && m.material!.name.endsWith("outdoor-ivory"))!.material;
    await draw(4_284, "far");
    update(threshold - 1);
    assert(controller.meshes.some(m => m.isEnabled() && m.material === material));
    await draw(10_368, "both");
    update(threshold + 3);
    await draw(10_368, "both");
    update(threshold + 9);
    await draw(4_284, "far");
    camera.position.set(tower.x - 100, meshBounds[1] + 30, tower.z);
    update(500);
    assert.equal(controller.stats.enabledTriangles, 10_368);
    controller.dispose();
    controller.dispose();
    update(1);
    assert.equal(scene.meshes.length, 0);
    assert.equal(controller.stats.enabledTriangles, 0);
    assert.equal(controller.stats.visibleArtifacts, 0);
    assert(root.isDisposed());
  } finally {
    controller.dispose();
    scene.dispose();
    engine.dispose();
  }
});

test("the optimized full renderer keeps spatial bases and retains the original near-detail distance", () => {
  const engine = new NullEngine(), scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const plan = buildOutdoorWorldPlan();
  const controller = createOutdoorArtifacts(scene, plan, true);
  try {
    controller.update(-10_000, -10_000, "high");
    assert.equal(controller.stats.visibleArtifacts, 202);
    assert.equal(controller.stats.enabledTriangles, triangleCount(outdoorBudgetParts(plan)));
    assert.ok(controller.assetRoots.every(root => root.isEnabled()));
    assert.ok(controller.meshes.filter(mesh => mesh.isEnabled()).every(mesh => mesh.metadata.lod === "far"));
    const partitionedFences = controller.meshes.filter(mesh =>
      mesh.metadata.lod === "far" && mesh.metadata.artifactKind === "fence" && mesh.subMeshes.length > 1);
    assert.ok(partitionedFences.length > 0);
    for (const mesh of partitionedFences) {
      assert.equal(mesh.subMeshes.reduce((sum, sub) => sum + sub.indexCount, 0), mesh.getTotalIndices());
      assert.equal(mesh.metadata.staticSubmeshChunks?.cellSizeMetres, 32);
    }
    const bench = plan.artifacts.find(artifact => artifact.kind === "bench")!;
    const active = () => controller.meshes.filter(mesh => mesh.metadata.artifactId === bench.id && mesh.isEnabled());
    controller.update(bench.x + 113, bench.z, "high");
    assert.ok(active().length > 0 && active().every(mesh => mesh.metadata.lod === "both"));
    controller.update(bench.x, bench.z, "high");
    assert(active().some(mesh => mesh.metadata.lod === "near"));
    assert(active().every(mesh => mesh.metadata.lod !== "far"));
    scene.dispose();
    assert(controller.assetRoots.every(root => root.isDisposed()));
    assert.equal(controller.stats.enabledMeshes, 0);
  } finally {
    controller.dispose();
    scene.dispose();
    engine.dispose();
  }
});
