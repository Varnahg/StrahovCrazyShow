// Six 20 Hz snapshots cover 300 ms of outstanding owner progress. A slow
// owner resumes from the live simulation; the server keeps no queued poses.
export const MAX_OUTSTANDING_OWNER_STATES = 6;
type SendKind = "ordinary" | "barrier" | "skip";

export class OwnerAuthorityWindow {
  private epoch?: number;
  private doorWorld?: string;
  private doorRevision?: number;
  private lastTick = -1;
  private readonly outstanding: number[] = [];

  classify(epoch: number, tick: number, world: string, revision: number, force: boolean): SendKind {
    if (force || epoch !== this.epoch || world !== this.doorWorld || revision !== this.doorRevision) return "barrier";
    return tick > this.lastTick && this.outstanding.length < MAX_OUTSTANDING_OWNER_STATES ? "ordinary" : "skip";
  }

  // A collision-revision barrier can supersede an ordinary state in the
  // client's one-element buffer. It must still be able to return that credit.
  receipt(kind: Exclude<SendKind, "skip">, epoch: number, tick: number) {
    return kind === "ordinary" ? tick : epoch === this.epoch ? this.outstanding.at(-1) : undefined;
  }

  sent(kind: Exclude<SendKind, "skip">, epoch: number, tick: number, world: string, revision: number) {
    if (epoch !== this.epoch) this.outstanding.length = 0;
    this.epoch = epoch;
    this.lastTick = tick;
    this.doorWorld = world;
    this.doorRevision = revision;
    if (kind === "ordinary") this.outstanding.push(tick);
  }

  acknowledge(message: unknown) {
    if (!message || typeof message !== "object" || !("inputEpoch" in message) || message.inputEpoch !== this.epoch ||
      !("tick" in message) || typeof message.tick !== "number" || !Number.isSafeInteger(message.tick)) return;
    const index = this.outstanding.indexOf(message.tick);
    if (index >= 0) this.outstanding.splice(0, index + 1);
  }
}
