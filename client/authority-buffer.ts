import type { Authority } from "../shared/netcode";
import { validTimelineAuthority } from "../shared/input-timeline";

type ReceiptFrontier = Pick<Authority, "inputEpoch" | "inputTickBase" | "tick" | "ack"> & {
  receivedAt: number;
};

export type ReceivedAuthority = {
  packet: Authority;
  receivedAt: number;
  path: "barrier" | "bootstrap-barrier" | "latest";
  previous: ReceiptFrontier | null;
  lastBarrier: ReceiptFrontier | null;
  supersededOrdinary: number;
  firstSupersededAt: number | null;
};

/** Both endpoints use performance.now(). The first is entry to the Colyseus
 * message callback. It does not measure TCP receipt or browser task delay. */
export function authorityDeliveryTiming(receipt: ReceivedAuthority, reconcileStartedAt: number) {
  const { receivedAt, previous, lastBarrier } = receipt;
  const gap = (end: number, start: number | null) =>
    start !== null && Number.isFinite(end) && end >= start ? end - start : null;
  return {
    path: receipt.path,
    callbackReceivedAtMs: receivedAt,
    reconcileStartedAtMs: reconcileStartedAt,
    callbackToReconcileMs: gap(reconcileStartedAt, receivedAt),
    previousAcceptedCallbackGapMs: gap(receivedAt, previous?.receivedAt ?? null),
    previousAcceptedEpoch: previous?.inputEpoch ?? null,
    previousAcceptedTick: previous?.tick ?? null,
    previousBarrierCallbackGapMs: gap(receivedAt, lastBarrier?.receivedAt ?? null),
    previousBarrierEpoch: lastBarrier?.inputEpoch ?? null,
    previousBarrierTick: lastBarrier?.tick ?? null,
    supersededOrdinary: receipt.supersededOrdinary,
    supersededCallbackSpanMs: gap(receivedAt, receipt.firstSupersededAt),
  };
}
export type AuthorityOffer =
  | { kind: "rejected"; reason: "invalid" | "stale" | "disposed" }
  | { kind: "queued"; replaced: boolean }
  | { kind: "barrier"; authority: ReceivedAuthority };

/** Coalesce ordinary state only. The integration applies returned barriers
 * immediately (or keeps the bootstrap barrier until Game is ready). It must
 * never defer a respawn marker into the replaceable ordinary slot. */
export class AuthorityBuffer {
  private latest: ReceivedAuthority | null = null;
  private frontier: ReceiptFrontier | null = null;
  private lastBarrier: ReceiptFrontier | null = null;
  private disposed = false;
  private received = 0;
  private superseded = 0;
  private barriers = 0;
  private taken = 0;
  private rejected = 0;

  /** Latest validated receipt, even if Game cannot yet replay its door history. */
  get inputEpoch(): number | null {
    return this.frontier?.inputEpoch ?? null;
  }

  offer(packet: Authority, receivedAt: number): AuthorityOffer {
    if (this.disposed) return { kind: "rejected", reason: "disposed" };
    if (
      !validTimelineAuthority(packet) ||
      !Number.isFinite(receivedAt) ||
      receivedAt < 0
    ) {
      this.rejected++;
      return { kind: "rejected", reason: "invalid" };
    }
    const previous = this.frontier;
    if (
      previous &&
      (packet.inputEpoch < previous.inputEpoch ||
        packet.tick < previous.tick ||
        (packet.inputEpoch === previous.inputEpoch &&
          (packet.inputTickBase !== previous.inputTickBase ||
            packet.ack <= previous.ack)))
    ) {
      this.rejected++;
      return { kind: "rejected", reason: "stale" };
    }
    const barrier =
      !previous ||
      packet.inputEpoch !== previous.inputEpoch ||
      packet.resync === true ||
      packet.respawn === true;
    this.frontier = {
      inputEpoch: packet.inputEpoch,
      inputTickBase: packet.inputTickBase,
      tick: packet.tick,
      ack: packet.ack,
      receivedAt,
    };
    this.received++;
    const pending = this.latest;
    const authority: ReceivedAuthority = {
      packet, receivedAt, path: barrier ? "barrier" : "latest",
      previous, lastBarrier: this.lastBarrier,
      supersededOrdinary: pending ? pending.supersededOrdinary + 1 : 0,
      firstSupersededAt: pending?.firstSupersededAt ?? pending?.receivedAt ?? null,
    };
    if (barrier) {
      if (this.latest) this.superseded++;
      this.latest = null;
      this.lastBarrier = this.frontier;
      this.barriers++;
      return { kind: "barrier", authority };
    }
    const replaced = this.latest !== null;
    if (replaced) this.superseded++;
    this.latest = authority;
    return { kind: "queued", replaced };
  }

  takeLatest(): ReceivedAuthority | null {
    const result = this.latest;
    this.latest = null;
    if (result) this.taken++;
    return result;
  }

  /** New room lifecycle can legitimately restart server tick and epoch values. */
  reset(): void {
    this.latest = null;
    this.frontier = null;
    this.lastBarrier = null;
  }
  dispose(): void {
    this.reset();
    this.disposed = true;
  }
  snapshot() {
    return {
      received: this.received,
      superseded: this.superseded,
      barriers: this.barriers,
      ordinaryApplied: this.taken,
      rejected: this.rejected,
      pending: this.latest !== null,
      disposed: this.disposed,
    };
  }
}
