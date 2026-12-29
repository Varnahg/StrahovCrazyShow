/** A request may finish after V, an exit, blur or disposal. Keep listening
 * until that request settles, including on browsers returning no Promise. */
export class MouseLookLock {
  private request?: AbortController;
  private cancelled = false;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly unavailable: () => void,
    private readonly lost: () => void,
  ) {}

  get wanted() {
    return !!this.request && !this.cancelled;
  }

  acquire() {
    const doc = this.canvas.ownerDocument;
    if (this.request || doc.pointerLockElement) return;
    this.cancelled = false;
    const { signal } = this.request = new AbortController();
    const failed = () => {
      if (signal.aborted || doc.pointerLockElement === this.canvas) return;
      this.finish();
      if (!this.cancelled) {
        this.canvas.dataset.pointerMode = "drag-fallback";
        this.unavailable();
      }
    };
    doc.addEventListener("pointerlockerror", failed, { signal });
    doc.addEventListener("pointerlockchange", () => {
      if (doc.pointerLockElement === this.canvas) {
        if (this.cancelled) this.release();
        else this.canvas.dataset.pointerMode = "locked";
      } else {
        this.finish();
        if (!this.cancelled) this.lost();
      }
    }, { signal });
    try {
      this.canvas.requestPointerLock()?.catch(failed);
    } catch {
      failed();
    }
  }

  release() {
    this.cancelled = true;
    const doc = this.canvas.ownerDocument;
    if (doc.pointerLockElement === this.canvas) {
      this.finish();
      doc.exitPointerLock();
    }
  }

  private finish() {
    this.request?.abort();
    this.request = undefined;
    this.canvas.dataset.pointerMode = "free";
  }
}
