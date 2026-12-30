import test from "node:test";
import assert from "node:assert/strict";
import { SignalManager } from "../server/signal/manager";
import { SignalHunt, collectorSpeed, type Seeker } from "../server/signal/hunt";
import { SIGNAL_HZ, SIGNAL_PAGES, type SignalFrame } from "../shared/signal/contract";
import { signalMap, SIGNAL_MAPS, type SignalPoint } from "../shared/signal/maps";
import { signalFits, signalSight, signalWatching } from "../shared/signal/geometry";
import { exploreSignal, HUNT_SEEDS, simulateSignal } from "../scripts/signal-balance";

const controls = { type: "move", seq: 1, forward: 1, right: 0, yaw: 0, pitch: 0, light: true, sprint: false };
const toward = (p: SignalPoint, c: SignalPoint) => Math.atan2(c.x - p.x, c.z - p.z);
function fixture(n = 1, nextSeed?: () => number) {
  const frames = new Map<string, SignalFrame>();
  const returns: string[] = [];
  let sent = 0;
  const manager = new SignalManager((id, event) => {
    assert(event.type === "frame");
    frames.set(id, event.frame);
    sent++;
  }, (id, heat, reason) => {
    assert(!manager.has(id));
    assert.equal(heat, frames.get(id)?.heat);
    assert(reason.length);
    returns.push(id);
  }, nextSeed);
  const id = (i: number) => "private-member-" + i;
  const join = (i: number) => manager.join(id(i), "Člen " + i);
  for (let i = 0; i < n; i++) assert(join(i));
  const frame = (i = 0) => frames.get(id(i))!;
  const send = (i: number, message: Record<string, unknown>) =>
    manager.handle(id(i), { heat: frame(i).heat, ...message });
  const step = (ticks = 3) => { for (let i = 0; i < ticks; ++i) manager.step(); };
  return { manager, join, id, step, send, frame, returns, sent: () => sent };
}

test("three slots, bounded publication, lobby authority and host succession", () => {
  const { manager, join, id, send, frame, step, returns, sent } = fixture(3);
  assert(!join(0) && !join(3));
  step();
  assert.equal(sent(), 6);
  for (let i = 0; i < 100; ++i) send(1, { type: "map", mapIndex: 2 });
  send(1, { type: "start" });
  step(SIGNAL_HZ);
  assert.equal(sent(), 6);
  assert.equal(frame().mapIndex, 0);
  assert.equal(frame().phase, "lobby");
  assert.doesNotMatch(JSON.stringify(frame()), /private-member|lastInput|exhausted/);
  manager.drop(id(0));
  manager.drop(id(0));
  assert(join(3));
  send(1, { type: "map", mapIndex: 2 });
  step();
  assert.equal(frame(1).host, 1);
  assert.equal(frame(1).mapIndex, 2);
  assert.deepEqual(frame(1).players.map(p => p.slot), [1, 2, 0]);
  send(1, { type: "start" });
  step();
  assert.equal(frame(3).phase, "running");
  send(3, { type: "leave" });
  assert(!join(4));
  manager.drop(id(1));
  step();
  assert.equal(frame(2).host, 2);
  assert.deepEqual(returns, [id(3)]);
  const total = sent();
  manager.dispose();
  step(SIGNAL_HZ);
  assert.equal(sent(), total);
  assert(!join(1));
});

test("foreign generations, stale controls, invalid packets and distant notes cannot change the run", () => {
  const { manager, id, send, step, frame } = fixture();
  for (const mapIndex of [1.5, -1, 3, Infinity, NaN, "1"]) send(0, { type: "map", mapIndex });
  send(0, { type: "start", heat: frame().heat + 1 });
  step();
  assert.equal(frame().phase, "lobby");
  assert.equal(frame().mapIndex, 0);
  send(0, { type: "start" });
  const original = frame().players[0];
  for (const invalid of [null, [], {}, 0, { ...controls, yaw: 0 }]) manager.handle(id(0), invalid);
  for (const change of [{ yaw: NaN }, { pitch: Infinity }, { forward: 2 }, { right: 1.1 },
    { light: 1 }, { seq: 2 ** 31 }, { seq: .5 }, { sprint: "yes" }, { hidden: true },
    { noise: 0 }, { frozen: true }, { seed: 1 }, { x: 2 }, { collector: {} },
    { mustMove: true }, { mustMove: false }]) send(0, { ...controls, ...change });
  for (const note of [0, 1, 7, 8, 32, -1, .2, "0"]) send(0, { type: "pickup", note });
  step();
  assert.equal(frame().collected, 0);
  assert.equal(frame().players[0].z, original.z);
  send(0, { ...controls, right: 1 });
  send(0, { ...controls, seq: 1, forward: -1 });
  step(18);
  const moved = frame().players[0];
  assert(moved.x < original.x && moved.z > original.z);
  assert(Math.abs(Math.hypot(moved.x - original.x, moved.z - original.z) - 3.4 * .3) < 1e-6);
  step(15);
  assert.equal(frame().players[0].z, moved.z);
  assert.equal(frame().players[0].x, moved.x);
});

function interruptedLook() {
  const f = fixture(2, () => 49);
  const { x, z } = f.frame().players[0];
  // Isolate the publication boundary with a nearby guard on the open spawn lane.
  Object.assign(f.manager["hunt"].collector, { x, z: z + 4 });
  const look = (seq: number, yaw: number) => f.send(0, { ...controls, seq, yaw, forward: 0 });
  f.send(0, { type: "start" });
  look(1, 0);
  f.step(15);
  assert(f.frame().collector.frozen);
  look(2, Math.PI);
  f.step(3);
  assert(!f.frame().collector.frozen && !f.frame().collector.hidden);
  assert(f.frame().players.every(p => !("mustMove" in p)));
  look(3, 0);
  f.step(3);
  const snapshot = f.frame();
  assert(snapshot.collector.hidden && !snapshot.collector.frozen);
  assert.equal(snapshot.players[0].mustMove, true);
  assert(!("mustMove" in snapshot.players[1]));
  assert.doesNotMatch(JSON.stringify(snapshot), /watchPosts/);
  return f;
}

test("mustMove survives a 15+3+3 interrupted look and clears after three metres of actual movement", () => {
  const { frame, send, step } = interruptedLook();
  const before = frame();
  send(0, { ...controls, seq: 4, mustMove: false, sprint: true });
  step();
  assert.equal(frame().players[0].z, before.players[0].z);
  assert(frame().players[0].mustMove);
  send(0, { ...controls, seq: 4, sprint: true });
  step(18);
  send(0, { ...controls, seq: 5, sprint: true });
  step(12);
  assert(frame().players[0].mustMove);
  step(3);
  assert(frame().players.every(p => !("mustMove" in p)));
  assert(before.players[0].mustMove);
});

test("mustMove stays with its owner during a peer's freeze and disappears on capture", () => {
  const { frame, send, step, manager } = interruptedLook();
  for (let i = 0; i < 60 && frame().collector.hidden; i++) step();
  assert(!frame().collector.hidden);
  step(SIGNAL_HZ);
  const [owner, peer] = frame().players;
  const guard = manager["hunt"].collector;
  Object.assign(guard, { x: owner.x, z: owner.z + .68 });
  send(1, { ...controls, forward: 0, yaw: toward(peer, guard) });
  step();
  assert(frame().collector.frozen && frame().players[0].mustMove);
  assert(!("mustMove" in frame().players[1]));
  send(1, { ...controls, seq: 2, forward: 0, yaw: Math.PI });
  step();
  assert(!frame().players[0].alive && frame().players[1].alive);
  assert(frame().players.every(p => !("mustMove" in p)));
});

test("mustMove is omitted from the result, the next lobby and the next start", () => {
  const { frame, send, step, manager } = interruptedLook();
  const hunt = manager["hunt"];
  const note = hunt.map.notes[0];
  hunt.collected = 254;
  Object.assign(manager["members"][1].player, { x: note.x, z: note.z - 1, yaw: 0 });
  send(1, { type: "pickup", note: 0 });
  step();
  assert.equal(frame().phase, "won");
  assert(frame().players.every(p => !("mustMove" in p)));
  send(0, { type: "restart" });
  step();
  assert.equal(frame().phase, "lobby");
  assert(frame().players.every(p => !("mustMove" in p)));
  send(0, { type: "start" });
  step();
  assert.equal(frame().phase, "running");
  assert(frame().players.every(p => !("mustMove" in p)));
});

function seeker(x: number, z: number, slot = 0): Seeker {
  return { lastInput: 0, exhausted: false,
    player: { slot, name: "test", x, z, yaw: 0, pitch: 0, light: false, alive: true, stamina: 1, noise: 0 } };
}

test("a teammate's unoccluded gaze protects everyone, even at contact, until stale", () => {
  const hunt = new SignalHunt(signalMap(0));
  const { x, z } = hunt.collector;
  const close = seeker(x, z + .7);
  const watcher = seeker(x, z + 3, 1);
  watcher.player.yaw = Math.PI;
  hunt.step([close, watcher], 1, 1);
  assert(hunt.collector.frozen && close.player.alive);
  assert.equal(hunt.collector.z, z);
  hunt.step([close, watcher], SIGNAL_HZ + 1, 2);
  assert(!hunt.collector.frozen && !close.player.alive);
  assert(watcher.player.alive);
  close.player.yaw = Math.PI;
  close.lastInput = SIGNAL_HZ + 2;
  hunt.step([close, watcher], SIGNAL_HZ + 2, 3);
  assert(hunt.collector.z > z);
});

test("looking through the first red container does not freeze pursuit", () => {
  const map = signalMap(0);
  const { x, z } = map.notes[0];
  const player = seeker(x, z - 2);
  const hunt = new SignalHunt(map);
  const c = hunt.collector;
  c.x = x; c.z = z + 5;
  const start = { ...c };
  assert(signalFits(map, c) && signalFits(map, player.player));
  player.player.yaw = toward(player.player, c);
  assert(!signalWatching(map, player.player, c));
  hunt.step([player], 1, 1);
  assert(!c.frozen && player.player.alive);
  assert(Math.hypot(c.x - start.x, c.z - start.z) > 0);
});

for (const map of SIGNAL_MAPS) test("the guard resumes pursuit behind a trunk or dorm wall on " + map.name, () => {
  const tree = map.solids.find(s => s.kind === "tree");
  assert(tree);
  // Place the same observer on either side of the obstruction. Both poses
  // face the guard and only the unobstructed one should stop him.
  for (const [x, z, hiddenX, withoutCover] of [
    [tree.x + 1.6, tree.z, tree.x - 1.6, { ...map, solids: map.solids.filter(s => s !== tree) }],
    [15, -20, -15, { ...map, buildings: [] }],
  ] as const) {
    const hunt = new SignalHunt(map);
    const guard = hunt.collector;
    guard.x = x;
    guard.z = z;
    const visible = seeker(x, z - 2);
    const hidden = seeker(hiddenX, z);
    assert(signalFits(map, guard) && signalFits(map, visible.player) && signalFits(map, hidden.player));
    visible.player.yaw = toward(visible.player, guard);
    hidden.player.yaw = toward(hidden.player, guard);
    assert(signalSight(map, visible.player, guard));
    assert(!signalSight(map, hidden.player, guard));
    assert(signalWatching(withoutCover, hidden.player, guard));
    hunt.step([visible], 1, 1);
    assert(guard.frozen && guard.x === x && guard.z === z);
    hunt.step([hidden], 2, 2);
    assert(!guard.frozen && hidden.player.alive);
    assert(Math.hypot(guard.x - x, guard.z - z) > 0);
    visible.player.yaw = toward(visible.player, guard);
    hunt.step([visible], 3, 3);
    assert(guard.frozen);
  }
});

test("a thin trunk prevents contact only on the obstructed side", () => {
  const map = signalMap(2);
  const tree = map.solids.find(s => s.kind === "tree" && s.w < .37);
  assert(tree);
  const hunt = new SignalHunt(map);
  const guard = hunt.collector;
  guard.x = tree.x + .55;
  guard.z = tree.z;
  const hidden = seeker(tree.x - .55, tree.z);
  const exposed = seeker(guard.x, guard.z + .7, 1);
  assert(signalFits(map, guard) && signalFits(map, hidden.player) && signalFits(map, exposed.player));
  assert(!signalSight(map, hidden.player, guard) && signalSight(map, exposed.player, guard));
  hunt.step([hidden, exposed], 1, 1);
  assert(!guard.frozen && hidden.player.alive && !exposed.player.alive);
});

test("collector speed grows with time and found notes, and falls for larger teams", () => {
  for (let i = 0; i < SIGNAL_PAGES; ++i) {
    assert(collectorSpeed(i, 60, 1) > collectorSpeed(i, 60, 2));
    assert(collectorSpeed(i, 60, 2) > collectorSpeed(i, 60, 3));
    assert(collectorSpeed(i, 90, 1) > collectorSpeed(i, 30, 1));
    assert(collectorSpeed(i + 1, 60, 1) > collectorSpeed(i, 60, 1));
  }
});

test("the first valid interaction owns a shared note, not a dead player or a second tap", () => {
  const map = signalMap(0), note = map.notes[0];
  const hunt = new SignalHunt(map);
  const first = seeker(note.x, note.z - 1).player;
  const second = { ...first, slot: 1 };
  first.alive = false;
  assert(!hunt.pickup(first, 0));
  first.alive = true;
  first.yaw = Math.PI;
  assert(!hunt.pickup(first, 0));
  first.yaw = 0;
  assert(hunt.pickup(first, 0));
  assert(!hunt.pickup(second, 0));
  assert(!hunt.pickup(first, 0));
  assert.equal(hunt.collected, 1);
});

test("synchronous disconnect while publishing does not deliver to the dropped slot or skip the survivor", () => {
  const received: string[] = [];
  let dropping = false;
  const manager = new SignalManager(id => {
    received.push(id);
    if (dropping && id === "a") manager.drop("b");
  }, () => assert.fail());
  for (const id of ["a", "b", "c"]) assert(manager.join(id, "Člen"));
  dropping = true;
  for (let i = 0; i < 3; i++) manager.step();
  assert.deepEqual(received, ["a", "b", "c", "a", "c"]);
});

test("the first solo start is immediate, but an early command cannot skip results or the next lobby", () => {
  const { frame, send, step } = fixture();
  const heat = frame().heat;
  send(0, { type: "map", mapIndex: 1 });
  send(0, { type: "start" });
  step();
  assert.equal(frame().phase, "running");
  assert.equal(frame().tick, 3);
  for (let i = 0; i < 80 * SIGNAL_HZ && frame().phase === "running"; i++) {
    send(0, { type: "restart" });
    step(1);
  }
  assert.equal(frame().phase, "lost");
  send(0, { type: "restart" });
  send(0, { type: "start", heat: heat + 1 });
  step();
  assert.equal(frame().heat, heat + 1);
  assert.equal(frame().phase, "lobby");
  send(0, { type: "start" });
  step();
  assert.equal(frame().phase, "running");
});

test("loss, rematch with a fresh generation, return on timeout and idle teardown", () => {
  const { manager, frame, send, join, id, step, returns } = fixture();
  const heat = frame().heat;
  send(0, { type: "map", mapIndex: 1 });
  send(0, { type: "start" });
  for (let i = 0; i < 120 && frame().phase !== "lost"; ++i) step(SIGNAL_HZ);
  assert.equal(frame().phase, "lost");
  send(0, { type: "restart" });
  step();
  assert.equal(frame().phase, "lobby");
  assert.equal(frame().mapIndex, 1);
  assert(frame().heat > heat && frame().players[0].alive);
  assert.equal(frame().collected, 0);
  send(0, { type: "leave", heat });
  assert(manager.has(id(0)));
  step(180 * SIGNAL_HZ);
  assert.deepEqual(returns, [id(0)]);
  assert(join(1));
  assert.equal(frame(1).mapIndex, 0);
});

for (const map of SIGNAL_MAPS) test("all eight notes are attainable in solo, duo and trio on " + map.name, () => {
  for (const count of [1, 2, 3]) {
    const result = simulateSignal(map.id, count);
    assert.equal(result.phase, "won", JSON.stringify(result));
    assert.equal(result.mask, 255);
    assert.equal(result.survivors, count);
    assert.equal(result.taken.reduce((a, b) => a + b), 8);
    assert(result.taken.every(n => n > 0));
  }
});

for (const map of SIGNAL_MAPS) test("standing unguarded loses in solo, duo and trio on " + map.name, () => {
  for (const count of [1, 2, 3]) {
    const result = simulateSignal(map.id, count, false);
    assert.equal(result.phase, "lost", JSON.stringify(result));
    assert.equal(result.survivors, 0);
    assert.equal(result.mask, 0);
    assert.equal(result.frozenSamples, 0);
    const watcher = simulateSignal(map.id, count, "watch");
    assert.equal(watcher.phase, "lost", JSON.stringify(watcher));
    assert(watcher.frozenSamples > 0 && watcher.returns.length > 0);
    assert.equal(watcher.survivors, 0);
  }
});

for (const map of SIGNAL_MAPS) test("exploration with input gaps and no known notes on " + map.name, () => {
  for (const count of [1, 2, 3]) {
    const attempts = HUNT_SEEDS.flatMap(seed =>
      [exploreSignal(map.id, 1, count, seed), exploreSignal(map.id, -1, count, seed)]);
    for (const attempt of attempts) {
      assert(attempt.detections >= attempt.pages && attempt.pauses > 0);
      assert.notEqual(attempt.phase, "running", JSON.stringify(attempt));
      assert.equal(attempt.survivors > 0, attempt.phase !== "lost");
      if (count === 1) assert.equal(attempt.alive, attempt.phase !== "lost");
      if (attempt.phase === "won") assert.equal(attempt.mask, 255);
    }
    const wins = attempts.filter(a => a.phase === "won");
    assert.equal(new Set(wins.map(w => w.turn)).size, 2, JSON.stringify(attempts));
    for (const win of wins) {
      assert.equal(win.pages, SIGNAL_PAGES);
      assert(win.frozen > 0);
    }
  }
});
