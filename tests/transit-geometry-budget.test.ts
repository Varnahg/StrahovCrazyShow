import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader";
import { Scene } from "@babylonjs/core/scene";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import "@babylonjs/loaders/glTF";
import { createBudgetBus } from "../client/transit-bus-geometry";
import bus from "../shared/data/assets/transit-manifest.json";

// Project the actual native meshes of the pinned GLB and the new bus into
// the same 256-pixel orthographic plane. Scanline coverage ignores lighting.
const width = 256;
function coverage(meshes: Mesh[], yaw: number, elevation: number) {
  const mask = new Uint8Array(width * width);
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  const cosEl = Math.cos(elevation), sinEl = Math.sin(elevation);
  for (const mesh of meshes) {
    const transform = mesh.computeWorldMatrix(true);
    const indices = mesh.getIndices()!, positions = mesh.getVerticesData("position")!;
    const points = Array.from({ length: positions.length / 3 }, (_, i) => {
      const { x, y, z } = Vector3.TransformCoordinates(Vector3.FromArray(positions, i * 3), transform);
      return {
        x: width / 2 + 19 * (x * cos - z * sin),
        y: width / 2 + 19 * ((y - 1.55) * cosEl - (x * sin + z * cos) * sinEl),
      };
    });
    for (let i = 0; i < indices.length; i += 3) {
      const triangle = [points[indices[i]], points[indices[i + 1]], points[indices[i + 2]]];
      const first = Math.ceil(Math.min(...triangle.map(p => p.y)) - 0.5);
      const last = Math.ceil(Math.max(...triangle.map(p => p.y)) - 0.5);
      for (let row = first; row < last; row++) {
        const y = row + 0.5;
        let left = Infinity, right = -Infinity;
        for (let j = 0; j < 3; j++) {
          const a = triangle[j], b = triangle[(j + 1) % 3];
          if ((a.y > y) === (b.y > y)) continue;
          const x = a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y);
          left = Math.min(left, x);
          right = Math.max(right, x);
        }
        mask.fill(1, row * width + Math.ceil(left - 0.5), row * width + Math.ceil(right - 0.5));
      }
    }
  }
  return mask;
}

test("the budget bus preserves the pinned material roles, animated pivots and silhouette", async () => {
  const engine = new NullEngine(), scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const high = readFileSync("public" + bus.model), low = readFileSync("public" + bus.lowModel);
  assert.equal(createHash("sha256").update(high).digest("hex"),
    "bb20d01a96f1aa9e5ca6124363103eabfcbeaffc4fd385cb52b2211f32f85fd8");
  assert.equal(createHash("sha256").update(low).digest("hex"),
    "7a370ea3cb3a2a5270790642ada2553e074a86be5df24054701622ff9bf7aefe");
  const original = await LoadAssetContainerAsync(new Uint8Array(high), scene, { pluginExtension: ".glb" });
  const budget = createBudgetBus(scene);
  try {
    const before = original.meshes.filter((m): m is Mesh => m instanceof Mesh && m.getTotalVertices() > 0);
    assert.equal(before.length, bus.meshCount);
    assert.equal(budget.meshes.length, before.length);
    const source = new Map(before.map(mesh => [mesh.name, mesh]));
    let triangles = 0;
    for (const mesh of budget.meshes) {
      const material = mesh.material as PBRMaterial;
      const id = mesh.name.split(":")[0] + "_" + material.name;
      const reference = source.get(id)!;
      assert.ok(reference, id);
      source.delete(id);
      assert.equal(mesh.sideOrientation, reference.sideOrientation);
      const originalMaterial = reference.material as PBRMaterial;
      assert.ok(material.albedoColor.equalsWithEpsilon(originalMaterial.albedoColor, 1e-6));
      assert.ok(Math.abs(material.roughness! - originalMaterial.roughness!) < 1e-6);
      assert.ok(Math.abs(material.metallic! - originalMaterial.metallic!) < 1e-6);
      assert.equal(material.alpha, originalMaterial.alpha);
      assert.equal(material.backFaceCulling, originalMaterial.backFaceCulling);
      assert.equal(material.twoSidedLighting, originalMaterial.twoSidedLighting);
      const originalBox = reference.getBoundingInfo().boundingBox;
      const reducedBox = mesh.getBoundingInfo().boundingBox;
      assert.ok(Vector3.Distance(reducedBox.minimum, originalBox.minimum) < 0.002, id);
      assert.ok(Vector3.Distance(reducedBox.maximum, originalBox.maximum) < 0.002, id);
      if (material.name === "rubber") {
        const centre = bus.wheelCentres[mesh.name.split(":")[0] as keyof typeof bus.wheelCentres];
        assert.ok(Vector3.Distance(reducedBox.center, Vector3.FromArray(centre)) < 1e-5);
        assert.ok(Math.abs(reducedBox.minimum.y) < 1e-5);
      }
      const positions = mesh.getVerticesData("position")!, normals = mesh.getVerticesData("normal")!;
      const indices = mesh.getIndices()!;
      assert.ok(positions.every(Number.isFinite) && normals.every(Number.isFinite));
      for (let i = 0; i < indices.length; i += 3) {
        const a = Vector3.FromArray(positions, indices[i] * 3);
        const b = Vector3.FromArray(positions, indices[i + 1] * 3);
        const c = Vector3.FromArray(positions, indices[i + 2] * 3);
        const normal = Vector3.FromArray(normals, indices[i] * 3);
        assert.ok(Vector3.Dot(Vector3.Cross(b.subtract(a), c.subtract(a)), normal) > 1e-10);
      }
      triangles += indices.length / 3;
    }
    assert.equal(source.size, 0);
    assert.ok(triangles + 6 <= 1_200);
    let maxMissing = 0, maxAdded = 0;
    for (const elevation of [0.06, 0.4]) {
      for (let step = 0; step < 12; step++) {
        const yaw = step * Math.PI / 6;
        const reference = coverage(before, yaw, elevation);
        const candidate = coverage(budget.meshes, yaw, elevation);
        let pixels = 0, missing = 0, added = 0;
        for (let i = 0; i < reference.length; i++) {
          pixels += reference[i];
          missing += Number(reference[i] > candidate[i]);
          added += Number(reference[i] < candidate[i]);
        }
        assert.ok(pixels > 0);
        maxMissing = Math.max(maxMissing, missing / pixels);
        maxAdded = Math.max(maxAdded, added / pixels);
      }
    }
    console.log("Bus body and geometry masks", { triangles, maxMissing, maxAdded });
    assert.ok(maxMissing < 0.03 && maxAdded < 0.03);
  } finally {
    budget.dispose();
    original.dispose();
    assert.equal(scene.meshes.length, 0);
    assert.equal(scene.materials.length, 0);
    scene.dispose();
    engine.dispose();
  }
});
