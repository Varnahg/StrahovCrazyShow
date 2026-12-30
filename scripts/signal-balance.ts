/** Offline rules exercise. Only issue ordinary player commands against the
 * manager and read its published 20 Hz snapshots. No client or connection. */
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { SignalManager } from "../server/signal/manager";
import { SIGNAL_HZ, SIGNAL_LIMIT, SIGNAL_PAGES, type SignalCommand, type SignalFrame,
  type SignalPlayer } from "../shared/signal/contract";
import { SIGNAL_EYE, SIGNAL_TARGET_Y, signalClear, signalFits, signalPickup, signalSight, signalWaypoint } from "../shared/signal/geometry";
import { SIGNAL_MAPS, signalMap, type SignalMap, type SignalNote, type SignalPoint } from "../shared/signal/maps";

const distance = (a: SignalPoint, b: SignalPoint) => Math.hypot(a.x - b.x, a.z - b.z);
const direction = (a: SignalPoint, b: SignalPoint) => Math.atan2(b.x - a.x, b.z - a.z);
const axis = (value: number): -1 | 0 | 1 => value > .5 ? 1 : value < -.5 ? -1 : 0;

function approach(note: SignalNote): SignalPoint {
  return { x: note.x + Math.sin(note.yaw), z: note.z + Math.cos(note.yaw) };
}

function aim(map: SignalMap, p: SignalPlayer, note: SignalNote, collector: SignalPoint) {
  const yaw = direction(p, note);
  const pitch = Math.atan2(note.y - SIGNAL_EYE, distance(p, note));
  if (signalPickup(map, { ...p, yaw, pitch }, note))
    return { forward: 0 as const, right: 0 as const, yaw, pitch, sprint: false, pickup: true };
  const waypoint = signalWaypoint(map, p, approach(note));
  const heading = direction(p, waypoint);
  // Hold a real WASD combination, turning in 45-degree increments relative
  // to the route to keep the machine in view whenever there is a sightline.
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
    for (let t = 0; t < SIGNAL_HZ / 20; ++t) manager.step();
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
      for (let t = 0; t < SIGNAL_HZ / 20; ++t) manager.step();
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
  for (let i = 0; i < 180 * SIGNAL_HZ; i += SIGNAL_HZ / 20) {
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

const delta = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clampTurn = (a: number) => Math.max(-Math.PI / 4, Math.min(Math.PI / 4, delta(a)));

// Only this sensor sees the note catalogue. First require a frontal sightline
// and a clear ray from the actual lamp, not merely a short distance on a map.
function lit(map: SignalMap, p: SignalPlayer, target: SignalPoint, y: number) {
  const d = distance(p, target);
  if (!p.light || d > 25) return false;
  for (const height of [SIGNAL_EYE, SIGNAL_EYE - .115]) {
    const dy = y - height;
    const dot = Math.cos(p.pitch) * d * Math.cos(direction(p, target) - p.yaw) + Math.sin(p.pitch) * dy;
    if (dot < Math.cos(.4) * Math.hypot(d, dy) || !signalSight(map, p, target, height, y)) return false;
  }
  return true;
}

/** Search the same kind of area on all maps, without the global route
 * planner, known note positions or a view of the machine through cover. */
export function exploreSignal(mapIndex: number, turn: 1 | -1) {
  const { map, heat, step, send, finish } = scenario(mapIndex, 1);
  const known = new Map<number, SignalNote>();
  const checkpoints: SignalPoint[] = [];
  for (const radius of [.79, .39]) {
    const size = map.halfSize * radius;
    for (const [x, z] of [[1,-1],[1,1],[-1,1],[-1,-1],[0,-1]])
      checkpoints.push({ x: x * size * turn, z: z * size });
  }
  let index = 0, seq = 0, pauses = 0, detections = 0, frozen = 0;
  let goal: SignalNote | undefined;
  let command: Extract<SignalCommand, { type: "move" }> | undefined;
  for (let frame = 0; frame < 240 * 20; frame++) {
    const latest = step();
    if (latest.phase !== "running") break;
    if (latest.collector.frozen) frozen++;
    // Drop three consecutive decisions and all the intervening heartbeats.
    if (frame % 250 >= 235) {
      if (frame % 250 === 235) pauses++;
      continue;
    }
    if (frame % 5 === 0) {
      const p = latest.players[0];
      for (const note of map.notes) {
        if (latest.collected & (1 << note.id)) { known.delete(note.id); continue; }
        if (!known.has(note.id) && lit(map, p, note, note.y) &&
          (p.x - note.x) * Math.sin(note.yaw) + (p.z - note.z) * Math.cos(note.yaw) > 0) {
          known.set(note.id, note);
          detections++;
        }
      }
      if (!goal || !known.has(goal.id))
        goal = [...known.values()].sort((a, b) => distance(p, a) - distance(p, b))[0];
      if (distance(p, checkpoints[index]) <= 3) index = (index + 1) % checkpoints.length;
      const target = goal ? approach(goal) : checkpoints[index];
      const reading = goal && distance(p, target) < .75 ? goal : undefined;
      const seen = lit(map, p, latest.collector, SIGNAL_TARGET_Y);
      const yaw = p.yaw + (reading ? clampTurn(direction(p, reading) - p.yaw)
        : seen && p.noise > .2 ? clampTurn(direction(p, latest.collector) - p.yaw) : turn * .7);
      const pitch = reading ? Math.atan2(reading.y - SIGNAL_EYE, distance(p, reading)) : 0;
      const heading = direction(p, target);
      let forward: -1 | 0 | 1 = 0, right: -1 | 0 | 1 = 0;
      if (!reading) {
        const probe = Math.min(2, distance(p, target));
        let best = Infinity;
        // Only check the next two metres. Each choice is an actual WASD direction.
        for (let i = 0; i < 8; ++i) {
          const angle = yaw + i * Math.PI / 4;
          const q = { x: p.x + Math.sin(angle) * probe, z: p.z + Math.cos(angle) * probe };
          const score = Math.abs(delta(angle - heading));
          if (score < best && signalClear(map, p, q)) {
            best = score;
            forward = axis(Math.cos(yaw - angle));
            right = axis(Math.sin(yaw - angle));
          }
        }
      }
      command = { type: "move", heat, seq, forward, right, yaw, pitch, light: true,
        sprint: !reading && distance(p, target) > 2.5 };
    }
    if (!command) continue;
    command.seq = ++seq;
    send(0, command);
    if (frame % 5 === 0 && goal && !command.forward && !command.right)
      send(0, { type: "pickup", heat, note: goal.id });
  }
  const latest = finish();
  return { mapIndex, phase: latest.phase, detections, pages: map.notes.filter(n => latest.collected & (1 << n.id)).length,
    seconds: latest.elapsedMs / 1000, pauses, frozen, alive: latest.players[0].alive };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv[2] === "--explore") {
  for (const map of SIGNAL_MAPS) for (const turn of [1, -1] as const)
    console.log(JSON.stringify(exploreSignal(map.id, turn)));
} else if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const map of SIGNAL_MAPS) for (let team = 1; team <= SIGNAL_LIMIT; team++) {
    for (const defend of [true, false]) {
      const result = simulateSignal(map.id, team, defend);
      console.log(JSON.stringify(result));
      if (result.phase !== (defend ? "won" : "lost")) process.exitCode = 1;
    }
  }
}
