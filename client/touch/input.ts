export type TouchMode = "foot" | "car" | "roadster" | "race" | "signal";
export type Axis = -1 | 0 | 1;

/** Use the same eight directions as WASD. Ignore thumb jitter near centre.
 * The steering pad has a dedicated pedal cluster, so vertical travel is inert. */
export function stickDirection(x: number, y: number, driving: boolean) {
  const radius = driving ? Math.abs(x) : Math.hypot(x, y);
  const threshold = Math.max(.18, radius * .38);
  const axis = (value: number): Axis => Math.abs(value) < threshold ? 0 : value > 0 ? 1 : -1;
  return { right: axis(x), forward: driving ? 0 : axis(-y) };
}

const holds = {
  run: "ShiftLeft", boost: "ShiftLeft", jets: "ShiftLeft",
  drift: "Space", jump: "Space", throttle: "KeyW", brake: "KeyS",
  rollLeft: "KeyQ", rollRight: "KeyX",
} as const;
export type Hold = keyof typeof holds;
export type Action = Hold | "use" | "exit" | "camera" | "light" | "pickup";

/** Never inject keyboard events. A separate set feeds the same level-triggered
 * simulation, brake lights and audio as the physical controls. */
export class TouchInput {
  readonly keys = new Set<string>();
  private jumpPending = false;

  direction(right: Axis, forward?: Axis) {
    this.set("KeyA", right < 0);
    this.set("KeyD", right > 0);
    if (forward === undefined) return;
    this.set("KeyW", forward > 0);
    this.set("KeyS", forward < 0);
  }

  private set(code: string, down: boolean) {
    if (down) this.keys.add(code);
    else this.keys.delete(code);
  }

  hold(action: Action, down: boolean) {
    if (!(action in holds)) return false;
    this.set(holds[action as Hold], down);
    if (action === "jump" && down) this.jumpPending = true;
    return true;
  }

  // A short jump may start and finish between two fixed simulation steps.
  takeJump() {
    const pending = this.jumpPending;
    this.jumpPending = false;
    return pending;
  }

  clear() {
    this.keys.clear();
    this.jumpPending = false;
  }
}
