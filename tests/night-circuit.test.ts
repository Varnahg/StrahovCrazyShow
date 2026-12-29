import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { Ray } from "@babylonjs/core/Culling/ray";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Viewport } from "@babylonjs/core/Maths/math.viewport";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Scene } from "@babylonjs/core/scene";
import { at, createCircuit } from "../client/race/track-visual";
import { DriverCockpit } from "../client/vehicle-cockpit";
import type { RaceFrame } from "../shared/race/contract";
import { roadHeight } from "../shared/race/road";
import { GATES, HALF_WIDTH, TRACK, TRACK_LENGTH } from "../shared/race/track";
import { VEHICLES } from "../shared/vehicle-models";

const frame: RaceFrame = {
  phase: "running", heat: 1, tick: 1, laps: 1, host: 0, countdown: 0,
  elapsedMs: 0, remainingMs: 1000, drivers: [],
};

function fixture(t: TestContext) {
  const engine = new NullEngine({
    renderWidth: 1280, renderHeight: 720, textureSize: 512, deterministicLockstep: false, lockstepMaxSteps: 4,
  });
  const scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const circuit = createCircuit(scene);
  t.after(() => { circuit.dispose(); scene.dispose(); engine.dispose(); });
  const mesh = scene.getMeshByName("race:reflectors")!;
  const faces = () => {
    const positions = mesh.getVerticesData("position")!, colors = mesh.getVerticesData("color")!;
    return Array.from({ length: mesh.getTotalVertices() / 4 }, (_, i) => {
      const a = Vector3.FromArray(positions, i * 12), c = Vector3.FromArray(positions, i * 12 + 6);
      return { a, c, center: Vector3.Center(a, c), rgb: Color3.FromArray(colors, i * 16).toHexString() };
    });
  };
  return { scene, circuit, mesh, faces };
}

test("dusk changes only the reflective paint without waiting for a gate or signal change", t => {
  const { scene, circuit, mesh } = fixture(t);
  const paint = mesh.material as StandardMaterial;
  assert.equal(paint.disableLighting, false);
  assert.equal(paint.useEmissiveAsIllumination, false);
  assert.equal(mesh.useVertexColors, true);
  assert.equal(mesh.isWorldMatrixFrozen, true);
  assert.equal(scene.lights.length, 0);
  circuit(frame, 1);
  const others = () => scene.materials.filter(m => m !== paint).map(m => (m as StandardMaterial).emissiveColor.asArray());
  const before = others();
  assert.equal(paint.emissiveColor.r, 0);
  circuit(frame, 1, .5);
  const dusk = paint.emissiveColor.r;
  circuit(frame, 1, 1);
  const night = paint.emissiveColor.r;
  assert(dusk > 0 && dusk < night && night >= .8 && night <= 1);
  assert.deepEqual(paint.emissiveColor.asArray(), [night, night, night]);
  circuit(frame, 1, 1.5);
  assert.equal(paint.emissiveColor.r, night);
  assert.deepEqual(others(), before);
  for (const daylight of [0, -1, NaN, undefined]) {
    circuit(frame, 1, 1);
    circuit(frame, 1, daylight);
    assert.deepEqual(paint.emissiveColor.asArray(), [0, 0, 0]);
  }
});

test("paired reflectors follow the two road edges and warn on the outside of bends", t => {
  const { scene, circuit, faces } = fixture(t);
  circuit(frame, 1, 1);
  const plates = faces().filter(({ a, c }) => Math.abs(c.y - a.y - .24) < .001 &&
    Math.abs(Math.hypot(c.x - a.x, c.z - a.z) - .18) < .001);
  assert.equal(plates.length, TRACK.length);
  assert(2 * TRACK_LENGTH / TRACK.length <= 4);
  const start = TRACK[0];
  const vehicle = new TransformNode("car", scene);
  vehicle.position.set(start.x, start.y, start.z);
  vehicle.rotationQuaternion = Quaternion.RotationYawPitchRoll(start.yaw, 0, 0);
  const camera = new UniversalCamera("driver", Vector3.Zero(), scene);
  const cockpit = new DriverCockpit(vehicle, VEHICLES.octavia, true);
  cockpit.update(camera, { speed: 0, steering: 0 });
  const transform = camera.getViewMatrix(true).multiply(camera.getProjectionMatrix(true));
  const project = (v: Vector3) => Vector3.Project(v, Matrix.IdentityReadOnly, transform, new Viewport(0, 0, 1280, 720));
  for (let i = 0; i < TRACK.length; i += 2) for (const side of [-1, 1]) {
    const p = TRACK[i], [x, , z] = at(p, side * (HALF_WIDTH + .14), 0);
    const plate = plates.find(({ center }) => Math.abs(center.x - x) + Math.abs(center.z - z) < .001);
    assert(plate, `missing reflector at ${p.s} on side ${side}`);
    const { a, c, center, rgb } = plate;
    const [ex, , ez] = at(p, side * HALF_WIDTH, 0);
    const base = a.y - roadHeight(ex, ez);
    assert(Math.abs(base - .86) < .001 || Math.abs(base - .92) < .001);
    for (const v of [a, c])
      assert(side * ((v.z - p.z) * Math.sin(p.yaw) - (v.x - p.x) * Math.cos(p.yaw)) > HALF_WIDTH);
    const outside = side * Math.sin(TRACK[(i + 7) % TRACK.length].yaw - p.yaw) > .17;
    assert.equal(rgb, outside ? "#FFA52F" : "#F5F2E8");
    if (i !== 12) continue;
    // At 24 m on the start straight, both plates must clear the dashboard and barriers.
    const lo = project(a), hi = project(c);
    assert(Math.abs(hi.x - lo.x) > 3 && lo.y - hi.y > 4);
    assert(side * (lo.x - 640) > 0 && lo.x > 0 && lo.x < 1280 && hi.y > 0 && lo.y < 720);
    const delta = center.subtract(camera.position);
    const ray = new Ray(camera.position, delta.normalizeToNew(), delta.length() - .001);
    for (const obstacle of scene.meshes) {
      obstacle.computeWorldMatrix(true);
      assert(!ray.intersectsMesh(obstacle).hit, obstacle.name);
    }
  }
  cockpit.dispose(camera);
});

test("chevrons, start lettering, checkerboard and both numbers on every gate use reflective paint", t => {
  const { faces } = fixture(t);
  const all = faces(), white = all.filter(f => f.rgb === "#F5F2E8");
  const arrows = all.filter(({ rgb, a, c }) => rgb === "#FFCE36" && Math.abs(a.y - c.y) > .4);
  assert.equal(arrows.length, 2 * 106);
  const start = TRACK[0];
  const banner = new Vector3(...at(start, 0, 6.31, -.597));
  assert(white.filter(f => Vector3.Distance(f.center, banner) < 3.3).length > 50);
  assert.equal(white.filter(({ center }) =>
    Math.abs(center.y - roadHeight(center.x, center.z) - .014) < .01 &&
    Math.abs((center.x - start.x) * Math.sin(start.yaw) + (center.z - start.z) * Math.cos(start.yaw)) < 1 &&
    Vector3.Distance(center, banner) < 8).length, 24);
  for (const p of GATES.slice(1)) for (const side of [-1, 1]) {
    const u = side * (HALF_WIDTH + .24), [x, , z] = at(p, u, 0);
    const number = new Vector3(...at({ ...p, y: roadHeight(x, z) }, u, 2.24, -.32));
    assert(white.filter(f => Vector3.Distance(f.center, number) < .5).length >= 14, `gate at ${p.s}`);
  }
});
