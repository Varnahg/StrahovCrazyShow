import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Readiness for this local WebGL2 performance task. Frame/FPS acceptance is
 * evaluated separately by gameplay-acceptance.mjs after a completed drive. */
export function auditPlaytest(header, rows, { source, receivedAtMs, nowMs = Date.now(), probe = "none", model }) {
  if (!["none", "street-slot", "tree-upload", "wire-worker"].includes(probe))
    throw new Error("Unknown playtest probe");
  if (model !== undefined && (probe !== "tree-upload" || !/^[a-z0-9-]+$/.test(model)))
    throw new Error("A model id is supported only for tree-upload");
  const reasons = [];
  const get = kind => rows.filter(row => row.kind === kind);
  const ready = get("game-ready").at(-1);
  const frame = get("frame-window").at(-1)?.data;
  const state = get("browser-state").at(-1)?.data;
  const rendererRecord = get("renderer-ready").at(-1);
  const renderer = rendererRecord?.data;
  const activeStart = Math.max(rendererRecord?.atMs ?? Infinity, get("game-dispose").at(-1)?.atMs ?? 0);
  const presentation = get("presentation-rate").filter(row => row.atMs >= activeStart).at(-1)?.data;
  if (!/^[a-f0-9]{64}$/.test(source) || header?.source?.buildSnapshotId !== source) reasons.push("build-identity");
  if (!ready || get("game-dispose").some(row => row.atMs >= ready.atMs)) reasons.push("game-not-running");
  if (get("render-fault").some(row => row.atMs >= activeStart && row.data.purpose === "game") ||
      get("startup-error").some(row => row.atMs >= activeStart)) reasons.push("renderer-fault");
  if (renderer?.backend !== "webgl2") reasons.push("backend");
  if (!frame || frame.visibility !== "visible" || state?.visibility !== "visible" || state?.focused !== true) reasons.push("visibility");
  const targetFps = frame?.context?.rendering?.targetFps;
  if (!Number.isFinite(targetFps) || presentation?.reliable !== true ||
      !(presentation.observedBrowserHz >= targetFps * 0.95)) reasons.push("browser-cadence");
  const origin = get("session-start")[0]?.data.timeOrigin;
  if (!Number.isFinite(receivedAtMs) || nowMs - receivedAtMs > 5000 || receivedAtMs > nowMs + 1000 ||
      !Number.isFinite(origin) || !Number.isFinite(frame?.toMs) || nowMs - origin - frame.toMs > 5000 ||
      origin + frame.toMs > nowMs + 1000)
    reasons.push("stale-telemetry");
  if (rows[0]?.seq !== 0 || rows.some((row, i) => i && row.seq !== rows[i - 1].seq + 1) ||
      get("recording-gap").some(row => row.data.droppedTotal > 0)) reasons.push("telemetry-gap");
  const wire = [];
  const sequence = new Map();
  for (const batch of get("wire-trace-batch")) {
    for (const row of batch.data.rows ?? []) {
      const previous = sequence.get(batch.data.run);
      if (row.seq !== (previous === undefined ? 0 : previous + 1) && !reasons.includes("wire-gap")) reasons.push("wire-gap");
      sequence.set(batch.data.run, row.seq);
      wire.push(row);
    }
  }
  if (wire.some(row => row.atMs >= origin + activeStart &&
      ["wire-observer-gap", "wire-observer-unavailable"].includes(row.kind))) reasons.push("wire-observer-gap");
  if (probe === "wire-worker" && !wire.some(row => row.atMs >= origin + activeStart &&
      row.kind === "browser-ws-received" && Number.isFinite(row.workerReceivedAtMs)))
    reasons.push("worker-not-observed");
  if (probe === "street-slot" && !get("drive-render-breakdown").some(row =>
      row.atMs >= (ready?.atMs ?? Infinity) && row.data.lights?.some(light => light.name === "WebGL2 drive street slot")))
    reasons.push("street-slot-not-observed");
  if (probe === "tree-upload" && !get("tree-detail-prepared").some(row =>
      row.atMs >= activeStart &&
      (model === undefined || row.data.model === model) &&
      [row.data.seasonPlanMs, row.data.meshMaxStepMs, row.data.meshWallMs].every(value => Number.isFinite(value) && value >= 0)))
    reasons.push("prepared-upload-not-observed");
  return { status: reasons.length ? "not-ready" : "ready", reasons, source, probe, model, scope: "preflight only" };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [file, source, probe = "none", model, ...extra] = process.argv.slice(2);
  if (!file || !source || extra.length)
    throw new Error("Usage: node scripts/geometry-release/verify-playtest-readiness.mjs recording.jsonl sourceHash [none|street-slot|tree-upload|wire-worker] [tree-model-id]");
  const text = await readFile(file, "utf8");
  const [header, ...batches] = text.split(/\r?\n/).slice(0, -1).filter(Boolean).map(JSON.parse);
  const result = auditPlaytest(header, batches.flatMap(batch => batch.records ?? []), {
    source, probe, model, receivedAtMs: Date.parse(batches.at(-1)?.receivedAtUTC),
  });
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.status === "ready" ? 0 : 2;
}
