import type { RaceControl } from "../../shared/race/contract";

const axis = (plus: boolean, minus: boolean) => plus === minus ? 0 : plus ? 1 : -1;

/** Keep edge requests until a drive packet actually travels, even on a short tap. */
export class RaceControls {
  private held = new Set<string>();
  private impulse = false;
  private since = Infinity;
  get keys(): ReadonlySet<string> { return this.held; }

  hold(code: string, down: boolean) {
    if (down === this.held.has(code)) return;
    if (down) {
      if (code.startsWith("Shift") && !this.has("ShiftLeft", "ShiftRight")) this.impulse = true;
      this.held.add(code);
    } else this.held.delete(code);
  }

  private has(a: string, b: string) { return this.held.has(a) || this.held.has(b); }

  clear() {
    this.held.clear();
    this.impulse = false;
    this.since = Infinity;
  }

  read(dt: number): RaceControl | undefined {
    this.since += dt;
    if (this.since < 1 / 30 - 1e-6) return;
    this.since = 0;
    const boost = this.impulse;
    this.impulse = false;
    return {
      throttle: axis(this.has("KeyW", "ArrowUp"), this.has("KeyS", "ArrowDown")),
      steer: axis(this.has("KeyD", "ArrowRight"), this.has("KeyA", "ArrowLeft")),
      brake: this.held.has("Space"),
      boost,
    };
  }
}
