import test from "node:test";
import assert from "node:assert/strict";
import { auditPlaytest } from "../scripts/geometry-release/verify-playtest-readiness.mjs";

const source = "a".repeat(64);
function fixture() {
  const data = [
    ["session-start", { timeOrigin: 100000 }],
    ["browser-state", { visibility: "visible", focused: true }],
    ["renderer-ready", { backend: "webgl2" }],
    ["presentation-rate", { reliable: true, observedBrowserHz: 144 }],
    ["game-ready", {}],
    ["frame-window", { toMs: 9900, visibility: "visible", context: { rendering: { targetFps: 60 } } }],
  ];
  return data.map(([kind, data], seq) => ({ seq, kind, data, atMs: 9000 + seq }));
}
const check = (rows, probe = "none", options = {}) => auditPlaytest({ source: { buildSnapshotId: source } }, rows, {
  source, probe, nowMs: 110000, receivedAtMs: 109950, ...options,
});

test("real cadence and saved current gameplay are required even when visibility says visible", () => {
  const rows = fixture();
  assert.equal(check(rows).status, "ready");
  rows[3].data = { reliable: false, observedBrowserHz: null };
  assert.ok(check(rows).reasons.includes("browser-cadence"));
  assert.ok(check(fixture(), "none", { nowMs: 120000 }).reasons.includes("stale-telemetry"));
  const ended = fixture();
  ended.push({ seq: 6, kind: "game-dispose", atMs: 10000, data: {} });
  assert.ok(check(ended).reasons.includes("game-not-running"));
});

test("a flag or correct build cannot stand in for an observed optimization", () => {
  const rows = fixture();
  assert.ok(check(rows, "street-slot").reasons.includes("street-slot-not-observed"));
  rows.push({ seq: 6, kind: "drive-render-breakdown", atMs: 9900, data: {
    lights: [{ name: "WebGL2 drive street slot" }],
  } });
  assert.equal(check(rows, "street-slot").status, "ready");
  assert.ok(check(rows, "tree-upload").reasons.includes("prepared-upload-not-observed"));
});

test("missing records and invalid build identity cannot pass", () => {
  const rows = fixture();
  rows[4].seq++;
  assert.ok(check(rows).reasons.includes("telemetry-gap"));
  assert.ok(check(fixture(), "none", { source: "b".repeat(64) }).reasons.includes("build-identity"));
});

test("verification of a specific tree requires that exact prepared model", () => {
  const rows = fixture();
  rows.push({ seq: 6, kind: "tree-detail-prepared", atMs: 9900, data: {
    model: "catalog-ipr-crown-063", seasonPlanMs: 3, meshMaxStepMs: 4, meshWallMs: 12,
  } });
  assert.equal(check(rows, "tree-upload").status, "ready");
  assert.ok(check(rows, "tree-upload", { model: "catalog-ipr-crown-060" }).reasons.includes("prepared-upload-not-observed"));
  rows[6].atMs = 1;
  assert.ok(check(rows, "tree-upload").reasons.includes("prepared-upload-not-observed"));
});

test("previous game activity and a missing first wire batch cannot validate a new game", () => {
  const rows = fixture();
  rows.push({ seq: 6, kind: "tree-detail-prepared", atMs: 9100,
    data: { model: "catalog-ipr-crown-060", seasonPlanMs: 1, meshMaxStepMs: 2, meshWallMs: 3 } });
  rows.push({ seq: 7, kind: "game-dispose", atMs: 9200, data: {} });
  rows.push({ seq: 8, kind: "game-ready", atMs: 9300, data: {} });
  assert.ok(check(rows, "tree-upload").reasons.includes("prepared-upload-not-observed"));
  rows.push({ seq: 9, kind: "wire-trace-batch", atMs: 9900, data: { run: "test", rows: [
    { seq: 64, kind: "browser-ws-received", atMs: 109900, workerReceivedAtMs: 109899 },
  ] } });
  assert.ok(check(rows, "wire-worker").reasons.includes("wire-gap"));
});

test("a fresh previous frame cannot hide a current game renderer fault", () => {
  const rows = fixture();
  rows.push({ seq: 6, kind: "render-fault", atMs: 9950, data: { purpose: "game", channel: "device" } });
  assert.ok(check(rows).reasons.includes("renderer-fault"));
});
