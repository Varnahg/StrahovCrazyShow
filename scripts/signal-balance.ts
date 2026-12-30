/** Offline rules exercise. Only issue ordinary player commands against the
 * manager and read its published 20 Hz snapshots. No client or connection. */
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { SignalManager } from "../server/signal/manager";
import { SIGNAL_HZ, SIGNAL_LIMIT, SIGNAL_PAGES, type SignalCommand, type SignalFrame,
  type SignalPlayer } from "../shared/signal/contract";
import { SIGNAL_EYE, SIGNAL_TARGET_Y, signalClear, signalFits, signalGround,
  signalPickup, signalSight, signalWaypoint } from "../shared/signal/geometry";
import { SIGNAL_MAPS, signalMap, type SignalMap, type SignalNote, type SignalPoint } from "../shared/signal/maps";

const SNAPSHOTS_PER_SECOND = 20;
const DECISION_INTERVAL = SNAPSHOTS_PER_SECOND / 4;
const PAUSE_PERIOD = 250;
const PAUSE_START = PAUSE_PERIOD - 3 * DECISION_INTERVAL;

const distance = (a: SignalPoint, b: SignalPoint) => Math.hypot(a.x - b.x, a.z - b.z);
const direction = (a: SignalPoint, b: SignalPoint) => Math.atan2(b.x - a.x, b.z - a.z);
const axis = (value: number): -1 | 0 | 1 => value > .5 ? 1 : value < -.5 ? -1 : 0;
const delta = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const project = (p: SignalPoint, angle: number, d: number) =>
  ({ x: p.x + Math.sin(angle) * d, z: p.z + Math.cos(angle) * d });

function heightAbovePlayerGround(map: SignalMap, p: SignalPoint, target: SignalPoint, y: number) {
  return signalGround(map, target) + y - signalGround(map, p);
}

function elevation(map: SignalMap, p: SignalPoint, note: SignalNote) {
  return Math.atan2(heightAbovePlayerGround(map, p, note, note.y) - SIGNAL_EYE, distance(p, note));
}

// Keep a gap when passing the stationary night guard. Walking right through
// him breaks eye contact before the next 20 Hz observation.
function passGuard(map: SignalMap, p: SignalPoint, heading: number, guard: SignalPoint) {
  const d = distance(p, guard);
  if (d >= 4) return heading;
  const bearing = direction(p, guard);
  const offset = delta(heading - bearing);
  // 1.15 m contact distance plus one 20 Hz sprint step (0.29 m).
  const tangent = Math.asin(Math.min(1, 1.45 / d));
  if (Math.abs(offset) >= tangent) return heading;
  const turn = offset < 0 ? -tangent : tangent;
  for (const angle of [bearing + turn, bearing - turn]) {
    if (signalClear(map, p, project(p, angle, 1))) return angle;
  }
  return heading;
}

function approach(note: SignalNote): SignalPoint {
  return { x: note.x + Math.sin(note.yaw), z: note.z + Math.cos(note.yaw) };
}

function aim(map: SignalMap, p: SignalPlayer, note: SignalNote, collector: SignalPoint) {
  const yaw = direction(p, note);
  const pitch = elevation(map, p, note);
  if (signalPickup(map, { ...p, yaw, pitch }, note))
    return { forward: 0 as const, right: 0 as const, yaw, pitch, sprint: false, pickup: true };
  const waypoint = signalWaypoint(map, p, approach(note));
  const heading = passGuard(map, p, direction(p, waypoint), collector);
  // Hold a real WASD combination, turning in 45-degree increments relative
  // to the route to keep the guard in view whenever there is a sightline.
  const offset = Math.round((direction(p, collector) - heading) / (Math.PI / 4)) * Math.PI / 4;
  return {
    forward: axis(Math.cos(offset)), right: axis(Math.sin(offset)), yaw: heading + offset,
    pitch: 0, sprint: distance(p, waypoint) > 1, pickup: false,
  };
}

function scenario(mapIndex: number, count: number) {
  assert(Number.isInteger(count) && count > 0 && count <= SIGNAL_LIMIT);
  const map = signalMap(mapIndex);
  let latest!: SignalFrame;
  const manager = new SignalManager((_id, e) => {
    if (e.type === "frame") latest = e.frame;
    else assert.fail("Unexpected reply");
  }, () => assert.fail("Unexpected return before result"));
  const send = (slot: number, message: SignalCommand) => manager.handle(String(slot), message);
  for (let i = 0; i < count; ++i) assert(manager.join(String(i), "Simulace"));
  const heat = latest.heat;
  send(0, { type: "map", heat, mapIndex });
  send(0, { type: "start", heat });
  const step = () => {
    for (let t = 0; t < SIGNAL_HZ / SNAPSHOTS_PER_SECOND; ++t) manager.step();
    assert.equal(latest.mapIndex, mapIndex);
    assert.equal(latest.heat, heat);
    assert(signalFits(map, latest.collector));
    for (const player of latest.players) assert(signalFits(map, player));
    return latest;
  };
  const finish = () => {
    const result = latest;
    if (result.phase === "won") {
      send(0, { type: "restart", heat });
      for (let t = 0; t < SIGNAL_HZ / SNAPSHOTS_PER_SECOND; ++t) manager.step();
      assert.equal(latest.phase, "lobby");
      assert.equal(latest.collected, 0);
      assert(latest.heat > heat && latest.players.every(p => p.alive));
    }
    manager.dispose();
    return result;
  };
  return { map, heat, step, send, finish };
}

export function simulateSignal(mapIndex: number, count: number, defend = true) {
  const { map, heat, send, step, finish } = scenario(mapIndex, count);
  let mask = 0, frozen = 0, seq = 0;
  const taken = Array(count).fill(0) as number[];
  const attribution = new Map<number, number>();
  for (let i = 0; i < 180 * SIGNAL_HZ; i += SIGNAL_HZ / SNAPSHOTS_PER_SECOND) {
    const frame = step();
    assert.equal(frame.collected & mask, mask);
    for (const [id, slot] of attribution)
      if ((frame.collected ^ mask) & (1 << id)) taken[slot]++;
    mask = frame.collected;
    if (frame.collector.frozen) frozen++;
    if (frame.phase !== "running") break;
    seq++;
    for (const p of frame.players) {
      if (!p.alive) continue;
      const note = defend && map.notes.find(n => !(mask & (1 << n.id)) &&
        Math.floor(n.id * count / SIGNAL_PAGES) === p.slot);
      if (!note) {
        send(p.slot, { type: "move", heat, seq, forward: 0, right: 0, sprint: false,
          yaw: direction(p, frame.collector) + (defend ? 0 : Math.PI), pitch: 0, light: true });
        continue;
      }
      const { pickup, ...input } = aim(map, p, note, frame.collector);
      send(p.slot, { type: "move", heat, seq, ...input, light: true });
      if (pickup) {
        attribution.set(note.id, p.slot);
        send(p.slot, { type: "pickup", heat, note: note.id });
      }
    }
  }
  const latest = finish();
  return { mapIndex, count, defend, phase: latest.phase, mask, taken,
    seconds: latest.elapsedMs / 1000, frozenSamples: frozen,
    survivors: latest.players.filter(p => p.alive).length };
}

const clampTurn = (a: number) => Math.max(-Math.PI / 4, Math.min(Math.PI / 4, delta(a)));

// Only this sensor sees the note catalogue. First require a frontal sightline
// and a clear ray from the actual lamp, not merely a short distance on a map.
function lit(map: SignalMap, p: SignalPlayer, target: SignalPoint, y: number) {
  const d = distance(p, target);
  if (!p.light || d > 25) return false;
  const top = heightAbovePlayerGround(map, p, target, y);
  for (const height of [SIGNAL_EYE, SIGNAL_EYE - .115]) {
    const dy = top - height;
    const dot = Math.cos(p.pitch) * d * Math.cos(direction(p, target) - p.yaw) + Math.sin(p.pitch) * dy;
    if (dot < Math.cos(.4) * Math.hypot(d, dy) || !signalSight(map, p, target, height, y)) return false;
  }
  return true;
}

function steer(map: SignalMap, p: SignalPlayer, yaw: number, target: SignalPoint, guard?: SignalPoint) {
  const heading = direction(p, target);
  const probe = Math.min(2, distance(p, target));
  let best = Infinity;
  let forward: -1 | 0 | 1 = 0, right: -1 | 0 | 1 = 0;
  // Only check the next two metres. Each choice is an actual WASD direction.
  for (let i = 0; i < 8; ++i) {
    const angle = yaw + i * Math.PI / 4;
    const q = project(p, angle, probe);
    // A whole decision interval can elapse before we can turn again.
    const risk = guard ? Math.max(0, 3 - distance(q, guard)) : 0;
    const score = Math.abs(delta(angle - heading)) + 3 * risk;
    if (score < best && signalClear(map, p, q)) {
      best = score;
      forward = axis(Math.cos(yaw - angle));
      right = axis(Math.sin(yaw - angle));
    }
  }
  return { forward, right };
}

/** Each searcher has private observations. The first pair sets off in opposite
 * directions and a third searcher walks the inner lane first. */
function explorer(map: SignalMap, slot: number, turn: 1 | -1) {
  const known = new Map<number, SignalNote>();
  const deferred = new Map<number, number>();
  const checkpoints: SignalPoint[] = [];
  const end = map.halfSize - 3;
  const start = map.spawns[slot];
  if (turn * start.x < 0)
    checkpoints.push({ x: start.x, z: -end }, { x: 0, z: -end });
  const lanes = [map.halfSize - 10, map.halfSize - 27];
  if (slot === 2) lanes.reverse();
  for (const lane of lanes) {
    for (const [x, z] of [[lane,-end],[lane,end],[0,end],[-lane,end],[-lane,-end],[0,-end]])
      checkpoints.push({ x: x * turn, z });
  }
  let index = 0, detected = 0, sightFrame = -Infinity;
  let goal: SignalNote | undefined, lastSight: SignalPoint | undefined;
  let command: Extract<SignalCommand, { type: "move" }> | undefined;
  return (latest: SignalFrame, p: SignalPlayer, frame: number) => {
    if (command && frame % DECISION_INTERVAL !== 0) return { command, detected };
    for (const note of map.notes) {
      if (latest.collected & (1 << note.id)) { known.delete(note.id); continue; }
      if (!known.has(note.id) && lit(map, p, note, note.y) &&
        (p.x - note.x) * Math.sin(note.yaw) + (p.z - note.z) * Math.cos(note.yaw) > 0) {
        known.set(note.id, note);
        detected |= 1 << note.id;
      }
    }
    const seen = lit(map, p, latest.collector, SIGNAL_TARGET_Y);
    if (seen) {
      lastSight = latest.collector;
      sightFrame = frame;
      // Turning away to read takes up to a second. Draw the guard away first.
      for (const note of known.values()) {
        if (distance(approach(note), lastSight) < 5) deferred.set(note.id, frame + SNAPSHOTS_PER_SECOND * 8);
      }
    }
    const guard = frame - sightFrame < SNAPSHOTS_PER_SECOND ? lastSight : undefined;
    const available = (n: SignalNote) => frame >= (deferred.get(n.id) ?? 0);
    if (!goal || !known.has(goal.id) || !available(goal))
      goal = [...known.values()].filter(n => available(n) && distance(p, n) <= 25)
        .sort((a, b) => distance(p, a) - distance(p, b))[0];
    if (!goal && distance(p, checkpoints[index]) <= 3) index = (index + 1) % checkpoints.length;
    const target = goal ? approach(goal) : checkpoints[index];
    const reading = goal && distance(p, target) < .75 ? goal : undefined;
    const yaw = p.yaw + (reading ? clampTurn(direction(p, reading) - p.yaw)
      : seen && p.noise > .2 ? clampTurn(direction(p, latest.collector) - p.yaw) : turn * .7);
    const pitch = reading ? elevation(map, p, reading) : 0;
    const movement = reading ? { forward: 0, right: 0 } as const : steer(map, p, yaw, target, guard);
    command = { type: "move", heat: latest.heat, seq: 0, ...movement, yaw, pitch, light: true,
      sprint: !reading && distance(p, target) > 2.5 };
    return { command, detected, pickup: reading?.id };
  };
}

/** Two courtyard sweeps, without global navigation or prior knowledge of notes. */
export function exploreSignal(mapIndex: number, turn: 1 | -1, count = 1) {
  const { map, heat, step, send, finish } = scenario(mapIndex, count);
  const opposite = turn === 1 ? -1 : 1;
  const team = Array.from({ length: count }, (_, slot) => explorer(map, slot, slot === 1 ? opposite : turn));
  let detected = 0, pauses = 0, frozen = 0;
  for (let frame = 0; frame < 240 * SNAPSHOTS_PER_SECOND; frame++) {
    const latest = step();
    assert.equal(latest.collected & detected, latest.collected);
    if (latest.phase !== "running") break;
    if (latest.collector.frozen) frozen++;
    // Drop three consecutive decisions and all intervening heartbeats for everyone.
    if (frame % PAUSE_PERIOD >= PAUSE_START) {
      if (frame % PAUSE_PERIOD === PAUSE_START) pauses++;
      continue;
    }
    for (const player of latest.players) {
      if (!player.alive) continue;
      const choice = team[player.slot](latest, player, frame);
      detected |= choice.detected;
      choice.command.seq = frame + 1;
      send(player.slot, choice.command);
      if (choice.pickup !== undefined) send(player.slot, { type: "pickup", heat, note: choice.pickup });
    }
  }
  const latest = finish();
  const pages = (mask: number) => map.notes.filter(n => mask & (1 << n.id)).length;
  return { mapIndex, count, turn, phase: latest.phase, detections: pages(detected), pages: pages(latest.collected),
    mask: latest.collected, seconds: latest.elapsedMs / 1000, pauses, frozen, alive: count === 1 ? latest.players[0].alive : undefined,
    survivors: latest.players.filter(p => p.alive).length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const map of SIGNAL_MAPS) for (let team = 1; team <= SIGNAL_LIMIT; team++) {
    if (process.argv[2] === "--explore") {
      const attempts = ([1, -1] as const).map(turn => exploreSignal(map.id, turn, team));
      for (const attempt of attempts) console.log(JSON.stringify(attempt));
      if (!attempts.some(a => a.phase === "won")) process.exitCode = 1;
      continue;
    }
    for (const defend of [true, false]) {
      const result = simulateSignal(map.id, team, defend);
      console.log(JSON.stringify(result));
      if (result.phase !== (defend ? "won" : "lost")) process.exitCode = 1;
    }
  }
}
