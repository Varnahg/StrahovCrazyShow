import assert from "node:assert/strict";
import test from "node:test";
import {
  PLAYBACK_MAX_ADDITIONS, PLAYBACK_MAX_FRAMES, readPlaybackJoinTiming, readPlaybackSummary, type PlaybackSummary,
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
