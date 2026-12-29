import test from "node:test";
import assert from "node:assert/strict";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Viewport } from "@babylonjs/core/Maths/math.viewport";
import { nextCameraPitch, clampOrbitPitch } from "../client/camera-look";
import { movementFromKeys } from "../shared/controls";
import { Game } from "../client/game";
import { VEHICLES } from "../shared/vehicle-models";

const RAD = Math.PI / 180;

test("first-person mouse look has constant angular speed and reaches both 85-degree limits without pole flips", () => {
  for (const angle of [-70, -30, 0, 30, 70]) {
    for (const deltaY of [-10, 10]) {
      const updated = nextCameraPitch(Math.tan(angle * RAD), deltaY, true);
      assert.ok(
        Math.abs(Math.atan(updated) - angle * RAD - deltaY * 0.002) < 1e-12,
      );
    }
  }
  for (const side of [-1, 1]) {
    const pitch = nextCameraPitch(0, side * 1e8, true);
    assert.ok(Number.isFinite(pitch));
    assert.ok(Math.abs(Math.atan(pitch) - side * 85 * RAD) < 1e-12);
    assert.equal(nextCameraPitch(pitch, side * 100, true), pitch);
    const returned = nextCameraPitch(pitch, -side * 100, true);
    assert.ok(
      Math.abs(returned) < Math.abs(pitch),
      "can look away from the limit immediately",
    );
  }
});

test("third-person drag retains the original height response and bounds", () => {
  for (const pitch of [-0.55, -0.1, 0.28, 1.1]) {
    for (const delta of [-5000, -80, 0, 30, 5000]) {
      assert.equal(
        nextCameraPitch(pitch, delta, false),
        Math.max(-0.55, Math.min(1.1, pitch + delta * 0.002)),
      );
    }
  }
  assert.equal(clampOrbitPitch(Number.NaN), 0.28);
  assert.ok(Number.isFinite(nextCameraPitch(Infinity, Number.NaN, true)));
});

function fixture(t: import("node:test").TestContext) {
  const engine = new NullEngine(),
    scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const camera = new UniversalCamera(
    "sky observer",
    new Vector3(0, 2, -8),
    scene,
  );
  camera.minZ = 0.08;
  const game = Object.assign(Object.create(Game.prototype), {
    camera,
    actor: { vehicle: false },
    yaw: 0,
    pitch: 0,
    distance: 8,
    cameraArm: 8,
    vehicleCameraSnap: false,
    sim: { cameraDistance: (a: Vector3, b: Vector3) => Vector3.Distance(a, b) },
  });
  t.after(() => {
    scene.dispose();
    engine.dispose();
  });
  return { game, camera };
}

test("actual Babylon first-person projection centers an 80-degree celestial body and keeps A left / D right at every yaw", (t) => {
  const { game, camera } = fixture(t);
  const viewport = new Viewport(0, 0, 800, 600);
  const pitch = nextCameraPitch(0, (-80 * RAD) / 0.002, true);
  for (let yaw = 0; yaw < Math.PI * 2; yaw += Math.PI / 8) {
    game.yaw = yaw;
    game.pitch = pitch;
    game.updateCameraFollow(new Vector3(0, 1, 0), 1.63, 1 / 60);
    const matrix = camera
      .getViewMatrix(true)
      .multiply(camera.getProjectionMatrix(true));
    const body = camera.position.add(
      new Vector3(
        Math.sin(yaw) * Math.cos(80 * RAD),
        Math.sin(80 * RAD),
        Math.cos(yaw) * Math.cos(80 * RAD),
      ).scale(100),
    );
    const project = (point: Vector3) =>
      Vector3.Project(point, Matrix.Identity(), matrix, viewport);
    const center = project(body);
    assert.ok(
      Math.abs(center.x - 400) < 0.01,
      "body must be inside the actual rendered frustum",
    );
    assert.ok(
      Math.abs(center.y - 300) < 0.01,
      "body must be centered at its true altitude",
    );
    for (const side of [-1, 1]) {
      const step = movementFromKeys(0, side, yaw);
      const moved = project(body.add(new Vector3(step.x, 0, step.z)));
      assert.ok((moved.x - center.x) * side > 1, `yaw=${yaw}, side=${side}`);
    }
  }
});

test("only vehicle follow clamps extreme sky pitch, walking distance never enables orbit", (t) => {
  const { game, camera } = fixture(t);
  const renderPosition = new Vector3(10, 3, -7);
  for (const vehicle of [false, true]) {
    for (const side of [-1, 1]) {
      game.firstPerson = false; // Stale flag from an obsolete recording must have no effect.
      game.actor.vehicle = vehicle;
      game.yaw = 0.8;
      game.pitch = nextCameraPitch(0, side * 1e8, true);
      game.distance = 15; // Mouse-wheel zoom must not scale a steep look slope.
      game.cameraArm = 100;
      game.vehicleCameraSnap = true;
      game.updateCameraFollow(renderPosition, 1.63, 1 / 60);
      if (!vehicle) {
        assert.ok(Vector3.Distance(camera.position, renderPosition.add(new Vector3(0,0.83,0))) < 1e-8);
        continue;
      }
      const expectedPitch = side < 0 ? -0.55 : 1.1;
      assert.equal(game.pitch, expectedPitch);
      const expected = renderPosition.add(
        new Vector3(
          -Math.sin(game.yaw) * game.distance,
          (vehicle ? 0.7 : 0.6) + 2 + expectedPitch * 4,
          -Math.cos(game.yaw) * game.distance,
        ),
      );
      assert.ok(Vector3.Distance(camera.position, expected) < 1e-9);
      assert.ok(
        camera.position.y > renderPosition.y,
        "extreme sky pitch cannot place orbit below the feet",
      );
      assert.ok(Number.isFinite(camera.getViewMatrix(true).determinant()));
    }
  }
});

test("leaving a stationary car keeps the displayed azimuth, resets slope and releases the previous drag", t => {
  const { game, camera } = fixture(t);
  const exit = new Vector3(7, 2, 5);
  const root = new TransformNode("car", camera.getScene());
  const actor = {
    vehicle: true, position: Vector3.Zero(), speed: 0, yaw: 0,
    car: { model: VEHICLES.roadster, id: "local", speed: -0.02, steering: 0, exitSpeed: 0.02, flying: false },
    setVehicle(value: boolean) { this.vehicle = value; },
    setPosition(p: Vector3) { this.position.copyFrom(p); },
  };
  Object.assign(game, {
    ready: true, actor, car: root, canvas: { style: {}, hasPointerCapture: () => false },
    previousPosition: Vector3.Zero(), visualOffset: Vector3.Zero(),
  });
  game.sim.exitPosition = () => exit;
  t.after(() => game.cockpit?.dispose(camera));
  const viewport = new Viewport(0, 0, 800, 600);
  // First pair approximates the two directions sampled around 4359 exit +232.148s.
  // Neither timestamp specifies the exact instant of the player's mouse movement.
  for (const [driver, heading, stale] of [
    [true, -15.08, -161.8], [false, -149.44, 72.95], [true, 179.99, -10], [false, 0, 145],
  ] as const) {
    actor.vehicle = true;
    actor.yaw = heading * RAD;
    const tilted = heading === 179.99;
    root.rotationQuaternion = Quaternion.RotationYawPitchRoll(actor.yaw, tilted ? 0.1 : 0, tilted ? 0.33 : 0);
    game.driverView = driver;
    game.glanceYaw = tilted ? 0.18 : 0;
    game.glancePitch = 0.04;
    game.lastCameraInput = performance.now();
    game.yaw = actor.yaw;
    game.pitch = 1.1;
    game.vehicleCameraSnap = true;
    game.updateCameraFollow(actor.position, 1.63, 1 / 60);
    camera.getViewMatrix(true);
    camera.getViewMatrix(true);
    const before = camera.getForwardRay().direction;
    const azimuth = Math.atan2(before.x, before.z);
    game.yaw = stale * RAD;
    game.pointerPress = { id: 1, button: 0, moved: true };
    game.orbiting = true;
    game.interact();
    assert.ok(Math.abs(game.yaw - azimuth) < 0.00001, `${game.yaw / RAD} vs ${azimuth / RAD}`);
    assert.equal(game.orbiting, false);
    assert.equal(game.pointerPress, undefined);
    assert.equal(game.footFirstPerson, true);
    assert.equal(game.driverView, false);
    assert.ok(Math.abs(Math.atan(game.pitch)) < 5 * RAD);
    for (const turn of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      game.yaw = azimuth + turn;
      game.updateCameraFollow(exit, 1.63, 1 / 60);
      assert.equal(camera.rotationQuaternion, null);
      assert.equal(camera.fov, 0.85);
      assert.ok(Vector3.Distance(camera.position, new Vector3(7, 2.83, 5)) < 1e-8);
      const matrix = camera.getViewMatrix(true).multiply(camera.getProjectionMatrix(true));
      const project = (v: Vector3) => Vector3.Project(v, Matrix.Identity(), matrix, viewport);
      const point = camera.position.add(new Vector3(Math.sin(game.yaw), -game.pitch, Math.cos(game.yaw)).scale(10));
      const center = project(point);
      assert.ok(Math.abs(center.x - 400) < 0.01 && Math.abs(center.y - 300) < 0.01,
        JSON.stringify({ heading, turn, center: center.asArray(), up: camera.upVector.asArray(), eye: camera.position.asArray() }));
      for (const side of [-1, 1]) {
        const step = movementFromKeys(0, side, game.yaw);
        const moved = project(point.add(new Vector3(step.x, 0, step.z)));
        assert.ok((moved.x - center.x) * side > 10);
        assert.ok(Math.abs(moved.y - center.y) < 0.01, "no inherited cabin bank while turning");
      }
    }
  }
});
