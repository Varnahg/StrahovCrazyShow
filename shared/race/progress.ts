import { RACE_HZ, type RaceControl, type TrackPoint } from "./contract";
import {
  createCar, creditDrift, cutBoost, HALF_BODY, HALF_LENGTH, resolveCars, stepCar, stopCar, type Car,
} from "./dynamics";
import { raceTrack, type RaceTrack } from "./route-catalog";
import { HALF_WIDTH } from "./track";

const RAIL_CLEARANCE = HALF_WIDTH - Math.hypot(HALF_LENGTH, HALF_BODY) - 0.1;

export type Run = {
  course: RaceTrack;
  car: Car;
  previousX: number;
  previousZ: number;
  previousDistance: number;
  distance: number; // unwrapped; the grid lies behind zero
  furthest: number;
  passed: number; // includes the first departure through gate 0
  lapStartMs: number;
  bestMs: number | null;
  finishMs: number | null;
  wrongWay: boolean;
};

function place(course: RaceTrack, s: number, right: number) {
  const p = course.sampleTrack(s);
  return createCar(p.x - right * Math.cos(p.yaw), p.z + right * Math.sin(p.yaw), p.yaw);
}

export function createRun(slot: number, trackId?: number): Run {
  const course = raceTrack(trackId);
  const distance = -5 - 8 * Math.floor(slot / 2);
  const car = place(course, distance, slot % 2 ? 2.25 : -2.25);
  return {
    course, car, distance, previousX: car.x, previousZ: car.z, previousDistance: distance,
    furthest: 0, passed: 0, lapStartMs: 0, bestMs: null, finishMs: null, wrongWay: false,
  };
}

function targetDistance(run: Run) {
  const { gates, length } = run.course;
  return Math.floor(run.passed / gates.length) * length + gates[run.passed % gates.length].s;
}

export function raceDistance(run: Run) {
  return Math.min(run.distance, targetDistance(run));
}

export function lapState(run: Run, laps: number) {
  const { gates, length } = run.course;
  const lap = Math.min(laps, Math.max(1, Math.ceil(run.passed / gates.length)));
  // The renderer samples elevation at the physical position, including the
  // grid and reverse seam crossings. Only raceDistance determines rank.
  const s = run.distance % length;
  return {
    lap,
    nextGate: run.finishMs === null ? run.passed % gates.length : 0,
    progress: run.finishMs !== null ? length : s < 0 ? s + length : s,
  };
}

function along(p: TrackPoint, x: number, z: number) {
  return (x - p.x) * Math.sin(p.yaw) + (z - p.z) * Math.cos(p.yaw);
}

function across(p: TrackPoint, x: number, z: number) {
  return -(x - p.x) * Math.cos(p.yaw) + (z - p.z) * Math.sin(p.yaw);
}

// Stay on the same local arc even if another stretch is close by. The
// previous 60 Hz position seeds the solve; sampleTrack wraps at the seam.
function project(course: RaceTrack, x: number, z: number, start: number) {
  let s = start;
  for (let i = 0; i < 6; i++) {
    const delta = along(course.sampleTrack(s), x, z);
    if (Math.abs(delta) < 0.0001) break;
    s += Math.max(-3, Math.min(3, delta));
  }
  return s;
}

// Measure all corners in their own road cross-sections on tight bends.
function guardRails(run: Run) {
  const { car, course } = run;
  let s = project(course, car.x, car.z, run.distance);
  const p = course.sampleTrack(s);
  if (Math.abs(across(p, car.x, car.z)) < RAIL_CLEARANCE) return s;
  const fx = Math.sin(car.yaw), fz = Math.cos(car.yaw);
  for (let attempt = 0; attempt < 2; attempt++) {
    let penetration = 0, nx = 0, nz = 0;
    for (let i = 0; i < 4; i++) {
      const length = i < 2 ? HALF_LENGTH : -HALF_LENGTH;
      const side = i % 2 ? HALF_BODY : -HALF_BODY;
      const x = car.x + length * fx - side * fz, z = car.z + length * fz + side * fx;
      const road = course.sampleTrack(project(course, x, z, s));
      const offset = across(road, x, z);
      const depth = Math.abs(offset) - HALF_WIDTH;
      if (depth <= penetration) continue;
      penetration = depth;
      nx = -Math.cos(road.yaw) * Math.sign(offset);
      nz = Math.sin(road.yaw) * Math.sign(offset);
    }
    if (!penetration) break;
    car.x -= nx * (penetration + 0.002);
    car.z -= nz * (penetration + 0.002);
    const outward = car.vx * nx + car.vz * nz;
    if (outward > 0) {
      const friction = Math.min(0.35, outward * 0.025);
      car.vx = (car.vx - 1.18 * outward * nx) * (1 - friction);
      car.vz = (car.vz - 1.18 * outward * nz) * (1 - friction);
    }
    car.contact = true;
    cutBoost(car);
    s = project(course, car.x, car.z, s);
  }
  return s;
}

function checkGate(run: Run, tick: number, laps: number) {
  const { gates, length } = run.course;
  const gate = gates[run.passed % gates.length];
  if (Math.abs(run.distance - targetDistance(run)) > 4) return;
  const before = along(gate, run.previousX, run.previousZ);
  const after = along(gate, run.car.x, run.car.z);
  if (before >= 0 || after < 0) return;
  const fraction = -before / (after - before);
  const x = run.previousX + fraction * (run.car.x - run.previousX);
  const z = run.previousZ + fraction * (run.car.z - run.previousZ);
  if (Math.abs(across(gate, x, z)) > HALF_WIDTH) return;
  const passed = run.passed++;
  if (!passed || passed % gates.length) return;
  const ms = (tick - 1 + fraction) * 1000 / RACE_HZ;
  const lapTime = Math.round(ms - run.lapStartMs);
  run.bestMs = Math.min(run.bestMs ?? Infinity, lapTime);
  run.lapStartMs = ms;
  if (passed === laps * gates.length) {
    run.finishMs = Math.round(ms);
    run.distance = laps * length;
    stopCar(run.car);
  }
}

export function drive(run: Run, input: RaceControl | null) {
  if (run.finishMs !== null) return;
  run.previousX = run.car.x;
  run.previousZ = run.car.z;
  run.previousDistance = run.distance;
  stepCar(run.car, input);
}

// Resolve the pack together before adjudicating any finish. Finished cars
// are classified, but no longer block a subsequent driver at the line.
export function settleRace(runs: readonly Run[], tick: number, laps: number) {
  // A rail can push an initially clear car into its neighbour in this tick.
  for (const run of runs) if (run.finishMs === null) run.distance = guardRails(run);
  for (let pass = 0; pass < 6; pass++) {
    let collided = false;
    for (let i = 0; i < runs.length; i++) {
      const a = runs[i];
      if (a.finishMs !== null) continue;
      for (let j = i + 1; j < runs.length; j++) {
        const b = runs[j];
        if (b.finishMs === null && resolveCars(a.car, b.car)) collided = true;
      }
    }
    if (!collided) break;
    for (const run of runs) if (run.finishMs === null && run.car.contact) run.distance = guardRails(run);
  }
  for (const run of runs) {
    if (run.finishMs !== null) continue;
    const car = run.car;
    const distance = run.distance;
    // No single step, contact, or bad projection may transfer a car onto
    // another street. At 300 km/h the maximum travel is 1.39 m per tick.
    if (!Number.isFinite(distance) || Math.abs(distance - run.previousDistance) > 4 ||
        Math.hypot(car.x - run.previousX, car.z - run.previousZ) > 3) {
      car.x = run.previousX;
      car.z = run.previousZ;
      run.distance = run.previousDistance;
      stopCar(car);
      continue;
    }
    checkGate(run, tick, laps);
    const p = run.course.sampleTrack(distance);
    const velocity = car.vx * Math.sin(p.yaw) + car.vz * Math.cos(p.yaw);
    run.wrongWay = velocity < -1;
    const progress = raceDistance(run);
    creditDrift(car, velocity > 5 ? progress - run.furthest : 0);
    run.furthest = Math.max(run.furthest, progress);
  }
}

// Reset never grants a gate, forward metres, stored thrust or more fuel.
// Search behind the car, with a conservative circumscribed-circle clearance.
export function recoverRun(run: Run, runs: readonly Run[]) {
  if (run.finishMs !== null) return false;
  const start = raceDistance(run) - 1;
  for (let s = start; s >= start - 84; s -= 6) {
    const car = place(run.course, s, 0);
    if (runs.some(other => other !== run && other.finishMs === null &&
        Math.hypot(other.car.x - car.x, other.car.z - car.z) < 5.5)) continue;
    car.charge = run.car.charge;
    run.car = car;
    run.previousX = car.x;
    run.previousZ = car.z;
    run.previousDistance = run.distance = s;
    run.wrongWay = false;
    return true;
  }
  return false;
}
