import type { RaceControl } from "../../shared/race/contract";

const axis = (plus: boolean, minus: boolean) => plus === minus ? 0 : plus ? 1 : -1;

/** Publish current pedal states. An expired tap must never buy a burst later. */
export class RaceControls {
  private held = new Set<string>();
  private since = Infinity;
  touch?: Set<string>;
  get keys(): ReadonlySet<string> { return this.touch ?? this.held; }

  hold(code: string, down: boolean) {
    if (down) this.held.add(code);
    else this.held.delete(code);
  }

  private has(a: string, b: string) { return this.keys.has(a) || this.keys.has(b); }

  clear() {
    this.held.clear();
    this.touch?.clear();
    this.since = Infinity;
  }

  read(dt: number): RaceControl | undefined {
    this.since += dt;
    if (this.since < 1 / 30 - 1e-6) return;
    this.since = 0;
    return {
      throttle: axis(this.has("KeyW", "ArrowUp"), this.has("KeyS", "ArrowDown")),
      steer: axis(this.has("KeyD", "ArrowRight"), this.has("KeyA", "ArrowLeft")),
      brake: this.keys.has("Space"),
      boost: this.has("ShiftLeft", "ShiftRight"),
    };
  }
}
