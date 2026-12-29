import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { Scene } from "@babylonjs/core/scene";
import { CarTemplates, RaceCar } from "../client/race/car-visual";
import { createCircuit } from "../client/race/track-visual";
import { paintMaterial } from "../client/vehicle-body";
import type { RaceDriver, RaceFrame } from "../shared/race/contract";
import { roadHeight } from "../shared/race/road";
import { GATES, HALF_WIDTH, TRACK } from "../shared/race/track";
import { VEHICLES } from "../shared/vehicle-models";

function fixture(t: TestContext) {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  t.after(() => { scene.dispose(); engine.dispose(); });
  return scene;
}

const driver: RaceDriver = {
  slot: 0, name: "pilot", color: 1, style: "sport", ready: true, lap: 1, nextGate: 1, rank: 1,
  x: 0, z: 0, yaw: 0, vx: 0, vz: 0, speed: 22, steer: .18, progress: 0, charge: 0,
  drifting: false, boosting: false, wrongWay: false, bestMs: null, finishMs: null,
};

test("all four tyre contacts follow local road heights through crossfall, slip and grid positions", t => {
  const scene = fixture(t), templates = new CarTemplates(scene), car = new RaceCar(templates, 0);
  const model = VEHICLES.octavia;
  let pitch = 0, roll = 0, travel = 0, offCentre = 0;
  for (const [i, p] of TRACK.entries()) {
    const side = i % 2 ? 2.25 : -2.25;
    const x = p.x - side * Math.cos(p.yaw), z = p.z + side * Math.sin(p.yaw);
    const yaw = p.yaw + .25 * Math.sin(i / 7);
    car.update({ ...driver, x, z, yaw, progress: p.s }, i, 1 / 60, true);
    const world = car.root.computeWorldMatrix(true);
    const localX = Vector3.TransformNormal(Vector3.Right(), world);
    const localZ = Vector3.TransformNormal(new Vector3(0, 0, 1), world);
    roll = Math.max(roll, Math.abs(localX.y));
    pitch = Math.max(pitch, Math.abs(localZ.y));
    offCentre = Math.max(offCentre, Math.abs(p.y - car.root.position.y));
    let mean = 0;
    for (const [j, wheel] of car.wheels.entries()) {
      const offset = model.wheels[j];
      const height = roadHeight(
        x + offset.x * Math.cos(yaw) + offset.z * Math.sin(yaw),
        z - offset.x * Math.sin(yaw) + offset.z * Math.cos(yaw),
      );
      mean += height / 4;
      const hub = wheel.computeWorldMatrix(true).getTranslation();
      const up = Vector3.TransformNormal(Vector3.Up(), world);
      assert(Math.abs(hub.y - model.wheelRadius * up.y - height) < .00001, `wheel ${j} at ${p.s}`);
      travel = Math.max(travel, Math.abs(wheel.position.y - model.wheelRadius));
    }
    assert(Math.abs(mean - car.root.position.y) < 1e-8);
  }
  assert(pitch > .05 && roll > .05 && travel > .01 && offCentre > .1);
  car.dispose();
  templates.dispose();
});

test("barriers meet the two physics limits at their own ground elevation, including the seam", t => {
  const scene = fixture(t), circuit = createCircuit(scene);
  assert.equal(scene.getMeshByName("race:road"), null);
  assert.equal(scene.getMaterialByName("race:asphalt"), null);
  const vertices = new Set<string>();
  const key = (x: number, y: number, z: number) =>
    [Math.fround(x), Math.fround(y), Math.fround(z)].join("/");
  for (const mesh of scene.meshes) {
    if (!mesh.name.startsWith("race:barrier-")) continue;
    const positions = mesh.getVerticesData("position")!;
    for (let i = 0; i < positions.length; i += 3)
      vertices.add(key(positions[i], positions[i + 1], positions[i + 2]));
  }
  for (const p of TRACK) for (const side of [-HALF_WIDTH, HALF_WIDTH]) {
    const x = p.x - side * Math.cos(p.yaw), z = p.z + side * Math.sin(p.yaw);
    assert(vertices.has(key(x, roadHeight(x, z) + .19, z)), `edge ${side} at ${p.s}`);
  }
  circuit.dispose();
});

test("interpolated cars use their displayed position even if progress stays on the previous gate", t => {
  const scene = fixture(t), templates = new CarTemplates(scene), car = new RaceCar(templates, 0);
  const p = TRACK.find(p => p.x < -370 && p.z > 225)!;
  car.update({ ...driver, x: p.x, z: p.z, yaw: p.yaw }, 0, 0, true);
  car.update({ ...driver, x: p.x + 2, z: p.z, yaw: p.yaw }, 2, 1 / 60, false);
  assert.equal(car.root.position.x, p.x + 1);
  const c = Math.cos(p.yaw), s = Math.sin(p.yaw);
  const mean = VEHICLES.octavia.wheels.reduce((sum, w) =>
    sum + roadHeight(p.x + 1 + w.x * c + w.z * s, p.z - w.x * s + w.z * c) / 4, 0);
  assert(Math.abs(car.root.position.y - mean) < 1e-8);
  car.dispose();
  templates.dispose();
});

test("repeated race overlays keep the existing scene, its meshes and materials intact", t => {
  const scene = fixture(t);
  const native = new Mesh("street", scene);
  native.material = new StandardMaterial("street paint", scene);
  const fleet = paintMaterial(scene, "existing fleet");
  const snapshot = () => [scene.meshes, scene.materials, scene.transformNodes, scene.geometries, scene.textures]
    .map(items => items.map(item => item.uniqueId).sort());
  const before = snapshot();
  const frame: RaceFrame = {
    phase: "running", tick: 1, heat: 1, host: 0, laps: 1, countdown: 0,
    elapsedMs: 0, remainingMs: 0, drivers: [driver],
  };
  for (let round = 0; round < 2; round++) {
    const circuit = createCircuit(scene), templates = new CarTemplates(scene);
    const car = new RaceCar(templates, 0);
    car.update({ ...driver, ...TRACK[0] }, 1, 1 / 60, true);
    if (fleet.diffuseTexture) {
      assert.equal(templates.enamel.diffuseTexture, fleet.diffuseTexture);
      const decals = scene.getMeshByName("race:livery-0")!;
      const uvs = decals.getVerticesData("uv")!;
      assert.equal(uvs.length, 2 * decals.getTotalVertices());
      assert(uvs.every(value => value === 0));
    }
    circuit(frame, 1, round);
    const gate = scene.getMeshByName("race:next-gate")!;
    assert.equal(gate.position.x, GATES[1].x);
    circuit(frame, 0, round);
    assert.equal(gate.isEnabled(), false);
    car.dispose();
    templates.dispose();
    circuit.dispose();
    circuit.dispose();
    assert(!native.isDisposed() && !scene.isDisposed);
    assert.deepEqual(snapshot(), before);
  }
});
