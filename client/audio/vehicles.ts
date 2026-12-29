import { VEHICLES, type VehicleModel } from "../../shared/vehicle-models";
import type { AudioFrame, PassingVehicle } from "./frame";
import { distanceTo, type Motion, profileFor, radialPitch, unit } from "./motion";
import { DriveEffects, TyreSurface, type SurfaceAt } from "./drive-effects";
import { Bus, Emitter, type Layer } from "./voices";

/** Circuit snapshots only carry XZ. A placeholder y=0 must not turn the
 * elevation of the road into extra distance from the driver's own car. */
export function driverDistance(frame: AudioFrame) {
  const eye = frame.camera.position, source = frame.renderPosition ?? frame.player;
  return frame.race && !frame.renderPosition
    ? Math.hypot(source.x - eye.x, source.z - eye.z) : distanceTo(eye, source);
}

export class Driving extends Emitter {
  private readonly profile: ReturnType<typeof profileFor>;
  private readonly engine: Layer;
  private readonly rolling = this.noise(620, 0.52);
  private readonly squeal = this.noise(1130, 84);
  private readonly jets?: { pressure: Layer; turbine: Layer };
  private readonly combustion?: { effects: DriveEffects; intake: Layer; body: Layer; air: Layer };
  private readonly surface = new TyreSurface();

  constructor(bus: Bus, readonly id: string, model: VehicleModel, readonly racing: boolean,
    private readonly surfaceAt: SurfaceAt) {
    super(bus);
    this.profile = profileFor(model);
    this.engine = this.motor(model);
    if (this.profile.cylinders) this.combustion = { effects: new DriveEffects(model), ...this.combustionBands() };
    else this.jets = { pressure: this.noise(330, 0.9), turbine: this.noise(1600, 4.2) };
  }

  update(now: number, frame: AudioFrame, motion: Motion) {
    const { car, cockpit, player, grounded, camera, rain = 0 } = frame;
    if (!car) return;
    const source = frame.renderPosition ?? player;
    const distance = cockpit ? 0 : driverDistance(frame);
    this.place(now, cockpit ? 0 : motion.pan(camera, source, distance, this.racing && !frame.renderPosition),
      cockpit ? 0.73 : 1 / (1 + distance * 0.037), cockpit ? 1450 : 9600);
    const pace = Math.abs(player.speed);
    const { load, skid, velocity } = motion;
    const road = grounded && !car.flying ? unit(Math.hypot(velocity.x, velocity.z) / (this.racing ? 62 : 26)) : 0;
    const surface = this.surface.at(frame, this.surfaceAt, skid, road, now);
    const flutter = Math.sin(now * 16.7) + 0.63 * Math.sin(now * 29.1);
    // Let the rough sliding tread replace part of the rolling layer. Full
    // acceleration, locked rears and a wet road can all occur together.
    const wet = unit(rain);
    const drift = frame.race?.drifting;
    const scrub = drift ? 0.25 : 0.18;
    this.rolling.set(now, (425 + road * 485 + 590 * skid) * surface.rumble,
      road * (0.27 + 0.11 * wet) * (1 - 0.38 * skid) + scrub * skid * surface.scrape);
    const locked = drift ? 1.98 : 1.55;
    this.squeal.set(now, 860 + skid * 370 + 78 * flutter,
      skid * surface.squeal * (locked - 0.34 * wet), 0.026);
    if (this.combustion) {
      const { effects, intake, body, air } = this.combustion;
      effects.update(now, player.speed, load, frame.race);
      const { pulling, rpm, pressure, vent } = effects;
      const rev = rpm / this.profile.redline;
      const wobble = 1 + (0.003 + 0.01 * (1 - rev)) * flutter;
      // Phase-locked exhaust resonance emphasises lower orders in the cabin.
      const firing = rpm * this.profile.cylinders / 120;
      const duck = skid * pulling;
      const engineLevel = (0.119 + 0.056 * rev + 0.088 * pulling) * (1 - 0.12 * duck);
      this.engine.set(now, rpm / 120 * wobble, engineLevel, 0.042);
      body.set(now, cockpit ? 85 + 0.55 * firing : 127 + 0.98 * firing,
        (0.054 + 0.053 * rev + 0.098 * pulling) * (cockpit ? 1.16 : 1) * (1 - 0.26 * duck), 0.03);
      intake.set(now, (154 + (390 + 186 * pulling) * rev) * this.profile.brightness,
        (0.09 + 0.22 * pulling + 0.048 * rev + 0.07 * pressure) * (1 + 0.075 * flutter), 0.027);
      air.set(now, 1060 + 750 * rev + 1680 * pressure + 480 * vent,
        0.07 * rev * pulling + 0.33 * pressure + 0.44 * vent, vent ? 0.012 : 0.031);
    } else if (this.jets) {
      // Coasting in the air with a discharged pack must not sound like thrust.
      const torque = unit(car.jetThrust ?? 0);
      const drive = Math.abs(car.jetDrive ?? 0);
      this.engine.set(now, 170 + 24 * pace, road * 0.063 + load * 0.034);
      this.jets.pressure.set(now, 135 + 260 * torque + 17 * flutter, 0.98 * torque * (1 + 0.045 * flutter), 0.029);
      this.jets.turbine.set(now, 960 + 1350 * torque + 410 * drive + 65 * flutter, 0.36 * torque, 0.049);
    }
  }
}

export const MAX_TRAFFIC = 3;
const reach = 54;

class Passing extends Emitter {
  selected = false;
  private readonly engine: Layer;
  private readonly tyres = this.noise(760, 0.63);
  constructor(bus: Bus, private readonly busVehicle: boolean) {
    super(bus);
    this.engine = this.motor(busVehicle ? VEHICLES.ranger : VEHICLES.golf);
  }

  update(now: number, frame: AudioFrame, vehicle: PassingVehicle, motion: Motion, groupLevel: number) {
    const source = vehicle.position, eye = frame.camera.position;
    const distance = Math.max(1, distanceTo(source, eye));
    const dx = (source.x - eye.x) / distance, dz = (source.z - eye.z) / distance;
    const velocity = frame.velocities.get(vehicle.id);
    if (!velocity) return;
    const speed = Math.hypot(velocity.x, velocity.z);
    const listener = motion.velocity;
    const pitch = radialPitch(listener.x * dx + listener.y * (source.y - eye.y) / distance +
      listener.z * dz, velocity.x * dx + velocity.z * dz);
    const interior = (!frame.race && frame.player.zone !== "outside") || frame.cockpit;
    const attenuation = unit((reach - distance) / 16) / (1 + (distance / 7) ** 1.6);
    this.place(now, motion.pan(frame.camera, source, distance), groupLevel * attenuation * (interior ? 0.36 : 1),
      interior ? 980 : 9500 / (1 + 0.095 * distance));
    const pace = unit(speed / 15);
    this.engine.set(now, (this.busVehicle ? 6.1 + 11 * pace : 7 + 19 * pace) * pitch,
      (this.busVehicle ? 0.24 : 0.16) + pace * 0.15);
    this.tyres.set(now, (490 + pace * 720) * pitch, 0.43 * pace);
  }
}

/** Fixed shortlist, retaining sources through minor changes in distance. No
 * re-sampling the timetable, sorting the fleet or allocating per car. */
export class Traffic {
  private readonly voices = new Map<string, Passing>();
  private readonly fading: number[] = [];
  private readonly nearest: (PassingVehicle | undefined)[] = new Array(MAX_TRAFFIC);
  private readonly scores = new Float64Array(MAX_TRAFFIC);

  constructor(private readonly bus: Bus) {}

  get count() { return this.voices.size; }

  update(now: number, frame: AudioFrame, motion: Motion) {
    while (this.fading.length && this.fading[0] <= now) this.fading.shift();
    if (!frame.traffic.length && !this.voices.size) return;
    const eye = frame.camera.position;
    this.nearest.fill(undefined);
    this.scores.fill(Infinity);
    for (const vehicle of frame.traffic) {
      const p = vehicle.position;
      const distance2 = (p.x - eye.x) ** 2 + (p.y - eye.y) ** 2 + (p.z - eye.z) ** 2;
      if (distance2 >= reach ** 2 || !frame.velocities.has(vehicle.id)) continue;
      const score = this.voices.has(vehicle.id) ? distance2 * 0.8 : distance2;
      let i = MAX_TRAFFIC - 1;
      if (score >= this.scores[i]) continue;
      while (i > 0 && score < this.scores[i - 1]) {
        this.scores[i] = this.scores[i - 1];
        this.nearest[i] = this.nearest[i - 1];
        i--;
      }
      this.nearest[i] = vehicle;
      this.scores[i] = score;
    }
    // Reduce combined energy only when multiple vehicles are close. A distant
    // bus entering the shortlist must not change the level of a passing car.
    let nearby = 0;
    for (let i = 1; i < MAX_TRAFFIC; i++) nearby += unit(1 - this.scores[i] / (14 * 14));
    const groupLevel = 0.78 / Math.sqrt(1 + 0.55 * nearby);
    for (const vehicle of this.nearest) {
      if (!vehicle) break;
      const current = this.voices.get(vehicle.id);
      if (current) current.selected = true;
    }
    for (const [id, voice] of this.voices) {
      if (voice.selected) {
        voice.selected = false;
        continue;
      }
      this.fading.push(voice.stop());
      this.voices.delete(id);
    }
    for (const vehicle of this.nearest) {
      if (!vehicle) break;
      let voice = this.voices.get(vehicle.id);
      if (!voice) {
        // A retiring source still consumes CPU until its release completes.
        if (this.voices.size + this.fading.length >= MAX_TRAFFIC) continue;
        voice = new Passing(this.bus, vehicle.dimensions.z > 6);
        this.voices.set(vehicle.id, voice);
      }
      voice.update(now, frame, vehicle, motion, groupLevel);
    }
  }

  dispose() {
    for (const voice of this.voices.values()) voice.stop(true);
    this.voices.clear();
  }
}
