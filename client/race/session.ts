import type { RaceWorld } from "./world-visit";
import type { GameAudio } from "../audio/game-audio";
import type { RaceCommand, RaceEvent, RaceFrame } from "../../shared/race/contract";
import { atRaceEntry } from "../../shared/race/entry";
import { isTrackId } from "../../shared/race/route-catalog";
import type { Vec3 } from "../../shared/types";
import { VEHICLES } from "../../shared/vehicle-models";
import { RaceControls } from "./controls";

type Renderer = Pick<import("./renderer").RaceRenderer, "render" | "dispose" | "camera"> &
  { look: { cancel(): void } };
type Load = () => Promise<(world: RaceWorld) => Renderer>;
const defaultLoad: Load = async () => {
  const { RaceRenderer } = await import("./renderer");
  return world => new RaceRenderer(world);
};

type View = {
  frame: RaceFrame; you: number; cockpit: boolean; loaded: boolean;
  confirmExit: boolean; leaving: boolean; error?: string;
};
type OnTrack = Exclude<RaceCommand, { type: "join" | "drive" }>;
type Action<T> = T extends OnTrack ? Omit<T, "heat"> : never;
const stationary = new Map<string, { x: number; z: number }>();

/** Older servers omit trackId. Explicit zero means the original track is selected on a capable server. */
export function canSelectTrack({ frame, you }: View) {
  return frame.phase === "lobby" && frame.host === you && frame.trackId !== undefined;
}

/** One authenticated socket, one engine loop, a renderer owned by one visit. */
export class RaceSession {
  readonly controls = new RaceControls();
  private view: View | null = null;
  private generation = 0;
  private seq = 0;
  private renderer?: Renderer;
  private loading = false;
  private requestedAt = -Infinity;
  private listeners = new Set<() => void>();

  constructor(
    private readonly send: (message: RaceCommand) => boolean,
    private readonly switchWorld: (active: boolean) => void,
    private readonly notice: (message: string) => void,
    private readonly load = defaultLoad,
  ) {}

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  };
  snapshot = () => this.view;
  isActive = () => !!this.view;
  private update(view: View | null) {
    const changed = !!view !== !!this.view;
    this.view = view;
    if (changed) this.switchWorld(!!view);
    for (const fn of this.listeners) fn();
  }

  tryJoin(p: Vec3, y: number) {
    if (!atRaceEntry(p, y)) return false;
    const now = performance.now();
    if (!this.view && now - this.requestedAt > 1500 && this.send({ type: "join" })) this.requestedAt = now;
    return true;
  }

  receive(event: RaceEvent) {
    const v = this.view;
    if (event.type === "left") {
      if (event.heat === v?.frame.heat) {
        const message = v.error || event.reason;
        this.close();
        this.notice(message);
      }
    } else if (event.type === "error") {
      if (v) this.update({ ...v, error: event.reason });
      else this.notice(event.reason);
    } else {
      const { frame, you } = event;
      if (v && (v.frame.heat !== frame.heat || frame.tick < v.frame.tick || v.you !== you)) return;
      if (frame.trackId !== undefined && !isTrackId(frame.trackId)) return;
      if (!frame.drivers.some(d => d.slot === you)) return;
      this.update(v ? { ...v, frame, confirmExit: v.confirmExit && frame.phase !== "results" } : {
        frame, you, cockpit: false, loaded: false, leaving: false, confirmExit: false,
      });
    }
  }

  action(command: Action<OnTrack>) {
    const v = this.view;
    if (!v || v.leaving) return;
    if (command.type === "track" && (!canSelectTrack(v) ||
        !isTrackId(command.trackId) || command.trackId === v.frame.trackId)) return;
    if (command.type === "leave") {
      this.controls.clear();
      this.update({ ...v, leaving: true, confirmExit: false });
    } else if (v.error) this.update({ ...v, error: undefined });
    if (!this.send({ ...command, heat: v.frame.heat })) this.close();
  }

  toggleCamera() {
    if (this.view) this.update({ ...this.view, cockpit: !this.view.cockpit });
  }

  toggleExit() {
    const v = this.view;
    if (!v) return;
    if (v.frame.phase === "lobby" || v.frame.phase === "results") return this.action({ type: "leave" });
    this.neutral();
    this.update({ ...v, confirmExit: !v.confirmExit });
  }

  private drive(dt: number) {
    const v = this.view;
    if (!v || v.leaving || v.frame.phase !== "running") return;
    const input = this.controls.read(dt);
    if (input) this.send({ type: "drive", heat: v.frame.heat, seq: ++this.seq, ...input });
  }

  neutral = () => {
    this.renderer?.look.cancel();
    this.controls.clear();
    this.drive(0);
  };

  private fail(error: unknown) {
    if (!this.view || this.view.leaving) return;
    console.error("Race renderer", error);
    this.update({ ...this.view, error: "Trať se nepodařilo zobrazit. Vracíš se na Strahov." });
    this.action({ type: "leave" });
  }

  render(world: RaceWorld, dt: number, audio?: GameAudio) {
    const v = this.view;
    if (!v || v.leaving) return;
    if (!this.renderer) {
      if (this.loading) return;
      this.loading = true;
      const token = this.generation;
      void this.load().then(create => {
        if (token !== this.generation || !this.view || this.view.leaving) return;
        this.renderer = create(world);
      }).catch(error => { if (token === this.generation) this.fail(error); });
      return;
    }
    try {
      this.drive(dt);
      this.renderer.render(v.frame, v.you, dt, v.cockpit);
      world.draw();
      if (!v.loaded) this.update({ ...v, loaded: true });
      if (audio && (v.frame.phase === "running" || v.frame.phase === "countdown")) {
        const me = v.frame.drivers.find(d => d.slot === v.you)!;
        const { x, z, vx, vz, yaw, speed } = me;
        const keys = this.controls.keys;
        const throttle = Number(keys.has("KeyW") || keys.has("ArrowUp")) -
          Number(keys.has("KeyS") || keys.has("ArrowDown"));
        audio.setSuspended(false);
        audio.update(dt, {
          player: { x, y: 0, z, yaw, speed, zone: "Strahov", vehicle: true },
          camera: this.renderer.camera, grounded: true, cockpit: v.cockpit,
          race: { boosting: me.boosting, drifting: me.drifting, throttle },
          keys, traffic: [], velocities: stationary,
          car: { id: "circuit", model: VEHICLES.octavia, flying: false, body: { linvel: () => ({ x: vx, y: 0, z: vz }) } },
        });
      } else audio?.setSuspended(true);
    } catch (error) { this.fail(error); }
  }

  close() {
    this.requestedAt = -Infinity;
    if (!this.view) return;
    this.generation++;
    this.loading = false;
    this.seq = 0;
    this.controls.clear();
    const previous = this.renderer;
    this.renderer = undefined;
    try { previous?.dispose(); } finally { this.update(null); }
  }
}
