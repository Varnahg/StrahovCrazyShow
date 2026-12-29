import { VEHICLES } from "../vehicle-models";
import { RACE_HZ, type RaceControl } from "./contract";

const model = VEHICLES.octavia;
export const HALF_LENGTH = model.length / 2;
export const HALF_BODY = model.width / 2;
const DIAMETER_SQ = model.length ** 2 + model.width ** 2;
const DT = 1 / RACE_HZ;
// Škoda Octavia RS 2.0 TSI DSG, 180 kW, specification 3 July 2020, p. 3.
// Only the circuit has this governor. Acceleration and nitro are arcade tuning.
export const TOP = 250 / 3.6;
export const BOOST_TOP = 300 / 3.6;
const REVERSE = 9;
const LAUNCH = model.engineForce / model.mass;
const BRAKING = model.brakeForce / model.mass;
const NITRO_ACCELERATION = 15;
const CHARGE_PER_STEP = DT / 1.2;
const RAMP = Math.round(0.15 * RACE_HZ);

export type Car = {
  x: number; z: number; yaw: number; vx: number; vz: number;
  steer: number; drifting: boolean; charge: number; contact: boolean; braking: boolean;
  boostPower: number; boostHistory: Float64Array; boostIndex: number;
};

export function createCar(x: number, z: number, yaw: number): Car {
  return {
    x, z, yaw, vx: 0, vz: 0, steer: 0, drifting: false, braking: false, charge: 0,
    boostPower: 0, boostHistory: new Float64Array(RAMP), boostIndex: 0, contact: false,
  };
}

export function stopCar(car: Car) {
  car.vx = car.vz = car.steer = 0;
  car.braking = false;
  car.drifting = false;
  cutBoost(car);
}

export function cutBoost(car: Car) {
  if (!car.boostPower) return;
  car.boostPower = 0;
  car.boostHistory.fill(0);
}

// Each paid fraction contributes to exactly RAMP force samples, even if
// Shift is pulsed. Release stops payment immediately. Averaging the actual
// doses also gives an exact zero after the last sample without a timer.
function meterBoost(car: Car, held: boolean) {
  const paid = held ? Math.min(car.charge, CHARGE_PER_STEP) : 0;
  if (!paid && !car.boostPower) return;
  // Repeated subtraction of 1/72 can leave ~1e-14 after a full tank.
  const remaining = car.charge - paid;
  car.charge = remaining < 1e-12 ? 0 : remaining;
  car.boostHistory[car.boostIndex] = paid / CHARGE_PER_STEP;
  car.boostIndex = (car.boostIndex + 1) % RAMP;
  let total = 0;
  for (let i = 0; i < RAMP; i++) total += car.boostHistory[i];
  car.boostPower = total / RAMP;
}

export function signedSpeed(car: Car) {
  return Math.sin(car.yaw) * car.vx + Math.cos(car.yaw) * car.vz;
}

function approach(value: number, target: number, rate: number) {
  const change = rate * DT;
  return value + Math.max(-change, Math.min(target - value, change));
}

// Body axes are forward and screen-right. Velocity is stored in world space,
// so turning the wheels does not instantly turn the momentum of the car.
export function stepCar(car: Car, input: RaceControl | null) {
  car.contact = car.drifting = false;
  const sin = Math.sin(car.yaw), cos = Math.cos(car.yaw);
  let speed = car.vx * sin + car.vz * cos;
  let side = -car.vx * cos + car.vz * sin;
  const pace = Math.abs(speed);
  const pedal = input?.throttle ?? 0;
  const handbrake = input?.brake ?? false;
  car.braking = handbrake || speed * pedal < 0 || (!input && pace > .1);
  const sliding = handbrake && speed > 6;

  if (!input || speed < 0 || pedal < 0 || handbrake) cutBoost(car);
  else meterBoost(car, input.boost);

  // Opposing pedal brakes to a standstill before the reverse gear engages.
  if (!input || speed * pedal < 0) {
    speed = approach(speed, 0, BRAKING + Math.max(0, pace - model.maxForwardSpeed) * 0.25);
  } else if (pedal > 0) {
    // Keep useful drive in the upper gears. Handbrake slip limits traction.
    // Coast back from excess speed after nitro, without snapping to TOP.
    const acceleration = LAUNCH * (1 - 0.5 * pace / TOP);
    const traction = sliding ? Math.min(4, acceleration) : acceleration;
    speed = approach(speed, TOP, speed > TOP ? 4.5 : traction);
  } else if (pedal < 0) {
    speed = approach(speed, -REVERSE, 4.5);
  } else {
    speed = approach(speed, 0, 1.6 + 0.0025 * speed * speed);
  }
  if (car.boostPower) speed = Math.min(BOOST_TOP, speed + NITRO_ACCELERATION * car.boostPower * DT);
  if (handbrake) speed = approach(speed, 0, sliding && pedal > 0 ? 5.2 : 10);

  // Bicycle steering with a speed-dependent lock. Reduced rear grip lets
  // the body rotate ahead of the direction of travel under the handbrake.
  const lateral = model.maxLateralAcceleration * (sliding ? 2 : 1.4);
  const lock = Math.min(model.maxSteering, Math.atan(model.wheelbase * lateral / Math.max(1, pace * pace)));
  const target = -(input?.steer ?? 0) * lock;
  car.steer = approach(car.steer, target, Math.min(3.2, lock * (target ? 6 : 10)));
  const turn = Math.max(-1.6, Math.min(1.6, speed * Math.tan(car.steer) / model.wheelbase)) * DT;
  car.yaw += turn;
  const c = Math.cos(turn), s = Math.sin(turn);
  const forward = speed * c - side * s;
  side = (speed * s + side * c) * Math.exp(-(sliding ? 2.2 : 14) * DT);
  const fx = Math.sin(car.yaw), fz = Math.cos(car.yaw);
  car.vx = fx * forward - fz * side;
  car.vz = fz * forward + fx * side;
  limitVelocity(car);
  car.x += car.vx * DT;
  car.z += car.vz * DT;
  const slip = Math.abs(side);
  car.drifting = sliding && !!input?.steer && forward > 8 && slip > forward * 0.13 && slip < forward * 0.85;
}

// Only the route judge knows how much previously untraveled ground was gained.
export function creditDrift(car: Car, newMetres: number) {
  if (car.contact || newMetres < 5 * DT) car.drifting = false;
  if (car.drifting) car.charge = Math.min(3, car.charge + Math.min(newMetres, 30 * DT) / 18);
}

function limitVelocity(car: Car) {
  const squared = car.vx * car.vx + car.vz * car.vz;
  if (squared <= BOOST_TOP * BOOST_TOP) return;
  const scale = BOOST_TOP / Math.sqrt(squared);
  car.vx *= scale;
  car.vz *= scale;
}

/** Equal-mass oriented boxes. A separating axis rejects side-by-side cars
 * even if their bounding circles overlap. Only closing velocity is reflected. */
export function resolveCars(a: Car, b: Car): boolean {
  const dx = b.x - a.x, dz = b.z - a.z;
  if (dx * dx + dz * dz >= DIAMETER_SQ) return false;
  const ax = Math.sin(a.yaw), az = Math.cos(a.yaw);
  const bx = Math.sin(b.yaw), bz = Math.cos(b.yaw);
  const cos = Math.abs(ax * bx + az * bz), sin = Math.abs(ax * bz - az * bx);
  const length = HALF_LENGTH * (1 + cos) + HALF_BODY * sin;
  const width = HALF_BODY * (1 + cos) + HALF_LENGTH * sin;
  let depth = Infinity, nx = 0, nz = 0;
  for (let axis = 0; axis < 4; axis++) {
    const fx = axis < 2 ? ax : bx, fz = axis < 2 ? az : bz;
    const x = axis % 2 ? -fz : fx, z = axis % 2 ? fx : fz;
    const distance = dx * x + dz * z;
    const overlap = (axis % 2 ? width : length) - Math.abs(distance);
    if (overlap <= 0) return false;
    if (overlap < depth) {
      depth = overlap;
      nx = distance < 0 ? -x : x;
      nz = distance < 0 ? -z : z;
    }
  }
  a.contact = b.contact = true;
  const offset = (depth + 0.0001) / 2;
  a.x -= offset * nx;
  a.z -= offset * nz;
  b.x += offset * nx;
  b.z += offset * nz;
  const closing = (a.vx - b.vx) * nx + (a.vz - b.vz) * nz;
  if (closing > 0) {
    const impulse = closing * 0.59;
    a.vx -= impulse * nx;
    a.vz -= impulse * nz;
    b.vx += impulse * nx;
    b.vz += impulse * nz;
    limitVelocity(a);
    limitVelocity(b);
  }
  return true;
}
