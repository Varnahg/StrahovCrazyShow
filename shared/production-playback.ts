export const PLAYBACK_INTERVAL_MS = 15_000;
export const PLAYBACK_MAX_WINDOW_MS = 60_000;
export const PLAYBACK_MAX_FRAMES = 60_000;
export const PLAYBACK_MAX_PROBES = 60;
export const PLAYBACK_MAX_ADDITIONS = 65_535;
export const PLAYBACK_BUILD_PATTERN = /^sha256-[a-f0-9]{64}$/;

/** Optional sibling of playback on the probe and in the log. Old strict
 * playback readers must continue to receive exactly the v1 shape. */
export type PlaybackJoinTiming = {
  additions: number;
  maxIndex: number;
  atMax: number;
  firstMs: number | null;
  beforeFrames: number | null;
  afterFrames: number | null;
};

export type PlaybackFramePhases = {
  beforeRenderMs: number;
  renderMs: number;
  afterRenderMs: number;
  pipelineCacheMisses: number | null;
};

/** Counts are playback.hitch100 / hitch500. The remainder is unmeasured time. */
export type PlaybackGapTotals = {
  totalUs: number;
  callbackUs: number;
  outsideUs: number;
  callbackMajority: number;
  outsideMajority: number;
  unmeasured: number;
};

/** Separate from strict v1 playback. N opened the longest interval. */
export type PlaybackFrameGaps = {
  from100: PlaybackGapTotals;
  from500: PlaybackGapTotals;
  maxGapTimerCalls: number | null;
  pipelineN3: number | null;
  pipelineN2: number | null;
  pipelineN1: number | null;
  pipelineN: number | null;
};

export type PlaybackSummary = {
  v: 1;
  windowMs: number;
  frames: number;
  hitch100: number;
  hitch500: number;
  maxFrameMs: number;
  maxFramePhases?: PlaybackFramePhases;
  rttSamples: number;
  maxRttMs: number;
  overlapSamples: number;
  incompleteCoverageSamples: number;
  timeouts: number;
  lastServerTick: number | null;
  buildId: string | null;
};

const fields: Record<keyof PlaybackSummary, true> = {
  v: true, windowMs: true, frames: true, hitch100: true, hitch500: true,
  maxFrameMs: true, maxFramePhases: true, rttSamples: true, maxRttMs: true, overlapSamples: true,
  incompleteCoverageSamples: true,
  timeouts: true, lastServerTick: true, buildId: true,
};
const phaseFields: Record<keyof PlaybackFramePhases, true> = {
  beforeRenderMs: true, renderMs: true, afterRenderMs: true, pipelineCacheMisses: true,
};
const requiredFieldCount = Object.keys(fields).length - 1; // maxFramePhases is optional
const phaseFieldCount = Object.keys(phaseFields).length;
const joinFields: Record<keyof PlaybackJoinTiming, true> = {
  additions: true, maxIndex: true, atMax: true, firstMs: true, beforeFrames: true, afterFrames: true,
};
const joinFieldCount = Object.keys(joinFields).length;
const gapFields: Record<keyof PlaybackFrameGaps, true> = {
  from100: true, from500: true, maxGapTimerCalls: true,
  pipelineN3: true, pipelineN2: true, pipelineN1: true, pipelineN: true,
};
const totalFields: Record<keyof PlaybackGapTotals, true> = {
  totalUs: true, callbackUs: true, outsideUs: true, callbackMajority: true, outsideMajority: true, unmeasured: true,
};
const gapFieldCount = Object.keys(gapFields).length;
const totalFieldCount = Object.keys(totalFields).length;

function hasFields(value: unknown, allowed: object, requiredCount: number): value is object {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  let count = 0;
  for (const key in value) {
    if (!Object.hasOwn(value, key) || !Object.hasOwn(allowed, key)) return false;
    count++;
  }
  return count === requiredCount;
}

function isCount(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) &&
    value >= min && value <= max;
}

function isPipelineDelta(value: unknown): value is number | null {
  return value === null || isCount(value, 0, Number.MAX_SAFE_INTEGER);
}

function readGapTotals(value: unknown, count: number, windowUs: number): PlaybackGapTotals | null {
  if (!hasFields(value, totalFields, totalFieldCount)) return null;
  const { totalUs, callbackUs, outsideUs, callbackMajority, outsideMajority, unmeasured } =
    value as Partial<Record<keyof PlaybackGapTotals, unknown>>;
  if (!isCount(totalUs, 0, windowUs) || !isCount(callbackUs, 0, totalUs) ||
      !isCount(outsideUs, 0, totalUs - callbackUs) || !isCount(unmeasured, 0, count) ||
      !isCount(callbackMajority, 0, count - unmeasured) ||
      !isCount(outsideMajority, 0, count - unmeasured - callbackMajority)) return null;
  return { totalUs, callbackUs, outsideUs, callbackMajority, outsideMajority, unmeasured };
}

// Check the disjoint bands, so a valid large sum cannot mask an impossible smaller one.
function validBand(totals: PlaybackGapTotals, count: number, min: number, max: number): boolean {
  const { totalUs, callbackUs, outsideUs, callbackMajority, outsideMajority, unmeasured } = totals;
  const measured = count - unmeasured;
  const measuredUs = callbackUs + outsideUs;
  const ties = measured - callbackMajority - outsideMajority;
  if (unmeasured < 0 || callbackMajority < 0 || outsideMajority < 0 || ties < 0 ||
      measuredUs < measured * min || measuredUs > measured * max ||
      totalUs - measuredUs < unmeasured * min || totalUs - measuredUs > unmeasured * max) return false;
  // Every majority contributes at least 1 µs and at most one interval to the difference.
  return callbackUs >= (callbackMajority + ties) * min / 2 + callbackMajority &&
    outsideUs >= (outsideMajority + ties) * min / 2 + outsideMajority &&
    outsideUs - callbackUs <= outsideMajority * max - callbackMajority &&
    callbackUs - outsideUs <= callbackMajority * max - outsideMajority;
}

function includesMaximum(totals: PlaybackGapTotals, count: number, min: number, playback: PlaybackSummary): boolean {
  const { maxFrameMs, maxFramePhases: phases } = playback;
  const { totalUs, callbackUs, outsideUs, unmeasured } = totals;
  const maxFloorUs = maxFrameMs * 1000;
  const unknownUs = totalUs - callbackUs - outsideUs;
  if (!phases) {
    // Reserve the minimum for every other unmeasured hitch before bounding the measured ones.
    const peakLimit = Math.min(maxFloorUs + 999, unknownUs - (unmeasured - 1) * min);
    return unmeasured > 0 && peakLimit >= maxFloorUs && validBand(totals, count, min, peakLimit);
  }
  const other = count - unmeasured - 1;
  if (other < 0) return false;
  // v1 floors the duration and callback end independently, each by 0..999 µs.
  const callbackFloor = (phases.beforeRenderMs + phases.renderMs + phases.afterRenderMs) * 1000;
  const measuredUs = callbackUs + outsideUs;
  const minDuration = Math.max(maxFloorUs, Math.ceil(measuredUs / (other + 1)),
    unmeasured ? Math.ceil(unknownUs / unmeasured) : 0);
  const maxDuration = Math.min(maxFloorUs + 999, measuredUs - other * min);
  if (minDuration > maxDuration) return false;

  function fits(majority: -1 | 0 | 1): boolean {
    const inside = totals.callbackMajority - Number(majority > 0);
    const outside = totals.outsideMajority - Number(majority < 0);
    const ties = other - inside - outside;
    if (inside < 0 || outside < 0 || ties < 0) return false;
    // Reserve validBand's minimum times and difference bounds for the other hitches.
    const maxCallback = Math.min(callbackFloor + 999, callbackUs - (inside + ties) * min / 2 - inside);
    const maxOutside = outsideUs - (outside + ties) * min / 2 - outside;
    const difference = callbackUs - outsideUs;
    const minDiff = Math.max(majority < 0 ? -maxDuration : majority, difference - inside * maxDuration + outside);
    const maxDiff = Math.min(majority > 0 ? maxDuration : majority, difference + outside * maxDuration - inside);
    if (maxOutside < 0 || minDiff > maxDiff) return false;
    // For peak times c and o, intersect the bounds on c, o, c + o and c - o.
    const low = Math.max(callbackFloor, minDuration - maxOutside, minDiff, Math.ceil((minDuration + minDiff) / 2));
    const high = Math.min(maxCallback, maxDuration, maxOutside + maxDiff, Math.floor((maxDuration + maxDiff) / 2));
    return low <= high;
  }
  return fits(-1) || fits(0) || fits(1);
}

export function readPlaybackFrameGaps(value: unknown, playback: PlaybackSummary): PlaybackFrameGaps | null {
  if (!playback.hitch100 || !hasFields(value, gapFields, gapFieldCount)) return null;
  const { from100: raw100, from500: raw500, maxGapTimerCalls, pipelineN3, pipelineN2, pipelineN1, pipelineN } =
    value as Partial<Record<keyof PlaybackFrameGaps, unknown>>;
  if (!isPipelineDelta(pipelineN3) || !isPipelineDelta(pipelineN2) || !isPipelineDelta(pipelineN1) ||
      !isPipelineDelta(pipelineN) || pipelineN !== (playback.maxFramePhases?.pipelineCacheMisses ?? null)) return null;
  const { windowMs, frames, hitch100, hitch500, maxFrameMs, maxFramePhases: phases } = playback;
  // Allow the 30 Hz timer to straddle either rounded boundary, without assuming regular cadence.
  if (maxGapTimerCalls !== null && (!phases || !isCount(maxGapTimerCalls, 0,
    maxFrameMs - phases.beforeRenderMs - phases.renderMs - phases.afterRenderMs + 1))) return null;
  const windowUs = Math.min(PLAYBACK_MAX_WINDOW_MS * 1000, windowMs * 1000 + 999);
  const from100 = readGapTotals(raw100, hitch100, windowUs);
  const from500 = readGapTotals(raw500, hitch500, windowUs);
  // Each measured duration loses less than 1 µs. Every remaining interval was below 100 ms.
  if (!from100 || !from500 || from100.totalUs + hitch100 + (frames - hitch100) * 100_000 <= windowMs * 1000)
    return null;
  const smaller = {
    totalUs: from100.totalUs - from500.totalUs,
    callbackUs: from100.callbackUs - from500.callbackUs,
    outsideUs: from100.outsideUs - from500.outsideUs,
    callbackMajority: from100.callbackMajority - from500.callbackMajority,
    outsideMajority: from100.outsideMajority - from500.outsideMajority,
    unmeasured: from100.unmeasured - from500.unmeasured,
  };
  const maxUs = maxFrameMs * 1000 + 999;
  if (!validBand(smaller, hitch100 - hitch500, 100_000, Math.min(499_999, maxUs)) ||
      !validBand(from500, hitch500, 500_000, maxUs)) return null;
  const hasMaximum = hitch500 ? includesMaximum(from500, hitch500, 500_000, playback)
    : includesMaximum(from100, hitch100, 100_000, playback);
  if (!hasMaximum) return null;
  return { from100, from500, maxGapTimerCalls, pipelineN3, pipelineN2, pipelineN1, pipelineN };
}

export function readPlaybackJoinTiming(value: unknown, playback: PlaybackSummary): PlaybackJoinTiming | null {
  if (!hasFields(value, joinFields, joinFieldCount)) return null;
  const { additions, maxIndex, atMax, firstMs, beforeFrames, afterFrames } =
    value as Partial<Record<keyof PlaybackJoinTiming, unknown>>;
  if (
    !isCount(additions, 0, PLAYBACK_MAX_ADDITIONS) || (!additions && playback.maxFrameMs < 100) ||
    !isCount(maxIndex, 1, playback.frames) || !isCount(atMax, 0, additions) ||
    (firstMs !== null && !isCount(firstMs, 0, playback.maxFrameMs)) ||
    Boolean(atMax) !== (firstMs !== null) ||
    (beforeFrames !== null && !isCount(beforeFrames, 1, PLAYBACK_MAX_FRAMES + maxIndex - 1)) ||
    (afterFrames !== null && !isCount(afterFrames, 1, playback.frames - maxIndex))
  ) return null;
  // A predecessor from the previous window is not part of this window's total.
  const sides = Number(beforeFrames !== null && beforeFrames < maxIndex) + Number(afterFrames !== null);
  if (sides > additions - atMax || (!sides && additions !== atMax)) return null;
  return { additions, maxIndex, atMax, firstMs, beforeFrames, afterFrames };
}

function readFramePhases(value: unknown, interval: number): PlaybackFramePhases | null {
  if (interval < 100 || !hasFields(value, phaseFields, phaseFieldCount)) return null;
  const { beforeRenderMs, renderMs, afterRenderMs, pipelineCacheMisses } =
    value as Partial<Record<keyof PlaybackFramePhases, unknown>>;
  if (
    !isCount(beforeRenderMs, 0, interval) || !isCount(renderMs, 0, interval) ||
    !isCount(afterRenderMs, 0, interval) || beforeRenderMs + renderMs + afterRenderMs > interval ||
    !isPipelineDelta(pipelineCacheMisses)
  ) return null;
  return { beforeRenderMs, renderMs, afterRenderMs, pipelineCacheMisses };
}

/** Strict projection of the optional client summary; never forward the probe itself. */
export function readPlaybackSummary(value: unknown): PlaybackSummary | null {
  const hasPhases = value != null && Object.hasOwn(value, "maxFramePhases");
  if (!hasFields(value, fields, requiredFieldCount + Number(hasPhases))) return null;
  const {
    v, windowMs, frames, hitch100, hitch500, maxFrameMs, rttSamples, maxRttMs,
    overlapSamples, incompleteCoverageSamples, timeouts, lastServerTick, buildId, maxFramePhases,
  } = value as Partial<Record<keyof PlaybackSummary, unknown>>;
  if (
    v !== 1 ||
    !isCount(windowMs, PLAYBACK_INTERVAL_MS, PLAYBACK_MAX_WINDOW_MS) ||
    !isCount(frames, 1, PLAYBACK_MAX_FRAMES) ||
    !isCount(hitch100, 0, frames) || !isCount(hitch500, 0, hitch100) ||
    !isCount(maxFrameMs, 0, windowMs) ||
    Boolean(hitch100) !== (maxFrameMs >= 100) ||
    Boolean(hitch500) !== (maxFrameMs >= 500) ||
    !isCount(rttSamples, 0, PLAYBACK_MAX_PROBES) ||
    !isCount(maxRttMs, 0, PLAYBACK_MAX_WINDOW_MS) ||
    (!rttSamples && maxRttMs !== 0) ||
    !isCount(overlapSamples, 0, rttSamples) ||
    !isCount(incompleteCoverageSamples, 0, rttSamples) ||
    !isCount(timeouts, 0, PLAYBACK_MAX_PROBES) ||
    (lastServerTick !== null && !isCount(lastServerTick, 0, Number.MAX_SAFE_INTEGER)) ||
    (buildId !== null && (typeof buildId !== "string" || !PLAYBACK_BUILD_PATTERN.test(buildId)))
  ) return null;
  const summary: PlaybackSummary = {
    v, windowMs, frames, hitch100, hitch500, maxFrameMs, rttSamples, maxRttMs,
    overlapSamples, incompleteCoverageSamples, timeouts, lastServerTick, buildId,
  };
  if (hasPhases) {
    const phases = readFramePhases(maxFramePhases, maxFrameMs);
    if (!phases) return null;
    summary.maxFramePhases = phases;
  }
  return summary;
}
