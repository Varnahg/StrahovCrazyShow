import test from "node:test";
import assert from "node:assert/strict";
import { SignalManager } from "../server/signal/manager";
import { SignalHunt, collectorSpeed, type Seeker } from "../server/signal/hunt";
import { SIGNAL_HZ, SIGNAL_PAGES, type SignalFrame } from "../shared/signal/contract";
import { signalMap, SIGNAL_MAPS, type SignalPoint } from "../shared/signal/maps";
import { signalFits, signalWatching } from "../shared/signal/geometry";
import { exploreSignal, simulateSignal } from "../scripts/signal-balance";

const controls = { type: "move", seq: 1, forward: 1, right: 0, yaw: 0, pitch: 0, light: true, sprint: false };
const toward = (p: SignalPoint, c: SignalPoint) => Math.atan2(c.x - p.x, c.z - p.z);
function fixture(n = 1) {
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
  });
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
    { light: 1 }, { seq: 2 ** 31 }, { seq: .5 }, { sprint: "yes" }]) send(0, { ...controls, ...change });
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

function seeker(x: number, z: number, slot = 0): Seeker {
  return { lastInput: 0, exhausted: false,
    player: { slot, name: "test", x, z, yaw: 0, pitch: 0, light: false, alive: true, stamina: 1, noise: 0 } };
}

test("a teammate's unoccluded gaze protects everyone, even at contact, until stale", () => {
  const hunt = new SignalHunt(signalMap(0));
  const { x, z } = hunt.collector;
  const close = seeker(x, z + .95);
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
  const player = seeker(0, -34);
  const hunt = new SignalHunt(map);
  const c = hunt.collector;
  c.x = 0; c.z = -27;
  assert(signalFits(map, c) && signalFits(map, player.player));
  player.player.yaw = toward(player.player, c);
  assert(!signalWatching(map, player.player, c));
  hunt.step([player], 1, 1);
  assert(!c.frozen && player.player.alive);
  assert(Math.hypot(c.x, c.z + 27) > 0);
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
    assert.equal(result.taken.reduce((a, b) => a + b), 8);
    assert(result.taken.every(n => n > 0));
  }
});

test("solo can win on each map with pauses, local obstacle checks and no prior knowledge of the notes", () => {
  for (const map of SIGNAL_MAPS) {
    const attempts = [exploreSignal(map.id, 1), exploreSignal(map.id, -1)];
    for (const attempt of attempts) {
      assert(attempt.detections >= attempt.pages && attempt.pauses > 0);
      assert.equal(attempt.alive, attempt.phase !== "lost");
    }
    const win = attempts.find(a => a.phase === "won");
    assert(win, JSON.stringify(attempts));
    assert.equal(win.pages, SIGNAL_PAGES);
    assert(win.frozen > 0);
  }
});
