import assert from "node:assert/strict";
import test from "node:test";
import { AuthorityBuffer } from "../client/authority-buffer";
import { authorityTraceFields } from "../shared/authority-trace";
import type { Authority } from "../shared/netcode";
import { sanitizeDiagnosticsData } from "../shared/session-diagnostics";
import { observeBrowserWire } from "../client/wire-trace";

test("authority trace survives queueing and projects only timing and correlation", () => {
  const packet = {
    tick: 120, inputTickBase: 100, inputEpoch: 3, ack: 20, receivedSeq: 20, time: 1_790_000_000_000,
    trace: { id: "0123456789abcdef:1", sentAtMs: 1_790_000_000_004 },
  } as Authority;
  const expected = { traceId: packet.trace!.id, tick: 120, inputEpoch: 3, sentAtMs: packet.trace!.sentAtMs };
  assert.deepEqual(authorityTraceFields(packet), expected);
  const buffer = new AuthorityBuffer();
  const first = buffer.offer(packet, 10);
  assert.equal(first.kind, "barrier");
  const newer = { ...packet, tick: 121, ack: 21, receivedSeq: 21, trace: { ...packet.trace!, id: "0123456789abcdef:2" } };
  assert.equal(buffer.offer(newer, 30).kind, "queued");
  const used = buffer.takeLatest()!;
  assert.equal(used.receivedAt, 30);
  assert.deepEqual(sanitizeDiagnosticsData(authorityTraceFields(used.packet)), {
    ...expected, traceId: newer.trace.id, tick: 121,
  });
  assert.equal(authorityTraceFields({ ...packet, trace: undefined }), undefined);
  assert.equal(authorityTraceFields({ ...packet, trace: { id: "player@example.com", sentAtMs: 1 } }), undefined);
  assert.equal(authorityTraceFields({ ...packet, tick: NaN }), undefined);
  assert.equal(authorityTraceFields({ ...packet, trace: { ...packet.trace!, sentAtMs: Infinity } }), undefined);
});

test("a replacement socket gets observed and leaves an explicit coverage gap", () => {
  const first = Object.assign(new EventTarget(), { onmessage: null, send() {}, binaryType: "arraybuffer", readyState: 1 });
  const second = Object.assign(new EventTarget(), { onmessage: null, send() {}, binaryType: "arraybuffer", readyState: 1 });
  const originalFirst = first.send, originalSecond = second.send;
  let current = first;
  const rows: { kind: string; reason?: string }[] = [];
  const trace = observeBrowserWire(() => current as unknown as WebSocket, (_kind, data) => {
    rows.push(...(data as { rows: typeof rows }).rows);
  });
  assert.notEqual(first.send, originalFirst);
  current = second;
  trace.refresh();
  assert.equal(first.send, originalFirst);
  assert.notEqual(second.send, originalSecond);
  trace.dispose();
  assert.equal(second.send, originalSecond);
  assert.ok(rows.some(r => r.kind === "wire-observer-gap" && r.reason === "browser-socket-replaced-before-rebind"));
});
