import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { RACE_LIMIT, type RaceDriver, type RaceFrame } from "../../shared/race/contract";
import { raceTrack, type RaceTrack } from "../../shared/race/route-catalog";
import { HALF_WIDTH } from "../../shared/race/track";
import { roadHeight } from "../../shared/race/road";
import { VEHICLES } from "../../shared/vehicle-models";
import { DriverCockpit } from "../vehicle-cockpit";
import { headlampHeight } from "../vehicle-body";
import { CarTemplates, RaceCar } from "./car-visual";
import { createCircuit } from "./track-visual";
import { RaceEffects } from "./visual-effects";
import { WorldVisit, type RaceWorld } from "./world-visit";
import { RaceLook } from "./camera-look";

type Entrant = { car: RaceCar; emit: ReturnType<RaceEffects["attach"]> };

/** The race owns its cars, signs and barriers. Only Game renders the campus. */
export class RaceRenderer {
  readonly camera;
  readonly look;
  private readonly entrants: Array<Entrant | undefined> = new Array(RACE_LIMIT);
  private readonly target = Vector3.Zero();
  private templates?: CarTemplates;
  private circuit?: ReturnType<typeof createCircuit>;
  private effects?: RaceEffects;
  private visit?: WorldVisit;
  private cabin?: DriverCockpit;
  private heat = -1;
  private focused = -1;
  private wasInside = false;
  private yaw = 0;
  private disposed = false;

  constructor(private readonly world: RaceWorld) {
    this.camera = world.camera;
    this.look = new RaceLook(this.camera.getEngine().getRenderingCanvas(), world.canLook);
  }

  private remove(slot: number) {
    const entrant = this.entrants[slot];
    if (!entrant) return;
    if (this.cabin?.vehicle === entrant.car.root) {
      this.cabin.dispose(this.camera);
      this.cabin = undefined;
    }
    entrant.car.dispose();
    this.entrants[slot] = undefined;
  }

  private cameraView(course: RaceTrack, car: RaceCar, driver: RaceDriver, dt: number, inside: boolean, reset: boolean) {
    const camera = this.camera, position = car.root.position;
    this.look.update(inside, dt, driver.speed);
    if (inside) {
      if (this.cabin?.vehicle !== car.root) {
        this.cabin?.dispose(camera);
        this.cabin = new DriverCockpit(car.root, VEHICLES.octavia, true);
      }
      this.cabin.update(camera, car, this.look.yaw, this.look.pitch);
      this.yaw = car.yaw;
      return;
    }
    this.cabin?.hide(camera);
    camera.upVector.set(0,1,0);
    const vx = driver.vx, vz = driver.vz;
    const slip = driver.speed > 2 ? Math.atan2(vx * Math.cos(car.yaw) - vz * Math.sin(car.yaw),
      vx * Math.sin(car.yaw) + vz * Math.cos(car.yaw)) : 0;
    const targetYaw = car.yaw + .4 * Math.max(-.8,Math.min(.8, slip));
    const diff = targetYaw - this.yaw;
    this.yaw = reset ? targetYaw : this.yaw + Math.atan2(Math.sin(diff), Math.cos(diff)) * (1 - Math.exp(-dt * 12));
    const angle = this.yaw + this.look.yaw;
    const s = Math.sin(angle), c = Math.cos(angle);
    const path = course.sampleTrack(car.progress);
    const arm = this.look.distance;
    const elevation = .305 + this.look.pitch;
    const horizontal = Math.cos(elevation) * arm;
    const rear = course.sampleTrack(car.progress - horizontal * Math.cos(angle - path.yaw));
    let x = position.x - horizontal * s, z = position.z - horizontal * c;
    // On sharp turns the old lateral-only clamp can leave the eye beyond
    // the next bend. Keep it within one road half-width of the local arc.
    const dx = x - rear.x, dz = z - rear.z;
    const offsetSquared = dx * dx + dz * dz;
    const limit = HALF_WIDTH - .32;
    if (offsetSquared > limit * limit) {
      const ratio = limit / Math.sqrt(offsetSquared);
      x = rear.x + dx * ratio;
      z = rear.z + dz * ratio;
    }
    // An adjacent car can be directly under the chase camera on the grid.
    // Keep the near plane above its pitched roof even at the lowest angle.
    const roof = VEHICLES.octavia.height + .47;
    const desiredY = position.y + .84 + arm * Math.sin(elevation);
    // Constrain the line of sight as well as the eye under the start lights.
    // Both endpoints are below the gantry when the segment crosses its plane.
    const start = course.track[0];
    const along = (x - start.x) * Math.sin(start.yaw) + (z - start.z) * Math.cos(start.yaw);
    const side = (z - start.z) * Math.sin(start.yaw) - (x - start.x) * Math.cos(start.yaw);
    const clearance = Math.max(0, Math.abs(along) - arm - 1, Math.abs(side) - arm - HALF_WIDTH);
    const y = Math.max(roadHeight(x,z) + roof, Math.min(desiredY, start.y + 4.05 + clearance * .65));
    camera.position.set(x,y,z);
    // Keep the vehicle in frame at the side of the course and when orbiting.
    const lead = Math.min(4.3, arm * .55) * Math.max(0, Math.cos(this.look.yaw));
    this.target.set(position.x + lead*s, position.y + .78 - this.look.pitch * .32, position.z + lead*c);
    if (this.target.z === z) this.target.z += 1e-9;
    camera.setTarget(this.target);
    const fov = driver.boosting ? .992 : .888;
    camera.fov = reset ? fov : camera.fov + (fov - camera.fov) * (1 - Math.exp(-dt * 7));
  }

  render(frame: RaceFrame, you: number, dt: number, cockpit: boolean): void {
    if (this.disposed) return;
    const trackId = frame.trackId ?? 0;
    if (this.circuit && (frame.phase === "lobby" || this.circuit.course.id !== trackId)) {
      this.leaveCourse();
    }
    // The popup stays over the actual entry court until all drivers start.
    if (frame.phase === "lobby") return;
    const scene = this.camera.getScene();
    if (!this.circuit) {
      const course = raceTrack(trackId);
      this.visit = new WorldVisit(this.world, course.id);
      this.circuit = createCircuit(scene, course);
    }
    const { course } = this.circuit;
    this.templates ??= new CarTemplates(scene);
    this.effects ??= new RaceEffects(scene);
    const elapsed = Number.isFinite(dt) ? Math.min(.1, Math.max(0,dt)) : 0;
    const newHeat = this.heat !== frame.heat;
    if (newHeat) {
      for (let i = 0; i < RACE_LIMIT; i++) this.remove(i);
      this.effects.reset();
      this.heat = frame.heat;
    }
    let active = 0, local: RaceDriver | undefined, resetCamera = false;
    for (const d of frame.drivers) {
      if (!Number.isInteger(d.slot) || d.slot < 0 || d.slot >= RACE_LIMIT) continue;
      active |= 1 << d.slot;
      let entry = this.entrants[d.slot];
      if (!entry) {
        const car = new RaceCar(this.templates, d.slot, course.length);
        const model = VEHICLES.octavia;
        car.root.metadata = { ...car.root.metadata,
          beamOrigin: new Vector3(0, headlampHeight(model), model.length / 2 + .025) };
        this.entrants[d.slot] = entry = { car, emit: this.effects.attach(car) };
      }
      const snap = entry.car.update(d, frame.tick, elapsed, newHeat);
      const show = frame.phase === "running" && d.finishMs === null;
      entry.emit(show && d.drifting, show && d.boosting && (!cockpit || d.slot !== you), elapsed);
      if (d.slot === you) { local = d; resetCamera = snap; }
    }
    for (let i = 0; i < RACE_LIMIT; i++) if (!(active & (1 << i))) this.remove(i);
    if (!local) return;
    const own = this.entrants[you]!.car;
    this.cameraView(course, own, local, elapsed, cockpit, resetCamera || this.wasInside !== cockpit || this.focused !== you);
    this.focused = you;
    this.wasInside = cockpit;
    const night = this.world.prepare(own.root,elapsed) ?? 0;
    this.circuit(frame, local.finishMs === null ? local.nextGate : -1, night);
    for (const driver of frame.drivers)
      this.entrants[driver.slot]?.car.updateLights(night, driver);
    this.effects.update(elapsed, this.yaw + this.look.yaw);
  }

  private leaveCourse() {
    this.look.cancel();
    this.look.yaw = this.look.pitch = 0;
    this.heat = this.focused = -1;
    this.wasInside = false;
    try {
      for (let i = 0; i < RACE_LIMIT; i++) this.remove(i);
      this.effects?.dispose();
      this.templates?.dispose();
      this.circuit?.dispose();
      this.effects = this.templates = this.circuit = undefined;
    } finally {
      this.visit?.dispose();
      this.visit = undefined;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.look.dispose();
    this.leaveCourse();
  }
}
