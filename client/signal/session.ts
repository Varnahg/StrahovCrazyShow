import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.pure.js";
import type { SignalCommand, SignalEvent, SignalFrame, SignalPlayer } from "../../shared/signal/contract";
import { signalMap, SIGNAL_MAPS, type SignalNote } from "../../shared/signal/maps";
import { signalPickup, signalWatching } from "../../shared/signal/geometry";
import { SignalControls, SignalPointer } from "./controls";
import { SignalAmbience } from "./ambience";

type Renderer = Pick<import("./renderer").SignalRenderer, "render" | "dispose">;
type Load = () => Promise<(engine: AbstractEngine) => Renderer>;
const defaultLoad: Load = async () => {
  const { SignalRenderer } = await import("./renderer");
  return engine => new SignalRenderer(engine);
};

export type SignalView = {
  frame: SignalFrame; you: number; me: SignalPlayer; loaded: boolean; leaving: boolean;
  menu: boolean; muted: boolean; light: boolean; locked: boolean; inSight: boolean;
  target?: SignalNote; found?: SignalNote; watching?: SignalPlayer; error?: string;
};

const finished = (f: SignalFrame) => f.phase === "won" || f.phase === "lost";

/** One search in the dormitory courtyards. The canvas, engine and socket stay with Game. */
export class SignalSession {
  readonly controls = new SignalControls();
  private readonly ambience = new SignalAmbience();
  private readonly listeners = new Set<() => void>();
  private view: SignalView | null = null;
  private joining = false;
  private retryAtMs = 0;
  private generation = 0;
  private loading = false;
  private renderer?: Renderer;
  private pointer?: SignalPointer;
  private keys?: AbortController;
  private background = false;
  private seq = 0;
  private foundUntil = 0;

  constructor(
    private readonly send: (cmd: SignalCommand) => boolean,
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

  private update(view: SignalView | null) {
    const changed = !!view !== !!this.view;
    this.view = view;
    if (changed) this.switchWorld(!!view);
    for (const fn of this.listeners) fn();
  }

  join() {
    // Rate limiting and a simultaneous race entry can suppress the reply.
    // Only a new click can retry. No background timer or automatic transfer.
    const now = performance.now();
    if (this.view || now < this.retryAtMs) return;
    this.retryAtMs = now + 1500;
    this.joining = true;
    if (!this.send({ type: "join" })) {
      this.joining = false;
      this.retryAtMs = 0;
      this.notice("Pátrání vyžaduje připojení ke hře.");
    }
  }

  receive(event: SignalEvent) {
    const v = this.view;
    if (event.type === "left") {
      if (v && event.heat === v.frame.heat) {
        this.close();
        this.notice(v.leaving && v.error ? v.error : event.reason);
      }
      return;
    }
    if (event.type === "error") {
      if (v) this.update({ ...v, error: event.reason });
      else if (this.joining) {
        this.joining = false;
        this.notice(event.reason);
      }
      return;
    }

    const { frame, you } = event;
    if ((!v && !this.joining) || !SIGNAL_MAPS[frame.mapIndex]) return;
    const me = frame.players.find(p => p.slot === you);
    if (!me || (v && v.you !== you)) return;
    const newHeat = !v || frame.heat !== v.frame.heat;
    if (v && (newHeat
      ? frame.heat < v.frame.heat || frame.phase !== "lobby" || (!v.leaving && !finished(v.frame))
      : frame.tick < v.frame.tick)) return;
    this.joining = false;
    if (v?.leaving) {
      // Another player can restart just as our leave command goes out.
      if (newHeat) {
        this.update({ ...v, frame, me });
        this.transmit({ type: "leave", heat: frame.heat });
      }
      return;
    }

    const reset = newHeat || v?.frame.mapIndex !== frame.mapIndex || v.frame.phase !== frame.phase;
    if (reset) {
      this.seq = this.foundUntil = 0;
      this.controls.reset(me);
    }
    const running = frame.phase === "running";
    if ((reset && !running) || (!me.alive && v?.me.alive)) {
      this.pointer?.cancel();
      this.controls.clear();
      this.ambience.silence();
    }
    const menu = !!v?.menu && !reset && me.alive;
    const map = signalMap(frame.mapIndex);
    const added = frame.collected & ~(newHeat ? 0 : v.frame.collected);
    const fresh = added ? map.notes.find(n => added & (1 << n.id)) : undefined;
    if (fresh) this.foundUntil = frame.elapsedMs + 5500;
    // Frozen is shared by the team. Only claim eye contact from our own pose.
    const active = running && me.alive && !this.background && !menu;
    const inSight = active && !me.mustMove && !frame.collector.hidden && frame.collector.frozen &&
      (frame.players.length === 1 || signalWatching(map, me, frame.collector));
    if (active && v?.loaded) this.ambience.update(frame, me, !!fresh, inSight);
    else if (frame.collector.hidden && !v?.frame.collector.hidden) this.ambience.hidePursuit();
    this.update({
      frame, you, me, menu, inSight, loaded: !!v?.loaded, leaving: false,
      muted: this.ambience.muted, light: me.alive && this.controls.light,
      locked: !!this.pointer?.locked, error: reset ? undefined : v?.error,
      watching: running && !me.alive ? frame.players.find(p => p.alive) : undefined,
      target: active ? this.target(frame, me) : undefined,
      found: fresh ?? (frame.elapsedMs < this.foundUntil ? v?.found : undefined),
    });
  }

  private target(frame: SignalFrame, me: SignalPlayer) {
    const map = signalMap(frame.mapIndex);
    const pose = { x: me.x, z: me.z, yaw: this.controls.yaw, pitch: this.controls.pitch };
    return map.notes.find(n => !(frame.collected & (1 << n.id)) && signalPickup(map, pose, n));
  }

  private transmit(cmd: SignalCommand) {
    if (this.send(cmd)) return true;
    this.close();
    this.notice("Připojení ke hře se přerušilo.");
    return false;
  }

  hostAction(type: "map" | "start" | "restart", shown: SignalFrame, mapIndex?: number) {
    const v = this.view;
    if (!v || v.leaving || v.frame.host !== v.you || shown.host !== v.you ||
        v.frame.heat !== shown.heat || v.frame.phase !== shown.phase) return;
    const { frame } = v;
    const heat = frame.heat;
    if (type === "restart" ? !finished(frame) : frame.phase !== "lobby") return;
    if (type === "start" && (!v.loaded || frame.mapIndex !== shown.mapIndex)) return;
    if (type === "map" && (mapIndex === undefined || !SIGNAL_MAPS[mapIndex] || frame.mapIndex === mapIndex)) return;
    this.ambience.unlock();
    this.transmit(type === "map" ? { type, heat, mapIndex: mapIndex! } : { type, heat });
  }

  leave(error?: string) {
    const v = this.view;
    if (!v || v.leaving) return;
    this.pointer?.cancel();
    this.controls.clear();
    this.ambience.silence();
    this.update({ ...v, menu: false, leaving: true, error });
    this.transmit({ type: "leave", heat: v.frame.heat });
  }

  private playing = () => {
    const v = this.view;
    return !!v && v.loaded && !v.leaving && v.frame.phase === "running" &&
      v.me.alive && !v.menu && !this.background;
  };

  private move(force = false) {
    const v = this.view;
    if (!v || v.leaving || !v.me.alive || v.frame.phase !== "running") return false;
    const input = this.controls.read(performance.now(), force);
    return !input || this.transmit({ type: "move", heat: v.frame.heat, seq: ++this.seq, ...input });
  }

  pickup() {
    const v = this.view;
    if (!v || !this.playing()) return;
    // The local look may already be ahead of the latest 20 Hz server pose.
    const note = this.target(v.frame, v.me);
    if (note && this.move(true)) this.transmit({ type: "pickup", heat: v.frame.heat, note: note.id });
  }

  toggleLight() {
    if (!this.playing() || !this.view) return;
    this.controls.toggleLight();
    this.update({ ...this.view, light: this.controls.light });
  }

  toggleSound() {
    if (!this.view || this.view.leaving) return;
    this.ambience.muted = !this.ambience.muted;
    if (this.ambience.muted) this.ambience.silence();
    else this.ambience.unlock();
    this.update({ ...this.view, muted: this.ambience.muted });
  }

  toggleMenu() {
    const v = this.view;
    if (!v || v.leaving || v.frame.phase !== "running" || !v.me.alive) return;
    if (!v.menu) this.neutral();
    if (this.view) this.update({ ...this.view, menu: !v.menu, locked: false, error: undefined });
  }

  neutral = () => {
    this.pointer?.cancel();
    this.controls.clear();
    this.ambience.silence();
    if (this.playing()) this.move(true);
  };

  private key = (e: KeyboardEvent) => {
    const v = this.view;
    if (!v || v.leaving) return;
    if (e.type === "keyup") {
      this.controls.hold(e.code, false);
      return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.code === "Escape" && v.frame.phase === "running" && v.me.alive && !v.menu) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) this.toggleMenu();
      return;
    }
    if (!this.playing()) return;
    if (!e.repeat) this.ambience.unlock();
    if (e.code === "KeyF" || e.code === "KeyE") {
      if (!e.repeat) {
        if (e.code === "KeyF") this.toggleLight();
        else this.pickup();
      }
    } else if (!this.controls.hold(e.code, true)) return;
    e.preventDefault();
    e.stopPropagation();
  };

  private bind(canvas: HTMLCanvasElement) {
    const doc = canvas.ownerDocument, win = doc.defaultView;
    if (!win) return;
    this.pointer = new SignalPointer(canvas, this.controls, this.playing, this.ambience.unlock, this.neutral, () => {
      if (this.view && this.playing())
        this.update({ ...this.view, error: "Myš nelze uzamknout. Rozhlížej se tažením." });
    });
    this.keys = new AbortController();
    const options = { signal: this.keys.signal, capture: true };
    const foreground = () => {
      const hidden = doc.hidden || !doc.hasFocus();
      if (hidden && !this.background) this.neutral();
      this.background = hidden;
    };
    win.addEventListener("keydown", this.key, options);
    win.addEventListener("keyup", this.key, options);
    win.addEventListener("blur", foreground, { signal: options.signal });
    win.addEventListener("focus", foreground, { signal: options.signal });
    doc.addEventListener("visibilitychange", foreground, options);
    foreground();
  }

  private fail(error: unknown) {
    if (!this.view || this.view.leaving) return;
    console.error("Signal renderer", error);
    this.leave("Dvory kolejí se nepodařilo zobrazit. Vracíš se do hlavní hry.");
  }

  render(engine: AbstractEngine, canvas: HTMLCanvasElement, dt: number) {
    const v = this.view;
    if (!v || v.leaving) return;
    if (!this.renderer) {
      if (this.loading) return;
      this.loading = true;
      const token = this.generation;
      void this.load().then(create => {
        if (token !== this.generation || !this.view || this.view.leaving) return;
        this.renderer = create(engine);
        this.bind(canvas);
      }).catch(error => { if (token === this.generation) this.fail(error); });
      return;
    }
    try {
      if (this.playing() && !this.move()) return;
      // Watching a teammate changes only the rendered viewpoint. Local input
      // remains disabled and our identity and server slot never change.
      const eye = v.watching ?? v.me;
      const { yaw, pitch, light } = v.watching ?? this.controls;
      this.renderer.render(v.frame, eye.slot, dt, yaw, pitch, eye.alive && light);
      if (!v.loaded && this.view === v) this.update({ ...v, loaded: true });
    } catch (error) { this.fail(error); }
  }

  close() {
    this.joining = false;
    this.retryAtMs = 0;
    if (!this.view) return;
    this.generation++;
    this.loading = this.background = false;
    this.keys?.abort();
    this.keys = undefined;
    this.pointer?.dispose();
    this.pointer = undefined;
    this.controls.clear();
    this.ambience.close();
    const renderer = this.renderer;
    this.renderer = undefined;
    try { renderer?.dispose(); } finally { this.update(null); }
  }
}
