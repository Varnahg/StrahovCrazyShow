import { test } from "node:test";
import assert from "node:assert/strict";
import { RACE_LIMIT, type RaceControl } from "../shared/race/contract";
import { HALF_BODY, resolveCars } from "../shared/race/dynamics";
import { createRun, drive, lapState, raceDistance, recoverRun, settleRace } from "../shared/race/progress";
import { RACE_TRACKS } from "../shared/race/route-catalog";
import { HALF_WIDTH } from "../shared/race/track";

const gas: RaceControl = { throttle: 1, steer: 0, boost: false, brake: false };

test("a missing track ID keeps the original eight starts", () => {
  assert.deepEqual(RACE_TRACKS.map(c => c.id), [0, 1, 2, 3, 4]);
  for (let slot = 0; slot < RACE_LIMIT; slot++) assert.deepEqual(createRun(slot), createRun(slot, 0));
});

for (const course of RACE_TRACKS) {
  test(course.name + " · all eight grid slots and recoveries stay on this road", () => {
    const runs = Array.from({ length: RACE_LIMIT }, (_, slot) => createRun(slot, course.id));
    for (const [slot, run] of runs.entries()) {
      const s = -5 - 8 * Math.floor(slot / 2);
      const p = course.sampleTrack(s);
      const side = (run.car.z - p.z) * Math.sin(p.yaw) - (run.car.x - p.x) * Math.cos(p.yaw);
      assert.ok(Math.abs(side - (slot % 2 ? 2.25 : -2.25)) < 1e-6);
      assert.ok(Math.abs(side) + HALF_BODY < HALF_WIDTH);
      assert.equal(run.car.yaw, p.yaw);
      assert.equal(raceDistance(run), s);
      assert.deepEqual(lapState(run, 2), { lap: 1, nextGate: 0, progress: p.s });
      for (const other of runs.slice(slot + 1)) assert.ok(!resolveCars(run.car, other.car));
    }
    for (let tick = 1; tick <= 130; tick++) {
      for (const run of runs) drive(run, gas);
      settleRace(runs, tick, 2);
      assert.ok(runs.every(r => !r.car.contact));
    }
    assert.deepEqual(runs.map(r => r.passed), [1, 1, 1, 1, 0, 0, 0, 0]);
    for (const run of runs) {
      const { distance, passed, furthest } = run;
      assert.ok(recoverRun(run, runs));
      assert.ok(run.distance < distance);
      const p = course.sampleTrack(run.distance);
      assert.equal(run.car.x, p.x);
      assert.equal(run.car.z, p.z);
      assert.equal(run.car.yaw, p.yaw);
      assert.equal(run.passed, passed);
      assert.equal(run.furthest, furthest);
      assert.equal(run.bestMs, null);
      assert.ok(runs.every(r => r === run || Math.hypot(r.car.x - p.x, r.car.z - p.z) >= 5.5));
    }
  });

  test(course.name + " · missing a gate on lap two caps rank and recovery at that gate", () => {
    const run = createRun(0, course.id);
    run.passed = course.gates.length + 1;
    const target = course.length + course.gates[1].s;
    run.distance = target + 10;
    assert.equal(raceDistance(run), target);
    assert.ok(recoverRun(run, [run]));
    assert.equal(run.distance, target - 1);
    const state = lapState(run, 2);
    assert.equal(state.lap, 2);
    assert.equal(state.nextGate, 1);
    assert.ok(Math.abs(state.progress - (course.gates[1].s - 1)) < 1e-6);
    assert.equal(run.finishMs, null);
  });
}
