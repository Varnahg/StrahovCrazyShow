import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Viewport } from "@babylonjs/core/Maths/math.viewport";
import { Scene } from "@babylonjs/core/scene";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Game } from "../client/game";
import { FirstPersonLook, nextCameraPitch } from "../client/camera-look";
import { captureRaceCamera } from "../client/race/return-look";
import { WorldVisit } from "../client/race/world-visit";
import { DriverCockpit } from "../client/vehicle-cockpit";
import { movementFromKeys } from "../shared/controls";
import { VEHICLES } from "../shared/vehicle-models";

const rad = Math.PI / 180;
const viewport = new Viewport(0, 0, 1280, 720);

function fixture(t: TestContext) {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const camera = new UniversalCamera("follow", Vector3.Zero(), scene);
  camera.minZ = .08;
  camera.fov = .85;
  scene.activeCamera = camera;
  const game = Object.assign(Object.create(Game.prototype), {
    camera, actor: { vehicle: false, yaw: -1.15 }, eyeLook: new FirstPersonLook(),
  });
  const position = new Vector3(130, 1.27, 8);
  const step = (yaw: number, pitch: number) => {
    game.yaw = yaw;
    game.pitch = pitch;
    game.updateCameraFollow(position, 1.63, 1 / 60);
    camera.update();
    const view = camera.getViewMatrix();
    // Babylon leaves this undefined until the first switch out of quaternion mode.
    assert.ok(camera.rotationQuaternion == null);
    assert.deepEqual(camera.upVector.asArray(), [0, 1, 0]);
    assert.equal(camera.fov, .85);
    assert.ok(Vector3.Distance(camera.position, position.add(new Vector3(0, .83, 0))) < 1e-8);
    const roll = Math.atan2(view.m[4], view.m[5]) / rad;
    assert.ok(Math.abs(roll) < .001, "unexpected roll " + roll);
    const forward = new Vector3(Math.sin(yaw), -pitch, Math.cos(yaw)).normalize();
    const center = camera.position.add(forward.scale(10));
    const transform = view.multiply(camera.getProjectionMatrix());
    const project = (point: Vector3) => Vector3.Project(point, Matrix.IdentityReadOnly, transform, viewport);
    const origin = project(center);
    assert.ok(Math.abs(origin.x - 640) < .02 && Math.abs(origin.y - 360) < .02);
    for (const side of [-1, 1]) {
      const move = movementFromKeys(0, side, yaw);
      const point = project(center.add(new Vector3(move.x, 0, move.z)));
      assert.ok((point.x - origin.x) * side > 1, "wrong strafe direction");
      assert.ok(Math.abs(point.y - origin.y) < .02, "camera tilt changed screen height");
    }
  };
  function cabin() {
    // The circuit cockpit is independent of Game.cockpit. Two consecutive
    // evaluations on a banked car exercise both TargetCamera rotation paths.
    const car = new TransformNode("circuit-car", scene);
    car.rotationQuaternion = Quaternion.RotationYawPitchRoll(1.7, .1, .036);
    car.position.set(45, 2, -100);
    const cockpit = new DriverCockpit(car, VEHICLES.octavia, true);
    for (let frame = 0; frame < 3; frame++) {
      cockpit.update(camera, { speed: 28, steering: .2 }, .4, -.17);
      camera.update();
      camera.getViewMatrix();
    }
    assert.ok(camera.rotationQuaternion && Math.abs(camera.rotation.z) > .01);
    assert.equal(camera.fov, 1.13);
    cockpit.dispose(camera);
    car.dispose();
  }
  t.after(() => { scene.dispose(); engine.dispose(); });
  return { camera, game, position, step, cabin };
}

test("4362: leaving the circuit cockpit stays level through the next walking turns", t => {
  const { camera, game, step, cabin } = fixture(t);
  const recorded = [[111.7, -23.7], [111.7, -23.7], [144.4, -17.3],
    [171.6, -9.5], [-76.7, -9.6], [179.4, -1.7]];
  const walk = ([degrees, elevation]: number[]) => step(degrees * rad, -Math.tan(elevation * rad));
  walk(recorded[0]);
  const before = camera.position.clone();
  const visit = new WorldVisit({ camera, canLook: () => true, isolate() {}, prepare() {}, draw() {} });
  cabin();
  visit.dispose();
  assert.equal(camera.rotationQuaternion, null);
  assert.ok(camera.position.equals(before));
  assert.equal(game.cockpit, undefined);
  for (const orientation of recorded) walk(orientation);
});

test("repeated chase and cockpit visits hand back once, including a newer position and extreme pitch", t => {
  const { camera, position, step, cabin } = fixture(t);
  for (const cockpit of [false, true, true, false]) {
    step(.3, -.65);
    const restore = captureRaceCamera(camera);
    if (cockpit) cabin();
    else {
      camera.position.set(51, 2, 100);
      camera.setTarget(new Vector3(56, 1, 101));
      camera.fov = .98;
      camera.getViewMatrix();
    }
    restore();
    position.x += 1;
    step(-1.3, .04);
    const current = camera.position.clone();
    restore();
    assert.ok(current.equals(camera.position), "a late dispose rewound the new view");
    for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      for (const sign of [-1, 1]) step(yaw, nextCameraPitch(0, sign * 1e6, true));
    }
  }
});

test("a previous quaternion view is restored independently of the borrowed quaternion", t => {
  const { camera, cabin } = fixture(t);
  camera.position.set(4, 5, 6);
  camera.rotationQuaternion = Quaternion.RotationYawPitchRoll(-.7, .13, -.26);
  camera.rotationQuaternion.toEulerAnglesToRef(camera.rotation);
  camera.getViewMatrix();
  const before = camera.getViewMatrix().clone();
  const original = camera.rotationQuaternion.clone();
  const up = camera.upVector.clone();
  const restore = captureRaceCamera(camera);
  cabin();
  restore();
  assert.ok(camera.rotationQuaternion?.equals(original));
  assert.ok(camera.upVector.equalsWithEpsilon(up, 1e-6));
  assert.ok(camera.getViewMatrix().equalsWithEpsilon(before, 1e-5));
});
