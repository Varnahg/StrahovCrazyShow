import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { Quaternion } from "@babylonjs/core/Maths/math.vector";
import { createTrafficSignals } from "../client/traffic/signals";
import { acquireCarPack, CAR_PACK_MANIFEST } from "../client/car-pack";
import { TransitRenderer } from "../client/transit-renderer";
import { RoadTraffic } from "../shared/traffic/controller";
import { CIRCUITS, TRAFFIC_SIGNS, poseAt, CAR_SIZE } from "../shared/traffic/routes";
import { groundHeight } from "../shared/terrain";
import { streetSurfaceAt } from "../shared/streets";

test("simulated priorities share one mesh, face the approaching driver and match the actual stop lines", t => {
  const engine = new NullEngine(), scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const signals = createTrafficSignals(scene);
  try {
    const mesh = signals.signs;
    assert.equal(mesh.metadata.placement, "game-rule-not-surveyed");
    assert.equal(scene.lights.length, 0);
    assert.equal(scene.textures.length, 0);
    assert.equal(scene.materials.length, 1);
    assert.ok(mesh.getTotalIndices() / 3 < 650);
    const positions = mesh.getVerticesData("position")!, normals = mesh.getVerticesData("normal")!;
    const colors = mesh.getVerticesData("color")!;
    assert.ok(positions.every(Number.isFinite) && normals.every(Number.isFinite));
    for (const sign of TRAFFIC_SIGNS) {
      const x = sign.signX, z = sign.signZ;
      assert.ok((z - sign.z) * sign.dx - (x - sign.x) * sign.dz > sign.width / 2);
      let front = 0, back = 0, ink = 0;
      for (let i = 0; i < positions.length; i += 3) {
        const u = positions[i], v = positions[i + 2], h = positions[i + 1] - groundHeight(u, v);
        if (h > 0 && h < 0.04) {
          assert.ok(streetSurfaceAt(u, v));
          assert.ok(normals[i + 1] > 0.95);
        }
        if (h < 1.65 || Math.hypot(u - x, v - z) > 0.6) continue;
        const dot = -normals[i] * sign.dx - normals[i + 2] * sign.dz;
        const r = Math.round(colors[4 * i / 3] * 255);
        if (dot > 0.99 && r === (sign.priority === "main" ? 255 : 226)) front++;
        if (dot < -0.99 && r === 147) back++;
        if (dot > 0.99 && r === 255) ink++;
      }
      assert.ok(front && back, sign.source);
      if (sign.priority === "stop") assert.ok(ink > 90, "all STOP strokes");
    }
    for (const route of CIRCUITS) for (const c of route.controls) {
      if (c.priority !== "stop") continue;
      const sign = c.sign!, p = poseAt(route, c.line);
      const gap = (sign.x - p.x) * sign.dx + (sign.z - p.z) * sign.dz - sign.setback - CAR_SIZE.z / 2;
      assert.ok(gap > 0.2 && gap < 0.5);
    }
    t.diagnostic(TRAFFIC_SIGNS.length + " signs and road paint, " + mesh.getTotalIndices() / 3 + " triangles");
  } finally {
    signals.dispose();
    assert.equal(scene.meshes.length + scene.materials.length + scene.geometries.length, 0);
    scene.dispose();
    engine.dispose();
  }
});

test("observers entering range in opposite orders agree on paint, signals keep flashing without re-posing a stopped car", async t => {
  const engine = new NullEngine(), scene = new Scene(engine);
  engine.getCaps().instancedArrays = true;
  scene.useRightHandedSystem = true;
  scene.useDelayedTextureLoading = true;
  scene.texturesEnabled = false;
  const assetSources = Object.fromEntries(CAR_PACK_MANIFEST.lods.map(lod =>
    [lod.level, new Uint8Array(readFileSync("public" + lod.url))]));
  const owner = await acquireCarPack(scene, { assetSources });
  const rig = t.mock.method(owner.pack, "createRig");
  const roads = new RoadTraffic();
  roads.setRemote(true);
  let reads = 0;
  const renderer = new TransitRenderer(scene, (x, z) => { reads++; return groundHeight(x, z); }, true, roads);
  try {
    await renderer.ready;
    assert.equal(renderer.error, undefined);
    const now = 720 * Math.round(Date.UTC(2026, 11, 29, 17) / 720);
    const first = Math.round(CIRCUITS[0].entry.line * 1000);
    const second = Math.round(CIRCUITS[1].controls[0].line * 1000);
    const packet = [now, first, -1, second, -1, -1, 0, -1, 0];
    assert.ok(roads.receive(packet));
    const [a, b] = roads.sample(now).map(car => car.position);
    const middle = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, y: 0 };
    const away = { x: 400, z: -250, y: 0 };
    const view = (player: typeof a, time = now) => renderer.update({ player, now: time, quality: "low", dt: 1 / 60 });
    view(a);
    assert.equal(renderer.counts.cars, 1);
    const rear = scene.meshes.find(m => m.name.endsWith(":0:brake"))!;
    const turn = scene.meshes.find(m => m.name.endsWith(":0:turn"))!;
    assert.ok(rear.isVisible && turn.isVisible);
    assert.ok(turn.position.x > 0, "left turn in the +Z-forward right-handed model");
    const before = reads;
    const spin = t.mock.method(Quaternion, "RotationYawPitchRollToRef");
    view(a, now + 380);
    assert.equal(reads, before);
    assert.equal(spin.mock.callCount(), 0);
    assert.ok(rear.isVisible && !turn.isVisible);
    view(middle);
    assert.equal(renderer.counts.cars, 2);
    view(away);
    assert.equal(renderer.counts.cars, 0);
    assert.ok(rear.isDisposed() && turn.isDisposed());
    view(b);
    view(middle);
    const created = rig.mock.calls.map(call => call.arguments.slice(0, 2));
    assert.equal(created.length, 4);
    assert.notEqual(created[0][1], created[1][1]);
    assert.deepEqual(created.slice(0, 2), created.slice(2).reverse());
    assert.ok(roads.receive([now + 400, first + 100, 100, second, -1, -1, 0, -1, 0]));
    const stopped = reads;
    view(middle, now + 430);
    assert.ok(reads > stopped && spin.mock.callCount() > 0);
    assert.equal(scene.meshes.find(m => m.name.endsWith(":0:brake"))!.isVisible, false);
  } finally {
    renderer.dispose();
    renderer.dispose();
    owner.release();
    assert.equal(scene.meshes.length + scene.geometries.length + scene.transformNodes.length, 0);
    assert.equal(scene.materials.length, 0);
    scene.dispose();
    engine.dispose();
  }
});
