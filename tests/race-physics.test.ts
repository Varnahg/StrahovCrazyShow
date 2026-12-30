import { test } from "node:test";
import assert from "node:assert/strict";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Viewport } from "@babylonjs/core/Maths/math.viewport";
import { RACE_HZ, RACE_LIMIT, type RaceControl } from "../shared/race/contract";
import {
  BOOST_TOP, createCar, creditDrift, HALF_BODY, HALF_LENGTH, resolveCars, signedSpeed, stepCar, TOP,
} from "../shared/race/dynamics";
import { createRun, drive, recoverRun, settleRace } from "../shared/race/progress";
import { GATES, HALF_WIDTH, sampleTrack, TRACK_LENGTH } from "../shared/race/track";
import { VEHICLES } from "../shared/vehicle-models";

const gas: RaceControl = { throttle: 1, brake: false, boost: false, steer: 0 };
const back: RaceControl = { ...gas, throttle: -1 };
const nitro: RaceControl = { ...gas, boost: true };
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} vs ${expected}`);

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

test("each slot reaches the RS governor progressively on a straight, leaving campus speed unchanged", () => {
  assert.equal(VEHICLES.octavia.maxForwardSpeed, 33);
  for (let slot = 0; slot < RACE_LIMIT; slot++) {
    const { car } = createRun(slot);
    let hundred = 0, governed = 0, previous = 0;
    for (let tick = 1; tick <= 15 * RACE_HZ; tick++) {
      stepCar(car, gas);
      const speed = signedSpeed(car);
      assert.ok(speed >= previous - 1e-9 && speed - previous < 7.5 / RACE_HZ);
      assert.ok(speed * 3.6 <= 250 + 1e-9);
      if (!hundred && speed * 3.6 >= 100) hundred = tick;
      if (!governed && speed * 3.6 >= 250 - 1e-9) governed = tick;
      previous = speed;
    }
    assert.ok(Math.abs(hundred / RACE_HZ - 4.2) < 0.05);
    assert.ok(Math.abs(governed / RACE_HZ - 13) < 0.05);
    near(signedSpeed(car) * 3.6, 250);
  }
});

test("brake from top speed to zero before reverse, reverse lock and loss of input", () => {
  const car = createCar(0, 0, 0);
  car.vz = TOP;
  for (let i = 0; i < 2 * RACE_HZ; i++) stepCar(car, back);
  assert.ok(car.vz > 35 && car.vz < 37);
  let stopped = false;
  for (let i = 0; i < 6 * RACE_HZ; i++) {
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
  const baseline = structuredClone(car);
  for (let i = 0; i < 30; i++) {
    stepCar(car, nitro);
    stepCar(baseline, gas);
  }
  assert.ok(signedSpeed(car) > signedSpeed(baseline) + 4);
  near(car.charge, baseline.charge - 30 / 72);
  assert.equal(car.boostPower, 1);
});

test("held Shift meters a full tank, caps speed at 300 km/h and coasts back smoothly", () => {
  const car = createCar(0, 0, 0);
  car.drifting = true;
  for (let i = 0; i < 150; i++) creditDrift(car, 1);
  assert.equal(car.charge, 3);
  car.vz = TOP;
  for (let tick = 1; tick <= 216; tick++) {
    stepCar(car, nitro);
    near(car.charge, 3 - tick / 72);
    near(car.boostPower, Math.min(1, tick / 9));
    assert.ok(car.vz * 3.6 <= 300 + 1e-9);
  }
  assert.equal(car.charge, 0);
  near(car.vz * 3.6, 300);
  for (let tick = 1; tick <= 4 * RACE_HZ; tick++) {
    const before = car.vz;
    stepCar(car, nitro);
    near(car.boostPower, Math.max(0, 1 - tick / 9));
    assert.ok(car.vz <= before && before - car.vz < 5 / RACE_HZ);
  }
  assert.equal(car.vz, TOP);
});

test("release stops spending immediately, including short pulses and a final partial tick", () => {
  for (const interval of [1, 2, 11]) {
    const car = createCar(0, 0, 0);
    car.charge = 12.5 / 72;
    let paid = 0, impulse = 0;
    for (let tick = 0; tick < interval * 13 + 9; tick++) {
      const hold = tick % interval === 0;
      const before = car.charge;
      stepCar(car, hold ? nitro : gas);
      if (hold) paid = Math.min(12.5, paid + 1);
      else assert.equal(car.charge, before);
      near(car.charge, (12.5 - paid) / 72);
      assert.ok(car.boostPower >= 0 && car.boostPower <= 1);
      impulse += car.boostPower;
    }
    assert.equal(car.boostPower, 0);
    assert.equal(car.charge, 0);
    near(impulse, 12.5);
  }
});

test("releasing Shift retains fuel and tapers paid thrust, braking or losing input cuts it", () => {
  const car = createCar(0, 0, 0);
  car.charge = 0.5;
  for (let i = 0; i < 9; i++) stepCar(car, nitro);
  const remaining = car.charge;
  near(remaining, 0.375);
  for (let tick = 1; tick <= 9; tick++) {
    stepCar(car, gas);
    assert.equal(car.charge, remaining);
    near(car.boostPower, 1 - tick / 9);
  }
  for (const input of [null, { ...nitro, brake: true }, { ...back, boost: true }]) {
    stepCar(car, nitro);
    near(car.boostPower, 1 / 9);
    const before = car.charge;
    stepCar(car, input);
    assert.equal(car.boostPower, 0);
    assert.equal(car.charge, before);
  }
  car.vz = -5;
  const before = car.charge;
  stepCar(car, nitro);
  assert.equal(car.boostPower, 0);
  assert.equal(car.charge, before);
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

test("a 300 km/h step crosses the finish or hits a rail without carrying thrust through", () => {
  for (const sign of [-1, 0, 1]) {
    const run = createRun(0);
    run.distance = TRACK_LENGTH - 0.7;
    run.passed = GATES.length;
    const p = sampleTrack(run.distance);
    const angle = p.yaw - sign * Math.PI / 2;
    const car = run.car = createCar(0, 0, angle);
    car.charge = 1;
    car.vx = BOOST_TOP * Math.sin(angle);
    car.vz = BOOST_TOP * Math.cos(angle);
    for (let tick = 0; tick < 9; tick++) stepCar(car, nitro);
    const offset = sign * (HALF_WIDTH - HALF_LENGTH - 0.15);
    car.x = p.x - offset * Math.cos(p.yaw);
    car.z = p.z + offset * Math.sin(p.yaw);
    drive(run, nitro);
    near(signedSpeed(car) * 3.6, 300);
    assert.equal(car.boostPower, 1);
    settleRace([run], 6000, 1);
    assert.equal(car.boostPower, 0);
    near(car.charge, 1 - 10 / 72);
    if (sign) {
      assert.ok(car.contact && signedSpeed(car) < 0);
      assert.equal(run.finishMs, null);
    } else {
      assert.ok(run.finishMs && run.finishMs > 99983 && run.finishMs < 100000);
      assert.equal(run.distance, TRACK_LENGTH);
      assert.equal(signedSpeed(car), 0);
    }
  }
});

test("both barriers repel a full-speed broadside and a two-car squeeze", () => {
  const p = sampleTrack(25), rx = -Math.cos(p.yaw), rz = Math.sin(p.yaw);
  for (const sign of [-1, 1]) {
    const runs = [createRun(0), createRun(1)];
    for (const [index, run] of runs.entries()) {
      const offset = sign * (HALF_WIDTH - HALF_BODY * (1 + index * 2) - 0.01);
      run.distance = 25;
      run.car = createCar(p.x + offset * rx, p.z + offset * rz, p.yaw);
      run.car.vx = BOOST_TOP * sign * rx;
      run.car.vz = BOOST_TOP * sign * rz;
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
  run.car.charge = 1.25;
  stepCar(run.car, nitro);
  assert.ok(run.car.boostPower > 0);
  const remaining = run.car.charge;
  const original = run.distance;
  assert.ok(recoverRun(run, [run, rival]));
  assert.ok(run.distance < original);
  assert.ok(Math.hypot(run.car.x - rival.car.x, run.car.z - rival.car.z) >= 5.5);
  assert.equal(run.car.boostPower, 0);
  assert.equal(run.car.charge, remaining);
  assert.equal(run.passed, 0);
  assert.equal(run.furthest, 0);
  assert.equal(signedSpeed(run.car), 0);
});
