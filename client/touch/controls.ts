import type { Game } from "../game";
import { getLocale, subscribeLocale } from "../i18n";
import { textEntryTarget } from "../interaction";
import { VEHICLES } from "../../shared/vehicle-models";
import { stickDirection, TouchInput, type Action, type TouchMode } from "./input";

type Host = Pick<Game, "canvas" | "actor" | "ready" | "race" | "signal" | "uiModal" | "respawnPending" |
  "graphicsApplying" | "terrainReview" | "flashlightOn" | "toggleFlashlight" | "toggleCarView" |
  "interact" | "blur" | "resize">;

export function touchMode(game: Host): TouchMode | null {
  if (!game.ready || game.terrainReview || game.respawnPending || game.graphicsApplying) return null;
  const race = game.race?.snapshot();
  if (race) return race.loaded && !race.leaving && !race.confirmExit &&
    (race.frame.phase === "running" || race.frame.phase === "countdown") ? "race" : null;
  const signal = game.signal?.snapshot();
  if (signal) return signal.loaded && !signal.leaving && !signal.menu &&
    signal.frame.phase === "running" && signal.me.alive ? "signal" : null;
  if (game.uiModal) return null;
  if (!game.actor.vehicle) return "foot";
  return game.actor.car?.model === VEHICLES.roadster ? "roadster" : "car";
}

const actions: Record<TouchMode, Action[]> = {
  foot: ["light", "run", "jump", "use"],
  signal: ["light", "run", "pickup"],
  car: ["exit", "camera", "drift", "brake", "throttle"],
  roadster: ["exit", "camera", "rollLeft", "rollRight", "jets", "drift", "brake", "throttle"],
  race: ["drift", "boost", "brake", "throttle"],
};
const labels = {
  light: ["Světlo", "Light"], run: ["Běh", "Run"], jump: ["Skok", "Jump"], use: ["Použít", "Use"],
  pickup: ["Sebrat", "Pick up"], exit: ["Vystoupit", "Exit"], camera: ["Pohled", "View"],
  rollLeft: ["Doleva", "Left"], rollRight: ["Doprava", "Right"],
  jets: ["Trysky", "Jets"], drift: ["Drift", "Drift"], boost: ["Nitro", "Nitro"],
  brake: ["Brzda", "Brake"], throttle: ["Plyn", "Gas"],
};
const paths: Record<Action, string> = {
  use: "M9 10V4a2 2 0 0 1 4 0v7l1-2 6 2v5l-3 5H9l-6-8a2 2 0 0 1 3-2l3 3Z",
  jump: "M5 10l7-7 7 7M12 3v13M4 20h16",
  run: "M15 5a2 2 0 1 1 4 0 2 2 0 1 1-4 0M5 11l4-4 5 1 2 4h5M13 8l-3 6 6 2 1 5M10 14l-3 5H2",
  light: "M3 8h8v8H3ZM11 8l5-3v14l-5-3M19 8l3-1M19 12h3M19 16l3 1",
  pickup: "M5 2h10l4 4v16H5ZM14 2v6h5M9 12h6M9 16h4",
  exit: "M11 4H4v16h7M9 12h12l-5-5M21 12l-5 5",
  camera: "M2 7h5l2-3h6l2 3h5v13H2ZM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0",
  drift: "M3 20c-2-8 16-6 7-16M12 20c-2-8 16-6 7-16",
  throttle: "M4 12l8-8 8 8M4 20l8-8 8 8",
  brake: "M4 5l8 8 8-8M4 19h16",
  boost: "M14 2 4 14h7l-1 8 10-13h-7Z",
  jets: "M8 16V9l4-7 4 7v7ZM8 10l-5 7h5M16 10l5 7h-5M11 19l1 3 1-3",
  rollLeft: "M4 4v6h6M4 10a8 8 0 1 1 2 8",
  rollRight: "M20 4v6h-6M20 10a8 8 0 1 0-2 8",
};
function icon(path: string) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const stroke = document.createElementNS(svg.namespaceURI!, "path");
  stroke.setAttribute("d", path);
  svg.append(stroke);
  return svg;
}
const local = (cs: string, en: string) => getLocale() === "cs" ? cs : en;
type Contact = { element: HTMLElement; action: Action | "stick" };
type Point = { x: number; y: number; radius: number };

/** A single surface for the lifetime of the live canvas. Only layout or scene
 * changes rebuild it. Contacts never call React or drive an animation loop. */
export class TouchControls {
  static attach(game: Host) {
    const shell = game.canvas.parentElement;
    if (!shell || game.terrainReview || !(navigator.maxTouchPoints > 0 || window.matchMedia("(any-pointer: coarse)").matches))
      return;
    return new TouchControls(game, shell);
  }

  readonly input = new TouchInput();
  private readonly events = new AbortController();
  private readonly layer = document.createElement("div");
  private readonly contacts = new Map<number, Contact>();
  private readonly buttons = new Map<Action, HTMLButtonElement>();
  private readonly stick = document.createElement("div");
  private readonly knob = document.createElement("i");
  private centre?: Point;
  private mode: TouchMode | null = null;
  private shown = true;
  private viewportHeight = 0;
  private viewportWidth = 0;
  private readonly canvasContacts = new Set<number>();

  private constructor(private readonly game: Host, private readonly shell: HTMLElement) {
    const { signal } = this.events;
    const capture = { signal, capture: true };
    this.layer.className = "touch-pad";
    this.layer.setAttribute("role", "group");
    this.stick.className = "touch-stick";
    this.stick.append(this.knob);
    this.stick.setAttribute("role", "img");
    // Changing input source can move the HUD under a held finger. Suppress
    // compatibility clicks on the two pointer-driven surfaces only. Canvas
    // picks use pointerup. HUD buttons live outside these two surfaces.
    const pointerOnly = (e: TouchEvent) => {
      if (e.cancelable) e.preventDefault();
    };
    const gestures = { signal, passive: false };
    this.layer.addEventListener("touchstart", pointerOnly, gestures);
    game.canvas.addEventListener("touchstart", pointerOnly, gestures);
    this.layer.addEventListener("pointerdown", this.down, { signal });
    this.layer.addEventListener("pointermove", this.move, { signal });
    this.layer.addEventListener("pointerup", this.up, { signal });
    this.layer.addEventListener("lostpointercapture", this.lost, { signal });
    this.layer.addEventListener("contextmenu", event => event.preventDefault(), { signal });
    shell.addEventListener("pointerdown", this.source, capture);
    shell.addEventListener("pointercancel", e => {
      if (this.shown && e.pointerType === "touch") this.cancel();
    }, capture);
    game.canvas.addEventListener("pointerup", e => this.canvasContacts.delete(e.pointerId), capture);
    game.canvas.addEventListener("lostpointercapture", e => {
      if (this.canvasContacts.has(e.pointerId)) this.cancel();
    }, capture);
    window.addEventListener("keydown", this.keyboard, capture);
    window.addEventListener("resize", this.viewport, { signal });
    window.addEventListener("orientationchange", this.cancel, { signal });
    window.addEventListener("pagehide", this.cancel, { signal });
    window.visualViewport?.addEventListener("resize", this.viewport, { signal });
    window.visualViewport?.addEventListener("scroll", this.viewport, { signal });
    const unsubscribe = [game.race?.subscribe(this.refresh), game.signal?.subscribe(this.refresh),
      subscribeLocale(() => { this.draw(); this.refresh(); })];
    signal.addEventListener("abort", () => unsubscribe.forEach(stop => stop?.()));
    this.configure();
  }

  private configure() {
    if (this.shown) {
      this.shell.append(this.layer);
      this.shell.dataset.touch = "menu";
      this.viewport();
    } else {
      this.layer.remove();
      delete this.shell.dataset.touch;
      this.clearViewport();
    }
    this.refresh();
  }

  private switchSource(touch: boolean) {
    if (touch === this.shown) return;
    this.cancel();
    this.shown = touch;
    this.configure();
  }

  private source = (e: PointerEvent) => {
    // Keep a HUD button under the pointer until its click completes.
    if (e.target !== this.game.canvas) return;
    if (e.pointerType === "touch") {
      this.switchSource(true);
      this.canvasContacts.add(e.pointerId);
    } else if (e.pointerType === "mouse") this.switchSource(false);
  };
  private keyboard = (e: KeyboardEvent) => {
    if (!e.repeat && !e.isComposing && !textEntryTarget(e.target) &&
        !(e.code === "Space" && (e.target as Element | null)?.closest?.("button")) &&
        /^(Key[WASDEFVRQX]|ShiftLeft|ShiftRight|Space|Arrow(Up|Down|Left|Right))$/.test(e.code))
      this.switchSource(false);
  };

  private clearViewport() {
    this.viewportWidth = this.viewportHeight = 0;
    this.shell.style.removeProperty("--play-height");
    this.shell.style.removeProperty("--play-top");
  }
  private viewport = () => {
    if (!this.shown) return;
    const view = window.visualViewport;
    if (view && Math.abs(view.scale - 1) > .01) return;
    const height = view?.height ?? window.innerHeight;
    if (!Number.isFinite(height) || height <= 0) return;
    this.shell.style.setProperty("--play-top", Math.max(0, view?.offsetTop ?? 0) + "px");
    if (this.viewportHeight === height && this.viewportWidth === window.innerWidth) return;
    if (this.contacts.size || this.canvasContacts.size) this.cancel();
    this.viewportWidth = window.innerWidth;
    this.viewportHeight = height;
    this.shell.style.setProperty("--play-height", height + "px");
    this.game.resize();
  };

  get keys() { return this.mode ? this.input.keys : undefined; }

  refresh = () => {
    const mode = this.shown ? touchMode(this.game) : null;
    if (this.mode !== mode) {
      this.mode = mode;
      if (this.shown) this.shell.dataset.touch = mode ?? "menu";
      if (this.game.race) this.game.race.controls.touch = mode === "race" ? this.input.keys : undefined;
      this.game.signal?.controls.setTouch(mode === "signal" ? this.input.keys : undefined);
      this.draw();
    }
    const light = this.buttons.get("light");
    if (light) {
      const on = mode === "signal" ? this.game.signal?.controls.light : this.game.flashlightOn;
      if (light.getAttribute("aria-pressed") !== String(on)) light.setAttribute("aria-pressed", String(on));
    }
    const pickup = this.buttons.get("pickup");
    if (pickup) pickup.classList.toggle("available", !!this.game.signal?.snapshot()?.target);
    if (mode === "roadster") {
      const drift = this.buttons.get("drift")!;
      const label = this.game.actor.car?.flying ? local("Přistát", "Land") : "Drift";
      if (drift.textContent !== label) drift.lastChild!.textContent = label;
    }
  };

  private draw() {
    this.reset();
    this.buttons.clear();
    this.layer.replaceChildren();
    if (!this.mode) return;
    this.layer.setAttribute("aria-label", local("Dotykové ovládání", "Touch controls"));
    this.stick.setAttribute("aria-label", this.driving ? local("Řízení", "Steering") : local("Pohyb", "Move"));
    this.layer.append(this.stick);
    const group = document.createElement("div");
    group.className = "touch-actions";
    for (const action of actions[this.mode]) {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.action = action;
      button.append(icon(paths[action]), labels[action][Number(getLocale() === "en")]);
      if (action === "rollLeft") button.setAttribute("aria-label", local("Výkrut doleva", "Roll left"));
      if (action === "rollRight") button.setAttribute("aria-label", local("Výkrut doprava", "Roll right"));
      if (action === "brake") button.setAttribute("aria-label", local("Brzda a zpátečka", "Brake and reverse"));
      if (action === "use") button.setAttribute("aria-label", local("Použít nebo nastoupit", "Use or enter vehicle"));
      this.buttons.set(action, button);
      group.append(button);
    }
    this.layer.append(group);
  }

  private get driving() { return this.mode !== "foot" && this.mode !== "signal"; }

  private down = (e: PointerEvent) => {
    if (e.pointerType !== "touch" || !(e.target instanceof HTMLElement)) return;
    e.preventDefault();
    if (!this.mode || touchMode(this.game) !== this.mode || textEntryTarget(document.activeElement)) return;
    const element = this.stick.contains(e.target) ? this.stick : e.target;
    const action = element === this.stick ? "stick" : element.dataset.action as Action;
    if (!action || element.hasAttribute("data-held")) return;
    element.setPointerCapture(e.pointerId);
    this.contacts.set(e.pointerId, { element, action });
    element.toggleAttribute("data-held", true);
    this.game.canvas.focus({ preventScroll: true });
    if (action === "stick") {
      const box = this.stick.getBoundingClientRect();
      this.centre = { x: box.left + box.width / 2, y: box.top + box.height / 2, radius: box.width / 2 };
      this.move(e);
    } else if (this.input.hold(action, true)) this.changed();
    else if (action === "camera") this.game.toggleCarView();
    else if (action === "light") {
      if (this.mode === "signal") this.game.signal?.toggleLight();
      else this.game.toggleFlashlight();
      this.refresh();
    } else if (action === "pickup") this.game.signal?.pickup();
    else this.game.interact();
  };

  private changed() {
    if (this.mode === "signal") this.game.signal?.controls.setTouch(this.input.keys);
  }
  private move = (e: PointerEvent) => {
    if (this.contacts.get(e.pointerId)?.action !== "stick" || !this.centre) return;
    const { x, y, radius } = this.centre;
    const dx = (e.clientX - x) / radius, dy = (e.clientY - y) / radius;
    const { right, forward } = stickDirection(dx, dy, this.driving);
    this.input.direction(right, this.driving ? undefined : forward);
    this.changed();
    const scale = radius * .55 / Math.max(1, this.driving ? Math.abs(dx) : Math.hypot(dx, dy));
    this.knob.style.transform = "translate(" + dx * scale + "px," + (this.driving ? 0 : dy * scale) + "px)";
  };

  private up = (e: PointerEvent) => {
    const contact = this.contacts.get(e.pointerId);
    if (!contact) return;
    this.release(e.pointerId, contact);
    if (contact.action === "stick") this.input.direction(0, this.driving ? undefined : 0);
    else this.input.hold(contact.action, false);
    this.changed();
  };
  private lost = (e: PointerEvent) => {
    if (this.contacts.has(e.pointerId)) this.cancel();
  };
  private release(id: number, { element, action }: Contact) {
    this.contacts.delete(id);
    element.removeAttribute("data-held");
    if (element.hasPointerCapture(id)) element.releasePointerCapture(id);
    if (action === "stick") {
      this.knob.style.removeProperty("transform");
      this.centre = undefined;
    }
  }

  reset() {
    this.canvasContacts.clear();
    for (const [id, contact] of this.contacts) this.release(id, contact);
    this.input.clear();
    this.changed();
  }
  private cancel = () => {
    this.game.blur();
    if (this.game.race?.isActive()) this.game.race.neutral();
    if (this.game.signal?.isActive()) this.game.signal.neutral();
  };
  dispose() {
    this.events.abort();
    this.reset();
    if (this.game.race) this.game.race.controls.touch = undefined;
    this.game.signal?.controls.setTouch(undefined);
    this.layer.remove();
    this.clearViewport();
    delete this.shell.dataset.touch;
  }
}
