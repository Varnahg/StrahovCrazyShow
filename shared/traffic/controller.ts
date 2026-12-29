import type { TransitBus, TransitCar } from "../transit";
import type { Vec3 } from "../types";
import { groundHeight } from "../terrain";
import { CAR_SIZE, CIRCUITS, poseAt, wrap, type Circuit, type Control } from "./routes";

export type TrafficWorld = {
  actors: ReadonlyMap<string, { vehicle: boolean; position: Vec3; yaw: number; speed: number }>;
  cars: ReadonlyMap<string, {
    position: Vec3; yaw: number; model: { width: number; length: number; height: number };
    body: { linvel(): Vec3 }; parked: boolean;
  }>;
};
type Driver = {
  route: Circuit; distance: number; speed: number; active: boolean;
  stoppedAt?: Control; waiting: number;
};
type Obstacle = {
  x: number; y: number; z: number; dx: number; dz: number;
  vx: number; vz: number; halfLength: number; halfWidth: number; height: number;
};

const STEP = 100;
const DT = STEP / 1000;
const DECEL = 3.8;
const LINE_EPSILON = 0.005; // Larger than packet quantisation, smaller than the first 23 mm of travel.
const starts = [
  { route: CIRCUITS[0], distance: 22 },
  { route: CIRCUITS[1], distance: 947 },
  { route: CIRCUITS[0], distance: 615 },
  { route: CIRCUITS[1], distance: 289 },
];
export const TRAFFIC_COUNT = starts.length;
const carIds = starts.map((_, i) => "traffic:loop:" + i);

function obstacles(world: TrafficWorld, buses: TransitBus[]) {
  const result: Obstacle[] = [];
  function add(p: Vec3, yaw: number, length: number, width: number, height: number,
    speed: number, velocity?: Vec3) {
    const dx = Math.sin(yaw), dz = Math.cos(yaw);
    result.push({
      x: p.x, y: p.y, z: p.z, dx, dz, vx: velocity?.x ?? speed * dx, vz: velocity?.z ?? speed * dz,
      halfLength: length / 2, halfWidth: width / 2, height,
    });
  }
  for (const actor of world.actors.values())
    if (!actor.vehicle) add(actor.position, actor.yaw, 0.6, 0.6, 1.8, actor.speed);
  for (const car of world.cars.values()) {
    const model = car.model;
    add(car.position, car.yaw, model.length, model.width, model.height, 0,
      car.parked ? undefined : car.body.linvel());
  }
  for (const bus of buses) add(bus.position, bus.yaw, 11.8, 2.5, 3, bus.speed);
  return result;
}

/** A moving rectangle sweeps the sum of its box and a line segment.
 * Project both onto the four box axes and the normal of that segment.
 * The small margin also covers gaps between probes along the lane. */
function intersects(x: number, z: number, dx: number, dz: number, o: Obstacle, seconds: number) {
  const sx = o.vx * seconds / 2, sz = o.vz * seconds / 2;
  const u = o.x + sx - x, v = o.z + sz - z;
  const cos = Math.abs(dx * o.dx + dz * o.dz), sin = Math.abs(dx * o.dz - dz * o.dx);
  const a = CAR_SIZE.z / 2 + 0.4, b = CAR_SIZE.x / 2 + 0.25;
  const forward = Math.abs(dx * sx + dz * sz), lateral = Math.abs(dz * sx - dx * sz);
  if (Math.abs(dx * u + dz * v) > a + cos * o.halfLength + sin * o.halfWidth + forward ||
      Math.abs(dz * u - dx * v) > b + cos * o.halfWidth + sin * o.halfLength + lateral) return false;
  const along = Math.abs(o.dx * sx + o.dz * sz), across = Math.abs(o.dz * sx - o.dx * sz);
  return Math.abs(o.dx * u + o.dz * v) <= o.halfLength + cos * a + sin * b + along &&
    Math.abs(o.dz * u - o.dx * v) <= o.halfWidth + cos * b + sin * a + across &&
    Math.abs(sz * u - sx * v) <= a * lateral + b * forward + o.halfLength * across + o.halfWidth * along;
}

function clearance(driver: Driver, nearby: Obstacle[], p: ReturnType<typeof poseAt>) {
  const { route, distance, speed } = driver;
  const horizon = 6 + speed * speed / (2 * DECEL) + speed * 0.5;
  const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
  let gap = Infinity;
  for (const o of nearby) {
    const x = o.x - p.x, z = o.z - p.z, v = Math.max(Math.abs(o.vx), Math.abs(o.vz));
    // Don't brake for a faster vehicle following from behind. Always
    // consider its present envelope, even when it has zero velocity.
    const along = x * fx + z * fz, closing = speed - o.vx * fx - o.vz * fz;
    let seconds = 0;
    if (v > 0.1 && !(along < -2 && closing < 0)) {
      // Only sweep until the rear will have passed. Braking on a crossing
      // for a much later arrival can itself strand a car in a walker's path.
      const depth = Math.abs(fx * o.dx + fz * o.dz) * o.halfLength +
        Math.abs(fx * o.dz - fz * o.dx) * o.halfWidth;
      const clearAt = (along + CAR_SIZE.z / 2 + depth + 0.5) / Math.max(0.1, closing);
      const advanceWarning = Math.max(0, Math.min(0.7, (along - 2) * 0.09));
      seconds = Math.max(0, Math.min(3, clearAt + advanceWarning));
    }
    const radius = horizon + o.halfLength + 3 + v * Math.SQRT2 * seconds;
    if (x * x + z * z > radius * radius) continue;
    // Follow the upcoming arc instead of testing a ray along the current nose.
    // Check both the occupied road and predicted crossing by a moving player.
    for (let d = 0; d < gap && d <= horizon; d += 0.75) {
      const q = d === 0 ? p : poseAt(route, distance + d);
      if (Math.abs(o.x - q.x) > o.halfLength + 3.5 + v * seconds ||
          Math.abs(o.z - q.z) > o.halfLength + 3.5 + v * seconds) continue;
      const dx = Math.sin(q.yaw), dz = Math.cos(q.yaw);
      if (!intersects(q.x, q.z, dx, dz, o, seconds)) continue;
      const y = groundHeight(q.x, q.z);
      if (o.y > y + CAR_SIZE.y + 0.5 || o.y + o.height < y - 0.3) continue;
      // Localise the contact rather than braking in probe-sized jumps.
      let lo = Math.max(0, d - 0.75), hi = d;
      for (let j = 0; j < 5; j++) {
        const mid = (lo + hi) / 2, at = poseAt(route, distance + mid);
        if (intersects(at.x, at.z, Math.sin(at.yaw), Math.cos(at.yaw), o, seconds)) hi = mid;
        else lo = mid;
      }
      gap = lo - 1;
      if (gap <= 0) return gap;
      break;
    }
  }
  return gap;
}

function toCentre(driver: Driver, c: Control) {
  const d = wrap(c.centre - driver.distance, driver.route.length);
  return d > driver.route.length / 2 ? d - driver.route.length : d;
}

function giveWay(driver: Driver, control: Control, fleet: Driver[]) {
  for (const other of fleet) {
    if (!other.active || other.route === driver.route) continue;
    if (control === driver.route.entry) {
      // The service road is too narrow for passing. Release the opposite
      // direction only once the rear clears the far junction. Longest wait
      // wins a simultaneous request, then the short loop breaks a tie.
      const { entry, exit } = other.route;
      if (other.distance > entry.line + LINE_EPSILON && other.distance < exit.centre + 6) return true;
      if (other.stoppedAt === entry && other.distance <= entry.line + LINE_EPSILON &&
          (other.waiting > driver.waiting ||
            (other.waiting === driver.waiting && other.route === CIRCUITS[0]))) return true;
    }
    const crossing = other.route.controls.find(c => c.node === control.node);
    if (!crossing) continue;
    const d = toCentre(other, crossing);
    if (d < -6 || d > 7 + other.speed * 3) continue;
    // Once committed, even a minor approach must be allowed to clear.
    if (d < 5) return true;
    if (crossing.priority === "main" &&
        (control.priority !== "main" || (control.turn < 0 && crossing.turn >= 0))) return true;
  }
  return false;
}

function approachingCrossTraffic(control: Control, nearby: Obstacle[]) {
  const { sign } = control;
  if (!sign || (control.priority === "main" && control.turn >= 0)) return false;
  for (const o of nearby) {
    const speed2 = o.vx * o.vx + o.vz * o.vz;
    if (speed2 < 1 || o.vx * sign.dx + o.vz * sign.dz > 0.8 * Math.sqrt(speed2)) continue;
    const x = sign.x - o.x, z = sign.z - o.z;
    const eta = (x * o.vx + z * o.vz) / speed2;
    if (eta < 0 || eta > 2.8) continue;
    const lateral2 = (x - eta * o.vx) ** 2 + (z - eta * o.vz) ** 2;
    if (lateral2 < (3 + o.halfWidth) ** 2 &&
        o.y < groundHeight(o.x, o.z) + CAR_SIZE.y + 0.5) return true;
  }
  return false;
}

// Update all arrival times before comparing priorities. Otherwise a tie
// at the two ends of the passage could depend on iteration order.
function move(driver: Driver) {
  const { route } = driver;
  driver.distance = wrap(driver.distance + driver.speed * DT, route.length);
  if (driver.stoppedAt && toCentre(driver, driver.stoppedAt) < -5) {
    driver.stoppedAt = undefined;
    driver.waiting = 0;
  }
  if (driver.speed === 0) {
    for (const c of route.controls) {
      if (c.priority === "stop" && Math.abs(driver.distance - c.line) <= LINE_EPSILON) {
        driver.stoppedAt = c;
        driver.waiting++;
      }
    }
  }
}

function plan(driver: Driver, fleet: Driver[], nearby: Obstacle[]) {
  const { route, distance, speed } = driver;
  const p = poseAt(route, distance);
  let gap = clearance(driver, nearby, p);
  if (!driver.active && gap <= 0) return 0;
  driver.active = true;
  for (const other of fleet) {
    if (other !== driver && other.active && other.route === route)
      gap = Math.min(gap, wrap(other.distance - distance, route.length) - CAR_SIZE.z - 2);
  }

  for (const c of route.controls) {
    const line = wrap(c.line - distance + LINE_EPSILON, route.length) - LINE_EPSILON;
    if (line > 30) continue;
    const waiting = c.priority === "stop" && (driver.stoppedAt !== c || driver.waiting < 11);
    if (waiting || giveWay(driver, c, fleet) || approachingCrossTraffic(c, nearby)) gap = Math.min(gap, line);
  }
  // With constant velocity between decisions, include half a tick of
  // braking distance. Never advance past a line even on an emergency stop.
  const halfTick = DECEL * DT / 2;
  const safe = Math.sqrt(2 * DECEL * Math.max(0, gap) + halfTick ** 2) - halfTick;
  // Cruise more gently on the shorter circuit. This spaces out arrivals
  // at the single-lane passage without a timetable or forced departure.
  const cruise = route === CIRCUITS[0] ? 20 / 3.6 : p.speed;
  return Math.max(0, Math.min(p.speed, cruise, speed + 2.3 * DT, safe, gap / DT));
}

// A complete, versioned-by-room-protocol sample. Array positions are fixed
// vehicle slots. No player or vehicle identity, blocker or target leaves the room.
// [timeMs, distanceMm, signedSpeedCmPerSecond, ...] ; -1 distance = not spawned.
export function validTrafficPacket(value: unknown): value is number[] {
  if (!Array.isArray(value) || value.length !== 1 + starts.length * 2 ||
      !Number.isSafeInteger(value[0]) || value[0] < 0) return false;
  for (let i = 0; i < starts.length; i++) {
    const s = value[1 + i * 2], v = value[2 + i * 2];
    if (!Number.isSafeInteger(s) || s < -1 || s >= starts[i].route.length * 1000 ||
        !Number.isSafeInteger(v) || v < -951 || v > 950 || (s === -1 && v !== 0)) return false;
  }
  return true;
}

function vehicle(i: number, s: number, signedSpeed: number, elapsed: number): TransitCar {
  const speed = (signedSpeed < 0 ? -signedSpeed - 1 : signedSpeed) / 100;
  const { route } = starts[i];
  const distance = s / 1000 + speed * Math.min(elapsed, 0.25);
  const { x, z, yaw } = poseAt(route, distance);
  const c = route.controls.find(c => c.turn && wrap(c.centre - distance + 3, route.length) < 20);
  return {
    id: carIds[i], position: { x, y: groundHeight(x, z), z }, yaw,
    speed: elapsed > 0.25 ? 0 : speed, braking: signedSpeed < 0, turn: c?.turn ?? 0,
  };
}

/** One instance per physics world. Authority runs on the existing simulation
 * clock. Replicas only read its packets, including on prediction replay. */
export class RoadTraffic {
  private remote = false;
  private drivers: Driver[] = [];
  private history: number[][] = [];
  private pending?: number[];

  setRemote(remote: boolean) {
    this.remote = remote;
    this.drivers.length = this.history.length = 0;
    this.pending = undefined;
  }
  private record(packet: number[]) {
    this.history.push(packet);
    if (this.history.length > 32) this.history.shift();
  }
  receive(value: unknown) {
    if (!this.remote || !validTrafficPacket(value) || value[0] <= (this.history.at(-1)?.[0] ?? -Infinity))
      return false;
    this.record(value.slice());
    return true;
  }
  takePacket() {
    const packet = this.pending;
    this.pending = undefined;
    return packet;
  }

  advance(now: number, world: TrafficWorld, buses: TransitBus[]) {
    if (this.remote || !Number.isFinite(now)) return;
    now = Math.round(now);
    let at = this.history.at(-1)?.[0] ?? now - STEP;
    // Hidden tabs, dropped clock steps and historical PID previews can jump
    // in either direction. Rebase the clock, never teleport a live collider
    // to the start of its circuit or replay a long queue with stale inputs.
    if (now < at || now - at > 1000) {
      this.history.length = 0;
      for (const driver of this.drivers) driver.speed = 0;
      at = now - STEP;
    }
    if (now - at < STEP) return;
    if (!this.drivers.length) {
      this.drivers = starts.map(start => ({
        ...start, speed: 0, waiting: 0, active: false,
      }));
    }
    const nearby = obstacles(world, buses);
    while (at + STEP <= now) {
      at += STEP;
      for (const car of this.drivers) move(car);
      const next = this.drivers.map(car => plan(car, this.drivers, nearby));
      const packet = [at];
      for (const [i, car] of this.drivers.entries()) {
        const speed = Math.round(next[i] * 100) / 100;
        const braking = speed <= car.speed - 0.05 || speed === 0;
        car.speed = speed;
        const cm = Math.round(speed * 100);
        packet.push(car.active ? Math.floor(car.distance * 1000) : -1,
          !car.active ? 0 : braking ? -1 - cm : cm);
      }
      this.record(packet);
      this.pending = packet;
    }
  }

  sample(now: number): TransitCar[] {
    const result: TransitCar[] = [];
    if (!Number.isFinite(now)) return result;
    for (let i = this.history.length - 1; i >= 0; i--) {
      const packet = this.history[i], elapsed = (now - packet[0]) / 1000;
      if (elapsed < -0.0005) continue;
      if (elapsed > 0.5) break;
      for (let j = 0; j < starts.length; j++) {
        const s = packet[1 + j * 2];
        if (s >= 0) result.push(vehicle(j, s, packet[2 + j * 2], Math.max(0, elapsed)));
      }
      break;
    }
    return result;
  }
}
