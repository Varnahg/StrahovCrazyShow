import assert from "node:assert/strict";
import test from "node:test";
import {
  PLAYBACK_MAX_ADDITIONS, PLAYBACK_MAX_FRAMES, readPlaybackFrameGaps, readPlaybackJoinTiming, readPlaybackSummary,
  type PlaybackSummary,
} from "../shared/production-playback";
import { networkProbeNonce, networkProbeReply } from "../shared/network-diagnostics";

const sample: PlaybackSummary = {
  v: 1, windowMs: 15_000, frames: 875, hitch100: 2, hitch500: 1, maxFrameMs: 530,
  rttSamples: 12, maxRttMs: 601, overlapSamples: 1, incompleteCoverageSamples: 2, timeouts: 1, lastServerTick: 45139,
  buildId: "sha256-" + "a".repeat(64),
};

test("projects a coherent, bounded playback summary to plain metadata", () => {
  const parsed = readPlaybackSummary(sample);
  assert.deepEqual(parsed, sample);
  assert.notEqual(parsed, sample);
  assert.deepEqual(readPlaybackSummary({
    ...sample, rttSamples: 0, maxRttMs: 0, overlapSamples: 0, incompleteCoverageSamples: 0,
    lastServerTick: null, buildId: null,
  })?.lastServerTick, null);
});

test("rejects attempts to add content or omit or poison a measurement", () => {
  const { buildId: _, ...missing } = sample;
  for (const data of [
    { ...sample, extra: "private message" },
    { ...sample, ["__proto__"]: "private message" },
    { ...sample, buildId: "sha256-" + "a".repeat(64) + "\n" },
    { ...sample, maxRttMs: Infinity },
    { ...sample, windowMs: 120_000 },
    { ...sample, hitch100: 0 },
    { ...sample, maxFrameMs: 499 },
    { ...sample, overlapSamples: 13 },
    { ...sample, incompleteCoverageSamples: 13 },
    { ...sample, lastServerTick: -1 },
    missing,
    [sample],
  ]) assert.equal(readPlaybackSummary(data), null);
});

test("projects only complete integer phases within a single reported hitch", () => {
  const phases = { beforeRenderMs: 8, renderMs: 520, afterRenderMs: 2, pipelineCacheMisses: 3 };
  const parsed = readPlaybackSummary({ ...sample, maxFramePhases: phases });
  assert.deepEqual(parsed?.maxFramePhases, phases);
  assert.notEqual(parsed?.maxFramePhases, phases);
  const unknown = { ...phases, pipelineCacheMisses: null };
  assert.deepEqual(readPlaybackSummary({ ...sample, maxFramePhases: unknown })?.maxFramePhases, unknown);
  for (const maxFramePhases of [
    null, undefined, [phases], { ...phases, name: "private" }, { ...phases, ["__proto__"]: {} },
    { ...phases, beforeRenderMs: -1 }, { ...phases, afterRenderMs: 3 }, { ...phases, renderMs: 1.5 },
    { ...phases, pipelineCacheMisses: Infinity }, { ...phases, pipelineCacheMisses: -1 },
    { ...phases, pipelineCacheMisses: "1" }, { beforeRenderMs: 1, renderMs: 2, afterRenderMs: 3 },
  ]) assert.equal(readPlaybackSummary({ ...sample, maxFramePhases }), null);
  assert.equal(readPlaybackSummary({
    ...sample, hitch100: 0, hitch500: 0, maxFrameMs: 99, maxFramePhases: { ...phases, renderMs: 12 },
  }), null);
  const { buildId: _, ...missing } = sample;
  assert.equal(readPlaybackSummary({ ...missing, maxFramePhases: phases }), null);
});

test("the optional timing field travels beside the original strict v1 payload and is never echoed", () => {
  const joinTiming = { additions: 20, maxIndex: 2, atMax: 3, firstMs: 530, beforeFrames: 1, afterFrames: 1 };
  const probe = { nonce: 3, playback: sample, joinTiming };
  assert.equal(networkProbeNonce(probe), 3);
  assert.deepEqual(networkProbeReply(3, 10, 123), { nonce: 3, serverTick: 10, serverTimeMs: 123 });
  assert.deepEqual(readPlaybackSummary(probe.playback), sample);
  assert.equal(readPlaybackSummary({ ...sample, joinTiming }), null);
  const parsed = readPlaybackJoinTiming(probe.joinTiming, sample);
  assert.deepEqual(parsed, joinTiming);
  assert.notEqual(parsed, joinTiming);
  assert.deepEqual(Object.values(parsed!).every(Number.isInteger), true);
});

test("arrival projection rejects content, unsafe numbers and impossible interval relationships", () => {
  const valid = { additions: 20, maxIndex: 2, atMax: 2, firstMs: 12, beforeFrames: 1, afterFrames: 1 };
  const { maxIndex: _, ...missing } = valid;
  for (const raw of [null, undefined, [valid], missing, { ...valid, id: "private" },
    { ...valid, ["__proto__"]: {} }, { ...valid, additions: PLAYBACK_MAX_ADDITIONS + 1 },
    { ...valid, additions: 3 }, { ...valid, additions: -1 }, { ...valid, maxIndex: 876 },
    { ...valid, maxIndex: 0 }, { ...valid, atMax: 0 }, { ...valid, atMax: 21 },
    { ...valid, firstMs: null }, { ...valid, firstMs: "1" }, { ...valid, firstMs: 531 },
    { ...valid, firstMs: 1.5 }, { ...valid, firstMs: Infinity }, { ...valid, firstMs: NaN },
    { ...valid, beforeFrames: 0 }, { ...valid, afterFrames: -1 }, { ...valid, afterFrames: 874 },
    { ...valid, beforeFrames: PLAYBACK_MAX_FRAMES + 2 },
    { ...valid, beforeFrames: 2, afterFrames: null },
    { ...valid, beforeFrames: null, afterFrames: null }]) {
    assert.equal(readPlaybackJoinTiming(raw, sample), null);
  }
  const previous = { additions: 0, maxIndex: 1, atMax: 0, firstMs: null, beforeFrames: 1, afterFrames: null };
  assert.deepEqual(readPlaybackJoinTiming(previous, sample), previous);
  assert.equal(readPlaybackJoinTiming(previous, { ...sample, maxFrameMs: 99 }), null);
});

const withPhases = {
  ...sample, maxFramePhases: { beforeRenderMs: 1, renderMs: 10, afterRenderMs: 1, pipelineCacheMisses: 0 },
};
const severe = { totalUs: 530_100, callbackUs: 12_500, outsideUs: 517_600, unmeasured: 0 };
const all = { ...severe, totalUs: 630_100, callbackUs: 112_500 };
const frameGaps = {
  from100: all, from500: severe, maxGapTimerCalls: 9, pipelineN3: 0, pipelineN2: 2, pipelineN1: null, pipelineN: 0,
};

test("gap projection rejects obsolete majorities that require incompatible peak durations", () => {
  const playback = { ...withPhases, hitch100: 3, hitch500: 3 };
  const times = { totalUs: 1_560_900, callbackUs: 793_600, outsideUs: 767_300, unmeasured: 0 };
  const totals = { ...times, callbackMajority: 1, outsideMajority: 2 };
  const report = { ...frameGaps, from100: times, from500: times };
  assert.equal(readPlaybackFrameGaps({ ...report, from100: totals, from500: totals }, playback), null);
  assert.deepEqual(readPlaybackFrameGaps(report, playback), report);
});

test("gap projection rejects obsolete majorities implying two ties on odd microsecond intervals", () => {
  const playback = { ...sample, hitch100: 3, hitch500: 3 };
  const times = { totalUs: 1_590_003, callbackUs: 530_001, outsideUs: 530_001, unmeasured: 1 };
  const totals = { ...times, callbackMajority: 0, outsideMajority: 0 };
  const report = { ...frameGaps, from100: times, from500: times, maxGapTimerCalls: null, pipelineN: null };
  assert.equal(readPlaybackFrameGaps({ ...report, from100: totals, from500: totals }, playback), null);
  assert.deepEqual(readPlaybackFrameGaps(report, playback), report);
});

test("gap projection uses one feasible peak for both measured and unmeasured durations", () => {
  const playback = { ...withPhases, hitch500: 2 };
  const both = { totalUs: 1_030_000, callbackUs: 512_000, outsideUs: 518_000, unmeasured: 0 };
  const report = (totals: typeof both) => ({ ...frameGaps, from100: totals, from500: totals });
  assert.deepEqual(readPlaybackFrameGaps(report(both), playback), report(both));
  // The maximum callback is at most 12,999 µs. This leaves a peak of at most
  // 530,000 µs, so an unmeasured peer of 530,001 µs cannot fit.
  const three = { ...playback, hitch100: 3, hitch500: 3 };
  const capped = { totalUs: 1_590_001, callbackUs: 542_999, outsideUs: 517_001, unmeasured: 1 };
  assert.equal(readPlaybackFrameGaps(report(capped), three), null);
  const tied = report({ ...capped, totalUs: 1_590_000 });
  assert.deepEqual(readPlaybackFrameGaps(tied, three), tied);

  // The second hitch is exactly 500 ms, split equally. The maximum can have
  // either boundary at the far end of its respective millisecond.
  for (const [duration, callback] of [[530_000, 12_999], [530_999, 12_000]]) {
    const rounded = report({ ...both, totalUs: duration + 500_000, callbackUs: callback + 250_000,
      outsideUs: duration - callback + 250_000 });
    assert.deepEqual(readPlaybackFrameGaps(rounded, playback), rounded);
  }
});

test("an unmeasured maximum must be able to cover every measured hitch", () => {
  const playback = { ...sample, hitch500: 2 };
  const both = { totalUs: 1_060_900, callbackUs: 500_000, outsideUs: 30_900, unmeasured: 1 };
  const report = (totals: typeof both) => ({
    from100: totals, from500: totals, maxGapTimerCalls: null,
    pipelineN3: null, pipelineN2: null, pipelineN1: null, pipelineN: null,
  });
  assert.equal(readPlaybackFrameGaps(report(both), playback), null);
  for (const totalUs of [1_061_800, 1_061_899]) {
    const valid = report({ ...both, totalUs }); // tied maximum or 530.999 ms
    assert.deepEqual(readPlaybackFrameGaps(valid, playback), valid);
  }
  const three = { ...playback, hitch100: 3, hitch500: 3 };
  assert.equal(readPlaybackFrameGaps(report({ ...both, totalUs: 1_560_900, unmeasured: 2 }), three), null);
});

test("gap projection keeps the v1 envelope independent, bounded and detached", () => {
  const probe = { nonce: 10, playback: withPhases, frameGaps };
  assert.equal(networkProbeNonce(probe), 10);
  assert.deepEqual(networkProbeReply(10, 11, 12), { nonce: 10, serverTick: 11, serverTimeMs: 12 });
  assert.deepEqual(readPlaybackSummary(probe.playback), withPhases);
  assert.equal(readPlaybackSummary({ ...withPhases, frameGaps }), null);
  const parsed = readPlaybackFrameGaps(probe.frameGaps, probe.playback);
  assert.deepEqual(parsed, frameGaps);
  assert.notEqual(parsed, frameGaps);
  assert.notEqual(parsed.from100, all);
  assert.notEqual(parsed.from500, severe);
  const noCounter = { ...frameGaps, pipelineN: null };
  assert.deepEqual(readPlaybackFrameGaps(noCounter, {
    ...sample, maxFramePhases: { ...withPhases.maxFramePhases, pipelineCacheMisses: null },
  }), noCounter);
  const missingEnd = {
    ...noCounter, maxGapTimerCalls: null,
    from100: { ...all, callbackUs: 100_000, outsideUs: 0, unmeasured: 1 },
    from500: { ...severe, callbackUs: 0, outsideUs: 0, unmeasured: 1 },
  };
  assert.deepEqual(readPlaybackFrameGaps(missingEnd, sample), missingEnd);
  assert.equal(readPlaybackFrameGaps({ ...missingEnd, maxGapTimerCalls: 0 }, sample), null);
});

test("gap projection rejects content, wrong counts, impossible splits, threshold or maximum conflicts", () => {
  const { pipelineN2: _, ...missing } = frameGaps;
  for (const raw of [
    null, undefined, missing, [frameGaps], { ...frameGaps, ["__proto__"]: {} },
    { ...frameGaps, pipelineN3: -1 }, { ...frameGaps, pipelineN2: NaN }, { ...frameGaps, pipelineN: null },
    { ...frameGaps, pipelineN1: "private" }, { ...frameGaps, pipelineN1: Number.MAX_SAFE_INTEGER + 1 },
    { ...frameGaps, maxGapTimerCalls: -1 }, { ...frameGaps, maxGapTimerCalls: 520 },
    { ...frameGaps, maxGapTimerCalls: 0.1 }, { ...frameGaps, maxGapTimerCalls: "private" },
    { ...frameGaps, from500: { ...severe, raw: "private" } }, { ...frameGaps, from100: [all] },
    { ...frameGaps, from100: { ...all, callbackUs: Infinity } },
    { ...frameGaps, from100: { ...all, callbackMajority: 0 } },
    { ...frameGaps, from500: { ...severe, outsideMajority: 0 } },
    { ...frameGaps, from100: { ...all, callbackUs: 112_501, outsideUs: 517_599 } },
    { ...frameGaps, from100: { ...all, callbackUs: 12_499, outsideUs: 617_601 } },
    { ...frameGaps, from100: { ...all, totalUs: 630_099, callbackUs: 112_499 } },
    { ...frameGaps, from100: { ...all, totalUs: 1_030_100, callbackUs: 512_500 } },
    { ...frameGaps, from100: { ...all, totalUs: 15_001_000 } },
    { ...frameGaps, from500: { ...severe, callbackUs: 11_999, outsideUs: 518_101 } },
    { ...frameGaps, from500: { ...severe, callbackUs: 13_000, outsideUs: 517_100 } },
    { ...frameGaps, from500: { ...severe, totalUs: 529_999, outsideUs: 517_499 } },
    { ...frameGaps, from500: { ...severe, outsideUs: 517_599 } },
    { ...frameGaps, from500: { ...severe, unmeasured: 1 } },
  ]) assert.equal(readPlaybackFrameGaps(raw, withPhases), null, JSON.stringify(raw));
  assert.equal(readPlaybackFrameGaps({ ...frameGaps, pipelineN: null }, sample), null);
  assert.equal(readPlaybackFrameGaps(frameGaps, { ...withPhases, frames: 2 }), null);
  assert.equal(readPlaybackFrameGaps(frameGaps, { ...withPhases, hitch500: 2 }), null);
  assert.equal(readPlaybackFrameGaps(frameGaps, { ...sample, hitch100: 0, hitch500: 0, maxFrameMs: 16 }), null);
});
