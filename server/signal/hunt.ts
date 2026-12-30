import { movementFromKeys } from "../../shared/controls";
import { SIGNAL_HZ, SIGNAL_PAGES, type SignalControl, type SignalFrame, type SignalPlayer } from "../../shared/signal/contract";
import {
  SIGNAL_COLLECTOR_RADIUS, signalMove, signalPickup, signalSight, signalWatching, signalWaypoint,
} from "../../shared/signal/geometry";
import type { SignalMap, SignalPoint } from "../../shared/signal/maps";

const HOLD_TICKS = Math.round(.3 * SIGNAL_HZ);
const CONTACT = 1.15;
const PATH_TICKS = SIGNAL_HZ / 5;
const COMPLETE = (1 << SIGNAL_PAGES) - 1;

export type Seeker = {
  player: SignalPlayer;
  input?: Pick<SignalControl, "forward" | "right" | "sprint">;
  lastInput: number;
  exhausted: boolean;
};

export function collectorSpeed(pages: number, seconds: number, team: number) {
  const pressure = 1.65 + .29 * pages + Math.min(.85, seconds / 180);
  return pressure * (team >= 3 ? .72 : team === 2 ? .84 : 1);
}

/** One server-owned pursuit per visit. Never accept coordinates or a gaze verdict from a client. */
export class SignalHunt {
  readonly collector: SignalFrame["collector"];
  collected = 0;
  private pages = 0;
  private waypoint?: SignalPoint;
  private targetSlot = -1;
  private replan = 0;

  constructor(readonly map: SignalMap) {
    const { x, z } = map.collector;
    this.collector = { x, z, yaw: Math.atan2(map.spawns[0].x - x, map.spawns[0].z - z), frozen: false };
  }

  get won() { return this.collected === COMPLETE; }

  pickup(player: SignalPlayer, id: number) {
    const note = this.map.notes[id];
    if (!player.alive || !note || (this.collected & (1 << id)) || !signalPickup(this.map, player, note))
      return false;
    this.collected |= 1 << id;
    this.pages++;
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
  }

  private pursue(target: SignalPlayer, tick: number, speed: number) {
    const c = this.collector;
    if (this.targetSlot !== target.slot || tick >= this.replan) {
      const step = signalWaypoint(this.map, c, target);
      // Only retain static corners. On a direct path follow the live target,
      // without keeping a reference to a player after a drop.
      this.waypoint = step === target ? undefined : step;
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

  /** One shared step: everyone moves before any gaze or catch is evaluated. */
  step(team: readonly Seeker[], tick: number, elapsed: number) {
    const c = this.collector;
    let nearest: SignalPlayer | undefined, distance = Infinity;
    c.frozen = false;
    for (const seeker of team) {
      const p = seeker.player;
      if (!p.alive) continue;
      this.walk(seeker, tick);
      const d = Math.hypot(c.x - p.x, c.z - p.z);
      p.noise = Math.max(0, Math.min(1, (17 - d) / 16));
      if (d < distance) { nearest = p; distance = d; }
      if (!c.frozen && tick - seeker.lastInput <= SIGNAL_HZ && signalWatching(this.map, p, c))
        c.frozen = true;
    }
    if (!nearest || c.frozen) return;
    // Test the individual contact ray too. Proximity through a thin wall
    // must not catch someone or prevent a catch on the unobstructed side.
    if (distance <= CONTACT) {
      for (const { player: p } of team) {
        if (p.alive && Math.hypot(p.x - c.x, p.z - c.z) <= CONTACT && signalSight(this.map, p, c)) {
          p.alive = false;
          p.light = false;
          p.noise = 0;
          this.targetSlot = -1;
          return;
        }
      }
    }
    this.pursue(nearest, tick, collectorSpeed(this.pages, elapsed / SIGNAL_HZ, team.length));
  }
}
