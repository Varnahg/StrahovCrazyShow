import type { SurfaceAt } from "./drive-effects";
import type { AudioFrame } from "./frame";
import { distanceTo, Motion, stereo, unit } from "./motion";
import { Bus, Emitter } from "./voices";
import { Driving, Traffic } from "./vehicles";

class Ambience extends Emitter {
  private readonly low = this.noise(145, 0.72);
  private readonly air = this.noise(860, 0.47);

  update(now: number, frame: AudioFrame, side: number) {
    const indoor = !frame.race && frame.player.zone !== "outside";
    const pace = frame.car ? unit(Math.abs(frame.player.speed) / (frame.race ? 75 : 35)) : 0;
    const wind = 0.82 + 0.14 * Math.sin(now * 0.81 + side) + 0.09 * Math.sin(now * 1.37);
    const rain = unit(frame.rain ?? 0);
    this.place(now, side * 0.76, frame.cockpit ? 0.47 : 1, frame.cockpit ? 1330 : 9700);
    this.low.set(now, indoor ? 102 : 138 + 56 * wind,
      indoor ? 0.049 : 0.066 * wind + 0.078 * pace, 0.24);
    this.air.set(now, indoor ? 470 : 980 + 1760 * rain,
      indoor ? 0.008 : 0.014 * wind + 0.046 * rain + 0.074 * pace * pace, 0.24);
  }
}

/** Only the last presented door revision is audible. Rewinds during prediction,
 * the initial baseline, world changes and duplicate packets are silent. */
export class DoorChanges {
  private previous: AudioFrame["doors"];

  observe(frame: AudioFrame, bus: Pick<Bus, "strike">) {
    const current = frame.doors, prev = this.previous;
    if (!current || !prev || current.worldEpoch !== prev.worldEpoch ||
        current.definitionHash !== prev.definitionHash) {
      this.previous = current;
      return;
    }
    if (current.revision <= prev.revision) return;
    this.previous = current;
    if (!frame.doorDefinitions || prev.states.length !== current.states.length) return;
    for (let i = 0; i < current.states.length; i++) {
      const door = current.states[i], prior = prev.states[i];
      if (door.id !== prior.id || door.open === prior.open || door.revision <= prior.revision) continue;
      const definition = frame.doorDefinitions[i];
      const position = (definition?.id === door.id ? definition :
        frame.doorDefinitions.find(d => d.id === door.id))?.closedHandle;
      if (!position) continue;
      const distance = distanceTo(frame.camera.position, position);
      if (distance < 18) bus.strike(door.open ? "open" : "close",
        0.46 * (1 - distance / 18) / (1 + distance / 5), stereo(frame.camera, position, distance));
    }
  }
}

export class Soundscape {
  private readonly bus: Bus;
  private readonly motion = new Motion();
  private readonly doors = new DoorChanges();
  private readonly traffic: Traffic;
  private readonly left: Ambience;
  private readonly right: Ambience;
  private car?: Driving;
  private carRelease = 0;
  private foot = 1;
  private lastTime = -Infinity;

  constructor(context: BaseAudioContext, private readonly surfaceAt: SurfaceAt) {
    this.bus = new Bus(context);
    this.left = new Ambience(this.bus);
    this.right = new Ambience(this.bus);
    this.traffic = new Traffic(this.bus);
  }

  get trafficCount() { return this.traffic.count; }

  setVolume(volume: number) { this.bus.level(volume); }

  update(dt: number, frame: AudioFrame) {
    const now = this.bus.context.currentTime;
    // Game caps dt. Detect longer stalls in the audio clock as well.
    if (now - this.lastTime >= 0.2) dt = 0.2;
    this.lastTime = now;
    this.motion.observe(dt, frame);
    this.left.update(now, frame, -1);
    this.right.update(now, frame, 1);
    if (this.car && (this.car.id !== frame.car?.id || this.car.racing !== !!frame.race)) {
      this.carRelease = this.car.stop();
      this.car = undefined;
    }
    if (!this.car && frame.car && now >= this.carRelease)
      this.car = new Driving(this.bus, frame.car.id, frame.car.model, !!frame.race, this.surfaceAt);
    this.car?.update(now, frame, this.motion);
    this.traffic.update(now, frame, this.motion);
    if (this.motion.impact > 0) this.bus.strike("crash", 0.16 + 0.64 * this.motion.impact, 0);
    if (this.motion.carDoor) this.bus.strike("car", 0.37, -0.23);
    if (this.motion.step) {
      const p = frame.player;
      const material = p.zone === "outside" ? this.surfaceAt(p.x, p.z) ?? "grass" : "hall";
      this.foot *= -1;
      const strength = (0.22 + 0.14 * unit(p.speed / 7)) * (0.94 + 0.12 * this.bus.offset());
      this.bus.strike(material, strength, 0.16 * this.foot, this.foot < 0);
    }
    this.doors.observe(frame, this.bus);
  }

  dispose() {
    this.left.stop(true);
    this.right.stop(true);
    this.car?.stop(true);
    this.traffic.dispose();
    this.bus.dispose();
  }
}
