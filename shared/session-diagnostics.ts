import { validOwnerList } from "./pipeline-owner-codes.ts";

/** Local diagnostic wire format. Keep browser and disk limits identical. */
export const DIAGNOSTICS_SCHEMA_VERSION = 1;
export const MAX_DIAGNOSTICS_BATCH_BYTES = 128 * 1024;
export const MAX_DIAGNOSTICS_RECORDS = 128;
export const MAX_DIAGNOSTICS_RECORD_BYTES = 32 * 1024;
export const DIAGNOSTICS_FLUSH_INTERVAL_MS = 1000;
export const DIAGNOSTICS_DRAIN_THRESHOLD_BYTES = 48 * 1024;
export const DIAGNOSTICS_CLIENT_BATCH_BYTES = 60 * 1024;
const encoder = new TextEncoder();

export type DiagnosticsValue =
  null | boolean | number | string | DiagnosticsValue[] | DiagnosticsData;
export interface DiagnosticsData {
  [key: string]: DiagnosticsValue;
}
export interface DiagnosticsRecord {
  seq: number;
  /** Monotonic browser time, correlated with session-start timeOrigin/UTC. */
  atMs: number;
  kind: string;
  data: DiagnosticsData;
}
export interface DiagnosticsBatch {
  schemaVersion: typeof DIAGNOSTICS_SCHEMA_VERSION;
  sessionId: string;
  batchId: number;
  records: DiagnosticsRecord[];
}

const sensitiveKey =
  /password|passwd|secret|token|authorization|cookie|chat|payload|profile|email|username|displayname|nickname|playerid|userid|accountid|keystroke|clipboard|messagebody/i;
const safeKey = /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/;
const safeKind = /^[a-z][a-z0-9_.-]{0,63}$/;
const sessionIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Technical strings only: queries, fragments and common credentials are redacted. */
export function sanitizeDiagnosticsText(
  value: string,
  maxLength = 2048,
): string {
  const sanitized = value
    .slice(0, maxLength)
    .replace(/(?:https?|wss?):\/\/[^\s<>"']+/gi, (url) => {
      try {
        const parsed = new URL(url);
        return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
      } catch {
        return "[invalid-url]";
      }
    })
    .replace(/([/?][^\s<>"'?]*)\?[^\s<>"']+/g, "$1?[redacted]")
    .replace(/\b(Bearer|Basic)\s+\S+/gi, "$1 [redacted]")
    .replace(
      /\b(password|passwd|token|secret|api[_-]?key|authorization)\s*[:=]\s*[^\s,;]+/gi,
      "$1=[redacted]",
    );
  return sanitized.includes("@")
    ? sanitized.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
    : sanitized;
}

/**
 * Copies plain technical telemetry into a bounded JSON tree. Call sites must
 * project game state explicitly; never pass user content or arbitrary objects.
 */
export function sanitizeDiagnosticsData(value: unknown): DiagnosticsData {
  let remaining = 6000;
  const seen = new WeakSet<object>();
  function copy(item: unknown, depth: number): DiagnosticsValue | undefined {
    if (--remaining < 0 || depth > 8) return undefined;
    if (item === null || typeof item === "boolean") return item;
    if (typeof item === "number") return Number.isFinite(item) ? item : null;
    if (typeof item === "string") return sanitizeDiagnosticsText(item);
    if (typeof item !== "object" || seen.has(item)) return undefined;
    seen.add(item);
    if (Array.isArray(item)) {
      const output: DiagnosticsValue[] = [];
      for (const entry of item.slice(0, 1024)) {
        output.push(copy(entry, depth + 1) ?? null);
      }
      seen.delete(item);
      return output;
    }
    const prototype: unknown = Object.getPrototypeOf(item);
    if (prototype !== Object.prototype && prototype !== null) {
      seen.delete(item);
      return undefined;
    }
    const output: DiagnosticsData = {};
    for (const [key, descriptor] of Object.entries(
      Object.getOwnPropertyDescriptors(item),
    ).slice(0, 96)) {
      if (
        !safeKey.test(key) ||
        sensitiveKey.test(key) ||
        !("value" in descriptor)
      )
        continue;
      const entry = copy(descriptor.value, depth + 1);
      if (entry !== undefined) output[key] = entry;
    }
    seen.delete(item);
    return output;
  }
  const result = copy(value, 0);
  return result && typeof result === "object" && !Array.isArray(result)
    ? result
    : {};
}

export function diagnosticsByteLength(value: unknown): number {
  return encoder.encode(JSON.stringify(value)).byteLength;
}

const metric = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
const integer = (v: unknown): number | null => (Number.isSafeInteger(v) ? metric(v) : null);
const objectData = (v: DiagnosticsValue | undefined): DiagnosticsData =>
  v && typeof v === "object" && !Array.isArray(v) ? v : {};
const enumValue = (v: unknown, values: readonly string[]): string | null =>
  typeof v === "string" && values.includes(v) ? v : null;
// GPU timestamps can exceed Number.MAX_SAFE_INTEGER. Preserve the observed
// unsigned ticks through both projections without rounding them into equality.
function timestampTicks(value: unknown): string | null {
  if (typeof value !== "string" || !/^(?:0|[1-9]\d{0,19})$/.test(value)) return null;
  return value.length !== 20 || value <= "18446744073709551615" ? value : null;
}
const gpuPassScopes = ["main", "rtt", "compute", "frame", "other"];
const gpuPairStates = [
  "positive", "equal", "zero-begin", "zero-end", "zero-both", "inverted", "unsafe-duration", "unavailable",
];
const timingFields = (data: DiagnosticsData, keys: readonly string[]) =>
  Object.fromEntries(keys.map((k) => [k, metric(data[k])]));
const endOf = (start: unknown, length: unknown): number | null => {
  const startedAt = metric(start);
  const duration = metric(length);
  return startedAt === null || duration === null ? null : metric(startedAt + duration);
};

const invokerTypes = [
  "classic-script",
  "module-script",
  "event-listener",
  "user-callback",
  "resolve-promise",
  "reject-promise",
];
const sourceCategories = [
  "babylon-bundle",
  "game-bundle",
  "app-bundle",
  "same-origin",
  "other-origin",
];
const gpuReasons = [
  "awaiting-readback",
  "ordered-readback",
  "unsupported",
  "timer-disabled",
  "no-submit",
  "no-records",
  "missing-pairs",
  "invalid-pairs",
  "pass-order",
  "readback-timeout",
  "epoch-changed",
  "capacity",
  "disposed",
];
export function diagnosticsBundlePath(value: unknown): string | null {
  return typeof value === "string" &&
    /^\/assets\/(?:babylon|game|index)-[A-Za-z0-9_-]{8}\.js$/.test(value)
    ? value
    : null;
}

// Only retain numeric observations from the contiguous engine frames ending
// at the hitch. Never convert absent or truncated coverage to a zero count.
function pipelineHistory(data: DiagnosticsData) {
  const history = objectData(data.pipelineHistory);
  const list = Array.isArray(history.frames) ? history.frames : [];
  const source = integer(data.sourceEngineFrameId);
  const frames = list.slice(-4).map(item => {
    const f = objectData(item);
    return {
      frameId: integer(f.frameId), fromMs: metric(f.fromMs), toMs: metric(f.toMs),
      generation: integer(f.generation), sync: integer(f.sync), async: integer(f.async), modules: integer(f.modules),
    };
  });
  const previous = objectData(data.previous);
  const complete = history.complete === true && list.length === 4 && source !== null &&
    integer(data.nextEngineFrameId) === source + 1 &&
    frames[3].fromMs === metric(previous.engineBeginMs) && frames[3].toMs === metric(previous.engineEndMs) &&
    frames.every((f, i) => f.frameId === source - 3 + i && f.generation !== null &&
      f.generation > 0 && f.generation === frames[0].generation &&
      f.fromMs !== null && f.toMs !== null && f.toMs >= f.fromMs &&
      (!i || f.fromMs >= frames[i - 1].toMs!) &&
      f.sync !== null && f.async !== null && f.modules !== null);
  // An owner code is optional. Only keep a whole, bounded group in an
  // otherwise valid history. Zero represents an explicitly unresolved draw.
  if (complete) {
    for (const [i, frame] of frames.entries()) {
      const codes = objectData(list[i]).syncOwners;
      if (validOwnerList(codes, frame.sync))
        Object.assign(frame, { syncOwners: codes });
    }
  }
  return { complete, frames };
}

/** Re-project free-text browser attribution on both sides of the wire. The
 * raw invoker can contain DOM IDs and user-selected element names or URLs. */
export function sanitizeDiagnosticsRecordData(kind: string, value: unknown): DiagnosticsData {
  const data = sanitizeDiagnosticsData(value);
  if (kind === "longtask")
    return {
      ...timingFields(data, ["startTime", "duration"]),
      endTime: endOf(data.startTime, data.duration),
    };
  if (kind === "long-animation-frame") {
    const rawScripts = Array.isArray(data.scripts) ? data.scripts : null;
    const scripts =
      rawScripts?.slice(0, 8).map((item) => {
        const s = objectData(item);
        return {
          ...timingFields(s, [
            "startTime",
            "duration",
            "executionStart",
            "pauseDuration",
            "forcedStyleAndLayoutDuration",
            "forcedStyleDuration",
            "forcedLayoutDuration",
          ]),
          endTime: endOf(s.startTime, s.duration),
          source: diagnosticsBundlePath(s.source),
          position: integer(s.position),
          sourceLine: integer(s.sourceLine),
          sourceColumn: integer(s.sourceColumn),
          sourceCategory: enumValue(s.sourceCategory, sourceCategories),
          invokerType: enumValue(s.invokerType, invokerTypes),
          invokerCategory: enumValue(s.invokerCategory, ["animation-frame", "timer"]),
          windowAttribution: enumValue(s.windowAttribution, [
            "self",
            "descendant",
            "ancestor",
            "same-page",
            "other",
          ]),
        };
      }) ?? null;
    const count =
      rawScripts === null ? null : Math.max(rawScripts.length, integer(data.scriptCount) ?? 0);
    return {
      ...timingFields(data, [
        "startTime",
        "duration",
        "renderStart",
        "styleAndLayoutStart",
        "firstUIEventTimestamp",
        "blockingDuration",
        "styleDuration",
        "layoutDuration",
        "paintTime",
        "presentationTime",
      ]),
      endTime: endOf(data.startTime, data.duration),
      scriptCount: count,
      omittedScripts: count === null ? null : count - scripts!.length,
      scripts,
    };
  }
  if (kind === "hitch-engine") {
    const previous = objectData(data.previous);
    const next = objectData(data.next);
    const gpu = objectData(data.gpu);
    const gameState = (v: unknown) => enumValue(v, ["running", "graphics-applying"]);
    return {
      schema: integer(data.schema),
      stage: enumValue(data.stage, ["detected", "gpu-update"]),
      rendererId: integer(data.rendererId),
      sourceEngineFrameId: integer(data.sourceEngineFrameId),
      nextEngineFrameId: integer(data.nextEngineFrameId),
      ...(data.pipelineHistory === undefined ? {} : { pipelineHistory: pipelineHistory(data) }),
      ...timingFields(data, [
        "intervalStartMs",
        "intervalEndMs",
        "intervalMs",
        "reportedAtMs",
        "afterGameMs",
        "afterEngineMs",
        "outsideRafMs",
      ]),
      previous:
        data.previous == null
          ? null
          : {
              ...timingFields(previous, [
                "rafStartMs",
                "rafEndMs",
                "engineBeginMs",
                "engineEndMs",
                "gameStartMs",
                "gameEndMs",
              ]),
              gameState: gameState(previous.gameState),
            },
      next:
        data.next == null
          ? null
          : {
              ...timingFields(next, ["rafStartMs", "engineBeginMs", "gameStartMs"]),
              gameState: gameState(next.gameState),
            },
      gpu:
        data.gpu == null
          ? null
          : {
              status: enumValue(gpu.status, ["pending", "ready", "partial", "unavailable"]),
              reason: enumValue(gpu.reason, gpuReasons),
              epoch: integer(gpu.epoch),
              submitIds: Array.isArray(gpu.submitIds)
                ? gpu.submitIds.slice(0, 4).map(integer)
                : null,
              hostSubmittedAtMs: Array.isArray(gpu.hostSubmittedAtMs)
                ? gpu.hostSubmittedAtMs.slice(0, 4).map(metric)
                : null,
              expectedPasses: integer(gpu.expectedPasses),
              receivedPasses: integer(gpu.receivedPasses),
              droppedPasses: integer(gpu.droppedPasses),
              ...(Array.isArray(gpu.pairs) ? {
                coverageComplete: gpu.pairs.length <= 16 && gpu.coverageComplete === true,
                validPairs: integer(gpu.validPairs),
                passSumMs: metric(gpu.passSumMs),
                passSpanMs: metric(gpu.passSpanMs),
                pairs: gpu.pairs.slice(0, 16).map(item => {
                  const p = objectData(item);
                  return {
                    submitId: integer(p.submitId),
                    passIndex: integer(p.passIndex),
                    scope: enumValue(p.scope, gpuPassScopes),
                    status: enumValue(p.status, gpuPairStates),
                    beginNs: timestampTicks(p.beginNs),
                    endNs: timestampTicks(p.endNs),
                    mapDeliveryMs: metric(p.mapDeliveryMs),
                  };
                }),
              } : {}),
              passes: Array.isArray(gpu.passes)
                ? gpu.passes.slice(0, 16).map((item) => {
                    const p = objectData(item);
                    return {
                      submitId: integer(p.submitId),
                      passIndex: integer(p.passIndex),
                      scope: enumValue(p.scope, gpuPassScopes),
                      ...timingFields(p, ["durationMs", "mapDeliveryMs"]),
                    };
                  })
                : null,
            },
    };
  }
  return data;
}

export function isDiagnosticsKind(kind: string): boolean {
  return safeKind.test(kind);
}

/** Reject malformed envelopes; defensively sanitize data received by the API. */
export function validateDiagnosticsBatch(
  value: unknown,
): DiagnosticsBatch | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const batch = value as Partial<DiagnosticsBatch>;
  if (
    batch.schemaVersion !== DIAGNOSTICS_SCHEMA_VERSION ||
    typeof batch.sessionId !== "string" ||
    !sessionIdPattern.test(batch.sessionId) ||
    !Number.isSafeInteger(batch.batchId) ||
    batch.batchId! < 0 ||
    !Array.isArray(batch.records) ||
    batch.records.length === 0 ||
    batch.records.length > MAX_DIAGNOSTICS_RECORDS
  )
    return null;
  const records: DiagnosticsRecord[] = [];
  let previousSeq = -1;
  try {
    if (diagnosticsByteLength(value) > MAX_DIAGNOSTICS_BATCH_BYTES) return null;
    for (const candidate of batch.records) {
      if (
        !candidate ||
        !Number.isSafeInteger(candidate.seq) ||
        candidate.seq <= previousSeq ||
        !Number.isFinite(candidate.atMs) ||
        candidate.atMs < 0 ||
        typeof candidate.kind !== "string" ||
        !isDiagnosticsKind(candidate.kind) ||
        !candidate.data ||
        typeof candidate.data !== "object" ||
        Array.isArray(candidate.data) ||
        diagnosticsByteLength(candidate) > MAX_DIAGNOSTICS_RECORD_BYTES
      )
        return null;
      previousSeq = candidate.seq;
      records.push({
        seq: candidate.seq,
        atMs: candidate.atMs,
        kind: candidate.kind,
        data: sanitizeDiagnosticsRecordData(candidate.kind, candidate.data),
      });
    }
  } catch {
    return null;
  }
  return {
    schemaVersion: DIAGNOSTICS_SCHEMA_VERSION,
    sessionId: batch.sessionId.toLowerCase(),
    batchId: batch.batchId!,
    records,
  };
}
