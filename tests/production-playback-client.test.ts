import assert from "node:assert/strict";
import test from "node:test";
import { ProductionPlayback } from "../client/production-playback";
import type { ProbeMeasurement } from "../client/network-probe";
import { PLAYBACK_INTERVAL_MS, PLAYBACK_MAX_WINDOW_MS, readPlaybackSummary } from "../shared/production-playback";

const buildId = "sha256-" + "b".repeat(64);

function playTo(playback: ProductionPlayback, start: number, end: number): void {
  for (let t = start; t < end; t += 16) playback.frame(t, true);
  playback.frame(end, true);
}

function probe(
  measuredAt: number,
  rawRoundTripMs: number,
  blockedOverlapMs = 0,
  longTaskCoverage: ProbeMeasurement["longTaskCoverage"] = "available",
): ProbeMeasurement {
  const contaminated = blockedOverlapMs > 0 || longTaskCoverage === "overflow";
  return {
    nonce: 7, serverTick: 123, serverTimeMs: 1, measuredAt, rawRoundTripMs,
    contaminated, blockedOverlapMs, overlappingLongTasks: Number(blockedOverlapMs > 0),
    longTaskCoverage, acceptedForPrediction: !contaminated, predictionRoundTripMs: null,
  };
}

test("classifies actual complete frame intervals and existing probe measurements", () => {
  const playback = new ProductionPlayback(buildId, () => true);
  for (const at of [0, 99.5, 199.5, 699.5]) playback.frame(at, true);
  playback.recordRoundTrip(probe(2_000, 28.2));
  playback.recordRoundTrip(probe(3_000, 145.7, 80));
  playback.recordRoundTrip(probe(4_000, 28.2, 0, "unavailable"));
  playback.recordRoundTrip(probe(5_000, 28.2, 0, "overflow"));
  playback.recordTimeout(14_000, 10_000);
  playTo(playback, 715.5, PLAYBACK_INTERVAL_MS - 1);
  assert.equal(playback.take(PLAYBACK_INTERVAL_MS), undefined);
  playback.frame(PLAYBACK_INTERVAL_MS, true);
  const summary = playback.take(PLAYBACK_INTERVAL_MS + 20);
  assert.ok(summary);
  assert.deepEqual(readPlaybackSummary(summary), summary);
  assert.equal(summary.windowMs, PLAYBACK_INTERVAL_MS);
  assert.deepEqual([summary.hitch100, summary.hitch500, summary.maxFrameMs], [2, 1, 500]);
  assert.deepEqual(
    [summary.rttSamples, summary.maxRttMs, summary.overlapSamples, summary.incompleteCoverageSamples, summary.timeouts],
    [4, 146, 1, 2, 1],
  );
  assert.equal(summary.lastServerTick, 123);
  assert.equal(summary.buildId, buildId);

  playTo(playback, PLAYBACK_INTERVAL_MS + 16, 2 * PLAYBACK_INTERVAL_MS);
  assert.equal(playback.take(2 * PLAYBACK_INTERVAL_MS + 19), undefined, "report cadence follows sending time");
  const next = playback.take(2 * PLAYBACK_INTERVAL_MS + 20);
  assert.ok(next);
  assert.deepEqual([next.rttSamples, next.maxRttMs, next.overlapSamples, next.timeouts], [0, 0, 0, 0]);
  assert.equal(next.incompleteCoverageSamples, 0);
  assert.equal(next.lastServerTick, null);
});

test("drops hidden, disconnected, and expired intervals instead of counting them as hitches", () => {
  let connected = true;
  const playback = new ProductionPlayback("unidentified", () => connected);
  playTo(playback, 0, 1_000);
  playback.frame(2_000, false);
  playback.frame(9_000, false);
  playback.frame(11_000, true);
  playback.recordRoundTrip(probe(11_050, 2_000));
  playback.recordTimeout(13_000, 10_000);
  playTo(playback, 11_016, 26_000);
  const afterHidden = playback.take(26_000);
  assert.ok(afterHidden);
  assert.deepEqual([afterHidden.hitch100, afterHidden.maxFrameMs, afterHidden.rttSamples, afterHidden.timeouts], [0, 16, 0, 0]);
  assert.equal(afterHidden.buildId, null);

  connected = false;
  playback.frame(26_016, true);
  playback.frame(39_000, true);
  connected = true;
  playTo(playback, 42_000, 43_000);
  const resumed = 42_000 + PLAYBACK_MAX_WINDOW_MS + 1;
  assert.equal(playback.take(resumed), undefined);
  playTo(playback, resumed, resumed + PLAYBACK_INTERVAL_MS);
  const afterGap = playback.take(resumed + PLAYBACK_INTERVAL_MS);
  assert.ok(afterGap);
  assert.deepEqual([afterGap.hitch100, afterGap.maxFrameMs], [0, 16]);
});

test("an explicit visibility or generation reset excludes a probe from the previous window", () => {
  const playback = new ProductionPlayback(buildId, () => true);
  playTo(playback, 0, 5_000);
  playback.recordRoundTrip(probe(3_000, 12));
  playback.reset();
  playback.frame(5_100, true);
  playback.recordRoundTrip(probe(5_200, 250));
  playTo(playback, 5_116, 5_100 + PLAYBACK_INTERVAL_MS);
  const summary = playback.take(5_100 + PLAYBACK_INTERVAL_MS);
  assert.ok(summary);
  assert.equal(summary.rttSamples, 0);
  assert.equal(summary.hitch100, 0);
});

test("pairs the longest unrounded interval with the preceding render, including across take", () => {
  for (const takeFirst of [true, false]) {
    const playback = new ProductionPlayback(buildId, () => true);
    playback.frame(0, true);
    playback.finishFrame(0, 5, 65, 66, 0, 9);
    playback.frame(500.1, true);
    playback.finishFrame(500.1, 502.9, 520.4, 524.25, 18, 20);
    playTo(playback, 1_000.9, 15_000);
    const finish = () => playback.finishFrame(15_000, 15_003, 15_015, 15_019, 22, 22);
    if (!takeFirst) finish();
    const first = playback.take(15_025);
    if (takeFirst) finish();
    assert.ok(first);
    assert.equal(first.maxFrameMs, 500);
    assert.deepEqual(first.maxFramePhases, {
      beforeRenderMs: 2, renderMs: 18, afterRenderMs: 4, pipelineCacheMisses: 2,
    });
    assert.deepEqual(readPlaybackSummary(first), first);
    playTo(playback, 15_100, 30_025);
    const next = playback.take(30_025);
    assert.equal(next?.maxFrameMs, 100);
    assert.deepEqual(next?.maxFramePhases, {
      beforeRenderMs: 3, renderMs: 12, afterRenderMs: 4, pipelineCacheMisses: 0,
    });
    assert.equal(first.maxFramePhases?.pipelineCacheMisses, 2, "previous report is detached");
  }
});

test("a larger incomplete interval never reuses a stale or reset phase record", () => {
  for (const reason of ["missing", "stale", "reset", "hidden", "duplicate", "reversed", "late"]) {
    const playback = new ProductionPlayback(buildId, () => true);
    playback.frame(0, true);
    playback.finishFrame(0, 5, 12, 14);
    playback.frame(120, true);
    if (reason === "stale") playback.finishFrame(0, 5, 12, 14);
    if (reason === "reversed") playback.finishFrame(120, 132, 125, 140);
    if (reason === "late") playback.finishFrame(120, 130, 170, 700);
    if (["reset", "hidden", "duplicate"].includes(reason)) {
      playback.finishFrame(120, 125, 132, 134);
      if (reason === "reset") playback.reset();
      if (reason === "hidden") playback.frame(120, false);
      playback.frame(120, true);
    }
    playTo(playback, 620, 15_120);
    const summary = playback.take(15_120);
    assert.equal(summary?.maxFrameMs, 500, reason);
    assert.equal(summary?.maxFramePhases, undefined, reason);
  }
});

test("unavailable or discontinuous pipeline counters stay unknown, short frames stay unreported", () => {
  for (const [before, after] of [[], [10, 9], [-1, 0], [1, Infinity], [0, 0.1]]) {
    const playback = new ProductionPlayback(buildId, () => true);
    playback.frame(0, true);
    playback.finishFrame(0, 1, 2, 3, before, after);
    playTo(playback, 100, 15_000);
    assert.equal(playback.take(15_000)?.maxFramePhases?.pipelineCacheMisses, null);
    playback.finishFrame(15_000, 15_001, 15_020, 15_021);
    playTo(playback, 15_099.9, 30_000);
    const next = playback.take(30_000);
    assert.equal(next?.maxFrameMs, 99);
    assert.equal(next?.maxFramePhases, undefined);
  }
});
