import { test } from "node:test";
import assert from "node:assert/strict";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Viewport } from "@babylonjs/core/Maths/math.viewport";
import { RACE_HZ, type RaceControl } from "../shared/race/contract";
import {
  createCar, HALF_BODY, HALF_LENGTH, resolveCars, signedSpeed, stepCar,
} from "../shared/race/dynamics";
import { createRun, drive, recoverRun, settleRace } from "../shared/race/progress";
import { GATES, HALF_WIDTH, sampleTrack, TRACK_LENGTH } from "../shared/race/track";

const gas: RaceControl = { throttle: 1, brake: false, boost: false, steer: 0 };
const back: RaceControl = { ...gas, throttle: -1 };

test("D and A physically turn right and left in the projected right-handed view", () => {
  const projection = Matrix.PerspectiveFovRH(1, 4 / 3, 0.1, 100);
  const viewport = new Viewport(0, 0, 800, 600);
  for (let n = 0; n < 32; n++) {
    const yaw = n * Math.PI / 16;
    const eye = new Vector3(-Math.sin(yaw) * 8, 3, -Math.cos(yaw) * 8);
    const transform = Matrix.LookAtRH(eye, Vector3.Zero(), Vector3.Up()).multiply(projection);
    for (const steer of [-1, 1] as const) {
      const car = createCar(0, 0, yaw);
      for (let i = 0; i < 80; i++) stepCar(car, i < 30 ? gas : { ...gas, steer });
      const projected = Vector3.Project(new Vector3(car.x, 0, car.z), Matrix.Identity(), transform, viewport);
      assert.ok((projected.x - 400) * steer > 10, String(yaw));
      assert.ok(car.steer * steer < 0);
    }
  }
});

test("acceleration, brake to zero before reverse, reverse lock and loss of input", () => {
  const car = createCar(0, 0, 0);
  for (let i = 0; i < 3 * RACE_HZ; i++) stepCar(car, gas);
  assert.ok(car.vz > 16 && car.vz < 21);
  for (let i = 0; i < 15 * RACE_HZ; i++) stepCar(car, gas);
  assert.equal(signedSpeed(car), 33);
  for (let i = 0; i < 2 * RACE_HZ; i++) stepCar(car, back);
  assert.ok(car.vz > 0 && car.vz < 10);
  let stopped = false;
  for (let i = 0; i < 4 * RACE_HZ; i++) {
    stepCar(car, back);
    if (car.vz === 0) stopped = true;
  }
  assert.ok(stopped);
  assert.equal(car.vz, -9);
  for (let i = 0; i < 30; i++) stepCar(car, { ...back, steer: 1 });
  assert.ok(car.yaw > 0 && car.steer < 0);
  for (let i = 0; i < 2 * RACE_HZ; i++) stepCar(car, null);
  assert.ok(Math.hypot(car.vx, car.vz) < 0.0001);
});

test("all eight starting positions clear the rails and each other", () => {
  const runs = Array.from({ length: 8 }, (_, slot) => createRun(slot));
  for (const [slot, run] of runs.entries()) {
    const s = -5 - Math.floor(slot / 2) * 8, point = sampleTrack(s);
    assert.equal(run.distance, s);
    const lateral = (run.car.z - point.z) * Math.sin(point.yaw) - (run.car.x - point.x) * Math.cos(point.yaw);
    assert.ok(Math.abs(lateral - (slot % 2 ? 2.25 : -2.25)) < 1e-6);
    assert.ok(Math.abs(lateral) + HALF_BODY < HALF_WIDTH);
    for (const other of runs.slice(slot + 1)) assert.equal(resolveCars(run.car, other.car), false);
  }
  for (let n = 1; n <= 130; n++) {
    for (const r of runs) drive(r, gas);
    settleRace(runs, n, 3);
    assert.ok(runs.every(r => !r.car.contact));
  }
  assert.deepEqual(runs.map(r => r.passed), [1, 1, 1, 1, 0, 0, 0, 0]);
  assert.ok(runs.every(r => r.bestMs === null));
});

test("a real handbrake slalom earns a segment only on new, unblocked road", () => {
  function slalom(repeated: boolean) {
    const run = createRun(0);
    if (repeated) run.furthest = 100;
    let sliding = 0;
    for (let tick = 1; tick <= 305; tick++) {
      const turn = Math.floor((tick - 176) / 28);
      const steer = ([1, -1, -1, 1] as const)[turn] ?? 0;
      drive(run, { ...gas, steer, brake: !!steer });
      settleRace([run], tick, 1);
      assert.ok(!run.car.contact);
      if (run.car.drifting) sliding++;
    }
    return { car: run.car, sliding };
  }
  const { car, sliding } = slalom(false);
  assert.ok(sliding > 60 && car.charge >= 1 && car.charge < 1.3);
  assert.equal(slalom(true).car.charge, 0);
  const baseline = { ...car };
  for (let i = 0; i < 30; i++) {
    stepCar(car, { ...gas, boost: true });
    stepCar(baseline, gas);
  }
  assert.ok(signedSpeed(car) > signedSpeed(baseline) + 4);
  assert.equal(car.charge, baseline.charge - 1);
  assert.ok(car.boostTicks > 0);
});

test("three Shift presses spend three segments, holding and packet loss are not new presses", () => {
  const car = createCar(0, 0, 0);
  car.charge = 3;
  const pulse = { ...gas, boost: true };
  for (let n = 0; n < 180; n++) stepCar(car, pulse);
  assert.equal(car.charge, 2);
  assert.equal(car.boostTicks, 0);
  stepCar(car, null);
  stepCar(car, pulse);
  assert.equal(car.charge, 2);
  for (const charge of [1, 0, 0]) {
    stepCar(car, gas);
    for (let n = 0; n < 90; n++) stepCar(car, pulse);
    assert.equal(car.charge, charge);
  }
});

test("standing, reversing, touching the barrier and sliding without track progress award no turbo", () => {
  for (const input of [
    { ...gas, throttle: 0 as const, brake: true, steer: 1 as const },
    { ...back, steer: -1 as const, brake: true },
    { ...gas, steer: 1 as const },
  ]) {
    const r = createRun(0);
    for (let tick = 1; tick <= 480; tick++) {
      drive(r, input);
      settleRace([r], tick, 1);
    }
    assert.equal(r.car.charge, 0);
    assert.equal(r.bestMs, null);
  }
});

test("bumper, door and perpendicular impacts separate boxes without adding kinetic energy", () => {
  for (const [x, z, yaw] of [
    [0, HALF_LENGTH * 2 - 0.01, Math.PI],
    [HALF_BODY * 2 - 0.01, 0, 0],
    [0, HALF_LENGTH + HALF_BODY - 0.01, Math.PI / 2],
    [0, 0, 0],
  ]) {
    const a = createCar(0, 0, 0), b = createCar(x, z, yaw);
    a.vx = 10; a.vz = 18;
    b.vx = -10; b.vz = -18;
    assert.ok(resolveCars(a, b));
    assert.ok(a.contact && b.contact);
    assert.ok(a.vx ** 2 + a.vz ** 2 + b.vx ** 2 + b.vz ** 2 <= 2 * (10 ** 2 + 18 ** 2));
    assert.ok(!resolveCars(a, b));
  }
  assert.equal(resolveCars(createCar(0, 0, 0), createCar(2 * HALF_BODY + 0.0001, 0, 0)), false);
});

test("both barriers repel a full-boost broadside and a two-car squeeze", () => {
  const p = sampleTrack(25), rx = -Math.cos(p.yaw), rz = Math.sin(p.yaw);
  for (const sign of [-1, 1]) {
    const runs = [createRun(0), createRun(1)];
    for (const [index, run] of runs.entries()) {
      const offset = sign * (HALF_WIDTH - HALF_BODY * (1 + index * 2) - 0.01);
      run.distance = 25;
      run.car = createCar(p.x + offset * rx, p.z + offset * rz, p.yaw);
      run.car.vx = 43 * sign * rx;
      run.car.vz = 43 * sign * rz;
    }
    for (let tick = 1; tick <= 10; tick++) {
      for (const run of runs) drive(run, gas);
      settleRace(runs, tick, 1);
      const offsets = runs.map(({ car }) => sign * ((car.x - p.x) * rx + (car.z - p.z) * rz));
      assert.ok(offsets[0] <= HALF_WIDTH - HALF_BODY + 0.001);
      assert.ok(offsets[0] - offsets[1] > 2 * HALF_BODY - 0.025);
      assert.ok(runs.every(r => r.car.charge === 0));
    }
  }
});

test("forward gate crossing is ordered, reverse and repeated crossings cannot finish", () => {
  const run = createRun(0);
  const tick = (input: RaceControl, count: number) => {
    for (let n = 0; n < count; n++) {
      drive(run, input);
      settleRace([run], n + 1, 1);
    }
  };
  tick(gas, 100);
  assert.equal(run.passed, 1);
  tick(back, 240);
  assert.ok(run.distance < 0 && run.wrongWay);
  tick(gas, 240);
  assert.equal(run.passed, 1);
  assert.equal(run.finishMs, null);
  const x = run.car.x, z = run.car.z;
  const skip = GATES[GATES.length - 1];
  drive(run, gas);
  run.car.x = skip.x;
  run.car.z = skip.z;
  settleRace([run], 581, 1);
  assert.equal(run.car.x, x);
  assert.equal(run.car.z, z);
  assert.equal(run.passed, 1);
  assert.ok(run.distance < TRACK_LENGTH / 10);
});

test("reset searches backwards, preserves gate and charge frontier and cannot overlap a rival", () => {
  const run = createRun(0), rival = createRun(1);
  run.car.boostHeld = true;
  run.car.charge = 1.25;
  run.car.boostTicks = 45;
  run.car.vx = 25;
  const original = run.distance;
  assert.ok(recoverRun(run, [run, rival]));
  assert.ok(run.distance < original);
  assert.ok(Math.hypot(run.car.x - rival.car.x, run.car.z - rival.car.z) >= 5.5);
  assert.equal(run.car.boostTicks, 0);
  assert.equal(run.car.charge, 1.25);
  assert.ok(run.car.boostHeld);
  assert.equal(run.passed, 0);
  assert.equal(run.furthest, 0);
  assert.equal(signedSpeed(run.car), 0);
});
