import { streetSurfaceAt } from "../../shared/streets";
import { carRadio } from "./car-radio";
import type { AudioFrame } from "./frame";
import { Soundscape } from "./mixer";
import { getAudioSettings, subscribeAudioSettings } from "./settings";

const gestures = ["pointerdown", "pointerup", "keydown", "click"] as const;
const interval = 1 / 30;

/** Owned by one Game. No render loop, external media, microphone or network.
 * Creating a context belongs to a user gesture. Creating the graph and
 * advancing it belong to active gameplay, never to the input handler. */
export class GameAudio {
  private context?: AudioContext;
  private scene?: Soundscape;
  private disposed = false;
  private background = false;
  private suspended = false;
  private fadeTimer?: number;
  private elapsed = 0;
  private readonly unsubscribe?: () => void;

  constructor() {
    if (typeof window === "undefined" || typeof document === "undefined" || !window.AudioContext) return;
    this.background = document.hidden || !document.hasFocus();
    carRadio.attach(this);
    this.syncRadio();
    this.unsubscribe = subscribeAudioSettings(this.settingsChanged);
    for (const gesture of gestures) window.addEventListener(gesture, this.unlock, true);
    document.addEventListener("visibilitychange", this.visibility);
    window.addEventListener("blur", this.hide);
    window.addEventListener("focus", this.show);
    window.addEventListener("pagehide", this.hide);
    window.addEventListener("pageshow", this.show);
    if (navigator.userActivation?.isActive) this.activate();
  }

  private get volume() {
    const settings = getAudioSettings();
    return settings.muted || this.background || this.suspended || this.disposed ? 0 : settings.volume;
  }

  /** Game owns authority freshness. A focus event, gesture or volume change
   * must not undo this gate. Safe to publish the same value every frame. */
  setSuspended(value: boolean) {
    if (this.disposed || value === this.suspended) return;
    this.suspended = value;
    if (this.unsubscribe) this.settingsChanged();
  }

  private readonly unlock = (event: Event) => {
    if (event.isTrusted && this.context?.state !== "running") this.activate();
  };

  private activate() {
    if (!this.volume || document.hidden) return;
    try {
      const context = this.context ??= new window.AudioContext({ latencyHint: "interactive" });
      if (context.state !== "running") {
        // An autoplay rejection must not block input. A later gesture can retry.
        void context.resume().then(() => {
          if (!this.volume && this.context === context) this.pause();
        }).catch(() => {});
      }
    } catch {
      // No audio device available. Keep playing without sound.
    }
  }

  private readonly visibility = () => document.hidden ? this.hide() : this.show();
  private readonly hide = () => {
    this.background = true;
    this.syncRadio();
    this.pause();
  };
  private readonly show = () => {
    if (document.hidden || !document.hasFocus()) return;
    this.background = false;
    this.settingsChanged();
  };

  private syncRadio() {
    carRadio.setBlocked(this, this.background || this.suspended, getAudioSettings().muted);
  }

  private readonly settingsChanged = () => {
    this.syncRadio();
    if (!this.volume) {
      this.pause();
      return;
    }
    // Even a very short interruption must retire the old voices. The next
    // update will construct a fresh scene only once the fade has finished.
    if (this.fadeTimer !== undefined) return;
    if (this.context || navigator.userActivation?.isActive) this.activate();
    this.scene?.setVolume(this.volume);
  };

  private pause() {
    const context = this.context;
    if (!context || this.fadeTimer !== undefined) return;
    this.elapsed = 0;
    this.scene?.setVolume(0);
    // Let the exponential release finish. Never replay a half-finished
    // contact, a previous location or old RPM after a long tab suspension.
    const finish = () => {
      this.fadeTimer = undefined;
      this.scene?.dispose();
      this.scene = undefined;
      if (this.disposed) {
        this.context = undefined;
        void context.close().catch(() => {});
      } else if (this.volume) {
        this.activate();
      } else if (context.state !== "suspended") {
        void context.suspend().then(() => {
          // A rapid focus or unmute can arrive before suspend resolves.
          if (this.volume && this.context === context) this.activate();
        }).catch(() => {});
      }
    };
    if (this.scene && context.state === "running") this.fadeTimer = window.setTimeout(finish, 55);
    else finish();
  }

  update(dt: number, frame: AudioFrame) {
    // Detect exit even before a sound gesture or with the effects gain at 0.
    carRadio.setVehicle(this, frame.car?.id);
    const context = this.context;
    if (!context || this.disposed || this.background || this.suspended || this.fadeTimer !== undefined ||
        context.state !== "running" || !(dt > 0) || !Number.isFinite(dt) || !this.volume) return;
    this.elapsed += dt;
    if (this.scene && this.elapsed < interval) return;
    try {
      if (!this.scene) {
        this.scene = new Soundscape(context, streetSurfaceAt);
        this.scene.setVolume(this.volume);
      }
      this.scene.update(this.elapsed, frame);
      this.elapsed = 0;
    } catch (error) {
      // A broken audio device must not interrupt rendering or simulation.
      this.dispose();
      console.warn("Game audio unavailable", error);
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (!this.unsubscribe) return;
    carRadio.detach(this);
    this.unsubscribe();
    for (const gesture of gestures) window.removeEventListener(gesture, this.unlock, true);
    document.removeEventListener("visibilitychange", this.visibility);
    window.removeEventListener("blur", this.hide);
    window.removeEventListener("focus", this.show);
    window.removeEventListener("pagehide", this.hide);
    window.removeEventListener("pageshow", this.show);
    this.pause();
  }
}
