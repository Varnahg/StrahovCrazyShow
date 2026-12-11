import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createInterface } from "node:readline";

const LOG_NAME = /^([a-f0-9-]{36})(?:\.part-\d{4,})?\.jsonl$/;
const finite = (value) => typeof value === "number" && Number.isFinite(value);
const DETAIL_LIMIT = 200;
const THRESHOLDS = [50, 100, 250, 1000];
const frameValues = (data) => data.frameMs ?? data.frameIntervalsMs;
const foreground = (data) =>
  !["hidden", "transition"].includes(data.visibility) &&
  !data.afterVisibilityChange &&
  data.context?.visibility !== "hidden" &&
  data.context?.visible !== false;
// Identity changes retain transport evidence and its original connected time.
// The full event still belongs to lifecycle history and server-clock boundaries.
const isConnectionTransition = (kind, data) =>
  kind === "network-connected" ||
  kind === "network-connecting" ||
  kind === "network-disconnected" ||
  (kind === "network-left" && data.reason !== "identity-change");
// Exact frequency tables avoid retaining every raw interval twice and copying
// millions of samples for percentile sorting when reading retained 128 MiB logs.
function samples() {
  return { frequencies: new Map(), count: 0, total: 0 };
}
function addSample(stats, value) {
  stats.frequencies.set(value, (stats.frequencies.get(value) ?? 0) + 1);
  stats.count++;
  stats.total += value;
}
function distribution(stats) {
  const sorted = [...stats.frequencies].sort((a, b) => a[0] - b[0]);
  const quantile = (q) => {
    let count = 0;
    for (const [value, frequency] of sorted) {
      count += frequency;
      if (count >= Math.ceil(stats.count * q)) return value;
    }
    return null;
  };
  const thresholds = Object.fromEntries(
    THRESHOLDS.map((threshold) => [
      `atLeast${threshold}Ms`,
      sorted.reduce(
        (sum, [value, count]) => sum + (value >= threshold ? count : 0),
        0,
      ),
    ]),
  );
  return {
    frames: stats.count,
    averageFps: stats.total ? (1000 * stats.count) / stats.total : null,
    p50FrameMs: quantile(0.5),
    p95FrameMs: quantile(0.95),
    p99FrameMs: quantile(0.99),
    maxFrameMs: sorted.at(-1)?.[0] ?? null,
    thresholds,
  };
}
function retainLatest(list, record, limit = DETAIL_LIMIT) {
  // Normal append order needs no sort; tolerate out-of-order retained parts.
  const index =
    list.length && record.seq < list.at(-1).seq
      ? list.findIndex((item) => item.seq > record.seq)
      : -1;
  if (index < 0) list.push(record);
  else list.splice(index, 0, record);
  if (list.length > limit) list.shift();
}
const recordCost = (record) =>
  record.data.frameMs ??
  record.data.durationMs ??
  record.data.duration ??
  record.data.cpuMs ??
  0;
function retainWorst(list, record, limit = 30) {
  list.push(record);
  list.sort((a, b) => recordCost(b) - recordCost(a));
  if (list.length > limit) list.pop();
}

// Sum the union within the measured host interval. Browser observers can deliver
// overlapping entries late, and GPU durations are on a different clock.
function coveredMs(spans, from, to) {
  let end = from, total = 0;
  for (const [left, right] of spans.sort((a, b) => a[0] - b[0])) {
    const clipped = Math.min(to, right);
    total += Math.max(0, clipped - Math.max(end, left));
    end = Math.max(end, clipped);
  }
  return total;
}

// The browser callback includes the small wrapper around our instrumented rAF.
// Both independently timestamped edges must agree within half a millisecond.
const RAF_EDGE_TOLERANCE_MS = 0.5;
const orderedTimes = (...values) => values.every((v, i) =>
  finite(v) && v >= 0 && (i === 0 || v >= values[i - 1]));

function sourceRaf(observers, detection) {
  const previous = detection?.previous;
  const nextRaf = detection?.next?.rafStartMs;
  if (!Number.isSafeInteger(detection?.rendererId) || !Number.isSafeInteger(detection?.sourceEngineFrameId) ||
    !Number.isSafeInteger(detection?.nextEngineFrameId) || detection.nextEngineFrameId <= detection.sourceEngineFrameId ||
    !orderedTimes(previous?.rafStartMs, previous?.gameStartMs, previous?.gameEndMs,
    previous?.rafEndMs, nextRaf, detection?.next?.gameStartMs) ||
    previous.gameStartMs !== detection.intervalStartMs || detection.next.gameStartMs !== detection.intervalEndMs)
    return { status: "unavailable-host-boundaries", matches: 0 };
  const matches = [];
  let incompleteList = false;
  for (const o of observers) {
    if (o.kind !== "long-animation-frame" || o.end < previous.rafStartMs || o.start > previous.rafEndMs) continue;
    if (o.incompleteScriptList && o.start <= previous.rafStartMs && o.end >= previous.rafEndMs)
      incompleteList = true;
    for (const s of o.rafScripts) {
      if (Math.abs(s.start - previous.rafStartMs) <= RAF_EDGE_TOLERANCE_MS &&
          Math.abs(s.end - previous.rafEndMs) <= RAF_EDGE_TOLERANCE_MS &&
          o.start <= s.start && s.end <= o.end + RAF_EDGE_TOLERANCE_MS)
        matches.push({ o, s });
    }
  }
  if (incompleteList) return { status: "incomplete-script-list", matches: matches.length };
  if (matches.length !== 1)
    return { status: matches.length ? "ambiguous" : "no-source-match", matches: matches.length };
  const [{ o, s }] = matches;
  const paint = o.paintTime, present = o.presentationTime;
  const hasPaint = orderedTimes(Math.max(0, o.end - RAF_EDGE_TOLERANCE_MS), paint);
  const hasPresentation = hasPaint && orderedTimes(paint, present);
  return {
    status: "matched", matches: 1, seq: o.seq, source: s.source, position: s.position,
    startMs: s.start, endMs: s.end, loafStartMs: o.start, loafEndMs: o.end,
    paintMs: finite(paint) ? paint : null, presentationMs: finite(present) ? present : null,
    presentationStatus: !finite(paint) || !finite(present) ? "unavailable" :
      !hasPresentation ? "inconsistent-times" :
      present > nextRaf ? "reported-after-next-raf" : "reported-by-next-raf",
    paintToPresentationMs: hasPresentation ? present - paint : null,
    presentationMinusNextRafMs: hasPresentation ? present - nextRaf : null,
  };
}

function drivingConditions(record, from, to, timeline) {
  const { data } = record;
  const { states, settings, benchmarks } = timeline;
  const state = states.findLast(e => e.atMs <= from);
  const stateChange = states.some(e => e.atMs > from && e.atMs <= to &&
    (e.focused !== true || e.visibility !== "visible" || state?.focused !== true));
  const settingsChange = settings.some(time => time >= from && time <= to);
  const prev = data.previousContext?.rendering, now = data.context?.rendering;
  const stableSettings = typeof now?.graphicsApplying !== "boolean" || !prev ||
    typeof now.quality !== "string" || !finite(now.renderScale) ? null :
    !settingsChange && prev.graphicsApplying === false && now.graphicsApplying === false &&
    Number.isSafeInteger(now.settingsRevision) && prev.settingsRevision === now.settingsRevision &&
    prev.quality === now.quality && prev.renderScale === now.renderScale;
  const focused = state?.focused === true && state.visibility === "visible" && !stateChange;
  const benchmark = benchmarks.findLast(e => e.atMs <= to);
  const benchmarkPossible = benchmark?.active === true || benchmarks.some(e => e.atMs >= from && e.atMs <= to);
  const scope = stateChange || state?.focused === false || state?.visibility === "hidden" ||
    stableSettings === false || settingsChange || benchmarkPossible ? "excluded-focus-settings-or-benchmark" :
    focused && stableSettings === true && !timeline.incomplete ? "focused-stable" : "unknown";
  return { scope, documentFocusedAtStart: state?.focused ?? null, visibilityAtStart: state?.visibility ?? null,
    focusOrVisibilityChanged: state ? stateChange : null, stableSettings, settingsChange, benchmarkPossible,
    quality: now?.quality ?? null, renderScale: now?.renderScale ?? null,
    resolution: data.context?.renderResolution ?? null, speed: data.context?.speed ?? null };
}

function gapNetwork(events, from, to) {
  if (!orderedTimes(from, to)) return null;
  const inside = time => finite(time) && time > from && time < to;
  const hits = events.filter(e => inside(e.callbackMs) || inside(e.reconcileMs) || inside(e.rttAtMs));
  return { observed: hits.length, events: hits.slice(0, 16).map(e => ({ ...e,
    callbackInside: inside(e.callbackMs), reconcileInside: inside(e.reconcileMs), rttInside: inside(e.rttAtMs) })),
    omitted: Math.max(0, hits.length - 16) };
}

function gpuClockEvidence(gpu) {
  if (!Array.isArray(gpu?.pairs)) return null; // Legacy duration-only receipt.
  const pairs = gpu.pairs;
  const ticks = value => typeof value === "string" && /^\d{1,20}$/.test(value) &&
    BigInt(value) <= 18446744073709551615n ? BigInt(value) : null;
  const ids = new Set(), passes = [];
  let validPairs = 0;
  if (!pairs.length && gpu.coverageComplete !== true && gpu.passSumMs == null && gpu.passSpanMs == null)
    return { status: gpu.status === "pending" ? "pending" : "unavailable", rawPairs: 0, passSumMs: null, passSpanMs: null };
  if (pairs.length > 16 || !Array.isArray(gpu.submitIds) || !Number.isSafeInteger(gpu.epoch)) return { status: "inconsistent" };
  for (const p of pairs) {
    if (!p || !gpu.submitIds.includes(p.submitId) || !["main","rtt","compute","frame","other"].includes(p.scope) ||
        !(Number.isSafeInteger(p.passIndex) && p.passIndex >= 0 || p.passIndex === null && p.scope === "frame"))
      return { status: "inconsistent" };
    const id = [p.submitId, p.scope, p.passIndex].join("/");
    if (ids.has(id)) return { status: "inconsistent" };
    ids.add(id);
    const begin = ticks(p.beginNs);
    const end = ticks(p.endNs);
    if ((p.beginNs != null && begin === null) || (p.endNs != null && end === null)) return { status: "inconsistent" };
    const status = begin === null || end === null ? "unavailable" :
      begin === 0n ? (end === 0n ? "zero-both" : "zero-begin") :
      end === 0n ? "zero-end" : end < begin ? "inverted" : end === begin ? "equal" :
      end - begin > BigInt(Number.MAX_SAFE_INTEGER) ? "unsafe-duration" : "positive";
    if (p.status !== status) return { status: "inconsistent" };
    const valid = status === "equal" || status === "positive";
    if (valid) validPairs++;
    if (p.scope !== "frame") {
      const historical = status === "unavailable" && Array.isArray(gpu.passes) ? gpu.passes.find(s =>
        s?.scope === p.scope && s.submitId === p.submitId && s.passIndex === p.passIndex) : null;
      passes.push({ begin, end, ms: valid ? Number(end - begin) / 1e6 :
        finite(historical?.durationMs) && historical.durationMs > 0 ? historical.durationMs : null });
    }
  }
  if (gpu.validPairs !== validPairs) return { status: "inconsistent" };
  const complete = gpu.coverageComplete === true && pairs.length > 0 && pairs.length === gpu.expectedPasses &&
    gpu.droppedPasses === 0 && pairs.every(p => p.status !== "unavailable");
  const measured = passes.filter(p => p.ms !== null);
  const sum = measured.reduce((total, pass) => total + pass.ms, 0);
  const spanNs = complete && passes.length && validPairs === pairs.length &&
    passes.every((p, i) => !i || p.begin >= passes[i - 1].end) ? passes.at(-1).end - passes[0].begin : null;
  const span = typeof spanNs === "bigint" && spanNs <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(spanNs) / 1e6 : null;
  const same = (v, expected) => finite(v) && finite(expected) &&
    Math.abs(v - expected) <= Math.max(1e-8, Math.abs(expected) * 1e-12);
  const passSumMs = measured.length && same(gpu.passSumMs, sum) ? gpu.passSumMs : null;
  const passSpanMs = same(gpu.passSpanMs, span) ? gpu.passSpanMs : null;
  const inconsistent = (gpu.passSumMs != null && passSumMs === null) ||
    (gpu.passSpanMs != null && passSpanMs === null) || (gpu.coverageComplete === true && !complete);
  return { status: inconsistent ? "inconsistent" : complete ? "all-pairs-reported" : "partial",
    rawPairs: pairs.length, validPairs, passSumMs, passSpanMs };
}

// The pinned timer starts mapAsync synchronously inside submitted(), before the
// previous engine frame ends. Use host timestamps for this conservative bound.
function lastReadbackBound(detection, gpu, clock) {
  if (gpu?.status !== "ready" || gpu.reason !== "ordered-readback" ||
      clock?.status !== "all-pairs-reported" || !clock.rawPairs || clock.validPairs !== clock.rawPairs)
    return null;
  const { engineBeginMs, engineEndMs, gameEndMs, rafEndMs } = detection.previous;
  const nextRaf = detection.next.rafStartMs;
  const ids = gpu.submitIds;
  const times = gpu.hostSubmittedAtMs;
  if (!Array.isArray(times) || !ids.length || times.length !== ids.length ||
      !ids.every((id, i) => Number.isSafeInteger(id) && id > 0 && (!i || id > ids[i - 1])) ||
      !orderedTimes(engineBeginMs, ...times, engineEndMs, rafEndMs, nextRaf) ||
      !orderedTimes(gameEndMs, engineEndMs) || !Array.isArray(gpu.passes)) return null;
  const lastId = ids.at(-1);
  let delay = null;
  for (const pair of gpu.pairs) {
    if (pair.submitId !== lastId || pair.mapDeliveryMs == null) continue;
    if (!finite(pair.mapDeliveryMs) || pair.mapDeliveryMs < 0 ||
      (delay !== null && delay !== pair.mapDeliveryMs)) return null;
    delay = pair.mapDeliveryMs;
  }
  // Duration-only receipts are available for positive pairs on older monitors.
  for (const receipt of gpu.passes) {
    if (receipt?.submitId !== lastId) continue;
    const pair = gpu.pairs.find(p => p.submitId === lastId && p.status === "positive" &&
      p.scope === receipt.scope && p.passIndex === receipt.passIndex);
    if (!pair || !finite(receipt.mapDeliveryMs) || receipt.mapDeliveryMs < 0 ||
      Number(BigInt(pair.endNs) - BigInt(pair.beginNs)) / 1e6 !== receipt.durationMs ||
      (delay !== null && delay !== receipt.mapDeliveryMs)) return null;
    delay = receipt.mapDeliveryMs;
  }
  if (delay === null) return null;
  const latestDeliveryMs = engineEndMs + delay;
  return { lastSubmitId: lastId, mapDeliveryMs: delay, latestDeliveryMs,
    waitAfterReadbackAtLeastMs: Math.max(0, nextRaf - latestDeliveryMs) };
}

function describeDrivingHitch(record, engineEvents, observers, capabilities, treeSpans, timeline) {
  const { data } = record;
  const from = data.previousFrame.frameStartedAtMs, to = data.intervalEndMs;
  const measured = data.previousFrame.callbackCpuMs;
  const cpu = finite(measured) && measured >= 0 && measured <= to - from ? measured : null;
  const after = cpu === null ? null : from + cpu;
  const matches = (engineEvents.get(to) ?? []).filter(e => e.intervalStartMs === from);
  const detections = matches.filter(e => e.stage === "detected");
  const detection = detections.length === 1 ? detections[0] : null;
  const hasFrameKey = detection?.rendererId != null && Number.isSafeInteger(detection.sourceEngineFrameId);
  const updates = hasFrameKey ? matches.filter(e => e.stage === "gpu-update" &&
    e.rendererId === detection.rendererId && e.sourceEngineFrameId === detection.sourceEngineFrameId &&
    e.nextEngineFrameId === detection.nextEngineFrameId) : [];
  const update = updates.length === 1 ? updates[0] : null;
  const identityConflict = update && detection.gpu && update.gpu && (
    (finite(detection.gpu.epoch) && finite(update.gpu.epoch) && detection.gpu.epoch !== update.gpu.epoch) ||
    (Array.isArray(detection.gpu.submitIds) && Array.isArray(update.gpu.submitIds) &&
      (detection.gpu.submitIds.length !== update.gpu.submitIds.length ||
       detection.gpu.submitIds.some((id,i) => update.gpu.submitIds[i] !== id))) ||
    (update.previous && detection.previous && ["rafStartMs","rafEndMs","gameStartMs","gameEndMs"].some(key =>
      update.previous[key] !== detection.previous[key])));
  const overlapping = after === null ? [] : observers.filter(o => o.end > after && o.start < to);
  const tasks = overlapping.filter(o => o.kind === "longtask");
  const animations = overlapping.filter(o => o.kind === "long-animation-frame");
  const scripts = animations.flatMap(o => o.scripts);
  const gpu = identityConflict || updates.length > 1 ? null : update?.gpu ?? detection?.gpu ?? null;
  const submits = Array.isArray(gpu?.hostSubmittedAtMs) &&
    (!Array.isArray(gpu.submitIds) || gpu.hostSubmittedAtMs.length === gpu.submitIds.length) &&
    gpu.hostSubmittedAtMs.every(finite)
    ? gpu.hostSubmittedAtMs : [];
  const lastSubmit = submits.length ? Math.max(...submits) : null;
  const nextRaf = detection?.next?.rafStartMs;
  const passTimes = Array.isArray(gpu?.passes) ? gpu.passes.map(p => p?.durationMs).filter(finite) : [];
  const source = sourceRaf(observers, detection);
  const previous = detection?.previous;
  const previousRafEnd = detection?.previous?.rafEndMs;
  const validHost = orderedTimes(previous?.rafStartMs, from, previous?.gameEndMs, previousRafEnd, nextRaf, to) &&
    previous.gameStartMs === from && detection?.next?.gameStartMs === to;
  const outsideRafMs = validHost ? nextRaf - previousRafEnd : null;
  const hostSegments = validHost ? {
    gameMs: previous.gameEndMs - from, gameEndToRafEndMs: previousRafEnd - previous.gameEndMs,
    rafEndToNextRafMs: outsideRafMs, nextRafToGameMs: to - nextRaf,
  } : null;
  const conditions = drivingConditions(record, from, to, timeline);
  const contradictoryCpu = hostSegments && cpu !== null && Math.abs(hostSegments.gameMs - cpu) > RAF_EDGE_TOLERANCE_MS;
  const hostTiming = contradictoryCpu ? "conflicting-host-boundaries" :
    finite(outsideRafMs) && outsideRafMs > (to-from)/2 ? "mostly-outside-raf" :
    (hostSegments?.gameMs ?? cpu) > (to-from)/2 ? "mostly-previous-game-callback" :
    outsideRafMs !== null && cpu !== null ? "mixed" : "unavailable";
  const gpuClock = gpuClockEvidence(gpu);
  const deliveryBound = validHost && update && !identityConflict
    ? lastReadbackBound(detection, gpu, gpuClock) : null;
  const gpuSpanScope = gpuClock?.status === "all-pairs-reported" && finite(gpuClock.passSpanMs) ?
    gpuClock.passSpanMs > (to-from)/2 ? "span-over-half-host-interval" : "span-at-most-half-host-interval" :
    "unavailable";
  return {
    seq: record.seq, fromMs: from, toMs: to, intervalMs: to - from, previousCallbackMs: cpu,
    afterCallbackMs: after === null ? null : to - after,
    afterEngineMs: finite(detection?.afterEngineMs) ? detection.afterEngineMs : null,
    sourceEngineFrameId: detection?.sourceEngineFrameId ?? null,
    conditions, hostTiming, hostSegments, outsideRafMs, sourceRaf: source,
    engineMatch: identityConflict ? "conflicting-gpu-identity" : detections.length > 1 || updates.length > 1 ? "ambiguous" :
      detection ? "matched" : "unavailable",
    gpuClock, gpuSpanScope, deliveryBound,
    networkInRafGap: validHost ? gapNetwork(timeline.network, previousRafEnd, nextRaf) : null,
    reportedLongTasksInRafGapMs: validHost && capabilities?.longtask === true ?
      coveredMs(observers.filter(o => o.kind === "longtask").map(o => [o.start,o.end]), previousRafEnd, nextRaf) : null,
    gpu, eventLoop: data.eventLoop ?? null,
    lastObservedSubmitToNextRafMs: lastSubmit !== null && finite(nextRaf) && nextRaf >= lastSubmit ? nextRaf - lastSubmit : null,
    longestMeasuredGpuPassMs: passTimes.length ? Math.max(...passTimes) : null,
    observedMainTreePrepareMs: after !== null && treeSpans.length
      ? coveredMs(treeSpans.filter(s => !s.worker && s.end > after && s.start < to).map(s => [s.start, s.end]), after, to) : null,
    // No reported long task has different meaning from an unavailable observer.
    reportedLongTaskMs: after !== null && capabilities?.longtask === true
      ? coveredMs(tasks.map(o => [o.start, o.end]), after, to) : null,
    timedScriptSpanMs: after !== null && scripts.length
      ? coveredMs(scripts, after, to) : null,
    renderStartsMs: animations.map(o => o.renderStart).filter(t => finite(t) && t >= after && t <= to),
  };
}

const CLOCK_TIMINGS = ["elapsedMs", "cpuMs", "elapsedMaxMs", "cpuMaxMs"];
const CLOCK_BOUNDARIES = new Set([
  "session-start",
  "session-end",
  "game-start",
  "game-dispose",
  "game-disposed",
  "game-end",
  "mode-change",
  "network-connecting",
  "network-connected",
  "network-disconnected",
  "network-left",
]);
const nonnegative = (value) => finite(value) && value >= 0;

// Only scalar evidence is retained. Game contexts can contain large inventories
// and unrelated private metadata; the offline clock summary does not need them.
function clockEvidence(record) {
  const { seq, atMs, kind, data } = record;
  if (CLOCK_BOUNDARIES.has(kind) || kind === "recording-gap")
    return { seq, atMs, type: kind === "recording-gap" ? "gap" : "boundary" };
  if (kind !== "frame-window") return null;
  const clock = data.context?.network?.server?.clock;
  if (clock == null) return { seq, atMs, type: "missing" };
  const contextAtMs = data.contextAtMs;
  if (
    typeof clock !== "object" ||
    Array.isArray(clock) ||
    !nonnegative(contextAtMs) ||
    contextAtMs > atMs + 1 ||
    !Number.isSafeInteger(clock.callbacks) ||
    clock.callbacks < 0 ||
    !nonnegative(clock.droppedTotalMs)
  )
    return { seq, atMs, type: "invalid" };
  const values = [
    clock.callbacks,
    clock.droppedTotalMs,
    ...CLOCK_TIMINGS.map((key) =>
      nonnegative(clock[key]) ? clock[key] : null,
    ),
  ];
  return {
    seq,
    atMs,
    contextAtMs,
    type: "sample",
    values,
    signature: JSON.stringify(values),
  };
}

function emptyServerClock() {
  return {
    status: "unavailable",
    scope:
      "Observed counter increments between comparable retained server-clock snapshots; not a full-session total. Each segment's first value is a baseline, not observed work. The sum is a lower bound only assuming counter continuity inside those segments. No server-instance ID is recorded: an unobserved restart may be undetectable. Unsampled start/end, gaps and callback peaks remain unknown. Room clock counters are separate from player queue counters and recovery events.",
    samples: 0,
    comparableIntervals: 0,
    observed: { callbacks: null, droppedMs: null },
    sampledCurrentMaxMs: { elapsed: null, cpu: null },
    reportedLifetimeMaxMs: { elapsed: null, cpu: null },
    diagnostics: {
      ambiguousLog: false,
      ambiguousSequences: 0,
      duplicateContexts: 0,
      conflictingContexts: 0,
      missingSamples: 0,
      invalidSamples: 0,
      unavailableTimingValues: 0,
      staleContexts: 0,
      counterResets: 0,
      clockConflicts: 0,
      sequenceGaps: 0,
      recordingGaps: 0,
      lifecycleBoundaries: 0,
      numericOverflows: 0,
    },
    segments: [],
    omittedSegments: 0,
  };
}

function summarizeServerClock(ordered, evidence, ambiguous, ambiguousLog) {
  const result = emptyServerClock();
  result.diagnostics.ambiguousLog = !!ambiguousLog;
  // The legacy reader intentionally retains its original first-delivery result
  // and integrity warning. No new clock conclusion may depend on which corrupt
  // batch/session copy happened to be read first.
  if (ambiguousLog) return result;
  const contexts = new Map(),
    conflicts = new Set();
  for (const [seq, sample] of evidence) {
    if (ambiguous.has(seq) || sample.type !== "sample") continue;
    const existing = contexts.get(sample.contextAtMs);
    if (existing) {
      if (existing.signature !== sample.signature)
        conflicts.add(sample.contextAtMs);
      existing.latestAtMs = Math.max(existing.latestAtMs, sample.atMs);
    } else
      contexts.set(sample.contextAtMs, {
        signature: sample.signature,
        latestAtMs: sample.atMs,
      });
  }
  result.diagnostics.conflictingContexts = conflicts.size;
  const seenContexts = new Set();
  let previousSeq = -1,
    lastContextAt = -Infinity,
    boundaryAt = -Infinity;
  let previous = null,
    segment = null,
    callbacks = 0,
    droppedMs = 0;
  const finish = () => {
    if (segment) {
      if (result.segments.length < DETAIL_LIMIT) result.segments.push(segment);
      else result.omittedSegments++;
    }
    segment = null;
    previous = null;
  };
  const barrier = (atMs) => {
    boundaryAt = Math.max(boundaryAt, atMs);
    finish();
  };
  const endpoint = (sample) => ({
    callbacks: sample.values[0],
    droppedTotalMs: sample.values[1],
  });
  const start = (sample) => {
    previous = sample;
    segment = {
      fromSeq: sample.seq,
      toSeq: sample.seq,
      fromContextAtMs: sample.contextAtMs,
      toContextAtMs: sample.contextAtMs,
      baseline: endpoint(sample),
      last: endpoint(sample),
      intervals: 0,
      callbacksDelta: 0,
      droppedMsDelta: 0,
    };
  };
  for (const [seq, atMs] of ordered) {
    if (seq > previousSeq + 1) {
      result.diagnostics.sequenceGaps++;
      // The missing event's time is unknown. Conservatively require a sample
      // no older than the first retained delivery after the gap.
      barrier(ambiguous.get(seq) ?? atMs);
    }
    previousSeq = seq;
    if (ambiguous.has(seq)) {
      result.diagnostics.ambiguousSequences++;
      barrier(ambiguous.get(seq));
      continue;
    }
    const sample = evidence.get(seq);
    if (!sample) continue;
    if (sample.type === "boundary" || sample.type === "gap") {
      result.diagnostics[
        sample.type === "gap" ? "recordingGaps" : "lifecycleBoundaries"
      ]++;
      barrier(sample.atMs);
      continue;
    }
    if (sample.type === "missing" || sample.type === "invalid") {
      result.diagnostics[
        sample.type === "missing" ? "missingSamples" : "invalidSamples"
      ]++;
      barrier(sample.atMs);
      continue;
    }
    if (conflicts.has(sample.contextAtMs)) {
      barrier(contexts.get(sample.contextAtMs).latestAtMs);
      continue;
    }
    if (sample.contextAtMs < boundaryAt || sample.contextAtMs < lastContextAt) {
      result.diagnostics.staleContexts++;
      // A rejected stale delivery is not a new lifecycle boundary. Moving the
      // boundary to every flush would indefinitely reject normally lagged data.
      finish();
      continue;
    }
    if (seenContexts.has(sample.contextAtMs)) {
      result.diagnostics.duplicateContexts++;
      continue;
    }
    seenContexts.add(sample.contextAtMs);
    lastContextAt = sample.contextAtMs;
    if (
      previous &&
      sample.values[0] === previous.values[0] &&
      sample.signature !== previous.signature
    ) {
      result.diagnostics.clockConflicts++;
      barrier(sample.atMs);
      continue;
    }
    result.samples++;
    result.diagnostics.unavailableTimingValues += sample.values
      .slice(2)
      .filter((value) => value === null).length;
    for (const [name, offset] of [
      ["sampledCurrentMaxMs", 2],
      ["reportedLifetimeMaxMs", 4],
    ])
      for (const [key, index] of [
        ["elapsed", offset],
        ["cpu", offset + 1],
      ])
        if (sample.values[index] !== null)
          result[name][key] = Math.max(
            result[name][key] ?? 0,
            sample.values[index],
          );
    if (
      previous &&
      (sample.values[0] < previous.values[0] ||
        sample.values[1] < previous.values[1])
    ) {
      result.diagnostics.counterResets++;
      finish();
    }
    if (!previous) {
      start(sample);
      continue;
    }
    // Re-sampling one cached authority is not a fresh server-clock endpoint.
    if (sample.values[0] === previous.values[0]) continue;
    const callbackDelta = sample.values[0] - previous.values[0];
    const droppedDelta = sample.values[1] - previous.values[1];
    if (
      !Number.isSafeInteger(callbacks + callbackDelta) ||
      !finite(droppedMs + droppedDelta)
    ) {
      result.diagnostics.numericOverflows++;
    } else {
      callbacks += callbackDelta;
      droppedMs += droppedDelta;
    }
    result.comparableIntervals++;
    segment.toSeq = sample.seq;
    segment.toContextAtMs = sample.contextAtMs;
    segment.last = endpoint(sample);
    segment.intervals++;
    segment.callbacksDelta = sample.values[0] - segment.baseline.callbacks;
    segment.droppedMsDelta = sample.values[1] - segment.baseline.droppedTotalMs;
    previous = sample;
  }
  finish();
  if (result.comparableIntervals && !result.diagnostics.numericOverflows) {
    result.status = "observed-intervals";
    result.observed = { callbacks, droppedMs };
  }
  return result;
}

/** Read only. Broken/incomplete lines remain on disk and are reported rather
 * than silently making a failed or interrupted session look successful. */
export async function summarizeDiagnosticFiles(files) {
  const sequenceTimes = new Map(),
    batches = new Map(),
    sources = new Map();
  const serverClockEvidence = new Map(),
    ambiguousClockSequences = new Map();
  let ambiguousClockLog = false;
  const warnings = new Set();
  const drivingHitches = [], engineByIntervalEnd = new Map(), browserSpans = [], treeSpans = [];
  const drivingTimeline = { states: [], settings: [], benchmarks: [], network: [], incomplete: false };
  let eligibleDrivingDetails = 0;
  let browserCapabilities = null;
  let omittedWarnings = 0;
  const warn = (message) => {
    if (warnings.has(message)) return;
    if (warnings.size < DETAIL_LIMIT) warnings.add(message);
    else omittedWarnings++;
  };
  const allFrames = samples(),
    foregroundFrames = samples(),
    excludedFrames = samples(),
    correctionDistances = samples();
  const errors = [],
    hitches = [],
    observerEntries = [],
    frameHitches = [],
    changes = [],
    gaps = [],
    lifecycle = [],
    actions = [];
  const kinds = Object.create(null),
    connectionEvents = [],
    connectionSamples = [];
  const counts = {
    errors: 0,
    hitches: 0,
    changes: 0,
    gaps: 0,
    lifecycle: 0,
    actions: 0,
  };
  const network = {
    inputOverflowEvents: 0,
    droppedInputsAtLeast: 0,
    overflowsWithoutDropCount: 0,
    correctionEvents: 0,
    hardCorrectionEvents: 0,
    hardCorrectionsDuringModeChange: 0,
    hardCorrectionsDuringRespawn: 0,
    resyncEvents: 0,
    resyncsWithoutReason: 0,
    resyncsWithZeroDistance: 0,
    correctionsWithoutDistance: 0,
    resyncReasons: Object.create(null),
    inconsistentConnectionWindows: 0,
  };
  let sessionId = null,
    receivedFromUTC = null,
    receivedToUTC = null,
    policy = null,
    integrityIssues = 0,
    cleanPagehide = false;
  for (const file of files) {
    let lineNumber = 0;
    const lines = createInterface({
      input: createReadStream(file),
      crlfDelay: Infinity,
    });
    for await (const line of lines) {
      lineNumber++;
      if (!line.trim()) continue;
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        integrityIssues++;
        warn(
          `${basename(file)}:${lineNumber}: malformed or truncated JSON line`,
        );
        continue;
      }
      if (!row || typeof row !== "object") {
        integrityIssues++;
        warn(`${basename(file)}:${lineNumber}: invalid log entry`);
        continue;
      }
      if (row.type === "session-log") {
        policy ??= row.policy ?? null;
        if (row.part > 0)
          warn(
            `Rotated log part ${row.part}; older parts may have expired under retention.`,
          );
        if (row.retentionRemovedFiles > 0)
          warn(
            `Collector had removed ${row.retentionRemovedFiles} old log files under retention.`,
          );
        continue;
      }
      if (row.type !== "batch" || !Array.isArray(row.records)) {
        integrityIssues++;
        warn(`${basename(file)}:${lineNumber}: unknown log entry`);
        continue;
      }
      if (sessionId && row.sessionId !== sessionId) {
        ambiguousClockLog = true;
        integrityIssues++;
        warn(`${basename(file)}:${lineNumber}: mixed session ignored`);
        continue;
      }
      sessionId = row.sessionId;
      if (batches.has(row.batchId)) {
        if (batches.get(row.batchId) !== row.digest) {
          ambiguousClockLog = true;
          integrityIssues++;
          warn(`Conflicting duplicate batch ${row.batchId}`);
        }
        continue;
      }
      batches.set(row.batchId, row.digest);
      if (row.source?.contentSha256)
        sources.set(row.source.contentSha256, row.source);
      if (typeof row.receivedAtUTC === "string") {
        receivedFromUTC =
          receivedFromUTC && receivedFromUTC < row.receivedAtUTC
            ? receivedFromUTC
            : row.receivedAtUTC;
        receivedToUTC =
          receivedToUTC && receivedToUTC > row.receivedAtUTC
            ? receivedToUTC
            : row.receivedAtUTC;
      }
      for (const record of row.records) {
        if (
          !Number.isSafeInteger(record?.seq) ||
          record.seq < 0 ||
          !finite(record.atMs) ||
          typeof record.kind !== "string" ||
          !record.data ||
          typeof record.data !== "object"
        ) {
          integrityIssues++;
          warn(`Batch ${row.batchId}: invalid record ignored`);
          continue;
        }
        if (sequenceTimes.has(record.seq)) {
          ambiguousClockSequences.set(
            record.seq,
            Math.max(
              ambiguousClockSequences.get(record.seq) ??
                sequenceTimes.get(record.seq),
              record.atMs,
            ),
          );
          integrityIssues++;
          warn(`Duplicate record sequence ${record.seq}`);
          continue;
        }
        sequenceTimes.set(record.seq, record.atMs);
        const clock = clockEvidence(record);
        if (clock) serverClockEvidence.set(record.seq, clock);
        kinds[record.kind] = (kinds[record.kind] ?? 0) + 1;
        const { data, kind } = record;
        if (kind === "browser-capabilities") browserCapabilities = data;
        if (kind === "browser-state") drivingTimeline.states.push({
          atMs: record.atMs, visibility: data.visibility, focused: data.focused,
        });
        if (kind === "visual-settings-request" || kind === "visual-settings-transition")
          drivingTimeline.settings.push(record.atMs);
        if (kind === "benchmark-start" || kind === "engine-frame-profile" && data.stage === "benchmark-end")
          drivingTimeline.benchmarks.push({ atMs: record.atMs, active: kind === "benchmark-start" });
        if (kind === "network-correction" && data.delivery) drivingTimeline.network.push({
          seq: record.seq, kind, callbackMs: data.delivery.callbackReceivedAtMs ?? null,
          reconcileMs: data.delivery.reconcileStartedAtMs ?? null, metres: data.correctionMetres ?? null,
          resync: data.resync ?? null, supersededOrdinary: data.delivery.supersededOrdinary ?? null,
        });
        if (kind === "network-round-trip" && finite(data.measuredAt)) drivingTimeline.network.push({
          seq: record.seq, kind, rttAtMs: data.measuredAt, rawRoundTripMs: data.rawRoundTripMs ?? null,
          contaminated: data.contaminated ?? null,
        });
        if (kind === "tree-detail-prepared" && typeof data.worker === "boolean" &&
            finite(data.prepareStartedAtMs) && finite(data.prepareMs) && data.prepareMs >= 0)
          treeSpans.push({ worker: data.worker, start: data.prepareStartedAtMs, end: data.prepareStartedAtMs + data.prepareMs });
        if (kind === "hitch-engine" && finite(data.intervalEndMs)) {
          const events = engineByIntervalEnd.get(data.intervalEndMs) ?? [];
          events.push(data);
          engineByIntervalEnd.set(data.intervalEndMs, events);
        }
        if ((kind === "longtask" || kind === "long-animation-frame") &&
            finite(data.startTime) && finite(data.duration) && data.duration >= 0) {
          const timedScripts = Array.isArray(data.scripts) ? data.scripts.filter(s =>
            finite(s?.startTime) && finite(s.duration) && s.duration >= 0) : [];
          const scripts = timedScripts.map(s => [s.startTime, s.startTime + s.duration]);
          const rafScripts = timedScripts.filter(s => s.invokerCategory === "animation-frame" &&
            s.invokerType === "user-callback" && s.windowAttribution === "self" &&
            s.sourceCategory === "babylon-bundle" && typeof s.source === "string" &&
            /^\/assets\/babylon-[A-Za-z0-9_-]{8}\.js$/.test(s.source) &&
            Number.isSafeInteger(s.position) && s.position >= 0 &&
            (s.endTime == null || Math.abs(s.startTime + s.duration - s.endTime) <= 1e-6)
          ).map(s => ({ source: s.source, position: s.position, start: s.startTime, end: s.startTime + s.duration }));
          browserSpans.push({ kind, seq: record.seq, start: data.startTime, end: data.startTime + data.duration,
            renderStart: data.renderStart, paintTime: data.paintTime, presentationTime: data.presentationTime,
            incompleteScriptList: !Array.isArray(data.scripts) || data.omittedScripts > 0 ||
              Number.isInteger(data.scriptCount) && data.scriptCount !== data.scripts.length,
            scripts, rafScripts });
        }
        if (kind === "frame-hitch" && data.visibility === "visible" && foreground(data) &&
            data.context?.vehicle && Math.abs(data.context.speed) >= 1 && data.frameMs >= 100 &&
            finite(data.previousFrame?.frameStartedAtMs) && finite(data.intervalEndMs) &&
            data.intervalEndMs > data.previousFrame.frameStartedAtMs) {
          eligibleDrivingDetails++;
          retainWorst(drivingHitches, record, 12);
        }
        if (kind === "frame-window") {
          const values = frameValues(data);
          if (Array.isArray(values)) {
            const visible = foreground(data);
            for (const value of values) {
              if (!finite(value) || value <= 0) continue;
              addSample(allFrames, value);
              addSample(visible ? foregroundFrames : excludedFrames, value);
            }
          }
          if (data.context?.mode === "multiplayer" && data.context.connection)
            connectionSamples.push({
              seq: record.seq,
              connection: data.context.connection,
              atMs: finite(data.contextAtMs) ? data.contextAtMs : record.atMs,
            });
        }
        if (
          /error|rejection|context-lost/.test(kind) ||
          (kind === "resource-timing" &&
            finite(data.responseStatus) &&
            data.responseStatus >= 400)
        ) {
          counts.errors++;
          retainLatest(errors, record);
        }
        if (/hitch|longtask|long-animation-frame/.test(kind)) {
          counts.hitches++;
          retainWorst(hitches, record);
          if (kind === "frame-hitch" && foreground(data))
            retainWorst(frameHitches, record);
          if (kind === "longtask" || kind === "long-animation-frame")
            retainWorst(observerEntries, record);
        }
        if (
          /setting|quality|lighting|weather|resize|resolution|camera|vehicle|ui-panel|ui-state|avatar-change/.test(
            kind,
          )
        ) {
          counts.changes++;
          retainLatest(changes, record);
        }
        if (/gap/.test(kind)) {
          counts.gaps++;
          retainLatest(gaps, record);
        }
        if (
          /session|game-|connection|network|visibility|browser-state|^action$|^mode-change$|^pagehide$/.test(
            kind,
          )
        ) {
          counts.lifecycle++;
          retainLatest(lifecycle, record);
        }
        if (kind === "action") {
          counts.actions++;
          retainLatest(actions, record);
        }
        if (isConnectionTransition(kind, data))
          connectionEvents.push({
            seq: record.seq,
            atMs: record.atMs,
            connected: kind === "network-connected",
          });
        if (kind === "network-input-overflow") {
          network.inputOverflowEvents++;
          const dropped = data.droppedInputs ?? data.queued;
          if (finite(dropped) && dropped >= 0)
            network.droppedInputsAtLeast += dropped;
          else network.overflowsWithoutDropCount++;
        }
        if (kind === "network-correction") {
          network.correctionEvents++;
          const distance = data.correctionMetres;
          if (!finite(distance) || distance < 0)
            network.correctionsWithoutDistance++;
          if (data.resync) {
            network.resyncEvents++;
            if (distance === 0) network.resyncsWithZeroDistance++;
            const reason = data.resyncReason;
            if (typeof reason === "string" && reason.trim())
              network.resyncReasons[reason] =
                (network.resyncReasons[reason] ?? 0) + 1;
            else network.resyncsWithoutReason++;
          } else if (finite(distance) && distance >= 0.35) {
            network.hardCorrectionEvents++;
            addSample(correctionDistances, distance);
            if (data.modeChanged) network.hardCorrectionsDuringModeChange++;
            if (data.respawn) network.hardCorrectionsDuringRespawn++;
          }
        }
        if (kind === "pagehide" && data.persisted === false)
          cleanPagehide = true;
      }
    }
  }
  const ordered = [...sequenceTimes].sort((a, b) => a[0] - b[0]);
  const serverClock = summarizeServerClock(
    ordered,
    serverClockEvidence,
    ambiguousClockSequences,
    ambiguousClockLog,
  );
  const missingSequences = [];
  let previous = -1,
    previousTime = -Infinity;
  for (const [seq, atMs] of ordered) {
    if (seq > previous + 1)
      missingSequences.push({ from: previous + 1, to: seq - 1 });
    if (atMs < previousTime) {
      integrityIssues++;
      warn(`Monotonic time went backwards at sequence ${seq}`);
    }
    previous = seq;
    previousTime = atMs;
  }
  if (missingSequences.length)
    warn(
      `Missing record sequences: ${missingSequences
        .slice(0, DETAIL_LIMIT)
        .map((gap) => `${gap.from}–${gap.to}`)
        .join(", ")}`,
    );
  if (!kinds["session-end"] && !cleanPagehide)
    warn(
      "No session-end record: session may still be running, or the tab/process ended before delivery.",
    );
  if (sources.size > 1)
    warn(
      "Source changed during recording; compare the per-batch source identities before attributing performance changes.",
    );
  if (counts.gaps)
    warn(`${counts.gaps} explicit recording-gap events: log is incomplete.`);
  connectionEvents.sort((a, b) => a.seq - b.seq);
  connectionSamples.sort((a, b) => a.seq - b.seq);
  let connectionIndex = 0,
    connection = null;
  for (const sample of connectionSamples) {
    while (
      connectionIndex < connectionEvents.length &&
      connectionEvents[connectionIndex].seq < sample.seq
    )
      connection = connectionEvents[connectionIndex++];
    if (
      connection?.connected &&
      sample.atMs >= connection.atMs &&
      ["connecting", "offline", "disconnected"].includes(sample.connection)
    )
      network.inconsistentConnectionWindows++;
  }
  const distances = distribution(correctionDistances);
  network.hardCorrectionMetres = {
    samples: distances.frames,
    median: distances.p50FrameMs,
    p95: distances.p95FrameMs,
    p99: distances.p99FrameMs,
    max: distances.maxFrameMs,
  };
  const performance = distribution(foregroundFrames);
  const incidents = [];
  const incident = (code, severity, count, message) => {
    if (count) incidents.push({ code, severity, count, message });
  };
  incident(
    "runtime-errors",
    "high",
    counts.errors,
    "Explicit error events were recorded (JavaScript/resource/render/network); these are counted separately from stalls, overflows and corrections.",
  );
  incident(
    "foreground-frame-stalls",
    performance.thresholds.atLeast250Ms ? "high" : "medium",
    performance.thresholds.atLeast50Ms,
    "Delivered foreground frame intervals reached at least 50 ms. Count comes from raw frame windows, not overlapping hitch/longtask/LoAF events.",
  );
  incident(
    "network-input-overflow",
    "high",
    network.inputOverflowEvents,
    `Input queues overflowed; at least ${network.droppedInputsAtLeast} inputs were reported discarded. This does not by itself identify a transport or server cause.`,
  );
  incident(
    "network-hard-correction",
    "medium",
    network.hardCorrectionEvents,
    "Non-resync correction records reached 0.35 m; mode changes/respawns may be intentional. This is observed correction, not proof of a physics or connection fault.",
  );
  incident(
    "network-resync",
    "medium",
    network.resyncEvents,
    "Authority resynchronizations occurred; reasons and surrounding lifecycle must be inspected before attributing them to a fault.",
  );
  incident(
    "resync-reason-missing",
    "medium",
    network.resyncsWithoutReason,
    "Resynchronization reason was not recorded; the cause cannot be recovered from these records alone.",
  );
  incident(
    "connection-state-inconsistent",
    "medium",
    network.inconsistentConnectionWindows,
    "Sampled multiplayer context reports connecting/offline/disconnected after a connected event and before a recorded disconnect; diagnostic state is inconsistent.",
  );
  incident(
    "recording-incomplete",
    "medium",
    missingSequences.length + counts.gaps + integrityIssues,
    "Missing sequences, recording gaps or invalid/conflicting log data limit conclusions drawn from this recording.",
  );
  if (
    network.resyncEvents &&
    network.resyncsWithZeroDistance === network.resyncEvents &&
    network.resyncsWithoutReason === network.resyncEvents
  )
    warn(
      "All resync distances are zero and reasons are absent. Older legacy resync records used authority position as the baseline; verify source identity before interpreting these as zero displacement.",
    );
  for (const [name, values] of Object.entries({
    errors,
    changes,
    gaps,
    lifecycle,
    actions,
  })) {
    values.sort((a, b) => a.seq - b.seq);
    if (counts[name] > values.length)
      warn(
        `${name}: showing latest ${values.length} of ${counts[name]} records; exact counts are preserved and full detail remains in the source files.`,
      );
  }
  if (omittedWarnings)
    warnings.add(
      `${omittedWarnings} additional warning occurrences omitted from this bounded report.`,
    );
  drivingTimeline.states.sort((a,b) => a.atMs - b.atMs);
  drivingTimeline.benchmarks.sort((a,b) => a.atMs - b.atMs);
  drivingTimeline.incomplete = Boolean(missingSequences.length || counts.gaps || sources.size > 1 || ambiguousClockLog);
  const drivingIntervals = ambiguousClockLog || ambiguousClockSequences.size ? [] :
    drivingHitches.map(h => describeDrivingHitch(h, engineByIntervalEnd, browserSpans, browserCapabilities, treeSpans, drivingTimeline));
  const drivingIntervalCoverage = {
    eligibleDetails: eligibleDrivingDetails, analyzed: drivingIntervals.length,
    matchedSourceRaf: drivingIntervals.filter(h => h.sourceRaf.status === "matched").length,
    browserPresentation: drivingIntervals.filter(h => finite(h.sourceRaf.paintToPresentationMs)).length,
    focusedStable: drivingIntervals.filter(h => h.conditions.scope === "focused-stable").length,
    logHasGapsOrIntegrityIssues: Boolean(missingSequences.length || counts.gaps || integrityIssues || sources.size > 1),
    missingSequenceRanges: missingSequences.length, recordingGaps: counts.gaps, integrityWarnings: integrityIssues,
    scope: "Up to 12 longest sampled visible moving-car intervals >=100 ms. Focus means document focus. Presentation is browser-reported; physical display and cause of scheduling delays are unmeasured.",
  };
  return {
    sessionId,
    files,
    receivedFromUTC,
    receivedToUTC,
    durationMs: ordered.length > 1 ? ordered.at(-1)[1] - ordered[0][1] : 0,
    records: ordered.length,
    batches: batches.size,
    kinds,
    gameplay: {
      detected: allFrames.count > 0 || !!kinds["game-ready"],
      rawFrameIntervals: allFrames.count,
      gameReadyEvents: kinds["game-ready"] ?? 0,
    },
    performance,
    allVisibilityPerformance: distribution(allFrames),
    excludedVisibilityPerformance: distribution(excludedFrames),
    statisticsScope:
      "Global nearest-rank p95/p99 from delivered raw frame intervals, not averages of window percentiles. Foreground excludes explicitly hidden windows and visibility transitions; asynchronous GPU samples are not frame intervals.",
    sources: [...sources.values()],
    policy,
    severity: incidents.some((item) => item.severity === "high")
      ? "high"
      : incidents.length
        ? "medium"
        : "none-observed",
    incidents,
    network,
    serverClock,
    drivingIntervalCoverage,
    worstSampledDrivingIntervals: drivingIntervals,
    counts,
    errors,
    worstHitches: hitches,
    worstForegroundFrameHitches: frameHitches,
    worstObserverEntries: observerEntries,
    observerCounts: {
      longtask: kinds.longtask ?? 0,
      longAnimationFrame: kinds["long-animation-frame"] ?? 0,
      sampledFrameHitches: kinds["frame-hitch"] ?? 0,
    },
    changes,
    gaps,
    lifecycle,
    actions,
    missingSequences,
    warnings: [...warnings],
  };
}

export async function diagnosticsReport(
  target = ".cache/game-diagnostics",
  { all = false } = {},
) {
  const absolute = resolve(target);
  const info = await stat(absolute).catch(() => null);
  if (!info)
    return { sessions: [], warnings: [`No diagnostics found at ${absolute}.`] };
  if (info.isFile())
    return {
      sessions: [await summarizeDiagnosticFiles([absolute])],
      warnings: [],
      selection:
        "explicit file (only the requested file; no session substitution)",
    };
  const groups = new Map();
  for (const name of await readdir(absolute)) {
    const match = LOG_NAME.exec(name);
    if (!match) continue;
    const path = join(absolute, name),
      file = await stat(path);
    if (!file.isFile()) continue;
    const entry = groups.get(match[1]) ?? { files: [], modified: 0 };
    entry.files.push(path);
    entry.modified = Math.max(entry.modified, file.mtimeMs);
    groups.set(match[1], entry);
  }
  const selected = [...groups.values()].sort((a, b) => b.modified - a.modified);
  const sessions = [];
  let fallback = null,
    skipped = 0;
  for (const group of selected) {
    const session = await summarizeDiagnosticFiles(group.files.sort());
    if (all) sessions.push(session);
    else if (session.gameplay.detected) {
      sessions.push(session);
      break;
    } else {
      fallback ??= session;
      skipped++;
    }
  }
  if (!all && !sessions.length && fallback) sessions.push(fallback);
  return {
    sessions,
    warnings: sessions.length ? [] : [`No session JSONL logs in ${absolute}.`],
    selection: all
      ? "all retained sessions (newest modified first)"
      : sessions[0]?.gameplay.detected
        ? `latest retained gameplay session by file modification time (raw frame intervals or game-ready); skipped ${skipped} newer sessions without gameplay evidence`
        : "latest retained session fallback: no retained session contains raw frame intervals or game-ready; gameplay has not been established",
  };
}

export function formatDiagnosticsReport(report) {
  const lines = [...report.warnings];
  const number = (value) => (finite(value) ? value.toFixed(2) : "unavailable");
  if (report.selection) lines.push(`Selection: ${report.selection}`);
  for (const session of report.sessions) {
    const serverClock = session.serverClock ?? emptyServerClock();
    lines.push(
      `Session ${session.sessionId}`,
      `Received ${session.receivedFromUTC} → ${session.receivedToUTC}; ${session.records} records / ${session.batches} batches`,
      `Foreground ${session.performance.frames} frames: ${number(session.performance.averageFps)} FPS; p95 ${number(session.performance.p95FrameMs)} ms; p99 ${number(session.performance.p99FrameMs)} ms; worst ${number(session.performance.maxFrameMs)} ms`,
      `Severity: ${session.severity}; ${session.counts.errors} runtime errors; ${session.incidents.length} incident categories. Zero runtime errors does not establish healthy gameplay.`,
      `Foreground raw intervals ≥50/100/250/1000 ms: ${THRESHOLDS.map((threshold) => session.performance.thresholds[`atLeast${threshold}Ms`]).join(" / ")}`,
      `Excluded hidden/transition intervals: ${session.excludedVisibilityPerformance.frames}; ≥50/100/250/1000 ms: ${THRESHOLDS.map((threshold) => session.excludedVisibilityPerformance.thresholds[`atLeast${threshold}Ms`]).join(" / ")}`,
      `Observer entries: ${session.observerCounts.sampledFrameHitches} sampled frame hitches, ${session.observerCounts.longtask} longtasks, ${session.observerCounts.longAnimationFrame} long-animation-frames. These can overlap and are not added to raw stall counts.`,
      `Network: ${session.network.inputOverflowEvents} input overflows / at least ${session.network.droppedInputsAtLeast} discarded inputs; ${session.network.resyncEvents} resyncs (${session.network.resyncsWithoutReason} without reason); ${session.network.hardCorrectionEvents} non-resync corrections ≥0.35 m; median/p95/max ${number(session.network.hardCorrectionMetres.median)} / ${number(session.network.hardCorrectionMetres.p95)} / ${number(session.network.hardCorrectionMetres.max)} m.`,
      `Server clock: ${serverClock.status}; observed increments ${serverClock.observed.callbacks ?? "unavailable"} callbacks / ${number(serverClock.observed.droppedMs)} ms dropped across ${serverClock.comparableIntervals} comparable intervals; ${serverClock.samples} retained samples.`,
      `Server clock sampled callback maxima elapsed/CPU: ${number(serverClock.sampledCurrentMaxMs.elapsed)} / ${number(serverClock.sampledCurrentMaxMs.cpu)} ms; reported lifetime maxima elapsed/CPU: ${number(serverClock.reportedLifetimeMaxMs.elapsed)} / ${number(serverClock.reportedLifetimeMaxMs.cpu)} ms (may include work before the first observation).`,
      `Server clock scope: ${serverClock.scope}`,
      `Server clock coverage: ${JSON.stringify(serverClock.diagnostics)}; ${serverClock.omittedSegments} segment details omitted.`,
      `Sources: ${session.sources.map((source) => `${source.gitHead ?? "no-git"} / ${source.contentSha256} / dirty=${source.dirty}`).join(", ")}`,
    );
    for (const item of session.incidents)
      lines.push(
        `INCIDENT [${item.severity}] ${item.code}: ${item.count}. ${item.message}`,
      );
    for (const warning of session.warnings) lines.push(`WARNING: ${warning}`);
    if (session.drivingIntervalCoverage) {
      const c = session.drivingIntervalCoverage;
      lines.push(`Driving detail coverage: ${c.analyzed}/${c.eligibleDetails} analyzed; ${c.matchedSourceRaf} uniquely matched source rAF, ${c.browserPresentation} browser presentations, ${c.focusedStable} focused with stable settings. ${c.scope}`);
    }
    for (const h of session.worstSampledDrivingIntervals ?? []) {
      lines.push(
        `DRIVING +${number(h.toMs / 1000)}s #${h.seq}: ${number(h.intervalMs)} ms, previous Game callback ${number(h.previousCallbackMs)} ms, after Game ${number(h.afterCallbackMs)} ms, after engine ${number(h.afterEngineMs)} ms.`,
        `  Within the gap after Game: reported long tasks ${number(h.reportedLongTaskMs)} ms, timed scripts ${number(h.timedScriptSpanMs)} ms, observed main-thread tree preparation ${number(h.observedMainTreePrepareMs)} ms. Timer deliveries ${h.eventLoop?.deliveries ?? "unavailable"}, longest observed timer gap ${number(h.eventLoop?.maxSilenceMs)} ms.`,
        `  GPU timing ${h.gpu?.status ?? "unavailable"}; longest measured pass ${number(h.longestMeasuredGpuPassMs)} ms. Last observed submit to next rAF ${number(h.lastObservedSubmitToNextRafMs)} ms (host clock).`,
        `  ${h.conditions?.scope ?? "unknown conditions"}, ${h.hostTiming ?? "unknown host timing"}; between rAF callbacks ${number(h.outsideRafMs)} ms. Source rAF ${h.sourceRaf?.status ?? "unavailable"}, LoAF #${h.sourceRaf?.seq ?? "unavailable"}, browser paint to presentation ${number(h.sourceRaf?.paintToPresentationMs)} ms (${h.sourceRaf?.presentationStatus ?? "unavailable"}).`,
        `  GPU raw clock ${h.gpuClock?.status ?? "unavailable"}; measured pass sum/span ${number(h.gpuClock?.passSumMs)}/${number(h.gpuClock?.passSpanMs)} ms. In-gap network records ${h.networkInRafGap?.observed ?? "unavailable"}.`,
        `  After the last measured submit's timestamp readback, at least ${number(h.deliveryBound?.waitAfterReadbackAtLeastMs)} ms before the next rAF (host clock; includes scheduling, no physical presentation timing).`,
      );
    }
    for (const record of session.worstForegroundFrameHitches.slice(0, 10)) {
      const { data } = record;
      lines.push(
        `FRAME +${number((data.intervalEndMs ?? record.atMs) / 1000)}s #${record.seq}: ${number(data.frameMs)} ms; previous-frame CPU ${number(data.previousFrame?.cpuMs)} ms; previous-frame phases ${JSON.stringify(data.previousFrame?.phases ?? null)}; previous-frame engine phases ${JSON.stringify(data.previousFrame?.enginePhases ?? null)}; sampled previous context ${JSON.stringify(data.previousContext ?? null)} (age ${number(data.previousContextAgeMs)} ms). CPU timing localizes recorded work; it does not establish GPU/shader causality.`,
      );
    }
    for (const [label, records] of [
      ["ERROR", session.errors],
      ["OBSERVER", session.worstObserverEntries.slice(0, 10)],
      ["CHANGE", session.changes.slice(-30)],
      ["LIFECYCLE", session.lifecycle.slice(-30)],
      ["ACTION", session.actions.slice(-30)],
    ])
      for (const record of records) {
        const timing =
          label === "OBSERVER"
            ? `observed start +${number(record.data.startTime / 1000)}s; delivered +${number(record.atMs / 1000)}s`
            : `+${number(record.atMs / 1000)}s`;
        lines.push(
          `${label} ${timing} #${record.seq} ${record.kind} ${JSON.stringify(record.data)}`,
        );
      }
    lines.push(`Files: ${session.files.join(", ")}`);
  }
  return lines.join("\n");
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const args = process.argv.slice(2);
  const unexpected = args.filter(
    (arg) =>
      arg.startsWith("--") && !["--all", "--json", "--help"].includes(arg),
  );
  if (args.includes("--help"))
    console.log(
      "node scripts/diagnostics-report.mjs [file-or-directory] [--all] [--json]\nDefault: latest retained gameplay session (raw frames or game-ready) in .cache/game-diagnostics; latest session fallback when no gameplay exists. An explicit file reads only that file. Read only; --all covers every retained session. Text/JSON detail lists are bounded; aggregate counts and frame percentiles cover all delivered records.",
    );
  else if (unexpected.length) {
    console.error(`Unknown option: ${unexpected.join(", ")}`);
    process.exitCode = 1;
  } else {
    try {
      const report = await diagnosticsReport(
        args.find((arg) => !arg.startsWith("--")),
        { all: args.includes("--all") },
      );
      console.log(
        args.includes("--json")
          ? JSON.stringify(report, null, 2)
          : formatDiagnosticsReport(report),
      );
    } catch (error) {
      console.error(`Cannot read diagnostics: ${error.message}`);
      process.exitCode = 1;
    }
  }
}
