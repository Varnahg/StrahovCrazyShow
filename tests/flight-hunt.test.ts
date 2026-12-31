import assert from "node:assert/strict";
import test from "node:test";
import { SignalHunt, type Seeker } from "../server/signal/hunt";
import { SIGNAL_HZ, type SignalPlayer } from "../shared/signal/contract";
import { signalClear, signalFits, signalSight, signalWatching, signalWaypoint } from "../shared/signal/geometry";
import { SIGNAL_MAPS, signalMap, type SignalMap, type SignalPoint } from "../shared/signal/maps";

const distance = (a: SignalPoint, b: SignalPoint) => Math.hypot(a.x - b.x, a.z - b.z);
const facing = (a: SignalPoint, b: SignalPoint) => Math.atan2(b.x - a.x, b.z - a.z);
function group(map: SignalMap, size = 1): Seeker[] {
  return map.spawns.slice(0, size).map(({ x, z, yaw }, slot) => ({
    player: { slot, name: "test", x, z, yaw, pitch: 0, light: false, alive: true, stamina: 1, noise: 0 },
    lastInput: 0, exhausted: false,
  }));
}

function encounter(map: SignalMap, size = 1, seed = 49) {
  const hunt = new SignalHunt(map, seed), team = group(map, size);
  const guard = hunt.collector, me = team[0].player;
  guard.x = me.x;
  guard.z = me.z + 4;
  assert(signalClear(map, me, guard));
  let tick = 0;
  const step = () => {
    for (const seeker of team) seeker.lastInput = tick;
    hunt.step(team, ++tick, tick);
    for (const { player } of team) {
      const expected = player.alive && !guard.hidden ? Math.max(0, Math.min(1, (17 - distance(player, guard)) / 16)) : 0;
      assert(Math.abs(player.noise - expected) < 1e-10);
    }
  };
  return { hunt, guard, team, me, step };
}

test("contact requires physical reach, and proximity follows the published pose even with the light off", () => {
  for (const d of [.7, .719, .721, .95, 1.14, 4, 18]) {
    const { guard, me, step } = encounter(signalMap(0));
    guard.z = me.z + d;
    me.yaw = Math.PI;
    step();
    assert.equal(me.alive, d > .72);
    if (d === 4) assert(me.noise > .8 && !guard.frozen && !me.light);
  }
});

test("contact checks the ray for each player, even inside the new radius", () => {
  // Deliberately overlapping positions isolate the contact ray from movement collision.
  const map = signalMap(0);
  const { x, z } = map.spawns[0];
  const divider = { ...map.obstacles[0], x, z: z + .34, yaw: 0, w: 1, d: .05 };
  const fixture = { ...map, obstacles: [divider], collector: { x, z: z + .68 } };
  const hunt = new SignalHunt(fixture), team = group(fixture, 2);
  const behind = team[0].player, exposed = team[1].player;
  Object.assign(exposed, { x, z: z + 1.38 });
  assert(!signalSight(fixture, behind, hunt.collector) && signalSight(fixture, exposed, hunt.collector));
  hunt.step(team, 1, 1);
  assert(behind.alive && !exposed.alive);
});

function checkReturn(map: SignalMap, p: SignalPlayer, point: SignalPoint) {
  assert(distance(p, point) >= 10);
  assert(!signalWatching(map, p, point));
  assert(Math.cos(facing(p, point) - p.yaw) < 0 || !signalSight(map, p, point));
}

for (const map of SIGNAL_MAPS) test("the return on " + map.name + " is concealed, reachable and reproducible", () => {
  function run(seed: number) {
    const { guard, team, me, step } = encounter(map, 3, seed);
    const origin = { ...guard };
    for (let i = 0; i < 17; i++) {
      step();
      assert(guard.frozen && !guard.hidden && distance(guard, origin) === 0);
    }
    step();
    assert(guard.hidden && !guard.frozen);
    for (const { player } of team) player.yaw = Math.PI;
    let waiting = 0;
    while (guard.hidden && waiting < 3 * SIGNAL_HZ) {
      assert(distance(guard, origin) === 0);
      step();
      waiting++;
    }
    assert(!guard.hidden && waiting >= .7 * SIGNAL_HZ && signalFits(map, guard));
    assert(distance(guard, origin) >= 8);
    for (const { player } of team) checkReturn(map, player, guard);
    assert.notEqual(signalWaypoint(map, guard, me), guard);
    return { x: guard.x, z: guard.z, waiting };
  }
  const first = run(49);
  assert.deepEqual(run(49), first);
  assert(distance(first, run(723)) > .1);
});

test("short looks accumulate, hiding does not stop walking, and a fresh position restores protection", () => {
  const { guard, me, step, team } = encounter(signalMap(2));
  for (let i = 0; i < 35; i++) {
    me.yaw = i % 2 ? Math.PI : 0;
    step();
  }
  assert(guard.hidden);
  const start = { ...me };
  team[0].input = { forward: 1, right: 0, sprint: true };
  for (let i = 0; i < 35; ++i) step();
  assert(guard.hidden && distance(start, me) > 3);
  team[0].input = undefined;
  for (let i = 0; i < 120 && guard.hidden; i++) step();
  assert(!guard.hidden);
  for (let i = 1; i < SIGNAL_HZ; i++) step();
  guard.x = me.x;
  guard.z = me.z - 2;
  me.yaw = Math.PI;
  step();
  assert(guard.frozen);
});

test("each motionless watcher can only repel once and a return grants a full second to retreat", () => {
  const { guard, team, me, step } = encounter(signalMap(1), 2);
  const other = team[1].player;
  other.yaw = Math.PI;
  for (let i = 0; i < 18; i++) step();
  assert(guard.hidden);
  for (let i = 0; i < 180 && guard.hidden; i++) step();
  assert(!guard.hidden);
  guard.x = me.x;
  guard.z = me.z + .65;
  for (let i = 1; i < SIGNAL_HZ; i++) {
    step();
    assert(me.alive && !guard.frozen);
  }
  guard.z = me.z + 3;
  other.yaw = facing(other, guard);
  for (let i = 0; i < 18; i++) step();
  assert(guard.hidden && me.alive && other.alive);
  for (let i = 0; i < 180 && guard.hidden; i++) step();
  assert(!guard.hidden);
  guard.x = me.x;
  guard.z = me.z + 3;
  for (let i = 0; i < 2 * SIGNAL_HZ && me.alive; i++) {
    me.yaw = facing(me, guard);
    other.yaw = facing(other, guard);
    step();
    assert(!guard.frozen);
  }
  assert(!me.alive);
});

test("a caught third player or a disconnect during hiding leaves the same return as an ordinary pair", () => {
  const map = { ...signalMap(0), buildings: [], solids: [], obstacles: [] };
  function run(mode: "pair" | "caught" | "dropped") {
    const { guard, team, step, me } = encounter(map, mode === "pair" ? 2 : 3);
    if (mode === "caught") team[2].player.alive = false;
    for (let i = 0; i < 18; i++) step();
    assert(guard.hidden);
    if (mode === "dropped") team.pop();
    for (const { player } of team) {
      // Same open arc and target position, regardless of which slot was chosen.
      player.x = me.x;
      player.yaw = Math.PI;
    }
    for (let i = 0; guard.hidden && i < 3 * SIGNAL_HZ; i++) step();
    assert(!guard.hidden && distance(me, guard) >= 23);
    return { x: guard.x, z: guard.z };
  }
  const pair = run("pair");
  assert.deepEqual(run("caught"), pair);
  assert.deepEqual(run("dropped"), pair);
});

test("an invalid seed or paper number cannot set any bit", () => {
  const map = signalMap(0), hunt = new SignalHunt(map, 0), me = group(map)[0].player;
  for (const value of [-1, 1.5, 2 ** 32, Infinity, NaN]) {
    assert.throws(() => new SignalHunt(map, value), RangeError);
    assert(!hunt.pickup(me, value));
  }
  assert.equal(hunt.collected, 0);
});
