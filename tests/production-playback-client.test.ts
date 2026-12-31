import assert from "node:assert/strict";
import test from "node:test";
import { ProductionPlayback } from "../client/production-playback";
import type { ProbeMeasurement } from "../client/network-probe";
import {
  PLAYBACK_INTERVAL_MS, PLAYBACK_MAX_WINDOW_MS, readPlaybackFrameGaps, readPlaybackSummary,
} from "../shared/production-playback";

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

test("a probe carries only closed arrivals, even during the post-render gap", () => {
  const p = new ProductionPlayback(buildId, () => true);
  p.recordAdditions(0, 20); // no measured game frame yet
  playTo(p, 0, 14_984);
  p.recordAdditions(14_990, 1);
  p.frame(15_000, true);
  p.finishFrame(15_000, 15_002, 15_010, 15_012, 0, 0);
  p.recordAdditions(15_040.8, 2);
  const first = p.takeProbe(15_050);
  assert.equal(first?.joinTiming?.additions, 1);
  p.recordAdditions(15_050.7, 3);
  p.frame(15_600, true);
  playTo(p, 15_616, 30_050);
  const next = p.takeProbe(30_050);
  assert.deepEqual(next?.joinTiming, {
    additions: 5, maxIndex: 1, atMax: 5, firstMs: 40, beforeFrames: 1, afterFrames: null,
  });
  assert.equal(next?.playback.maxFramePhases?.renderMs, 8);
  assert.deepEqual(readPlaybackSummary(next?.playback), next?.playback);
  assert.equal(first?.joinTiming?.additions, 1);
});

test("a prior arrival can precede a stall across one take, then expires", () => {
  const p = new ProductionPlayback(buildId, () => true);
  playTo(p, 0, 14_984);
  p.recordAdditions(14_997, 1);
  p.frame(15_000, true);
  assert.equal(p.takeProbe(15_000)?.joinTiming?.additions, 1);
  for (const at of [15_000, 30_000]) {
    p.frame(at + 16, true);
    playTo(p, at + 616, at + 15_000);
    const next = p.takeProbe(at + 15_000);
    assert.equal(next?.joinTiming?.beforeFrames, at === 15_000 ? 2 : null);
    assert.equal(next?.joinTiming?.additions, 0);
  }
});

test("a hidden, reset, invalid, expired or disconnected interval cannot attribute arrivals", () => {
  for (const why of ["hidden", "reset", "nonfinite", "reversed", "expired", "disconnect"]) {
    let playing = true;
    const p = new ProductionPlayback(buildId, () => playing);
    p.frame(100, true);
    p.recordAdditions(105, 1);
    p.frame(110, true);
    p.recordAdditions(112, 5);
    if (why === "hidden") p.frame(117, false);
    if (why === "reset") p.reset();
    if (why === "nonfinite") p.frame(NaN, true);
    if (why === "reversed") p.frame(80, true);
    if (why === "expired") p.frame(61_000, true);
    if (why === "disconnect") {
      playing = false;
      p.recordAdditions(120, 1);
      playing = true;
    }
    const start = why === "expired" ? 61_000 : why === "reversed" ? 80 : 200;
    if (why !== "expired" && why !== "reversed") p.frame(start, true);
    playTo(p, start + 500, start + 15_000);
    assert.deepEqual(p.takeProbe(start + 15_000)?.joinTiming, {
      additions: 0, maxIndex: 1, atMax: 0, firstMs: null, beforeFrames: null, afterFrames: null,
    }, why);
  }
});

test("unusable timing leaves the original playback intact and two equal maxima retain the first", () => {
  const p = new ProductionPlayback(buildId, () => true);
  p.frame(0, true);
  p.recordAdditions(501, 2);
  playTo(p, 500, 15_000);
  const first = p.takeProbe(15_000);
  assert.equal(first?.playback.hitch500, 1);
  assert.equal(first?.joinTiming, undefined);
  p.frame(15_500, true);
  p.recordAdditions(15_520, 20);
  playTo(p, 16_000, 30_000);
  assert.deepEqual(p.takeProbe(30_000)?.joinTiming, {
    additions: 20, maxIndex: 1, atMax: 0, firstMs: null, beforeFrames: null, afterFrames: 1,
  });
});

test("the open interval crosses a report boundary with its own N−3 to N history, even on a quiet window", () => {
  for (const beforeFinish of [true, false]) {
    const p = new ProductionPlayback(buildId, () => true);
    playTo(p, 0, 14_952);
    for (const [at, delta] of [[14_952, 7], [14_968, 0], [14_984, 3]]) {
      p.finishFrame(at, at + 1, at + 8, at + 10, 10, 10 + delta);
      p.frame(at + 16, true);
    }
    const finish = () => p.finishFrame(15_000, 15_001, 15_012, 15_012, 20, 20);
    if (!beforeFinish) {
      finish();
      p.recordGapTimer(15_020);
    }
    const quiet = p.takeProbe(15_025);
    if (beforeFinish) finish();
    assert.ok(quiet);
    assert.deepEqual(Object.keys(quiet), ["playback"]);
    p.recordGapTimer(15_055);
    assert.equal(p.takeProbe(15_500), undefined);
    p.recordGapTimer(17_111);
    p.frame(17_177, true);
    p.finishFrame(17_177, 17_182, 17_650, 17_652, 22, 26);
    p.frame(17_677, true);
    p.frame(17_777, true); // no finish: the whole interval remains unmeasured
    playTo(p, 17_793, 30_025);
    const report = p.takeProbe(30_025);
    assert.ok(report);
    assert.deepEqual([report.playback.hitch100, report.playback.hitch500], [3, 2]);
    assert.deepEqual(report.frameGaps, {
      from100: { totalUs: 2_777_000, callbackUs: 487_000, outsideUs: 2_190_000,
        callbackMajority: 1, outsideMajority: 1, unmeasured: 1 },
      from500: { totalUs: 2_677_000, callbackUs: 487_000, outsideUs: 2_190_000,
        callbackMajority: 1, outsideMajority: 1, unmeasured: 0 },
      maxGapTimerCalls: beforeFinish ? 2 : 3, pipelineN3: 7, pipelineN2: 0, pipelineN1: 3, pipelineN: 0,
    });
    assert.deepEqual(readPlaybackFrameGaps(report.frameGaps, report.playback), report.frameGaps);
    assert.equal(report.joinTiming?.maxIndex, 1);
    p.frame(30_125, true);
    playTo(p, 30_141, 45_025);
    const next = p.takeProbe(45_025);
    assert.equal(next?.frameGaps?.from100.totalUs, 100_000);
    assert.equal(next?.frameGaps?.from500.totalUs, 0);
    assert.equal(next?.frameGaps?.pipelineN3, null);
    assert.equal(next?.frameGaps?.maxGapTimerCalls, null);
    assert.equal(report.frameGaps.pipelineN3, 7);
    assert.equal(report.frameGaps.from100.totalUs, 2_777_000);
  }
});

test("a replacement maximum snapshots missing, reset and valid counters without inventing phase time", () => {
  const p = new ProductionPlayback(buildId, () => true);
  p.frame(0, true);
  p.finishFrame(0, 1, 2, 3, 1, 10);
  p.recordGapTimer(25);
  p.frame(500.125, true);
  p.finishFrame(500.125, 501, 505, 511, 20, 21);
  p.frame(516, true);
  p.finishFrame(516, 520, 525, 526, 28, 1);
  p.frame(532, true);
  p.finishFrame(532, 533, 535, 549, 1, 2); // late
  p.frame(548, true);
  p.finishFrame(548, 550, 560, 565);
  p.recordGapTimer(600);
  p.recordGapTimer(635);
  p.frame(1048.25, true);
  p.finishFrame(1048.25, 1050, 1051, 1052, 23, 24);
  p.recordGapTimer(1100);
  playTo(p, 1548.5, 15_000);
  const report = p.takeProbe(15_000);
  assert.ok(report?.frameGaps);
  assert.equal(report.joinTiming?.maxIndex, 5);
  assert.equal(report.frameGaps.maxGapTimerCalls, 2, "first of two equal maxima, even without a counter");
  assert.deepEqual(report.frameGaps.from500, {
    totalUs: 1_500_625, callbackUs: 23_750, outsideUs: 1_476_875,
    callbackMajority: 0, outsideMajority: 3, unmeasured: 0,
  });
  const { pipelineN3, pipelineN2, pipelineN1, pipelineN } = report.frameGaps;
  assert.deepEqual([pipelineN3, pipelineN2, pipelineN1, pipelineN], [1, null, null, null]);
  assert.deepEqual(readPlaybackFrameGaps(report.frameGaps, report.playback), report.frameGaps);
});

test("discontinuities discard pending phases, stale history and previous gap totals", () => {
  for (const reason of ["hidden", "reset", "expired", "reversed", "invalid", "disconnect", "timer", "duplicate"]) {
    let active = true;
    const p = new ProductionPlayback(buildId, () => active);
    p.frame(0, true);
    p.finishFrame(0, 1, 2, 3, 0, 7);
    const boundary = reason === "duplicate" ? 16 : 500;
    p.frame(boundary, true);
    p.finishFrame(boundary, boundary + 1, boundary + 2, boundary + 3, 7, 9);
    p.recordGapTimer(boundary + 25);
    if (reason === "hidden") p.frame(550, false);
    if (reason === "reset") p.reset();
    if (reason === "invalid") p.frame(NaN, true);
    if (reason === "disconnect" || reason === "timer") {
      active = false;
      if (reason === "timer") p.recordGapTimer(590);
      else assert.equal(p.takeProbe(600), undefined);
      active = true;
    }
    const start = reason === "duplicate" ? boundary : reason === "reversed" ? 20 :
      reason === "expired" ? PLAYBACK_MAX_WINDOW_MS + 1 : 700;
    p.frame(start, true);
    playTo(p, start + 120, start + 15_000);
    const report = p.takeProbe(start + 15_000);
    assert.ok(report?.frameGaps, reason);
    assert.equal(report.frameGaps.maxGapTimerCalls, null, reason);
    const { from100, pipelineN3, pipelineN2, pipelineN1, pipelineN } = report.frameGaps;
    assert.deepEqual([pipelineN3, pipelineN2, pipelineN1, pipelineN], [null, null, null, null], reason);
    assert.deepEqual(from100, {
      totalUs: 120_000, callbackUs: 0, outsideUs: 0, callbackMajority: 0, outsideMajority: 0, unmeasured: 1,
    }, reason);
    assert.deepEqual(readPlaybackFrameGaps(report.frameGaps, report.playback), report.frameGaps, reason);
  }
});

test("the input timer is confined to the measured gap and cannot poison the next maximum", () => {
  for (const [times, expected] of [
    [[], 0], [[30, 65, 98, 3999], 4], [[29], null], [[50, 50], null], [[50, 45], null],
    [[NaN, 70], null], [[Infinity], null], [[4039], null], [[4040], null],
  ] as const) {
    const p = new ProductionPlayback(buildId, () => true);
    p.recordGapTimer(-1); // before the first frame
    p.frame(0, true);
    p.recordGapTimer(15); // no observed callback end yet
    p.finishFrame(0, 1, 29, 30, 5, 5);
    for (const at of times) p.recordGapTimer(at);
    p.frame(4039, true);
    p.recordGapTimer(4040); // already closed
    playTo(p, 4055, 15_000);
    const first = p.takeProbe(15_000);
    assert.ok(first?.frameGaps);
    assert.equal(first.frameGaps.maxGapTimerCalls, expected, String(times));
    assert.equal(first.frameGaps.from500.outsideUs, 4_009_000);
    assert.deepEqual(readPlaybackFrameGaps(first.frameGaps, first.playback), first.frameGaps);
    p.finishFrame(15_000, 15_005, 15_200, 15_500);
    playTo(p, 15_500, 30_000);
    const next = p.takeProbe(30_000);
    assert.ok(next?.frameGaps);
    assert.equal(next.frameGaps.maxGapTimerCalls, 0);
    assert.equal(next.frameGaps.from500.outsideUs, 0);
    assert.deepEqual(readPlaybackFrameGaps(next.frameGaps, next.playback), next.frameGaps);
  }
});

test("the full window admits both a single maximum and the highest possible number of hitches", () => {
  for (const step of [100, 500, PLAYBACK_MAX_WINDOW_MS]) {
    const p = new ProductionPlayback(buildId, () => true);
    p.frame(0, true);
    for (let at = 0; at < PLAYBACK_MAX_WINDOW_MS; at += step) {
      p.finishFrame(at, at, at + step / 2, at + step / 2, 0, 0);
      p.frame(at + step, true);
    }
    const report = p.takeProbe(PLAYBACK_MAX_WINDOW_MS);
    assert.ok(report?.frameGaps);
    assert.equal(report.playback.hitch100, PLAYBACK_MAX_WINDOW_MS / step);
    assert.equal(report.frameGaps.from100.totalUs, 60_000_000);
    assert.equal(report.frameGaps.from100.callbackUs, 30_000_000);
    assert.equal(report.frameGaps.from100.outsideUs, 30_000_000);
    assert.equal(report.frameGaps.from500.totalUs, step >= 500 ? 60_000_000 : 0);
    assert.deepEqual(readPlaybackFrameGaps(report.frameGaps, report.playback), report.frameGaps);
  }
});
