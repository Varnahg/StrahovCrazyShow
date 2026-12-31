import test from "node:test";
import assert from "node:assert/strict";
import { NetworkTimeline } from "../client/network-timeline";
import { WorkerInputPlanner } from "../client/network-planner";
import { TimelineInputQueue } from "../shared/input-timeline";

const mode = { vehicle: false, yaw: 0 };
const command = (seq: number) => ({ ...mode, seq, x: 1, z: 0, jump: false });
const at = (tick: number) => tick * 1000 / 60;
const packet = (ack: number, receivedSeq?: number, epoch = 1, base = 0) => ({
  ack, receivedSeq, inputEpoch: epoch, inputTickBase: base, tick: base + ack, time: at(base + ack),
});

function fixture() {
  const plan = new NetworkTimeline();
  const mirror = new WorkerInputPlanner();
  mirror.sample({ kind: "seed", state: structuredClone(plan.plannerState()) });
  plan.observePlan = event => mirror.sample(structuredClone(event));
  plan.setRtt(0, 0);
  const advance = (tick: number, received?: number) => {
    assert.ok(plan.acceptAuthority(packet(tick, received), at(tick), mode).accepted);
    const result = plan.advance(at(tick), command, () => {});
    assert.equal(result.status, "advanced");
    assert.ok(result.steps <= 16 && result.targetSeq - tick <= 32);
    assert.equal(mirror.failed, false);
  };
  advance(0, 0);
  return { plan, mirror, advance };
}

test("repeated expired controls increase lead gradually, then return to baseline including the worker", () => {
  const { plan, mirror, advance } = fixture();
  advance(3, 2);
  assert.equal(plan.leadTicks, 6);
  advance(6, 5);
  assert.equal(plan.leadTicks, 7);
  for (let tick = 9; tick <= 60; tick += 3) advance(tick, 5);
  assert.equal(plan.leadTicks, 12);
  assert.equal(plan.snapshot().rttMs, 0);
  assert.equal(plan.snapshot().clockSeqAtAnchor, 60);
  const reseeded = new WorkerInputPlanner();
  reseeded.sample({ kind: "seed", state: structuredClone(plan.plannerState()) });
  plan.observePlan = event => {
    mirror.sample(structuredClone(event));
    reseeded.sample(structuredClone(event));
  };
  for (let tick = 63; tick <= 180; tick += 3) {
    const previous = plan.leadTicks;
    advance(tick, tick + 4);
    assert.ok(previous - plan.leadTicks <= 1);
  }
  assert.equal(plan.leadTicks, 6);
  assert.ok(mirror.ready && reseeded.ready);
});

test("no pressure from a single miss, a forgotten input, an empty prefix, a pause or absent evidence", () => {
  const { plan, advance } = fixture();
  advance(3, 1);
  plan.forgetInput(6);
  advance(6, 2);
  advance(9, 8);
  advance(12);
  advance(15, 15);
  assert.equal(plan.leadTicks, 6);
  // The stalled producer fills 22..30 with neutral controls, never on the wire.
  const sent: number[] = [];
  plan.advance(at(30), command, step => {
    if (step.source === "input") sent.push(step.input.seq);
  });
  assert.deepEqual(sent, [31, 32, 33, 34, 35, 36]);
  for (const ack of [24, 27, 30])
    assert.ok(plan.acceptAuthority(packet(ack, 21), at(30), mode).accepted);
  assert.equal(plan.leadTicks, 6);
  advance(60, 36);
  assert.equal(plan.leadTicks, 6);
});

test("an epoch that has never landed a command cannot inflate the lead after a delayed rebase", () => {
  const { plan, advance } = fixture();
  for (let tick = 3; tick <= 60; tick += 3) advance(tick, 0);
  assert.equal(plan.leadTicks, 6);
});

test("reserve the initial clock offset if the outbound leg suddenly gets faster", () => {
  const plan = new NetworkTimeline();
  plan.setRtt(200, 0);
  plan.acceptAuthority(packet(0, 0), 0, mode);
  plan.setRtt(0, 1);
  for (let tick = 0; tick <= 60; tick += 3) {
    if (tick) plan.acceptAuthority(packet(tick, 1), at(tick), mode);
    const result = plan.advance(at(tick), command, () => {});
    assert.equal(result.status, "advanced");
    assert.ok(result.targetSeq <= tick + 16);
  }
  assert.equal(plan.leadTicks, 10);
  const queue = new TimelineInputQueue(1, 0);
  assert.equal(queue.push({ ...command(1), inputEpoch: 1 }), "accepted");
  for (let tick = 1; tick <= 60; tick++) queue.consume(tick, mode);
  let jump = true;
  const send = (tick: number) => plan.advance(at(tick), seq => {
    const input = { ...command(seq), jump };
    jump = false;
    return input;
  }, step => {
    if (step.source === "input") queue.push(step.input);
  });
  // The client advances two ticks before the server moves at all.
  send(62);
  assert.equal(queue.diagnostics().rejected.ahead, 0);
  assert.equal(plan.snapshot().predictedSeq, 76);
  assert.ok(jump);
  for (let tick = 61; tick <= 63; tick++) queue.consume(tick, mode);
  assert.ok(plan.acceptAuthority({ ...queue.frontier(), time: at(63) }, at(63), mode).accepted);
  send(63);
  const jumps: number[] = [];
  for (let tick = 64; tick <= 79; tick++)
    if (queue.consume(tick, mode).input.jump) jumps.push(tick);
  assert.deepEqual(jumps, [77]);
  assert.equal(queue.diagnostics().rejected.ahead, 0);
});

test("a new epoch or connection cannot inherit pressure or count old retained commands", () => {
  for (const boundary of ["epoch", "connection"]) {
    const { plan, advance } = fixture();
    advance(3, 1);
    advance(6, 1);
    assert.equal(plan.leadTicks, 7);
    if (boundary === "connection") {
      plan.resetRttSelection();
      advance(9, 1);
      advance(12, 1);
    } else {
      assert.ok(plan.acceptAuthority(packet(0, 0, 2, 6), at(6), mode).accepted);
      assert.equal(plan.acceptAuthority(packet(9, 1), at(9), mode).accepted, false);
      let jump = true;
      const queue = new TimelineInputQueue(2, 6);
      plan.advance(at(6), seq => {
        const input = { ...command(seq), jump };
        jump = false;
        return input;
      }, step => assert.equal(queue.push(step.input), "accepted"));
      for (let tick = 7; tick <= 12; tick++)
        assert.equal(queue.consume(tick, mode).input.jump, tick === 7);
    }
    assert.equal(plan.leadTicks, 6);
  }
});

test("extra lead neither causes nor hides a recovery at the replay, age or RTT limits", () => {
  const { plan, advance } = fixture();
  for (let tick = 3; tick <= 60; tick += 3) advance(tick, 1);
  assert.equal(plan.leadTicks, 12);
  assert.ok(plan.acceptAuthority(packet(63, 1), at(78), mode).accepted);
  const result = plan.advance(at(88), command, () => {});
  assert.equal(result.status, "advanced");
  assert.equal(result.targetSeq, 88 + 6, "only the original lead can extend past ack + 16");
  const limit = plan.advance(at(89), command, () => {});
  assert.equal(limit.status, "advanced");
  assert.equal(limit.targetSeq, 63 + 32);
  const wait = (tick: number, reason: string) => {
    assert.deepEqual(plan.advance(at(tick), command, () => assert.fail()), { status: "waiting", reason });
  };
  wait(90, "prediction-budget");
  wait(94, "stale-authority");
  plan.setRtt(360, at(95));
  plan.setRtt(367, at(205));
  wait(205, "latency-budget");
});
