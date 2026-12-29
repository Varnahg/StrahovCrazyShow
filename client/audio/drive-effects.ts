import type { StreetMaterial } from "../../shared/streets";
import type { VehicleModel } from "../../shared/vehicle-models";
import type { AudioFrame } from "./frame";
import { engineRpm, gearAt, profileFor, unit } from "./motion";

// Acoustic shift points in km/h. The last band covers the entire boost
// range so a circuit car still gains pitch above the road governor.
const bands = [49, 83, 124, 164, 206, 241, 300];

export function raceGear(speed: number, previous: number) {
  const kmh = speed * 3.6;
  if (kmh <= 0) return 1;
  let gear = 1;
  while (gear < bands.length && kmh >= bands[gear - 1]) gear++;
  if (previous && Math.abs(gear - previous) === 1 &&
      Math.abs(kmh - bands[Math.min(previous, gear) - 1]) < 1.6) return previous;
  return gear;
}

export function boostTarget(race: AudioFrame["race"]) {
  if (!race?.boosting) return 0;
  if (race.boostPower === undefined) return 1;
  return Number.isFinite(race.boostPower) ? unit(race.boostPower) : 0;
}

/** One state per active combustion engine. Only an observed edge in a
 * continuous run can trigger a shift or a lift-off pressure release. */
export class DriveEffects {
  private lastTime = -Infinity;
  private lastLoad = 0;
  private shiftAt = -Infinity;
  private blip = 0;
  private release = 0;
  private readonly profile;
  gear = 0;
  rpm = 0;
  pulling = 0;
  pressure = 0;
  vent = 0;

  constructor(private readonly model: VehicleModel) {
    this.profile = profileFor(model);
  }

  update(now: number, speed: number, load: number, race: AudioFrame["race"]) {
    const gap = now - this.lastTime;
    const continuous = gap >= 0 && gap < 0.2;
    const previous = continuous ? this.gear : 0;
    this.lastTime = now;
    this.gear = race ? raceGear(speed, previous) : gearAt(this.model, speed, previous);
    const boost = speed >= 0 ? boostTarget(race) : 0;
    if (!continuous) {
      this.shiftAt = -Infinity;
      this.blip = this.release = this.pressure = 0;
    }
    if (previous && previous !== this.gear && speed > 0 && now - this.shiftAt > 0.22) {
      this.shiftAt = now;
      this.blip = this.gear < previous && speed > 3 ? 0.085 : 0;
    }
    const shift = now - this.shiftAt;
    const torque = Math.max(load, 0.85 * boost);
    this.pulling = torque * unit((shift - 0.045) / 0.085);
    const { idle, redline } = this.profile;
    const rpm = race
      ? idle + (redline - idle) * Math.max(0.18 * this.pulling, unit(Math.abs(speed) * 3.6 / bands[this.gear - 1]))
      : engineRpm(this.model, speed, this.pulling, this.gear);
    this.rpm = Math.min(redline, rpm + redline * this.blip * unit(1 - shift / 0.125));
    // Charge and bleed on the audio clock. The server controls whether
    // power is being delivered, including a fractional final dose.
    const dt = continuous ? gap : 1 / 30;
    if (boost !== this.pressure)
      this.pressure += (boost - this.pressure) * -Math.expm1(-dt / (boost > this.pressure ? 0.07 : 0.105));
    if (Math.abs(boost - this.pressure) < 0.0001) this.pressure = boost;
    if (this.release) this.release *= Math.exp(-dt / 0.085);
    if (this.release < 0.001) this.release = 0;
    if (previous && this.lastLoad > 0.4 && torque < this.lastLoad * 0.4 && Math.abs(speed) > 3)
      this.release = Math.max(this.release, this.lastLoad * rpm / redline);
    this.lastLoad = torque;
    this.vent = Math.max(this.release, shift < 0.105 ? (1 - shift / 0.105) * torque * 0.55 : 0);
  }
}

export type SurfaceAt = (x: number, z: number) => StreetMaterial | undefined;

// Normalized tread response, not a friction table for the physics solver.
const surfaces = {
  asphalt: { rumble: 1, scrape: 1, squeal: 1 },
  paving: { rumble: 0.82, scrape: 1.25, squeal: 0.74 },
  sett: { rumble: 0.61, scrape: 1.48, squeal: 0.49 },
  gravel: { rumble: 1.55, scrape: 1.75, squeal: 0.14 },
  grass: { rumble: 0.56, scrape: 1.58, squeal: 0.04 },
};

export class TyreSurface {
  private x = Infinity;
  private z = Infinity;
  private sliding = false;
  private current = surfaces.asphalt;
  private sampledAt = -Infinity;

  at(frame: AudioFrame, lookup: SurfaceAt, skid: number, rolling: number, now: number) {
    if (!skid && !rolling) {
      this.sliding = false;
      return this.current;
    }
    const { x, z } = frame.renderPosition ?? frame.player;
    const slide = skid > 0;
    const distance2 = (x - this.x) ** 2 + (z - this.z) ** 2;
    if ((slide && !this.sliding) ||
        (distance2 >= (slide ? 1 : 9) && now - this.sampledAt >= (slide ? 0.08 : 0.16))) {
      const material = lookup(x, z);
      // The mapped road can have small gaps under the circuit rail corridor.
      this.current = surfaces[material ?? (frame.race ? "asphalt" : "grass")];
      this.x = x;
      this.z = z;
      this.sampledAt = now;
    }
    this.sliding = slide;
    return this.current;
  }
}
