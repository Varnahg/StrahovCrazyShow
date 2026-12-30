import type { SignalControl, SignalPlayer } from "../../shared/signal/contract";
import { MouseLookLock } from "../cockpit-look";

const axis = (plus: boolean, minus: boolean) => plus === minus ? 0 : plus ? 1 : -1;
const movement = new Set(["KeyW", "KeyS", "KeyA", "KeyD", "ArrowUp", "ArrowDown",
  "ArrowLeft", "ArrowRight", "ShiftLeft", "ShiftRight"]);

export class SignalControls {
  yaw = 0;
  pitch = 0;
  light = true;
  private keys = new Set<string>();
  private touch?: Set<string>;
  private dirty = true;
  private sentAt = -Infinity;

  setTouch(keys?: Set<string>) {
    this.touch = keys;
    this.dirty = true;
  }

  reset(player: SignalPlayer) {
    this.clear();
    this.yaw = player.yaw;
    this.pitch = player.pitch;
    this.light = player.light;
    this.sentAt = -Infinity;
  }

  clear() {
    this.keys.clear();
    this.touch?.clear();
    this.dirty = true;
  }

  hold(code: string, down: boolean) {
    if (!movement.has(code)) return false;
    if (this.keys.has(code) !== down) {
      if (down) this.keys.add(code);
      else this.keys.delete(code);
      this.dirty = true;
    }
    return true;
  }

  toggleLight() {
    this.light = !this.light;
    this.dirty = true;
  }

  look(dx: number, dy: number) {
    if ((!dx && !dy) || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
    // In the right-handed scene screen-right is -X at yaw zero.
    const yaw = this.yaw - dx * .0028;
    this.yaw = Math.abs(yaw) > Math.PI ? Math.atan2(Math.sin(yaw), Math.cos(yaw)) : yaw;
    this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch - dy * .0028));
    this.dirty = true;
  }

  /** Force only for an immediate stop or to establish the pose before E. */
  read(nowMs: number, force = false): SignalControl | undefined {
    const k = this.touch ?? this.keys;
    const interval = this.dirty || k.size ? 40 : 150;
    if (!force && nowMs - this.sentAt < interval - 1e-6) return;
    this.sentAt = nowMs;
    this.dirty = false;
    return {
      forward: axis(k.has("KeyW") || k.has("ArrowUp"), k.has("KeyS") || k.has("ArrowDown")),
      right: axis(k.has("KeyD") || k.has("ArrowRight"), k.has("KeyA") || k.has("ArrowLeft")),
      sprint: k.has("ShiftLeft") || k.has("ShiftRight"),
      yaw: this.yaw, pitch: this.pitch, light: this.light,
    };
  }
}

/** Drag with either button, or click without dragging for continuous mouse look. */
export class SignalPointer {
  private readonly events = new AbortController();
  private readonly lock: MouseLookLock;
  private drag?: { id: number; x: number; y: number; distance: number };

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly controls: SignalControls,
    private readonly allowed: () => boolean,
    private readonly gesture: () => void,
    lost: () => void,
    unavailable: () => void,
  ) {
    this.lock = new MouseLookLock(canvas, unavailable, lost);
    const options = { signal: this.events.signal, capture: true };
    canvas.addEventListener("pointerdown", this.down, options);
    canvas.addEventListener("pointermove", this.move, options);
    canvas.addEventListener("pointerup", this.up, options);
    canvas.addEventListener("pointercancel", this.cancelDrag, options);
    canvas.addEventListener("lostpointercapture", this.cancelDrag, options);
    canvas.ownerDocument.addEventListener("mousemove", this.lockedMove, options);
  }

  get locked() { return this.canvas.ownerDocument.pointerLockElement === this.canvas; }

  private down = (e: PointerEvent) => {
    if (!this.allowed() || (e.isPrimary === false && e.pointerType !== "touch") ||
        (e.button !== 0 && e.button !== 2)) return;
    e.preventDefault();
    e.stopPropagation();
    this.gesture();
    this.canvas.focus({ preventScroll: true });
    if (this.locked || this.drag) return;
    this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, distance: 0 };
    this.canvas.setPointerCapture(e.pointerId);
  };

  private move = (e: PointerEvent) => {
    const drag = this.drag;
    if (!drag || e.pointerId !== drag.id || this.locked || !this.allowed()) return;
    e.stopPropagation();
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.distance += Math.abs(dx) + Math.abs(dy);
    drag.x = e.clientX;
    drag.y = e.clientY;
    const gain = e.pointerType === "touch" ? 2.5 : 1;
    this.controls.look(dx * gain, dy * gain);
  };

  private lockedMove = (e: MouseEvent) => {
    if (!this.locked || !this.allowed()) return;
    e.stopPropagation();
    this.controls.look(e.movementX, e.movementY);
  };

  private up = (e: PointerEvent) => {
    const drag = this.drag;
    if (!drag || drag.id !== e.pointerId) return;
    e.stopPropagation();
    this.cancelDrag();
    if (drag.distance < 4 && e.button === 0 && e.pointerType === "mouse" && this.allowed())
      this.lock.acquire();
  };

  private cancelDrag = (e?: PointerEvent) => {
    const drag = this.drag;
    if (!drag || (e && e.pointerId !== drag.id)) return;
    this.drag = undefined;
    if (this.canvas.hasPointerCapture(drag.id)) this.canvas.releasePointerCapture(drag.id);
  };

  cancel() {
    this.cancelDrag();
    this.lock.release();
  }

  dispose() {
    this.events.abort();
    this.cancel();
  }
}
