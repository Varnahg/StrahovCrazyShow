import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Viewport } from "@babylonjs/core/Maths/math.viewport";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Scene } from "@babylonjs/core/scene";
import { RaceRenderer } from "../client/race/renderer";
import { CarTemplates, RaceCar } from "../client/race/car-visual";
import type { RaceDriver, RaceFrame } from "../shared/race/contract";
import { RACE_TRACKS, raceTrack, type RaceTrack } from "../shared/race/route-catalog";
import { HALF_WIDTH } from "../shared/race/track";
import { roadHeight } from "../shared/race/road";

function fixture(t: TestContext) {
  const engine = new NullEngine({
    renderWidth: 1280, renderHeight: 720, textureSize: 512, deterministicLockstep: false, lockstepMaxSteps: 4,
  });
  const scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const camera = new UniversalCamera("follow", new Vector3(134, 2, 8), scene);
  camera.minZ = .08;
  scene.activeCamera = camera;
  const renderer = new RaceRenderer({ camera, canLook: () => true, isolate() {}, prepare() {}, draw() {} });
  t.after(() => { renderer.dispose(); scene.dispose(); engine.dispose(); });
  return { scene, renderer, camera };
}

function driver(course: RaceTrack, s: number): RaceDriver {
  const { x, z, yaw, s: progress } = course.sampleTrack(s);
  return { slot: 0, name: "Pilot", color: 2, style: "club", ready: true, x, z, yaw, progress,
    vx: 0, vz: 0, speed: 0, steer: 0, drifting: false, charge: 0, boosting: false, lap: 1,
    nextGate: course.gates.length - 1, wrongWay: false, rank: 1, bestMs: null, finishMs: null };
}

function frame(trackId?: number): RaceFrame {
  return { heat: 1, tick: 1, phase: "running", trackId, host: 0, laps: 3, countdown: 0,
    elapsedMs: 0, remainingMs: 3000, drivers: [driver(raceTrack(trackId), -5)] };
}

test("switching circuits replaces the actual rails, lights and markers and restores the campus in the lobby", t => {
  const { scene, renderer, camera } = fixture(t);
  const pole = new TransformNode("world-asset:outdoor:node/4002100657", scene);
  const near = new Mesh("near", scene), far = new Mesh("far", scene), hidden = new Mesh("hidden", scene);
  near.parent = far.parent = hidden.parent = pole;
  far.setEnabled(false);
  hidden.isVisible = false;
  const bridge = new TransformNode("world-asset:building:osm:way:49379059", scene);
  const before = camera.position.clone();
  const snapshot = () => [scene.meshes, scene.transformNodes, scene.materials, scene.geometries, scene.textures]
    .map(items => items.map(item => item.uniqueId).sort());
  const original = snapshot();
  const mesh = (name: string) => scene.getMeshByName("race:" + name)!;
  const key = (x: number, y: number, z: number) => [x, y, z].map(Math.fround).join("/");
  for (const id of [undefined, 2, 1, 3, 4, 0]) {
    const course = raceTrack(id);
    const current = frame(id);
    const old = scene.meshes.filter(m => m.name.startsWith("race:"));
    renderer.render(current, 0, 1 / 60, false);
    assert.ok(old.every(m => m.isDisposed()));
    assert.equal(scene.getMeshByName("cockpit:dash"), null);
    assert.ok(!mesh("drift").isEnabled());
    assert.equal(bridge.isEnabled(), course.id !== 0);
    const visible = id !== 2 && id !== 3;
    assert.equal(near.isVisible, visible);
    assert.equal(far.isVisible, visible);
    assert.ok(!hidden.isVisible);
    near.setEnabled(!near.isEnabled());
    far.setEnabled(!far.isEnabled());
    assert.equal((near.isEnabled() ? near : far).isVisible, visible);
    const gate = course.gates.at(-1)!;
    assert.deepEqual(mesh("next-gate").position.asArray(), [gate.x, gate.y, gate.z]);
    assert.equal(mesh("next-gate").rotation.y, gate.yaw);
    const start = course.track[0];
    const lamp = mesh("signal-2").getVerticesData("position")!;
    assert.ok(Math.hypot(lamp[0] - start.x, lamp[1] - start.y - 4.94, lamp[2] - start.z) < .23);
    const rails = scene.meshes.filter(m => m.name.startsWith("race:barrier-"));
    assert.equal(rails.length, Math.ceil(course.track.length / 96));
    const vertices = new Set<string>();
    for (const rail of rails) {
      const positions = rail.getVerticesData("position")!;
      for (let i = 0; i < positions.length; i += 3)
        vertices.add(key(positions[i], positions[i + 1], positions[i + 2]));
    }
    for (const p of course.track) for (const side of [-HALF_WIDTH, HALF_WIDTH]) {
      const x = p.x - side * Math.cos(p.yaw), z = p.z + side * Math.sin(p.yaw);
      assert.ok(vertices.has(key(x, roadHeight(x, z) + .19, z)), "rail " + id + " at " + p.s);
    }
    current.drivers[0].drifting = true;
    current.drivers[0].nextGate = 0;
    renderer.render(current, 0, 1 / 60, true);
    assert.equal(mesh("barrier-0"), rails[0]);
    assert.ok(!mesh("next-gate").isEnabled() && mesh("drift").isEnabled());
  }
  renderer.render({ ...frame(2), phase: "lobby" }, 0, .05, false);
  assert.deepEqual(snapshot(), original);
  assert.ok(camera.position.equals(before) && near.isVisible && far.isVisible && !hidden.isVisible);
  renderer.render(frame(3), 0, .05, true);
  assert.ok(!near.isVisible);
  renderer.dispose();
  assert.deepEqual(snapshot(), original);
  assert.ok(camera.position.equals(before) && near.isVisible && far.isVisible && !hidden.isVisible);
});

test("chase projection stays inside the selected bend and keeps the right edge on the right", t => {
  const { renderer, camera } = fixture(t);
  const viewport = new Viewport(0, 0, 1280, 720);
  for (const course of RACE_TRACKS) {
    const current = frame(course.id);
    current.tick = course.track.length;
    for (const p of course.track) {
      const rear = course.sampleTrack(p.s - 7.45 * Math.cos(.305));
      if (p.s > 0 && Math.cos(p.yaw - rear.yaw) > .98) continue;
      current.drivers[0] = driver(course, p.s);
      // Independent static camera poses, with no interpolation from another bend.
      current.tick--;
      renderer.render(current, 0, 1 / 60, false);
      const eye = camera.position;
      assert.ok(Math.hypot(eye.x - rear.x, eye.z - rear.z) < HALF_WIDTH - camera.minZ,
        "chase eye " + course.id + " at " + p.s);
      const view = camera.getViewMatrix(true).multiply(camera.getProjectionMatrix(true));
      const project = (side: number) => Vector3.Project(new Vector3(
        p.x - side * Math.cos(p.yaw), p.y + .78, p.z + side * Math.sin(p.yaw)),
      Matrix.IdentityReadOnly, view, viewport);
      const centre = project(0);
      assert.ok(centre.x > 0 && centre.x < 1280 && centre.y > 0 && centre.y < 720);
      assert.ok(project(1).x > project(-1).x + 50, "direction " + course.id + " at " + p.s);
    }
  }
});

test("vehicle progress interpolates through the finish in either direction at each lap length", t => {
  const { scene } = fixture(t);
  const templates = new CarTemplates(scene);
  for (const course of RACE_TRACKS) {
    const car = new RaceCar(templates, 0, course.length);
    for (const sign of [-1, 1]) {
      car.update(driver(course, sign * .6), 0, 0, true);
      car.update(driver(course, -sign * .6), 3, 1 / 60, false);
      assert.ok(Math.abs(course.sampleTrack(car.progress).s - course.sampleTrack(sign * .2).s) < 1e-6);
    }
    car.dispose();
  }
  templates.dispose();
});
