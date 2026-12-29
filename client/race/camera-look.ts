/** Orbit belongs to a visit, never to the pedestrian's orientation. */
export class RaceLook {
  yaw = 0;
  pitch = 0;
  distance = 7.45;
  private pointer?: number;
  private x = 0;
  private y = 0;
  private quiet = 0;
  private inside = false;

  constructor(private readonly canvas: HTMLCanvasElement | null, private readonly allowed: () => boolean) {
    canvas?.addEventListener("pointerdown", this.down);
    canvas?.addEventListener("pointermove", this.move);
    canvas?.addEventListener("pointerup", this.release);
    canvas?.addEventListener("pointercancel", this.release);
    canvas?.addEventListener("lostpointercapture", this.release);
    canvas?.addEventListener("wheel", this.zoom, { passive: false });
  }

  private down = (event: PointerEvent) => {
    if (!this.allowed() || this.pointer !== undefined || (event.button !== 0 && event.button !== 2)) return;
    event.preventDefault();
    this.canvas?.focus({preventScroll:true});
    this.canvas?.setPointerCapture(event.pointerId);
    this.pointer = event.pointerId;
    this.x = event.clientX;
    this.y = event.clientY;
  };

  private move = (event: PointerEvent) => {
    if (event.pointerId !== this.pointer || !this.allowed()) return;
    event.preventDefault();
    const dx = event.clientX - this.x, dy = event.clientY - this.y;
    this.x = event.clientX;
    this.y = event.clientY;
    const yaw = this.yaw - dx * (this.inside ? .0035 : .006);
    this.yaw = this.inside ? Math.min(1.38, Math.max(-1.38, yaw)) : Math.atan2(Math.sin(yaw), Math.cos(yaw));
    this.pitch = Math.min(this.inside ? .55 : .85, Math.max(this.inside ? -.35 : -.25,
      this.pitch + dy * (this.inside ? .0025 : .004)));
    this.quiet = 0;
  };

  private release = (event: PointerEvent) => {
    if (event.pointerId === this.pointer) this.cancel();
  };

  cancel() {
    const id = this.pointer;
    this.pointer = undefined;
    if (id !== undefined && this.canvas?.hasPointerCapture(id)) this.canvas.releasePointerCapture(id);
  }

  private zoom = (event: WheelEvent) => {
    if (this.inside || !this.allowed() || event.ctrlKey) return;
    event.preventDefault();
    const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
    this.distance = Math.min(14, Math.max(3.4, this.distance + event.deltaY * units * .006));
  };

  update(inside: boolean, dt: number, speed: number) {
    if (inside !== this.inside || !this.allowed()) {
      this.cancel();
      this.inside = inside;
      this.yaw = this.pitch = this.quiet = 0;
    }
    if (this.pointer !== undefined || Math.abs(speed) < 1) return;
    this.quiet += dt;
    if (this.quiet < 1.35) return;
    const weight = Math.exp(-dt * 4.5);
    this.yaw *= weight;
    this.pitch *= weight;
  }

  dispose() {
    this.cancel();
    const canvas = this.canvas;
    canvas?.removeEventListener("pointerdown", this.down);
    canvas?.removeEventListener("pointermove", this.move);
    canvas?.removeEventListener("pointerup", this.release);
    canvas?.removeEventListener("pointercancel", this.release);
    canvas?.removeEventListener("lostpointercapture", this.release);
    canvas?.removeEventListener("wheel", this.zoom);
  }
}
