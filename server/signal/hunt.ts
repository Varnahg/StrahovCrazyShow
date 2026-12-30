import { movementFromKeys } from "../../shared/controls";
import { SIGNAL_HZ, SIGNAL_PAGES, type SignalControl, type SignalFrame, type SignalPlayer } from "../../shared/signal/contract";
import {
  SIGNAL_COLLECTOR_RADIUS, SIGNAL_RADIUS, signalClear, signalFits, signalMove, signalPickup,
  signalSight, signalWatching, signalWaypoint,
} from "../../shared/signal/geometry";
import type { SignalMap, SignalPoint } from "../../shared/signal/maps";

const HOLD_TICKS = Math.round(.3 * SIGNAL_HZ);
const CONTACT = SIGNAL_RADIUS + SIGNAL_COLLECTOR_RADIUS;
const PATH_TICKS = SIGNAL_HZ / 5;
const COMPLETE = (1 << SIGNAL_PAGES) - 1;

export type Seeker = {
  player: SignalPlayer;
  input?: Pick<SignalControl, "forward" | "right" | "sprint">;
  lastInput: number;
  exhausted: boolean;
};

export function collectorSpeed(pages: number, seconds: number, team: number) {
  const pressure = 2.25 + .27 * pages + Math.min(.68, seconds / 150);
  return pressure * (team >= 3 ? .82 : team === 2 ? .91 : 1);
}

const gapSquared = (a: SignalPoint, b: SignalPoint) => (a.x - b.x) ** 2 + (a.z - b.z) ** 2;

/** Leave the entire forward half-plane clear unless a solid hides the return.
 * The server doesn't know the client's viewport or aspect ratio. */
function inView(map: SignalMap, p: SignalPlayer, point: SignalPoint) {
  return (point.x - p.x) * Math.sin(p.yaw) + (point.z - p.z) * Math.cos(p.yaw) >= 0 &&
    signalSight(map, p, point);
}

/** One server-owned pursuit per visit. Never accept coordinates or a gaze verdict from a client. */
export class SignalHunt {
  readonly collector: SignalFrame["collector"];
  collected = 0;
  private pages = 0;
  private waypoint?: SignalPoint;
  private targetSlot = -1;
  private replan = 0;
  private pace = 1;
  private changePace = 0;
  private nextFlank: number;
  private returnAt = 0;
  private catchAfter = 0;
  private watched = 0;
  private lastGaze = -Infinity;
  private readonly watchPosts: (SignalPoint | undefined)[] = [];
  private lastReader = -1;

  constructor(readonly map: SignalMap, private seed = Math.floor(Math.random() * 0x100000000)) {
    if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new RangeError("Invalid hunt seed");
    const { x, z } = map.collector;
    this.collector = { x, z, yaw: Math.atan2(map.spawns[0].x - x, map.spawns[0].z - z), frozen: false };
    this.nextFlank = this.delay(5, 9);
  }

  // One independent sequence per round. Production never accepts the seed from a player.
  private random() {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 0x100000000;
  }

  private delay(min: number, max: number) {
    return Math.round((min + this.random() * (max - min)) * SIGNAL_HZ);
  }

  get won() { return this.collected === COMPLETE; }

  mustMove(player: SignalPlayer) {
    return player.alive && this.watchPosts[player.slot] !== undefined;
  }

  pickup(player: SignalPlayer, id: number) {
    if (!Number.isInteger(id) || id < 0 || id >= SIGNAL_PAGES) return false;
    const note = this.map.notes[id];
    if (!player.alive || !note || (this.collected & (1 << id)) || !signalPickup(this.map, player, note))
      return false;
    this.collected |= 1 << id;
    this.pages++;
    this.lastReader = player.slot;
    return true;
  }

  private walk(seeker: Seeker, tick: number) {
    const p = seeker.player;
    const input = tick - seeker.lastInput <= HOLD_TICKS ? seeker.input : undefined;
    const moving = input && (input.forward || input.right);
    const sprint = moving && input.sprint && !seeker.exhausted;
    p.stamina = Math.max(0, Math.min(1, p.stamina + (sprint ? -1 / 5 : 1 / 8) / SIGNAL_HZ));
    if (!p.stamina) seeker.exhausted = true;
    else if (p.stamina >= .3) seeker.exhausted = false;
    if (!moving) return;
    const { x, z } = movementFromKeys(input.forward, input.right, p.yaw);
    const scale = (sprint ? 5.8 : 3.4) / (SIGNAL_HZ * Math.hypot(x, z));
    const next = signalMove(this.map, p, x * scale, z * scale);
    p.x = next.x;
    p.z = next.z;
    const post = this.watchPosts[p.slot];
    if (post && gapSquared(p, post) >= 9) this.watchPosts[p.slot] = undefined;
  }

  private vanish(tick: number) {
    this.collector.hidden = true;
    this.collector.frozen = false;
    this.returnAt = tick + this.delay(.7, 1.2);
    this.watched = 0;
    this.waypoint = undefined;
    this.targetSlot = -1;
  }

  private safeReturn(team: readonly Seeker[], point: SignalPoint) {
    if (gapSquared(point, this.collector) < 8 ** 2 || !signalFits(this.map, point, SIGNAL_COLLECTOR_RADIUS))
      return false;
    for (const { player } of team) {
      if (player.alive && (gapSquared(point, player) < 10 ** 2 || inView(this.map, player, point))) return false;
    }
    return true;
  }

  private reappear(team: readonly Seeker[], tick: number) {
    // Prefer the last reader, but don't always attack the same member of a group.
    const living = team.filter(m => m.player.alive);
    const reader = living.find(m => m.player.slot === this.lastReader);
    const target = (reader && this.random() < .6 ? reader : living[Math.floor(this.random() * living.length)]).player;
    const candidate = { x: 0, z: 0 };
    for (let i = 0; i < 32; ++i) {
      const bearing = target.yaw + Math.PI + (this.random() - .5) * (i < 12 ? 2.9 : 2 * Math.PI);
      const d = 23 - .65 * this.pages + this.random() * (i < 24 ? 6 : 32);
      candidate.x = target.x + Math.sin(bearing) * d;
      candidate.z = target.z + Math.cos(bearing) * d;
      if (!this.safeReturn(team, candidate)) continue;
      // Try direct approaches first. For a concealed flank require a reachable path.
      if (i < 24 ? !signalClear(this.map, candidate, target, SIGNAL_COLLECTOR_RADIUS)
        : signalWaypoint(this.map, candidate, target) === candidate) continue;
      const c = this.collector;
      c.x = candidate.x;
      c.z = candidate.z;
      c.yaw = Math.atan2(target.x - c.x, target.z - c.z);
      delete c.hidden;
      this.lastReader = -1;
      this.catchAfter = tick + SIGNAL_HZ;
      this.nextFlank = tick + this.delay(9, 15);
      this.changePace = tick;
      return;
    }
    // Never trade safety for a deadline in a crowded corner.
    this.returnAt = tick + SIGNAL_HZ / 4;
  }

  private pursue(seeker: Seeker, tick: number, elapsed: number, teamSize: number) {
    const target = seeker.player;
    const c = this.collector;
    if (elapsed >= this.changePace) {
      this.pace = .92 + this.random() * .28;
      this.changePace = elapsed + this.delay(1.7, 3.4);
    }
    const speed = this.pace * collectorSpeed(this.pages, elapsed / SIGNAL_HZ, teamSize);
    if (this.targetSlot !== target.slot || tick >= this.replan) {
      const step = signalWaypoint(this.map, c, target);
      // Only retain static corners or a short lead, never a departed player.
      this.waypoint = step === target ? undefined : step;
      const input = seeker.input;
      if (step === target && this.pace > 1 && gapSquared(c, target) > 4 ** 2 &&
          input && (input.forward || input.right) && tick - seeker.lastInput <= HOLD_TICKS) {
        const { x, z } = movementFromKeys(input.forward, input.right, target.yaw);
        const scale = 2 / Math.hypot(x, z);
        const ahead = { x: target.x + scale * x, z: target.z + scale * z };
        if (signalClear(this.map, target, ahead) && signalClear(this.map, c, ahead)) this.waypoint = ahead;
      }
      this.replan = tick + PATH_TICKS;
      this.targetSlot = target.slot;
    }
    const goal = this.waypoint ?? target;
    const dx = goal.x - c.x, dz = goal.z - c.z;
    const distance = Math.hypot(dx, dz), step = speed / SIGNAL_HZ;
    if (distance === 0) return;
    if (distance <= step) this.replan = 0;
    c.yaw = Math.atan2(dx, dz);
    const scale = Math.min(1, step / distance);
    const next = signalMove(this.map, c, dx * scale, dz * scale, SIGNAL_COLLECTOR_RADIUS);
    c.x = next.x;
    c.z = next.z;
  }

  private advance(team: readonly Seeker[], tick: number, elapsed: number) {
    const c = this.collector;
    if (c.hidden) {
      if (elapsed >= this.returnAt && team.some(m => m.player.alive)) this.reappear(team, elapsed);
      return;
    }
    let nearest: Seeker | undefined, distanceSquared = Infinity;
    c.frozen = false;
    for (const seeker of team) {
      const p = seeker.player;
      if (!p.alive) continue;
      const d = gapSquared(c, p);
      if (d < distanceSquared) { nearest = seeker; distanceSquared = d; }
      if (elapsed >= this.catchAfter && !c.frozen && !this.watchPosts[p.slot] &&
          tick - seeker.lastInput <= SIGNAL_HZ && signalWatching(this.map, p, c)) {
        c.frozen = true;
        // Briefly flicking away must not restart the entire stare.
        if (elapsed - this.lastGaze > SIGNAL_HZ / 2) this.watched = 0;
        this.lastGaze = elapsed;
        if (++this.watched >= Math.round(.3 * SIGNAL_HZ)) {
          this.watchPosts[p.slot] = { x: p.x, z: p.z };
          this.vanish(elapsed);
          return;
        }
      }
    }
    if (!nearest || c.frozen) return;
    // Test the individual contact ray too. Proximity through a thin wall
    // must not catch someone or prevent a catch on the unobstructed side.
    if (elapsed >= this.catchAfter && distanceSquared <= CONTACT ** 2) {
      for (const { player: p } of team) {
        if (p.alive && gapSquared(p, c) <= CONTACT ** 2 && signalSight(this.map, p, c)) {
          p.alive = false;
          p.light = false;
          p.noise = 0;
          this.targetSlot = -1;
          return;
        }
      }
    }
    if (elapsed >= this.nextFlank) {
      this.nextFlank = elapsed + SIGNAL_HZ;
      if (distanceSquared > 30 ** 2 && !team.some(m => m.player.alive && inView(this.map, m.player, c))) {
        this.vanish(elapsed);
        return;
      }
    }
    this.pursue(nearest, tick, elapsed, team.length);
  }

  /** One shared step. Noise belongs to the final pose in this exact snapshot. */
  step(team: readonly Seeker[], tick: number, elapsed: number) {
    for (const seeker of team) if (seeker.player.alive) this.walk(seeker, tick);
    this.advance(team, tick, elapsed);
    for (const { player } of team) {
      player.noise = !player.alive || this.collector.hidden ? 0 :
        Math.max(0, Math.min(1, (17 - Math.sqrt(gapSquared(player, this.collector))) / 16));
    }
  }
}
