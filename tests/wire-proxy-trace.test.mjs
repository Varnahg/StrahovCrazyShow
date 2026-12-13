import assert from "node:assert/strict";
import test from "node:test";
import { createWebSocketTap } from "../scripts/geometry-release/wire-proxy-trace.mjs";

function frame(text, { fin = true, opcode = 2, masked = true } = {}) {
  const payload = Buffer.from(text);
  const key = Buffer.from([19, 20, 21, 22]);
  const size = payload.length;
  const header = size < 126 ? Buffer.from([size | (masked ? 128 : 0)])
    : Buffer.from([126 | (masked ? 128 : 0), size >> 8, size & 255]);
  const body = masked ? payload.map((n, i) => n ^ key[i % 4]) : payload;
  return Buffer.concat([Buffer.from([(fin ? 128 : 0) | opcode]), header, masked ? key : Buffer.alloc(0), body]);
}

test("proxy observes masked fragments split over TCP chunks without retaining payload fields", () => {
  const observed = [], gaps = [];
  const tap = createWebSocketTap({ masked: true, frame: x => observed.push(x), gap: x => gaps.push(x) });
  const id = "stx-i-0123456789abcdef-42~";
  const a = "private-data".repeat(20) + id.slice(0, 8);
  const raw = Buffer.concat([
    frame(a, { fin: false }), frame("ping", { opcode: 9 }),
    frame(id.slice(8), { opcode: 0 }), frame("unmarked"),
  ]);
  for (let i = 0; i < raw.length; i += 7) tap.push(raw.subarray(i, i + 7), i + 1);
  tap.end();
  assert.deepEqual(gaps, []);
  assert.equal(observed[1].firstByteAtMs, 1);
  assert.ok(observed[1].lastByteAtMs > observed[1].firstByteAtMs);
  assert.deepEqual(observed.map(({ firstByteAtMs, lastByteAtMs, ...row }) => row), [
    { frame: 1, payloadBytes: 4, controlOpcode: 9, traceIds: [] },
    { frame: 2, payloadBytes: a.length + id.length - 8, traceIds: [id] },
    { frame: 3, payloadBytes: 8, traceIds: [] },
  ]);
});

test("proxy marks unsupported compressed or truncated frames as lost coverage", () => {
  const gaps = [];
  const tap = createWebSocketTap({ masked: false, frame: () => assert.fail("unexpected frame"), gap: x => gaps.push(x) });
  tap.push(Buffer.from([0xc2, 2, 7, 8]));
  tap.end();
  const truncated = createWebSocketTap({ masked: false, frame: () => assert.fail("unexpected frame"), gap: x => gaps.push(x) });
  truncated.push(Buffer.from([0x82, 2, 7]));
  truncated.end();
  assert.deepEqual(gaps, ["unexpected-frame-flags", "truncated-frame"]);
});
