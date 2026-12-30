import { test } from "node:test";
import assert from "node:assert/strict";
import { RaceManager } from "../server/race/manager";
import { RACE_HZ, type RaceControl, type RaceDriver, type RaceFrame } from "../shared/race/contract";
import { GATES, TRACK_LENGTH, sampleTrack } from "../shared/race/track";

const gas: RaceControl = { throttle: 1, steer: 0, boost: false, brake: false };
const idle: RaceControl = { ...gas, throttle: 0 };

function fixture(count = 1) {
  const frames = new Map<string, RaceFrame>();
  const slots = new Map<string, number>();
  const returns: { id: string; heat: number; reason: string }[] = [];
  const errors: string[] = [];
  let sent = 0;
  const manager = new RaceManager((id, event) => {
    if (event.type === "frame") {
      frames.set(id, event.frame);
      slots.set(id, event.you);
      sent++;
    } else if (event.type === "error") errors.push(event.reason);
    else assert.fail("only the room sends left");
  }, (id, heat, reason) => {
    assert.equal(manager.has(id), false);
    returns.push({ id, heat, reason });
  });
  const ids = Array.from({ length: count }, (_, n) => "p" + n);
  for (const id of ids) assert.ok(manager.join(id, "Driver " + id));
  const frame = (id = "p0") => frames.get(id)!;
  const heat = frame().heat;
  const driver = (id = "p0") => frame(id).drivers.find(d => d.slot === slots.get(id))!;
  const send = (id: string, type: string, data = {}) => {
    const revision = type === "ready" || type === "start" ? { lapRevision: frame(id).lapRevision } : {};
    manager.handle(id, { type, heat, ...revision, ...data });
  };
  const step = (ticks = 3) => {
    for (let i = 0; i < ticks; i++) manager.step();
  };
  const start = (laps = 1) => {
    send("p0", "laps", { laps });
    step(); // wait for each client to see the new settings
    for (const id of ids) send(id, "ready", { ready: true });
    send("p0", "start");
    step(3 * RACE_HZ);
    assert.equal(frame().phase, "running");
  };
  return { manager, ids, slots, frame, heat, driver, send, step, start, returns, errors, sent: () => sent };
}

test("8+1, private slot assignment, bounded lobby fan-out, replacement and host succession", () => {
  const { manager, frame, slots, sent, send, step, returns } = fixture(8);
  assert.equal(sent(), 8);
  assert.deepEqual([...slots.values()], [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(frame("p7").drivers.length, 8);
  for (const d of frame("p7").drivers) {
    const row = sampleTrack(-5 - 8 * Math.floor(d.slot / 2));
    assert.equal(d.progress, row.s);
    assert.equal(sampleTrack(d.progress).y, row.y);
    assert.equal(d.rank, d.slot + 1);
    assert.equal(d.lap, 1);
  }
  assert.equal(frame("p7").laps, 3);
  assert.equal(manager.join("p8", "extra"), false);
  assert.equal(manager.join("p0", "duplicate"), false);
  assert.ok(!manager.has("p8"));
  step(120);
  assert.equal(sent(), 16);
  assert.equal(frame().host, 0);
  assert.ok(!JSON.stringify(frame()).includes('"id"'));
  for (let i = 0; i < 100; i++) send("p3", "ready", { ready: i % 2 === 1 });
  step();
  assert.equal(sent(), 24);
  send("p0", "leave");
  send("p0", "leave");
  assert.equal(returns.length, 1);
  assert.ok(manager.join("p8", "replacement"));
  assert.equal(slots.get("p8"), 0);
  assert.equal(frame("p8").host, 1);
  manager.drop("p1");
  manager.drop("p1");
  step();
  assert.equal(returns.length, 1);
  assert.equal(frame("p2").host, 2);
  assert.equal(frame("p2").drivers.length, 7);
});

test("lobby accepts only valid style, color, lap count, own readiness and host start", () => {
  const { manager, send, frame, driver, heat, step, errors } = fixture(2);
  for (const invalid of [null, 1, [], "start", {}, { type: "ready", ready: true }, { type: "start", heat: heat + 1 }])
    manager.handle("p0", invalid);
  for (const laps of [-1, 0, 1.5, 11, NaN, Infinity, "3", null]) send("p0", "laps", { laps });
  for (const color of [-1, 8, 1.25, NaN, "1"]) send("p1", "choose", { color, style: "stripe" });
  send("p1", "choose", { color: 2, style: "unsafe" });
  send("p1", "laps", { laps: 10 });
  send("p0", "ready", { ready: 1 });
  send("p0", "start");
  step();
  assert.equal(errors.length, 1);
  assert.equal(frame().laps, 3);
  assert.equal(driver("p1").color, 1);
  assert.equal(driver("p1").style, "sport");
  assert.ok(!driver().ready);
  for (const id of ["p0", "p1"]) send(id, "ready", { ready: true });
  send("p1", "start");
  send("p0", "laps", { laps: 10 });
  step();
  assert.equal(frame().phase, "lobby");
  assert.equal(frame().laps, 10);
  assert.ok(frame().drivers.every(d => !d.ready));
  send("p0", "choose", { color: 0, style: "club" });
  send("p1", "ready", { ready: true });
  send("p1", "choose", { color: 7, style: "stripe" });
  step();
  assert.equal(driver().style, "club");
  assert.equal(driver("p1").style, "stripe");
  assert.equal(driver("p1").color, 7);
  assert.ok(!driver("p1").ready);
  send("p1", "ready", { ready: true });
  send("p0", "ready", { ready: true });
  send("p0", "start");
  send("p0", "laps", { laps: 1 });
  send("p0", "choose", { color: 7, style: "stripe" });
  assert.equal(manager.join("p2", "late"), false);
  step();
  assert.equal(frame().phase, "countdown");
  assert.equal(frame().countdown, 3);
  assert.equal(frame().laps, 10);
  assert.equal(driver().color, 0);
  manager.drop("p0");
  step(57);
  assert.equal(frame("p1").countdown, 2);
  assert.equal(frame("p1").entrants, 2);
  assert.ok(!("finishers" in frame("p1")));
  assert.equal(frame("p1").host, 1);
  step(60);
  assert.equal(frame("p1").countdown, 1);
  send("p1", "drive", { ...gas, seq: 100 });
  step(60);
  assert.equal(frame("p1").phase, "running");
  assert.equal(manager.join("p2", "late"), false);
  assert.equal(frame("p1").elapsedMs, 0);
  step();
  assert.equal(driver("p1").speed, 0);
});

test("returning to three laps rejects earlier consent and start even within one broadcast interval", () => {
  const { ids, send, frame, step, driver, manager, heat } = fixture(8);
  step();
  const original = frame().lapRevision;
  assert.equal(original, 1);
  for (const id of ids) send(id, "ready", { ready: true });
  send("p0", "laps", { laps: 10 });
  send("p0", "laps", { laps: 3 });
  send("p7", "ready", { ready: true }); // still sees the initial three laps
  step();
  assert.equal(frame().laps, 3);
  assert.equal(frame().lapRevision, original + 2);
  assert.ok(frame().drivers.every(d => !d.ready));
  send("p0", "laps", { laps: 3 });
  send("p7", "laps", { laps: 4 });
  for (const id of ids.slice(0, 7)) send(id, "ready", { ready: true });
  const stale = [original, original + 1, original + 3, undefined, "3", 3.5, null, NaN];
  for (const lapRevision of stale) send("p7", "ready", { ready: true, lapRevision });
  manager.handle("p7", { type: "ready", heat, ready: true });
  send("p0", "start");
  step();
  assert.equal(frame().phase, "lobby");
  assert.ok(!driver("p7").ready);
  assert.equal(frame().lapRevision, original + 2);
  send("p7", "ready", { ready: true });
  send("p7", "ready", { ready: false, lapRevision: original });
  manager.handle("p0", { type: "start", heat });
  for (const lapRevision of stale) send("p0", "start", { lapRevision });
  step();
  assert.ok(frame().drivers.every(d => d.ready));
  assert.equal(frame().phase, "lobby");
  send("p0", "start");
  step();
  for (const id of ids) {
    assert.equal(frame(id).phase, "countdown");
    assert.equal(frame(id).tick, frame().tick);
    assert.ok(!("lapRevision" in frame(id)));
  }
});

test("20 Hz snapshots, bad packets and stale sequences cannot move or keep driving a car", () => {
  const { manager, sent, send, frame, driver, step, start, heat } = fixture();
  start();
  const before = driver(), count = sent();
  for (const patch of [
    { seq: -1 }, { seq: 1.5 }, { seq: Number.MAX_SAFE_INTEGER }, { seq: "1" },
    { steer: 0.1 }, { steer: null }, { throttle: 2 }, { throttle: NaN }, { boost: 1 },
    { brake: "true" }, { heat: heat - 1 },
  ]) send("p0", "drive", { ...gas, seq: 5, ...patch });
  manager.handle("other", { type: "drive", heat, seq: 1, ...gas });
  step(60);
  assert.equal(sent() - count, 20);
  assert.equal(driver().x, before.x);
  assert.equal(driver().speed, 0);
  for (let seq = 0; seq < 60; seq++) {
    send("p0", "drive", { ...gas, seq, x: -1e6, lap: 6, finishMs: 1, charge: 3 });
    step();
  }
  assert.ok(driver().speed > 15);
  assert.equal(driver().charge, 0);
  assert.equal(driver().finishMs, null);
  assert.equal(driver().lap, 1);
  assert.equal(driver().nextGate, 1);
  for (let i = 0; i < 60; i++) {
    send("p0", "drive", { ...gas, seq: i });
    step();
  }
  assert.ok(Math.abs(driver().speed) < 0.001);
  assert.equal(frame().phase, "running");
  assert.equal(before.speed, 0);
  assert.equal(before.progress, TRACK_LENGTH - 5);
});

test("server meters held Shift per tick and ignores expired pulses, replays and stale inputs", () => {
  const { start, driver, send, step } = fixture();
  start();
  let seq = 0;
  for (let tick = 0; tick < 300; tick += 2) {
    const steer = ([1, -1, -1, 1] as const)[Math.floor((tick - 174) / 28)] ?? 0;
    send("p0", "drive", { ...gas, seq: ++seq, steer, brake: !!steer });
    step(2);
  }
  const before = driver();
  assert.ok(before.charge > 1 && before.charge < 1.3);
  send("p0", "drive", { ...gas, seq: ++seq, boost: true });
  send("p0", "drive", { ...gas, seq: ++seq, boost: false });
  step();
  assert.equal(driver().boosting, false);
  assert.equal(driver().charge, before.charge);
  for (let i = 0; i < 6; i++) {
    send("p0", "drive", { ...gas, seq: ++seq, boost: true });
    step(2);
  }
  const released = driver();
  assert.ok(released.boosting);
  assert.ok(Math.abs(released.charge - (before.charge - 12 / 72)) < 1e-9);
  send("p0", "drive", { ...gas, seq: ++seq });
  send("p0", "drive", { ...gas, seq: seq - 1, boost: true });
  step();
  assert.ok(driver().boosting);
  assert.equal(driver().charge, released.charge);
  step(6);
  assert.equal(driver().boosting, false);
  assert.equal(driver().charge, released.charge);
  send("p0", "drive", { ...gas, seq: ++seq, boost: true });
  step(18);
  const lastFresh = driver();
  assert.ok(lastFresh.boosting);
  assert.ok(Math.abs(lastFresh.charge - (released.charge - 18 / 72)) < 1e-9);
  send("p0", "drive", { ...gas, seq, boost: true });
  step();
  assert.equal(driver().boosting, false);
  assert.equal(driver().charge, lastFresh.charge);
});

test("leader reflects actual distance, stale heat cannot drive, reset never advances or repeats immediately", () => {
  const { send, frame, driver, step, start, heat } = fixture(2);
  start();
  for (let seq = 0; seq < 100; seq++) {
    send("p0", "drive", { ...gas, heat: heat - 1, seq });
    send("p1", "drive", { ...gas, seq });
    step();
  }
  assert.equal(frame().drivers[0].slot, 1);
  assert.equal(driver("p1").rank, 1);
  assert.equal(driver().rank, 2);
  assert.equal(driver().speed, 0);
  const old = driver("p1");
  send("p1", "reset");
  step();
  const reset = driver("p1");
  assert.ok(reset.progress < old.progress);
  assert.equal(reset.nextGate, old.nextGate);
  assert.equal(reset.speed, 0);
  send("p1", "reset");
  send("p1", "drive", { ...gas, seq: 99 });
  step();
  assert.equal(driver("p1").progress, reset.progress);
});

test("a silent lobby and missing drive stream expire, drop and dispose do not duplicate returns", () => {
  const { manager, step, frame, heat, returns, send } = fixture(2);
  step(180 * RACE_HZ);
  assert.deepEqual(returns.map(e => e.id), ["p0", "p1"]);
  assert.ok(returns.every(e => e.heat === heat && e.reason.length));
  assert.ok(manager.join("p0", "again"));
  const fresh = frame().heat;
  assert.notEqual(fresh, heat);
  send("p0", "leave");
  assert.ok(manager.has("p0"));
  send("p0", "ready", { heat: fresh, ready: true });
  send("p0", "start", { heat: fresh });
  step(63 * RACE_HZ);
  assert.equal(returns.length, 3);
  assert.equal(returns[2].heat, fresh);
  assert.ok(manager.join("p1", "next"));
  manager.drop("p1");
  assert.ok(manager.join("p2", "last"));
  manager.dispose();
  manager.dispose();
  step();
  assert.equal(returns.length, 3);
  assert.equal(manager.has("p2"), false);
  assert.equal(manager.join("p3", "closed"), false);
});

test("dropping a recipient during broadcast preserves all remaining drivers", () => {
  const received: string[] = [];
  const manager = new RaceManager((id, event) => {
    if (event.type !== "frame" || !event.frame.tick) return;
    if (id === "a") manager.drop(id);
    received.push(id);
  }, () => assert.fail());
  for (const id of ["a", "b", "c"]) manager.join(id, id);
  for (let i = 0; i < 6; i++) manager.step();
  assert.deepEqual(received, ["a", "b", "c", "b", "c"]);
  assert.ok(!manager.has("a") && manager.has("b") && manager.has("c"));
});

test("idle but connected drivers reach the absolute time limit without a false finish", () => {
  const { start, driver, send, step, frame } = fixture();
  start();
  const seconds = frame().remainingMs / 1000;
  assert.equal(seconds, 360);
  for (let seq = 0; seq < seconds; seq++) {
    send("p0", "drive", { seq, ...idle });
    step(RACE_HZ);
  }
  assert.equal(frame().phase, "results");
  assert.equal(driver().finishMs, null);
  assert.deepEqual(frame().finishers, []);
  assert.equal(driver().bestMs, null);
});

// Only public snapshots and the same three-state controls as a player. No
// direct access to an internal pose, gate, lap counter or timing field.
function follow(driver: RaceDriver, speed: number): RaceControl {
  const target = sampleTrack(driver.progress + 9);
  const turn = Math.atan2(target.x - driver.x, target.z - driver.z) - driver.yaw;
  const angle = Math.atan2(Math.sin(turn), Math.cos(turn));
  return { ...gas, throttle: driver.speed < speed ? 1 : 0, steer: Math.abs(angle) < 0.055 ? 0 : angle > 0 ? -1 : 1 };
}

test("solo time trial crosses every gate twice, records best lap and returns once", t => {
  const { manager, frame, driver, send, step, start, returns, heat } = fixture();
  start(2);
  const gates = [0];
  let firstLap = 0;
  for (let seq = 0; seq < 10000 && frame().phase === "running"; seq++) {
    send("p0", "drive", { ...follow(driver(), 13), seq });
    step();
    const d = driver();
    if (d.nextGate !== gates.at(-1)) gates.push(d.nextGate);
    if (!firstLap && d.lap === 2) firstLap = d.bestMs!;
  }
  assert.equal(frame().phase, "results");
  assert.ok(!manager.join("other", "late"));
  assert.equal(gates.length, GATES.length * 2 + 1);
  gates.forEach((g, i) => assert.equal(g, i % GATES.length));
  const result = driver();
  assert.ok(firstLap > 0 && result.finishMs && result.bestMs);
  assert.equal(result.progress, TRACK_LENGTH);
  assert.ok(Math.abs(result.bestMs - Math.min(firstLap, result.finishMs - firstLap)) <= 1);
  assert.equal(result.rank, 1);
  assert.equal(result.speed, 0);
  t.diagnostic(`Two laps, first ${firstLap} ms, best ${result.bestMs} ms, total ${result.finishMs} ms`);
  send("p0", "reset");
  send("p0", "drive", { ...gas, seq: 10001 });
  step(60);
  assert.equal(driver().finishMs, result.finishMs);
  step(15 * RACE_HZ);
  assert.equal(returns.length, 1);
  assert.ok(manager.join("p0", "new heat"));
  assert.notEqual(frame().heat, heat);
  assert.equal(driver().finishMs, null);
  assert.equal(frame().laps, 3);
});

test("all eight drivers can complete one heat via public controls, with a unique finish each", t => {
  const { frame, send, step, start, returns } = fixture(8);
  start();
  const gates = Array<number>(8).fill(0);
  for (let seq = 0; seq < 5000 && frame().phase === "running"; seq++) {
    for (const d of frame().drivers) {
      if (d.finishMs !== null) continue;
      const input = seq < 25 * d.slot ? idle : follow(d, 13);
      send("p" + d.slot, "drive", { ...input, seq });
    }
    step();
    for (const d of frame().drivers) {
      if (d.nextGate === (gates[d.slot] + 1) % GATES.length) gates[d.slot]++;
    }
  }
  const final = frame();
  assert.equal(final.phase, "results");
  assert.equal(final.drivers.length, 8);
  assert.deepEqual(gates, Array(8).fill(GATES.length));
  for (const [i, d] of final.drivers.entries()) {
    assert.equal(d.rank, i + 1);
    assert.equal(d.slot, i);
    assert.ok(d.finishMs && d.finishMs > (final.drivers[i - 1]?.finishMs ?? 0));
    assert.equal(d.bestMs, d.finishMs);
  }
  t.diagnostic(`${TRACK_LENGTH} m, ${GATES.length} gates, finish times in ms: ${final.drivers.map(d => d.finishMs).join(", ")}`);
  step(15 * RACE_HZ);
  assert.equal(returns.length, 8);
  assert.equal(new Set(returns.map(r => r.id)).size, 8);
});

for (const exit of ["leave", "drop"]) test(`two finishers keep their places after winner's ${exit}`, () => {
  const { manager, frame, driver, send, step, start, returns } = fixture(2);
  send("p0", "choose", { color: 6, style: "club" });
  start();
  let winningTime = 0;
  for (let seq = 0; seq < 6000 && frame("p1").phase === "running"; seq++) {
    if (manager.has("p0")) send("p0", "drive", { ...follow(driver(), 13), seq });
    send("p1", "drive", { ...(seq < 35 ? idle : follow(driver("p1"), 12)), seq });
    step();
    if (!winningTime && driver().finishMs) {
      winningTime = driver().finishMs!;
      assert.equal(driver().rank, 1);
      assert.ok(frame().remainingMs <= 90000);
      if (exit === "drop") manager.drop("p0");
      else send("p0", "leave");
      step();
      const live = frame("p1");
      assert.equal(live.phase, "running");
      assert.equal(live.drivers.length, 1);
      assert.equal(live.drivers[0].rank, 2);
      assert.equal(live.entrants, 2);
      assert.ok(!("finishers" in live));
    }
  }
  assert.equal(frame("p1").phase, "results");
  assert.ok(winningTime > 0 && driver("p1").finishMs! > winningTime);
  assert.equal(driver("p1").rank, 2);
  assert.equal(frame("p1").entrants, 2);
  assert.deepEqual(frame("p1").finishers, [
    { slot: 0, name: "Driver p0", color: 6, rank: 1, finishMs: winningTime },
    { slot: 1, name: "Driver p1", color: 1, rank: 2, finishMs: driver("p1").finishMs },
  ]);
  send("p1", "leave");
  assert.equal(returns.length, exit === "drop" ? 1 : 2);
  assert.ok(manager.join("next", "new heat"));
  assert.equal(frame("next").entrants, 1);
  assert.ok(!("finishers" in frame("next")));
  assert.equal(driver("next").rank, 1);
});
