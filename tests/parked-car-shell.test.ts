import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { loadCar } from "../client/assets";
import { acquireCarPack, CAR_PACK_MANIFEST } from "../client/car-pack";
import { CAR_PAINT_COLOR_BUFFER } from "../client/car-paint-instances";
import { shadowCasterKind } from "../client/cinematic";
import { SceneFrameMetrics } from "../client/scene-frame-metrics";
import { PARKING_SLOTS, groundHeight } from "../shared/terrain";
import { groundRotation } from "../shared/terrain-entities";
import { VEHICLE_WHEELS } from "../shared/vehicle";

class ParkingEngine extends NullEngine {
  triangles = 0;
  maxInstances = 0;
  override unbindInstanceAttributes() {}
  override drawElementsType(...args: Parameters<NullEngine["drawElementsType"]>) {
    const instances = args[3] || 1;
    this.triangles += args[2] * instances / 3;
    this.maxInstances = Math.max(this.maxInstances, instances);
  }
}

async function setup(instanced: boolean) {
  const engine = new ParkingEngine();
  engine.getCaps().instancedArrays = instanced;
  const scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  scene.useDelayedTextureLoading = true;
  scene.texturesEnabled = false;
  const assetSources = Object.fromEntries(CAR_PACK_MANIFEST.lods.map(lod =>
    [lod.level, new Uint8Array(readFileSync("public" + lod.url))]));
  const owner = await acquireCarPack(scene, { assetSources });
  return { scene, engine, owner };
}

function visibleParts(root: TransformNode) {
  return root.getChildMeshes().filter((mesh): mesh is InstancedMesh =>
    mesh instanceof InstancedMesh && mesh.metadata?.kind === "vehicle-part");
}

for (const instanced of [true, false]) {
  test(`all 24 budget shells share geometry and submit one copy per bay, instancing=${instanced}`, async () => {
    const { scene, engine, owner } = await setup(instanced);
    const models = await loadCar(scene, { parkingLod: "budget" });
    const camera = new FreeCamera("all bays", new Vector3(0, 480, -5), scene);
    camera.setTarget(Vector3.Zero());
    camera.maxZ = 1000;
    camera.fov = 1.5;
    scene.activeCamera = camera;
    new HemisphericLight("daylight", Vector3.Up(), scene);
    const metrics = new SceneFrameMetrics(scene, camera, { current: 0 }, true);
    try {
      assert.equal(models.parkingRoots.size, 24);
      assert.ok(visibleParts(models.car).every(m => m.sourceMesh.metadata.lod === "near"));
      assert.ok(visibleParts(models.parked).every(m => m.sourceMesh.metadata.lod === "near"));
      models.parked.setEnabled(false);
      models.updateLighting(1);
      const palette = new Set<string>();
      const geometries = new Map<string, number>();
      let total = 0;
      for (const slot of PARKING_SLOTS) {
        const root = models.parkingRoots.get(slot.id)!;
        const rotation = groundRotation(slot.x, slot.z, slot.yaw);
        assert.deepEqual(root.rotationQuaternion!.asArray(), [rotation.x, rotation.y, rotation.z, rotation.w]);
        assert.deepEqual(root.position.asArray(),
          [slot.x, groundHeight(slot.x, slot.z) + CAR_PACK_MANIFEST.groundOriginOffset, slot.z]);
        const parts = visibleParts(root);
        assert.equal(parts.length, CAR_PACK_MANIFEST.lods[2].parts);
        let triangles = 0;
        for (const part of parts) {
          const source = part.sourceMesh;
          assert.equal(source.metadata.lod, "budget");
          assert.equal(source, part.getLOD(camera));
          assert.equal(source.metadata.partId, part.metadata.partId);
          const id = source.geometry!.uniqueId;
          const key = part.metadata.partId;
          if (geometries.has(key)) assert.equal(geometries.get(key), id);
          else geometries.set(key, id);
          triangles += source.getTotalIndices() / 3;
          const material = part.material as PBRMaterial;
          if (material.metadata.vehiclePaint) {
            const shade = instanced
              ? part.instancedBuffers[CAR_PAINT_COLOR_BUFFER].asArray().slice(0, 3)
              : material.albedoColor.asArray();
            palette.add(shade.join(","));
          }
          if (material.metadata.vehicleLensRole)
            assert.deepEqual(material.emissiveColor.asArray(), [0, 0, 0]);
          if (material.metadata.vehicleGlass) assert.equal(material.alpha, 0.34);
          if (key.endsWith(":rubber")) {
            const wheel = VEHICLE_WHEELS[part.metadata.wheelIndex];
            assert.ok(part.parent);
            assert.deepEqual((part.parent as TransformNode).position.asArray(), [wheel.x, 0.36, wheel.z]);
            assert.ok(Math.abs(source.getBoundingInfo().boundingBox.minimum.y + 0.34) < 1e-6);
          }
        }
        assert.ok(triangles <= 1_250);
        total += triangles;
      }
      assert.equal(palette.size, 6);
      assert.equal(geometries.size, 26);
      assert.ok(total <= 30_000);
      for (const quality of ["low", "high", "medium"]) {
        models.setQuality(quality);
        for (const root of models.parkingRoots.values()) {
          const casters = root.getChildMeshes().filter(m => shadowCasterKind(m));
          assert.equal(casters.length, quality === "low" ? 5 : 23);
          assert.ok(casters.every(m => Boolean(m.metadata.shadowProxy) === (quality === "low")));
        }
        for (let frame = 0; frame < 12; frame++) {
          engine.triangles = engine.maxInstances = 0;
          metrics.startColorFrame();
          scene.render();
          metrics.finishColorFrame(true);
          if (engine.triangles === total) break;
          await new Promise<void>(resolve => setImmediate(resolve));
        }
        assert.equal(engine.triangles, total);
        assert.equal(engine.maxInstances, instanced ? 24 : 1);
        const submission = metrics.snapshot(0, 0).geometry.colorSubmission!;
        assert.equal(submission.triangles, total);
        assert.equal(submission.models.length, 1);
        assert.equal(submission.models[0].model, CAR_PACK_MANIFEST.assetId);
        assert.equal(submission.models[0].lod, "budget");
      }
      console.log("Parking colour submissions", { instanced, total, perBay: total / 24 });
    } finally {
      metrics.dispose();
      models.dispose();
      owner.release();
      assert.equal(scene.meshes.length, 0);
      assert.equal(scene.geometries.length, 0);
      assert.equal(scene.transformNodes.length, 0);
      assert.equal(scene.materials.length, 0);
      assert.ok(scene.textures.every(texture => texture === scene.environmentBRDFTexture));
      scene.dispose();
      engine.dispose();
    }
  });
}

// CPU witness of geometry coverage. No dependence on source triangle order,
// lighting, transparency sorting or the renderer's selection diagnostics.
const side = 256;
function mask(root: TransformNode, yaw: number, elevation: number) {
  const result = new Uint8Array(side * side);
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  for (const mesh of visibleParts(root)) {
    const transform = mesh.computeWorldMatrix(true);
    const indices = mesh.getIndices()!, coordinates = mesh.getVerticesData("position")!;
    const x = new Float32Array(coordinates.length / 3), y = new Float32Array(x.length);
    for (let i = 0; i < x.length; i++) {
      const p = Vector3.TransformCoordinates(Vector3.FromArray(coordinates, i * 3), transform);
      x[i] = side / 2 + 56 * (p.x * cos - p.z * sin);
      y[i] = side / 2 + 56 * ((p.y - 0.8) * Math.cos(elevation) -
        (p.x * sin + p.z * cos) * Math.sin(elevation));
    }
    const edge = (a: number, b: number, px: number, py: number) =>
      (x[b] - x[a]) * (py - y[a]) - (y[b] - y[a]) * (px - x[a]);
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i], b = indices[i + 1], c = indices[i + 2];
      const sign = Math.sign(edge(a, b, x[c], y[c]));
      if (!sign) continue;
      const x0 = Math.floor(Math.min(x[a], x[b], x[c])), x1 = Math.ceil(Math.max(x[a], x[b], x[c]));
      const y0 = Math.floor(Math.min(y[a], y[b], y[c])), y1 = Math.ceil(Math.max(y[a], y[b], y[c]));
      for (let py = y0; py < y1; py++) {
        for (let px = x0; px < x1; px++) {
          if (sign * edge(a, b, px + 0.5, py + 0.5) >= 0 &&
              sign * edge(b, c, px + 0.5, py + 0.5) >= 0 &&
              sign * edge(c, a, px + 0.5, py + 0.5) >= 0)
            result[py * side + px] = 1;
        }
      }
    }
  }
  return result;
}

test("the 3D shell preserves the source silhouette from 24 independent views", async () => {
  const { owner, scene, engine } = await setup(false);
  const original = owner.pack.createRig("original", undefined, false, "far");
  const reduced = owner.pack.createRig("reduced", undefined, false, "budget");
  try {
    let maxMissing = 0, maxAdded = 0;
    for (const mesh of visibleParts(reduced.root)) {
      const positions = mesh.getVerticesData("position")!, normals = mesh.getVerticesData("normal")!;
      assert.ok(positions.every(Number.isFinite) && normals.every(Number.isFinite));
      const indices = mesh.getIndices()!;
      for (let i = 0; i < indices.length; i += 3) {
        const a = Vector3.FromArray(positions, indices[i] * 3);
        const b = Vector3.FromArray(positions, indices[i + 1] * 3);
        const c = Vector3.FromArray(positions, indices[i + 2] * 3);
        const facing = Vector3.Cross(b.subtract(a), c.subtract(a));
        assert.ok(Vector3.Dot(facing, Vector3.FromArray(normals, indices[i] * 3)) > 1e-10);
      }
    }
    for (const elevation of [0.06, 0.4]) {
      for (let step = 0; step < 12; step++) {
        const yaw = step * Math.PI / 6;
        const before = mask(original.root, yaw, elevation);
        const after = mask(reduced.root, yaw, elevation);
        let source = 0, missing = 0, added = 0;
        for (let i = 0; i < before.length; i++) {
          source += before[i];
          missing += Number(before[i] > after[i]);
          added += Number(before[i] < after[i]);
        }
        assert.ok(source > 0);
        maxMissing = Math.max(maxMissing, missing / source);
        maxAdded = Math.max(maxAdded, added / source);
      }
    }
    console.log("Parking geometry masks", { maxMissing, maxAdded });
    assert.ok(maxMissing < 0.05 && maxAdded < 0.05);
  } finally {
    original.dispose();
    reduced.dispose();
    owner.release();
    scene.dispose();
    engine.dispose();
  }
});
