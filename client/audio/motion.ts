import { VEHICLES, type VehicleModel } from "../../shared/vehicle-models";
import { arcadeDriveCommand } from "../../shared/vehicle";
import type { Vec3 } from "../../shared/types";
import type { AudioFrame } from "./frame";

export const unit = (value: number) => Math.min(1, Math.max(0, value));
const forward = { throttle: 1, steer: 0 };
const reverse = { throttle: -1, steer: 0 };

// Acoustic profiles. Each four-stroke cylinder fires once
// per two crank revolutions. The cockpit's five indicated bands set the shifts.
function motor(cylinders: number, idle: number, redline: number, roughness: number, brightness: number) {
  return { cylinders, idle, redline, roughness, brightness };
}
const profiles = new Map([
  [VEHICLES.octavia, motor(4, 810, 6550, 0.23, 1)],
  [VEHICLES.m5, motor(10, 880, 8250, 0.36, 1.36)],
  [VEHICLES.ranger, motor(5, 720, 4100, 0.45, 0.76)],
  [VEHICLES.yaris, motor(3, 900, 7050, 0.35, 1.2)],
  [VEHICLES.golf, motor(4, 745, 5800, 0.16, 0.83)],
  [VEHICLES.felicia, motor(4, 855, 5450, 0.53, 1.15)],
  [VEHICLES.scenic, motor(4, 760, 4450, 0.4, 0.7)],
  [VEHICLES.roadster, motor(0, 0, 0, 0, 1)],
]);
export const profileFor = (model: VehicleModel) => profiles.get(model) ?? profiles.get(VEHICLES.octavia)!;

export function gearAt(model: VehicleModel, speed: number, previous = 0) {
  if (speed <= 0) return 1;
  const next = 1 + Math.min(4, Math.floor(speed / model.maxForwardSpeed * 5));
  // Keep the existing sound through sub-km/h fluctuations at a shift point.
  // A new driver or a jump spanning several bands gets the current band.
  if (previous && Math.abs(next - previous) === 1) {
    const boundary = Math.min(next, previous) * model.maxForwardSpeed / 5;
    if (Math.abs(speed - boundary) < 0.18) return previous;
  }
  return next;
}

export function engineRpm(model: VehicleModel, speed: number, load: number, gear = gearAt(model, speed)) {
  const profile = profileFor(model);
  const pace = unit(Math.abs(speed) / model.maxForwardSpeed);
  const spin = unit(pace * 5 / gear);
  // Clutch take-up also makes the engine audible when pushing uphill from rest.
  return profile.idle + (profile.redline - profile.idle) * Math.max(spin, load * 0.16);
}

export function radialPitch(listener: number, source: number) {
  // Both projections are onto the listener -> source axis, in metres/second.
  return (343 + Math.max(-65, Math.min(65, listener))) /
    (343 + Math.max(-65, Math.min(65, source)));
}

export function distanceTo(a: Vec3, b: Vec3) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

export function stereo(camera: AudioFrame["camera"], source: Vec3,
  distance = distanceTo(camera.position, source), m = camera.getViewMatrix().m, horizontal = false) {
  // Babylon view matrix first column is world-space screen right. In
  // particular, looking along +Z in this project, -X is on the right.
  const eye = camera.position;
  const projection = (source.x - eye.x) * m[0] + (horizontal ? 0 : (source.y - eye.y) * m[4]) +
    (source.z - eye.z) * m[8];
  return Math.max(-1, Math.min(1, projection / Math.max(1, distance)));
}

/** One observation per presented audio update. No events from replayed ticks. */
export class Motion {
  private lastCar?: string;
  private racing = false;
  private x = 0;
  private y = 0;
  private z = 0;
  private initialized = false;
  private stride = 0;
  private airborne = 0;
  private still = 0;
  private impactCooldown = 0;
  private view?: ArrayLike<number>;
  readonly velocity = { x: 0, y: 0, z: 0 };
  step = false;
  impact = 0;
  carDoor = false;
  load = 0;
  skid = 0;

  pan(camera: AudioFrame["camera"], position: Vec3, distance: number, horizontal = false) {
    return stereo(camera, position, distance, this.view ??= camera.getViewMatrix().m, horizontal);
  }

  observe(dt: number, frame: AudioFrame) {
    this.view = undefined;
    const { car, player: p, grounded, keys, race } = frame;
    const dx = p.x - this.x, dy = p.y - this.y, dz = p.z - this.z;
    const travel = Math.hypot(dx, dz);
    const continuous = this.initialized && dt > 0 && dt < 0.2 && this.lastCar === car?.id && this.racing === !!race &&
      travel < (car ? 90 : 10) * dt + 0.45 && Math.abs(dy) < 60 * dt + 0.5;
    this.step = false;
    this.skid = this.load = this.impact = 0;
    this.carDoor = this.initialized && !this.racing && !race && !!this.lastCar !== !!car &&
      dt < 0.2 && travel < 5 && Math.abs(dy) < 3;
    this.impactCooldown = Math.max(0, this.impactCooldown - dt);
    const v = this.velocity;
    if (car) {
      const current = car.body.linvel();
      const pace = Math.abs(p.speed);
      const pedal = race ? race.throttle : Number(keys.has("KeyW") || keys.has("ArrowUp")) -
        Number(keys.has("KeyS") || keys.has("ArrowDown"));
      if (race) {
        // Circuit power is independent of the campus car's 33 m/s limiter.
        if (Number.isFinite(pedal) && p.speed * pedal >= 0) this.load = unit(Math.abs(pedal));
      } else if (!car.flying && pedal) {
        const drive = arcadeDriveCommand(p.speed, pedal < 0 ? reverse : forward, car.model);
        this.load = Math.abs(drive.engine) / car.model.engineForce;
      }
      if (grounded && !car.flying) {
        const side = Math.abs(current.x * Math.cos(p.yaw) - current.z * Math.sin(p.yaw));
        this.skid = Math.max(unit((side - 1.05) / 4.5),
          race?.drifting ? unit(pace / 12) : keys.has("Space") ? unit((pace - 2) / 8) : 0);
      }
      if (continuous && this.impactCooldown === 0) {
        // Ignore continuous steering, suspension chatter and even emergency
        // braking. Include the vertical impulse on a hard landing.
        const impulse = Math.hypot(current.x - v.x, current.z - v.z, (current.y - v.y) * 0.68);
        this.impact = unit((impulse - 2.2 - 25 * dt) / 11);
        if (this.impact > 0) this.impactCooldown = 0.27;
      }
      v.x = current.x; v.y = current.y; v.z = current.z;
    } else {
      v.x = continuous ? dx / dt : 0;
      v.y = continuous ? dy / dt : 0;
      v.z = continuous ? dz / dt : 0;
      // One missed ground sample on a stair isn't a new landing. Carry the
      // distance through brief gaps, but only play a step on real contact.
      const landing = continuous && grounded && this.airborne >= 0.12;
      this.airborne = continuous && !grounded ? this.airborne + dt : 0;
      this.still = p.speed > 0.2 && travel > 0 ? 0 : this.still + dt;
      if (!continuous || this.still >= 0.18 || this.airborne >= 0.12) {
        this.stride = 0.65;
      } else if (this.still === 0) {
        const length = Math.min(2.05, 0.62 + p.speed * 0.21);
        this.stride += Math.min(travel, p.speed * dt * 1.4) / length;
        this.step = grounded && (this.stride >= 1 || landing);
        if (this.step) this.stride = landing ? 0 : Math.min(0.35, this.stride - 1);
      }
    }
    this.initialized = true;
    this.lastCar = car?.id;
    this.racing = !!race;
    this.x = p.x; this.y = p.y; this.z = p.z;
  }
}
