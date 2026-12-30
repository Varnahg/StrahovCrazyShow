import { test } from "node:test";
import assert from "node:assert/strict";
import { RaceManager } from "../server/race/manager";
import { RACE_HZ, RACE_LIMIT, type RaceControl, type RaceDriver, type RaceFrame } from "../shared/race/contract";
import { raceTrack, RACE_TRACKS, type RaceTrack } from "../shared/race/route-catalog";

function lobby(count: number) {
  const views = new Map<string, RaceFrame>();
  const returned: string[] = [];
  const errors: { id: string; reason: string }[] = [];
  const manager = new RaceManager((id, event) => {
    if (event.type === "frame") views.set(id, event.frame);
    else if (event.type === "error") errors.push({ id, reason: event.reason });
    else assert.fail(event.reason);
  }, (id, heat) => {
    assert.equal(views.get(id)?.heat, heat);
    returned.push(id);
  });
  const ids = Array.from({ length: count }, (_, n) => "p" + n);
  for (const id of ids) assert.ok(manager.join(id, id, true));
  const frame = (id = "p0") => views.get(id)!;
  const heat = frame().heat;
  const step = (ticks = 3) => {
    for (let i = 0; i < ticks; i++) manager.step();
  };
  const select = (trackId: unknown, id = "p0") => manager.handle(id, { type: "track", heat, trackId });
  const ready = (id: string, lapRevision = frame(id).lapRevision) =>
    manager.handle(id, { type: "ready", heat, lapRevision, ready: true });
  const start = (id = "p0", lapRevision = frame(id).lapRevision) =>
    manager.handle(id, { type: "start", heat, lapRevision });
  step();
  return { manager, ids, frame, heat, returned, errors, step, select, ready, start };
}

test("legacy clients keep track zero playable and prevent incompatible changes until they leave", () => {
  const { manager, frame, select, step, ready, errors, start } = lobby(1);
  assert.equal(manager.trackJoinError(), undefined);
  assert.ok(manager.join("legacy", "Old"));
  ready("p0");
  ready("legacy");
  step();
  const before = frame();
  assert.ok(before.drivers.every(d => d.ready));
  for (const id of [1, 2, 3, 4]) select(id);
  step();
  assert.equal(frame(), before);
  assert.equal(frame().trackId, 0);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].id, "p0");
  assert.match(errors[0].reason, /starší verzi/);
  start();
  step(3 * RACE_HZ);
  assert.equal(frame("legacy").phase, "running");
  assert.equal(frame("legacy").trackId, 0);
});

test("compatibility follows the driver, including host succession, rejected joins and slot reuse", () => {
  const { manager, frame, step, select, errors } = lobby(2);
  assert.ok(manager.join("legacy", "Old", false));
  select(4);
  manager.drop("p0");
  select(4, "p1");
  assert.deepEqual(errors.map(e => e.id), ["p0", "p1"]);
  manager.drop("legacy");
  for (const { id } of RACE_TRACKS.slice(1)) {
    select(id, "p1");
    step();
    assert.equal(frame("p1").trackId, id);
    assert.equal(frame("p1").drivers.length, 1);
    assert.match(manager.trackJoinError(false)!, /Obnov stránku/);
    assert.equal(manager.trackJoinError(true), undefined);
    assert.equal(manager.join("legacy", "Old"), false);
    assert.equal(manager.has("legacy"), false);
  }
  assert.ok(manager.join("legacy", "Updated", true));
  assert.equal(frame("legacy").trackId, 4);
  assert.equal(frame("legacy").drivers.length, 2);
  select(0, "p1");
  assert.ok(manager.join("old", "Old"));
  assert.equal(frame("old").trackId, 0);
  assert.equal(frame("old").lapRevision, 6);
});

test("track changes share the lap revision, invalidate stale consent and preserve customisation", () => {
  const { manager, frame, heat, ids, step, select, ready, start } = lobby(8);
  manager.handle("p5", { type: "choose", heat, color: 2, style: "club" });
  for (const id of ids) ready(id);
  step();
  const original = frame();
  assert.equal(original.trackId, 0);
  assert.ok(original.drivers.every(d => d.ready));
  for (const invalid of [-1, 5, 1.5, Infinity, NaN, "1", false, undefined, null, [], {}]) select(invalid);
  select(0);
  select(2, "p1");
  manager.handle("p0", { type: "track", heat: heat - 1, trackId: 1 });
  step();
  assert.equal(frame(), original);

  select(1);
  select(0);
  for (const id of ids) ready(id);
  start();
  step();
  assert.equal(frame().phase, "lobby");
  assert.equal(frame().trackId, 0);
  assert.equal(frame().lapRevision, 3);
  assert.ok(frame().drivers.every(d => !d.ready));
  manager.handle("p0", { type: "laps", heat, laps: 2 });
  select(3);
  select(3);
  step();
  for (const id of ids) {
    assert.equal(frame(id).trackId, 3);
    assert.equal(frame(id).laps, 2);
    assert.equal(frame(id).lapRevision, 5);
    ready(id);
  }
  start("p0", 4);
  step();
  assert.equal(frame().phase, "lobby");
  const car = frame().drivers.find(d => d.slot === 5)!;
  assert.equal(car.color, 2);
  assert.equal(car.style, "club");
  assert.equal(car.name, "p5");
  assert.ok(frame().drivers.every(d => d.ready && !("course" in d)));
  start();
  select(2);
  step();
  assert.equal(frame().phase, "countdown");
  assert.equal(frame().trackId, 3);
  assert.equal(frame().lapRevision, undefined);
});

test("a host change retains the course, including late arrivals and a reset during the race", () => {
  const { manager, frame, heat, step, select, ready, start, returned } = lobby(3);
  const independent = lobby(1);
  select(2);
  manager.drop("p0");
  assert.ok(manager.join("late", "Late", true));
  const next = frame("late");
  assert.equal(next.host, 1);
  assert.equal(next.trackId, 2);
  assert.equal(next.drivers[0].slot, 0);
  assert.equal(next.drivers[0].progress, raceTrack(2).length - 5);
  select(4, "late");
  step();
  assert.equal(frame("p1").trackId, 2);
  select(4, "p1");
  step();
  for (const id of ["p1", "p2", "late"]) ready(id);
  start("p1");
  manager.drop("p1");
  step(3 * RACE_HZ);
  const before = frame("p2");
  assert.equal(before.phase, "running");
  assert.equal(before.host, 2);
  assert.equal(before.trackId, 4);
  assert.equal(before.entrants, 3);
  assert.ok(independent.manager.join("other", "Other"));
  independent.step();
  assert.equal(independent.frame().trackId, 0);
  assert.equal(independent.frame().drivers[1].progress, raceTrack(0).length - 5);
  select(1, "p2");
  manager.handle("p2", { type: "reset", heat });
  step();
  const after = frame("p2");
  assert.equal(after.trackId, 4);
  const reset = after.drivers.find(d => d.slot === 2)!;
  assert.ok(reset.progress < before.drivers.find(d => d.slot === 2)!.progress);
  assert.equal(reset.nextGate, 0);
  assert.equal(reset.speed, 0);
  const p = raceTrack(4).sampleTrack(reset.progress);
  assert.ok(Math.hypot(p.x - reset.x, p.z - reset.z) < 1e-6);
  manager.handle("p2", { type: "leave", heat });
  manager.drop("late");
  assert.deepEqual(returned, ["p2"]);
  assert.ok(manager.join("new", "New"));
  assert.equal(frame("new").trackId, 0);
  assert.equal(frame("new").lapRevision, 1);
  assert.notEqual(frame("new").heat, heat);
});

// Use only the same discrete controls and 20 Hz snapshots as the client.
function follow(course: RaceTrack, d: RaceDriver, seq: number): RaceControl {
  const target = course.sampleTrack(d.progress + 8);
  const turn = Math.atan2(target.x - d.x, target.z - d.z) - d.yaw;
  const angle = Math.atan2(Math.sin(turn), Math.cos(turn));
  return {
    throttle: seq >= 25 * d.slot && d.speed < 11 ? 1 : 0,
    steer: Math.abs(angle) < 0.055 ? 0 : angle > 0 ? -1 : 1,
    brake: false, boost: false,
  };
}

for (const course of RACE_TRACKS) {
  test(course.name + " · eight drivers complete two ordered laps and return once", t => {
    const { manager, frame, ids, heat, step, select, ready, start, returned } = lobby(RACE_LIMIT);
    select(course.id);
    manager.handle("p0", { type: "laps", heat, laps: 2 });
    step();
    for (const id of ids) ready(id);
    start();
    step(3 * RACE_HZ);
    assert.equal(frame().phase, "running");
    const crossings = ids.map(() => 0);
    const first = ids.map(() => 0);
    const gateCount = course.gates.length;
    const maxUpdates = Math.ceil(frame().remainingMs / 50); // 20 Hz
    for (let seq = 0; seq < maxUpdates && frame().phase === "running"; seq++) {
      for (const d of frame().drivers) {
        if (d.finishMs === null)
          manager.handle(ids[d.slot], { type: "drive", heat, seq, ...follow(course, d, seq) });
      }
      step();
      for (const d of frame().drivers) {
        if (d.nextGate !== crossings[d.slot] % gateCount) {
          crossings[d.slot]++;
          assert.equal(d.nextGate, crossings[d.slot] % gateCount);
        }
        if (d.lap === 2 && !first[d.slot]) first[d.slot] = d.bestMs!;
      }
    }
    const result = frame();
    assert.equal(result.phase, "results");
    assert.equal(result.trackId, course.id);
    assert.equal(result.finishers?.length, RACE_LIMIT);
    assert.deepEqual(crossings, ids.map(() => 2 * gateCount));
    for (const [i, d] of result.drivers.entries()) {
      const lap1 = first[d.slot];
      assert.equal(d.rank, i + 1);
      assert.equal(d.lap, 2);
      assert.equal(d.progress, course.length);
      assert.ok(lap1 > 0 && d.finishMs && d.finishMs > lap1 && d.bestMs);
      assert.ok(Math.abs(d.bestMs - Math.min(lap1, d.finishMs - lap1)) <= 1);
    }
    t.diagnostic(`${gateCount} gates per lap, finish times in ms: ${result.drivers.map(d => d.finishMs).join(", ")}`);
    select((course.id + 1) % RACE_TRACKS.length);
    step();
    assert.equal(frame().trackId, course.id);
    step(15 * RACE_HZ);
    assert.deepEqual(returned, ids);
    assert.ok(manager.join("p0", "Again"));
    select(3); // stale heat
    step();
    assert.notEqual(frame().heat, heat);
    assert.equal(frame().trackId, 0);
    assert.equal(frame().laps, 3);
    assert.equal(frame().drivers[0].finishMs, null);
  });
}
