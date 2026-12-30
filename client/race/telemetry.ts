import type { RaceSession } from "./session";
import type { SessionDiagnostics } from "../session-diagnostics";

type View = NonNullable<ReturnType<RaceSession["snapshot"]>>;
type Recorder = Pick<SessionDiagnostics, "event" | "recordFrame" | "resetFrameContext">;

/** Local-only measurements of presented race callbacks. Never serialize the room or other drivers. */
export class RaceTelemetry {
  private stage = "";
  private cockpit = false;
  private drawStart?: number;
  private drawEnd?: number;
  private previous?: { frameStartedAtMs: number; cpuMs: number };
  private waitingSince: number;

  constructor(
    private readonly recorder: Recorder,
    private readonly session: Pick<RaceSession, "snapshot">,
    private readonly now = () => performance.now(),
  ) {
    this.waitingSince = now();
    recorder.resetFrameContext();
    recorder.event("action", { action: "race-enter" });
  }

  private context = () => {
    const view = this.session.snapshot();
    if (!view) return { mode: "race", phase: "leaving" };
    const { frame, cockpit, you } = view;
    const local = frame.drivers.find(driver => driver.slot === you);
    return {
      mode: "race", phase: frame.phase, cockpit, tick: frame.tick, cars: frame.drivers.length,
      vehicle: frame.phase !== "lobby",
      ...(local && frame.phase !== "lobby" ? {
        position: { x: local.x, z: local.z }, speed: local.speed, lap: local.lap,
        boosting: local.boosting, drifting: local.drifting,
      } : {}),
    };
  };

  visibilityChanged() {
    this.recorder.resetFrameContext();
    this.previous = undefined;
    this.stage = "";
    this.waitingSince = this.now();
  }

  close() {
    this.recorder.resetFrameContext();
    this.recorder.event("action", { action: "race-leave" });
  }

  begin() {
    this.drawStart = this.drawEnd = undefined;
    return this.now();
  }

  beforeDraw() { this.drawStart = this.now(); }
  afterDraw() { this.drawEnd = this.now(); }

  finish(start: number, view: View | null) {
    const end = this.now(), drawStart = this.drawStart, drawEnd = this.drawEnd;
    // Loading, a failed renderer and pending departures do not present a frame.
    if (!view || view.leaving || !view.loaded || drawStart === undefined || drawEnd === undefined) {
      if (this.previous) this.visibilityChanged();
      return;
    }
    const previous = this.previous;
    const phase = view.frame.phase, fromPhase = this.stage, fromCockpit = this.cockpit;
    const changed = fromPhase !== phase || fromCockpit !== view.cockpit;
    if (changed) {
      if (previous) this.recorder.resetFrameContext();
      this.stage = phase;
      this.cockpit = view.cockpit;
      this.recorder.event("action", { action: "race-phase", phase, cockpit: view.cockpit,
        ...(previous ? {} : { firstDrawMs: end - this.waitingSince }) });
    }
    // A gap belongs to the last completed draw. The first draw seeds the clock.
    if (previous && start > previous.frameStartedAtMs) {
      this.recorder.recordFrame({
        frameStartedAtMs: start, frameMs: start - previous.frameStartedAtMs,
        cpuMs: end - start, gpuMs: null, previousCallback: previous,
        phases: { racePrepare: drawStart - start, render: drawEnd - drawStart, raceTail: end - drawEnd },
      }, changed ? () => ({
        mode: "race", phase: "transition", fromPhase, fromCockpit, toPhase: phase,
        toCockpit: view.cockpit, precedingCallbackMs: previous.cpuMs,
      }) : this.context);
      // Isolate both sides. A transition can itself contain a long stall.
      if (changed) this.recorder.resetFrameContext();
    }
    const completed = this.previous ??= { frameStartedAtMs: start, cpuMs: 0 };
    completed.frameStartedAtMs = start;
    completed.cpuMs = this.now() - start;
  }
}
