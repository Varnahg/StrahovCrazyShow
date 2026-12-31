import {
  canonicalTimelineInput,
  DEFAULT_INPUT_LEAD_TICKS,
  INPUT_TIMELINE_HZ,
  MAX_FUTURE_INPUT_TICKS,
  timelineStep,
  validTimelineAuthority,
  type TimelineAuthority,
  type TimelineInput,
  type TimelineMode,
  type TimelineStep,
  neutralTimelineInput,
} from "../shared/input-timeline";
import type { Input } from "../shared/types";
import type { PlannerSample } from "./network-planner";

const STEP_MS = 1000 / INPUT_TIMELINE_HZ;
export const MAX_TIMELINE_REPLAY_TICKS = 32;
export const MAX_TIMELINE_FRAME_TICKS = 16;
export const MAX_AUTHORITY_AGE_MS = 250;
const MAX_LEAD_TICKS = MAX_FUTURE_INPUT_TICKS - 4;
// Cover a 15FPS producer plus one-way transport; future bound still leaves four
// extra server ticks. Lead alone cannot repair an indefinitely stalled renderer.
const DELIVERY_MARGIN_TICKS = 5;
// After two misses, hold the extra lead for half a second of server progress
// unless the queue refills sooner. Give back one tick at a time.
const LEAD_HOLD_TICKS = INPUT_TIMELINE_HZ / 2;
const LEAD_DECAY_TICKS = INPUT_TIMELINE_HZ / 4;
const RTT_CONFIRMATION_MS = 2500;
// 1050ms reply cooldown + up to 1000ms UI timer phase + a ~534ms spike.
const RTT_BASELINE_MAX_AGE_MS = 3000;
const requiredLeadTicks = (rttMs: number) =>
  Math.ceil(rttMs / 2 / STEP_MS) + DELIVERY_MARGIN_TICKS;
export type PredictedTimelineStep = TimelineStep & { time: number };
export type TimelinePresentation = {
  inputEpoch: number;
  currentSeq: number;
  /** Interpolation from currentSeq - 1 to the actually completed currentSeq. */
  alpha: number;
};
export type AuthorityAcceptance =
  | { accepted: false; reason: "invalid" | "stale" }
  | {
      accepted: true;
      epochChanged: boolean;
      rebase: boolean;
      replay: PredictedTimelineStep[];
    };
export type TimelineAdvance =
  | {
      status: "waiting";
      reason:
        | "no-authority"
        | "stale-authority"
        | "prediction-budget"
        | "latency-budget";
    }
  | {
      status: "advanced";
      steps: number;
      targetSeq: number;
      remaining: number;
      presentation: TimelinePresentation;
    };

/** Bounded command-time planner. The integration owns actor restore/capture and
 * applies each returned replay step exactly once after restoring authority.state. */
export class NetworkTimeline {
  /** Installed only by an isolated socket. An observer cannot submit an input. */
  observePlan?: (sample: PlannerSample) => void;

  plannerState() {
    const {observePlan: _observer, ...state} = this;
    return state;
  }
  private anchor: TimelineAuthority | null = null;
  private receivedAt = 0;
  private predictedSeq = 0;
  private inputs = new Map<number, TimelineInput>();
  private feedbackAfterSeq = 0;
  private missedDeadline = false;
  private leadFloor = 0;
  private feedbackLimit = MAX_LEAD_TICKS;
  private decayAtSeq = 0;
  private rttMs = 0;
  private rawRttMs: number | null = null;
  private rttMeasuredAt: number | null = null;
  private supportedRttMeasuredAt: number | null = null;
  private pendingRtt: {
    rttMs: number;
    measuredAt: number;
    expiresAt: number;
  } | null = null;
  private mode: TimelineMode = { vehicle: false, yaw: 0 };
  // State packets can arrive late. Their receipt must not rewind the separate
  // estimate of the continuously advancing server clock inside this epoch.
  private clockSeq = 0;
  private clockAt = 0;
  private hasTimingSample = false;
  private clockNeedsCalibration = true;

  setRtt(rttMs: number, measuredAt?: number): boolean {
    if (!Number.isFinite(rttMs) || rttMs < 0) return false;
    if (
      measuredAt !== undefined &&
      (!Number.isFinite(measuredAt) ||
        measuredAt < 0 ||
        (this.rttMeasuredAt !== null && measuredAt <= this.rttMeasuredAt))
    )
      return false;
    // Legacy/bootstrap callers have no freshness evidence. Preserve their
    // conservative immediate behavior, never inventing a baseline timestamp.
    if (measuredAt === undefined) {
      this.resetRttSelection();
      this.rawRttMs = rttMs;
      this.applyRtt(rttMs);
      this.observePlan?.({kind:"rtt",value:rttMs});
      return true;
    }
    this.expirePendingRtt(measuredAt);
    this.rawRttMs = rttMs;
    this.rttMeasuredAt = measuredAt;
    if (requiredLeadTicks(rttMs) <= MAX_LEAD_TICKS) {
      this.pendingRtt = null;
      this.supportedRttMeasuredAt = measuredAt;
      this.applyRtt(rttMs);
    } else if (
      this.pendingRtt === null &&
      !this.deliveryBudgetExceeded &&
      this.supportedRttMeasuredAt !== null &&
      measuredAt - this.supportedRttMeasuredAt <= RTT_BASELINE_MAX_AGE_MS
    ) {
      // One uncertain excursion cannot immediately disable a warm supported
      // producer. A second independent high sample or this fixed deadline wins.
      this.pendingRtt = {
        rttMs,
        measuredAt,
        expiresAt: measuredAt + RTT_CONFIRMATION_MS,
      };
    } else {
      this.pendingRtt = null;
      this.supportedRttMeasuredAt = null;
      this.applyRtt(rttMs);
    }
    this.observePlan?.({kind:"rtt",value:rttMs,at:measuredAt});
    return true;
  }

  /** Connection-scoped confidence only: preserve command frontiers and clock.
   * A pending high sample becomes conservative evidence when its owner leaves. */
  resetRttSelection(): void {
    this.observePlan?.({kind:"reset"});
    this.resetDeliveryFeedback(this.predictedSeq);
    if (this.pendingRtt) this.applyRtt(this.pendingRtt.rttMs);
    this.pendingRtt = null;
    this.rttMeasuredAt = null;
    this.supportedRttMeasuredAt = null;
  }

  private expirePendingRtt(now: number): void {
    if (this.pendingRtt && now >= this.pendingRtt.expiresAt) {
      this.applyRtt(this.pendingRtt.rttMs);
      this.pendingRtt = null;
      this.supportedRttMeasuredAt = null;
    }
  }

  private applyRtt(rttMs: number): void {
    this.rttMs = rttMs;
    if (!this.hasTimingSample) this.clockNeedsCalibration = true;
    this.hasTimingSample = true;
  }

  private get baseLeadTicks() {
    return Math.min(
      MAX_LEAD_TICKS,
      Math.max(DEFAULT_INPUT_LEAD_TICKS, requiredLeadTicks(this.rttMs)),
    );
  }

  get leadTicks() {
    return Math.max(this.baseLeadTicks, this.leadFloor);
  }

  private resetDeliveryFeedback(seq: number) {
    this.feedbackAfterSeq = seq;
    this.missedDeadline = false;
    this.leadFloor = 0;
  }

  private observeDelivery({ ack, receivedSeq }: TimelineAuthority) {
    // ack advances even through holes. A lower highest accepted sequence proves
    // this produced command missed its deadline, not where it was delayed.
    // Ignore neutral catch-up, forgotten inputs and epochs without feedback.
    const missed =
      receivedSeq !== undefined && receivedSeq > 0 && receivedSeq < ack &&
      ack > this.feedbackAfterSeq && this.inputs.has(ack);
    if (missed && this.missedDeadline) {
      this.leadFloor = Math.min(this.feedbackLimit, this.leadTicks + 1);
      this.decayAtSeq = ack + LEAD_HOLD_TICKS;
      this.missedDeadline = false;
      return;
    }
    this.missedDeadline = missed;
    const replenished = receivedSeq !== undefined && receivedSeq - ack >= DELIVERY_MARGIN_TICKS;
    if (this.leadFloor && (replenished || ack >= this.decayAtSeq)) {
      this.leadFloor--;
      if (this.leadFloor <= this.baseLeadTicks) this.leadFloor = 0;
      this.decayAtSeq = ack + LEAD_DECAY_TICKS;
    }
  }

  get deliveryBudgetExceeded() {
    return requiredLeadTicks(this.rttMs) > MAX_LEAD_TICKS;
  }

  acceptAuthority(
    authority: TimelineAuthority,
    receivedAt: number,
    mode: TimelineMode,
  ): AuthorityAcceptance {
    if (
      !validTimelineAuthority(authority) ||
      !Number.isFinite(receivedAt) ||
      receivedAt < 0
    )
      return { accepted: false, reason: "invalid" };
    const previous = this.anchor;
    if (
      previous &&
      (authority.inputEpoch < previous.inputEpoch ||
        authority.tick < previous.tick ||
        (authority.inputEpoch === previous.inputEpoch &&
          (authority.inputTickBase !== previous.inputTickBase ||
            authority.ack <= previous.ack)))
    )
      return { accepted: false, reason: "stale" };
    this.expirePendingRtt(receivedAt);
    const epochChanged =
      !previous || authority.inputEpoch !== previous.inputEpoch;
    const rebase =
      epochChanged ||
      authority.ack > this.predictedSeq ||
      this.predictedSeq - authority.ack > MAX_TIMELINE_REPLAY_TICKS;
    const overBudget = this.deliveryBudgetExceeded;
    if (rebase || overBudget)
      this.resetDeliveryFeedback(rebase ? authority.ack : this.predictedSeq);
    else this.observeDelivery(authority);
    // Clock and delivery lead use the same selected estimate, including the
    // bounded baseline during an unconfirmed spike. Raw high never calibrates.
    // A confirmed/expired over-budget sample still leaves calibration pending.
    const canCalibrate = this.hasTimingSample && !overBudget;
    // On an asymmetric link all the calibration offset could be outbound.
    // Keep room for it even after RTT falls, without changing the base lead.
    if (epochChanged || (this.clockNeedsCalibration && canCalibrate)) {
      const offset = canCalibrate ? Math.ceil(this.rttMs / 2 / STEP_MS) : 0;
      this.feedbackLimit = Math.min(MAX_LEAD_TICKS, MAX_FUTURE_INPUT_TICKS - offset);
      this.leadFloor = Math.min(this.leadFloor, this.feedbackLimit);
    }
    if (epochChanged) {
      this.clockSeq =
        authority.ack + (canCalibrate ? this.rttMs / 2 / STEP_MS : 0);
      this.clockAt = receivedAt;
      this.clockNeedsCalibration = !canCalibrate;
    } else {
      const at = Math.max(this.clockAt, receivedAt);
      const calibrationMs =
        this.clockNeedsCalibration && canCalibrate ? this.rttMs / 2 : 0;
      this.clockSeq = Math.max(
        this.estimateServerSeq(at),
        authority.ack + (at - receivedAt + calibrationMs) / STEP_MS,
      );
      this.clockAt = at;
      if (canCalibrate) this.clockNeedsCalibration = false;
    }
    this.anchor = { ...authority };
    this.mode = { ...mode };
    this.receivedAt = receivedAt;
    if (rebase) {
      this.inputs.clear();
      this.predictedSeq = authority.ack;
    } else
      for (const seq of this.inputs.keys())
        if (seq <= authority.ack) this.inputs.delete(seq);
    const replay: PredictedTimelineStep[] = [];
    for (let seq = authority.ack + 1; seq <= this.predictedSeq; seq++) {
      const step = timelineStep(
        this.inputs.get(seq),
        seq,
        authority.inputEpoch,
        mode,
      );
      // A filter applies to this authority's mode only. Keep the original wire
      // input: another mode change before its deadline may make it valid again.
      replay.push({ ...step, time: this.stepTime(seq) });
    }
    const acceptance = { accepted: true as const, epochChanged, rebase, replay };
    this.observePlan?.({kind:"authority",authority:this.anchor,at:receivedAt,mode:this.mode,result:acceptance});
    return acceptance;
  }

  advance(
    now: number,
    inputForStep: (seq: number) => Input,
    applyStep: (step: PredictedTimelineStep) => void,
  ): TimelineAdvance {
    if (!this.observePlan) return this.advanceClock(now,inputForStep,applyStep);
    const steps: PredictedTimelineStep[] = [];
    const result = this.advanceClock(now,inputForStep,step=>{steps.push(step);applyStep(step);});
    this.observePlan?.({kind:"advance",at:now,result,steps});
    return result;
  }

  private advanceClock(
    now: number,
    inputForStep: (seq: number) => Input,
    applyStep: (step: PredictedTimelineStep) => void,
  ): TimelineAdvance {
    if (Number.isFinite(now) && now >= this.receivedAt)
      this.expirePendingRtt(now);
    if (!this.anchor) return { status: "waiting", reason: "no-authority" };
    if (this.deliveryBudgetExceeded)
      return { status: "waiting", reason: "latency-budget" };
    const ageMs = now - this.receivedAt;
    if (!Number.isFinite(now) || ageMs < 0 || ageMs > MAX_AUTHORITY_AGE_MS)
      return { status: "waiting", reason: "stale-authority" };
    const estimatedServerSeq = this.estimateServerSeq(now);
    const serverSeq = Math.floor(estimatedServerSeq + 1e-8);
    const ticksSinceAck = serverSeq - this.anchor.ack;
    const baseLead = this.baseLeadTicks;
    if (ticksSinceAck + baseLead > MAX_TIMELINE_REPLAY_TICKS)
      return { status: "waiting", reason: "prediction-budget" };
    // The server might still be at the last ack. Only the original RTT plan
    // may rely on its estimated progress between successive authorities.
    const leadTicks = Math.max(baseLead, Math.min(this.leadFloor, MAX_FUTURE_INPUT_TICKS - ticksSinceAck));
    const targetSeq = serverSeq + leadTicks;
    let steps = 0;
    // Catch-up time already resolved (or about to be resolved before a packet
    // can arrive) uses neutral controls. Do not consume a fresh jump edge there.
    const firstDeliverableSeq =
      Math.floor(estimatedServerSeq + this.rttMs / 2 / STEP_MS + 1e-8) +
      1 +
      (this.rttMs > 0 ? 1 : 0);
    while (this.predictedSeq < targetSeq && steps < MAX_TIMELINE_FRAME_TICKS) {
      const seq = this.predictedSeq + 1;
      const deliverable = seq >= firstDeliverableSeq;
      const input = deliverable
        ? canonicalTimelineInput({
            ...inputForStep(seq),
            seq,
            inputEpoch: this.anchor.inputEpoch,
          })
        : neutralTimelineInput(seq, this.anchor.inputEpoch, this.mode);
      if (!input) throw new TypeError("Invalid predicted timeline input");
      applyStep({
        input,
        source: deliverable ? "input" : "missing",
        time: this.stepTime(seq),
      });
      this.inputs.set(seq, input);
      if (!deliverable) {
        this.feedbackAfterSeq = seq;
        this.missedDeadline = false;
      }
      this.predictedSeq = seq;
      steps++;
    }
    return {
      status: "advanced",
      steps,
      targetSeq,
      remaining: Math.max(0, targetSeq - this.predictedSeq),
      presentation: {
        inputEpoch: this.anchor.inputEpoch,
        currentSeq: this.predictedSeq,
        // Use this advance's clock, not render delta or a later wall-time read.
        // Catch-up can stop before targetSeq; never extrapolate past its pose.
        alpha: Math.max(
          0,
          Math.min(1, estimatedServerSeq + leadTicks - this.predictedSeq),
        ),
      },
    };
  }

  /** A known unsent/dropped command keeps its tick but becomes a neutral filler
   * on the next authority replay. No sequence is compressed or reused. */
  forgetInput(seq: number): void {
    this.observePlan?.({kind:"forget",seq});
    this.inputs.delete(seq);
  }

  private stepTime(seq: number) {
    return this.anchor!.time + (seq - this.anchor!.ack) * STEP_MS;
  }

  private estimateServerSeq(now: number) {
    return this.clockSeq + Math.max(0, now - this.clockAt) / STEP_MS;
  }

  snapshot() {
    return {
      inputEpoch: this.anchor?.inputEpoch ?? null,
      ack: this.anchor?.ack ?? null,
      predictedSeq: this.predictedSeq,
      retainedInputs: this.inputs.size,
      rttMs: this.rttMs,
      rawRttMs: this.rawRttMs,
      rttMeasuredAtMs: this.rttMeasuredAt,
      supportedRttMeasuredAtMs: this.supportedRttMeasuredAt,
      pendingRttMs: this.pendingRtt?.rttMs ?? null,
      pendingRttMeasuredAtMs: this.pendingRtt?.measuredAt ?? null,
      pendingRttExpiresAtMs: this.pendingRtt?.expiresAt ?? null,
      leadTicks: this.leadTicks,
      deliveryBudgetExceeded: this.deliveryBudgetExceeded,
      clockSeqAtAnchor: this.clockSeq,
      clockAnchorAtMs: this.clockAt,
      clockCalibrated: this.hasTimingSample && !this.clockNeedsCalibration,
    };
  }
}
