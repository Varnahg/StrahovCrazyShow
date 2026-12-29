import test from "node:test";
import assert from "node:assert/strict";
import { getAudioSettings, setAudioSettings, subscribeAudioSettings } from "../client/audio/settings";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { VEHICLES } from "../shared/vehicle-models";
import type { AudioFrame } from "../client/audio/frame";
import { Motion, engineRpm, gearAt, radialPitch, stereo } from "../client/audio/motion";
import { DoorChanges } from "../client/audio/mixer";

test("settings are stable, bounded and keep volume through mute without storage", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true, get() { throw new Error("storage blocked"); },
  });
  let calls = 0;
  const remove = subscribeAudioSettings(() => calls++);
  try {
    assert.deepEqual(getAudioSettings(), { volume: 0.75, muted: false });
    const quiet = setAudioSettings({ volume: 0.37 });
    assert.equal(getAudioSettings(), quiet);
    assert.deepEqual(setAudioSettings({ muted: true }), { muted: true, volume: 0.37 });
    assert.equal(setAudioSettings({ volume: NaN }).volume, 0.37);
    assert.deepEqual(setAudioSettings({ muted: false }), quiet);
    assert.equal(setAudioSettings({ volume: -1 }).volume, 0);
    assert.equal(setAudioSettings({ volume: 12 }).volume, 1);
    assert.equal(calls, 5);
    remove();
    setAudioSettings({ volume: 0.75 });
    assert.equal(calls, 5);
  } finally {
    remove();
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

function frame() {
  const player = { x: 0, y: 0, z: 0, yaw: 0, speed: 0, zone: "outside", vehicle: false };
  const keys = new Set<string>();
  const camera = {
    position: Vector3.Zero(),
    getViewMatrix: () => Matrix.LookAtRH(Vector3.Zero(), new Vector3(0, 0, 1), Vector3.Up()),
  };
  return { player, grounded: true as boolean, camera, cockpit: false, keys,
    traffic: [], velocities: new Map() } satisfies AudioFrame;
}

test("pan follows Babylon's right-handed view at every rotation, not the driver's yaw", () => {
  const { camera } = frame();
  for (let i = 0; i < 16; i++) {
    const yaw = i * Math.PI / 8;
    const look = new Vector3(Math.sin(yaw), -0.3, Math.cos(yaw));
    camera.getViewMatrix = () => Matrix.LookAtRH(camera.position, look, Vector3.Up());
    const right = Vector3.Cross(look, Vector3.Up());
    assert.ok(stereo(camera, right) > 0.99);
    assert.ok(stereo(camera, right.negate()) < -0.99);
    assert.ok(Math.abs(stereo(camera, look)) < 1e-6);
  }
  assert.equal(stereo(camera, camera.position), 0);
});

test("Doppler uses relative radial motion and remains finite on a position correction", () => {
  assert.ok(radialPitch(0, -18) > 1);
  assert.ok(radialPitch(0, 18) < 1);
  assert.ok(radialPitch(8, 0) > 1);
  assert.equal(radialPitch(17, 17), 1);
  assert.ok(radialPitch(2500, -900) < 1.5);
});

test("engine speed rises, drops on an upshift and caps in reverse", () => {
  for (const model of Object.values(VEHICLES)) {
    const at = (fraction: number) => engineRpm(model, model.maxForwardSpeed * fraction, 1);
    if (model === VEHICLES.roadster) {
      assert.equal(at(1), 0);
      continue;
    }
    assert.ok(at(0.16) > at(0.04));
    assert.ok(at(0.199) > at(0.201));
    assert.equal(at(1.3), at(1));
    assert.equal(at(-1), at(1));
  }
});

test("small speed corrections cannot repeatedly replay a shift on any band", () => {
  for (const model of Object.values(VEHICLES)) {
    for (let gear = 1; gear <= 4; gear++) {
      const boundary = gear * model.maxForwardSpeed / 5;
      for (const correction of [-0.03, 0.03]) {
        assert.equal(gearAt(model, boundary + correction, gear), gear);
        assert.equal(gearAt(model, boundary + correction, gear + 1), gear + 1);
      }
      assert.equal(gearAt(model, boundary + 0.25, gear), gear + 1);
      assert.equal(gearAt(model, boundary - 0.25, gear + 1), gear);
    }
    assert.equal(gearAt(model, -1, 5), 1);
    assert.equal(gearAt(model, model.maxForwardSpeed, 1), 5);
  }
});

test("short ground gaps on stairs preserve cadence and never trigger contacts midair", () => {
  for (const hz of [15, 20, 30]) {
    const f = frame(), motion = new Motion();
    let count = 0, last = -Infinity;
    for (let i = 0; i < hz * 4; i++) {
      f.player.speed = 4.6;
      f.player.z += 4.6 / hz;
      f.grounded = i % 4 !== 3;
      motion.observe(1 / hz, f);
      if (motion.step) {
        assert.equal(f.grounded, true);
        assert.ok((i - last) / hz >= 0.2);
        last = i;
        count++;
      }
    }
    assert.ok(count >= 11 && count <= 12, `${hz} Hz / ${count} steps`);
  }
});

test("walking follows distance at different cadences, with no stationary, aerial or teleport steps", () => {
  for (const rate of [15, 20, 30, 60]) {
    const f = frame(), state = new Motion();
    const advance = (speed: number, dz: number) => {
      f.player.speed = speed;
      f.player.z += dz;
      state.observe(1 / rate, f);
      return Number(state.step);
    };
    assert.equal(advance(0, 0), 0);
    let count = 0;
    for (let i = 0; i < rate * 4; i++) count += advance(4.6, 4.6 / rate);
    assert.ok(count >= 10 && count <= 13, `${rate} Hz / ${count} steps`);
    assert.equal(advance(4.6, 0), 0);
    assert.equal(advance(4.6, 25), 0);
    f.grounded = false;
    for (let i = 0; i < rate; i++) assert.equal(advance(7, 7 / rate), 0);
    f.grounded = true;
    assert.equal(advance(7, 7 / rate), 1);
    assert.equal(advance(0, 0), 0);
  }
});

test("wheel slip and handbrake require road contact, braking is not engine load", () => {
  const f = frame(), state = new Motion();
  const velocity = { x: 0, y: 0, z: 15 };
  const car = { id: "car", model: VEHICLES.yaris, flying: false, body: { linvel: () => velocity } };
  const driving = { ...f, car };
  f.player.speed = 15;
  f.keys.add("KeyW");
  state.observe(1 / 30, driving);
  assert.equal(state.load, 1);
  assert.equal(state.skid, 0);
  f.keys.clear();
  f.keys.add("KeyS");
  velocity.x = 3;
  state.observe(1 / 30, driving);
  assert.equal(state.load, 0);
  assert.ok(state.skid > 0);
  velocity.x = 0;
  f.keys.add("Space");
  state.observe(1 / 30, driving);
  assert.equal(state.skid, 1);
  driving.grounded = false;
  state.observe(1 / 30, driving);
  assert.equal(state.skid, 0);
});

test("one crash per impulse, no false crash on hard braking, long stall or teleport", () => {
  const f = frame(), state = new Motion();
  const velocity = { x: 0, y: 0, z: 0 };
  const car = { id: "car", model: VEHICLES.octavia, flying: false, body: { linvel: () => velocity } };
  const advance = (z: number, dt = 1 / 30) => {
    velocity.z = z;
    state.observe(dt, { ...f, car });
    return state.impact;
  };
  state.observe(1 / 30, f);
  assert.equal(advance(20), 0);
  assert.equal(state.carDoor, true);
  assert.equal(advance(19.45), 0);
  assert.equal(state.carDoor, false);
  assert.ok(advance(1) > 0.9);
  assert.equal(advance(-7), 0);
  assert.equal(advance(20, 0.5), 0);
  f.player.x += 60;
  assert.equal(advance(0), 0);
  state.observe(1 / 30, f);
  assert.equal(state.carDoor, true);
});

test("only presented local door changes trigger a latch, once across replay and world changes", () => {
  const f = frame(), changes = new DoorChanges(), heard: string[] = [];
  const closedHandle = { x: -1, y: 0, z: 0 };
  const observe = (revision: number, worldEpoch = "one") => changes.observe({
    ...f, doorDefinitions: [{ id: "A", closedHandle }],
    doors: { worldEpoch, definitionHash: "same", revision, tick: revision,
      states: [{ id: "A", open: revision % 2 !== 0, revision, changedAtTick: revision }] },
  }, { strike(kind, level, pan) {
    assert.ok(level > 0 && pan > 0.9);
    heard.push(kind);
  } });
  for (const rev of [0, 1, 1, 0, 1, 2]) observe(rev);
  observe(1, "two");
  closedHandle.z = 65;
  observe(2, "two");
  assert.deepEqual(heard, ["open", "close"]);
});
