import assert from "node:assert/strict";
import test from "node:test";
import { MAX_OUTSTANDING_OWNER_STATES, OwnerAuthorityWindow } from "../server/authority-flow";

function peer() {
  const flow = new OwnerAuthorityWindow();
  function send(tick: number, epoch = 1, revision = 0, force = false, world = "world") {
    const kind = flow.classify(epoch, tick, world, revision, force);
    if (kind === "skip") return { kind, receipt: undefined };
    const receipt = flow.receipt(kind, epoch, tick);
    flow.sent(kind, epoch, tick, world, revision);
    return { kind, receipt };
  }
  assert.equal(send(0, 1, 0, true).kind, "barrier");
  return { send, flow };
}

test("six outstanding states bound a stopped owner; cumulative progress resumes with the current tick", () => {
  const { send, flow } = peer();
  const legacy = Array.from({ length: 120 }, (_, i) => (i + 1) * 3);
  const sent = legacy.filter(t => send(t).kind === "ordinary");
  assert.deepEqual(sent, [3, 6, 9, 12, 15, 18]);
  assert.equal(sent.length, MAX_OUTSTANDING_OWNER_STATES);
  for (const raw of [null, {}, 1, { inputEpoch: 0, tick: 18 }, { inputEpoch: 1, tick: 19 }, { inputEpoch: 1, tick: 360 }])
    flow.acknowledge(raw);
  assert.equal(send(363).kind, "skip");
  flow.acknowledge({ inputEpoch: 1, tick: 9 });
  assert.equal(send(366).receipt, 366);
  assert.equal(send(369).receipt, 369);
  assert.equal(send(372).receipt, 372);
  flow.acknowledge({ inputEpoch: 1, tick: 9 });
  assert.equal(send(375).kind, "skip");
});

test("same-epoch door barriers bypass saturation and can retire the superseded ordinary packet", () => {
  const { flow, send } = peer();
  for (let t = 1; t <= 6; t++) send(t);
  assert.deepEqual(send(7, 1, 1), { kind: "barrier", receipt: 6 });
  assert.equal(send(8, 1, 1).kind, "skip");
  assert.deepEqual(send(9, 1, 1, false, "replacement"), { kind: "barrier", receipt: 6 });
  flow.acknowledge({ inputEpoch: 1, tick: 6 });
  assert.equal(send(10, 1, 1, false, "replacement").receipt, 10);
});

test("epoch/respawn barriers invalidate old credit even if a tick value repeats; peers never share a window", () => {
  const a = peer(), b = peer();
  for (let t = 1; t <= 6; t++) {
    a.send(t); b.send(t); b.flow.acknowledge({ inputEpoch: 1, tick: t });
  }
  assert.equal(a.send(7).kind, "skip");
  assert.equal(b.send(7).kind, "ordinary");
  assert.deepEqual(a.send(0, 2, 0, true), { kind: "barrier", receipt: undefined });
  for (let t = 1; t <= 6; t++) a.send(t, 2);
  a.flow.acknowledge({ inputEpoch: 1, tick: 6 });
  assert.equal(a.send(7, 2).kind, "skip");
  a.flow.acknowledge({ inputEpoch: 2, tick: 6 });
  assert.equal(a.send(8, 2).kind, "ordinary");
  assert.equal(a.send(8, 2).kind, "skip");
});
