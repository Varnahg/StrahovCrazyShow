import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { assessFrameSample, gameplayAcceptancePolicy } from "../shared/gameplay-acceptance";
const { GameplayAcceptanceCollector, evaluateGameplayLog } = await import(new URL("../scripts/gameplay-acceptance.mjs", import.meta.url).href);

const hash = "a".repeat(64), id = "11111111-1111-4111-8111-111111111111";
test("přesná percentile boundary odpovídá publikovanému Game benchmarku", () => {
  const sample = [...Array(570).fill(16), ...Array(30).fill(36)];
  const result = assessFrameSample(sample);
  assert.equal(result.metrics!.p95Ms, 36);
  assert.equal(result.metrics!.p99Ms, 36);
  assert.ok(result.metrics!.averageFps > 54);
  assert.equal(result.status, "failed");
  assert.deepEqual(result.reasons.map(reason => reason.code), ["p95-frame"]);
});
type RecordRow = { seq: number; atMs: number; kind: string; data: any };
function records({ seconds = 70, moving = true, dispose = true }: { seconds?: number; moving?: boolean; dispose?: boolean } = {}) {
  const out: RecordRow[] = [];
  const add = (atMs: number, kind: string, data: object = {}) => out.push({ seq: out.length, atMs, kind, data });
  add(0, "session-start"); add(1, "browser-state", { visibility: "visible", focused: true }); add(1000, "game-ready");
  for (let index = 0; index < seconds; index++) {
    const fromMs = 1000 + index * 1000, toMs = fromMs + 1000;
    add(toMs + 1, "frame-window", { fromMs, toMs, frameMs: Array(60).fill(1000 / 60), summary: { frames: 60 },
      visibility: "visible", afterVisibilityChange: false, contextAtMs: toMs,
      context: { mode: "multiplayer", connection: "connected", position: { x: moving ? index * 4 : 0, y: 0, z: 0 },
        speed: moving ? 4 : 0, rendering: { quality: index < 20 ? "medium" : index < 40 ? "high" : "low" },
        network: { corrections: index, resyncs: 0, authorityAgeMs: 10, timeline: { inputEpoch: 1 } } } });
  }
  if (dispose) add((seconds + 1) * 1000 + 2, "game-dispose");
  return out;
}
function batch(input: RecordRow[]) {
  return { type: "batch", schemaVersion: 1, sessionId: id, batchId: 0, source: { buildSnapshotId: hash }, records: input };
}
function assess(input: RecordRow[], policy: object = {}) {
  const collector = new GameplayAcceptanceCollector({ sourceHash: hash, policy });
  collector.addBatch(batch(input)); return collector.assessment({ completeSession: true });
}

type Motion = { fromMs: number; toMs: number; previous: unknown; current: unknown; movementMs: number; distance: number };
function motionRecords(seconds: number) {
  const input = records({ seconds });
  for (const { kind, data } of input) if (kind === "frame-window") {
    // Přesně 1 s bez zaokrouhlování součtu 60 zlomkových intervalů.
    data.frameMs = Array(80).fill(12.5);
    data.summary.frames = data.frameMs.length;
    data.context.vehicle = true;
  }
  return input;
}

function collectMotion(input: RecordRow[]) {
  const segments: Motion[] = [];
  const collector = new GameplayAcceptanceCollector({ sourceHash: hash, onMotion: (segment: Motion) => segments.push(segment) });
  collector.addBatch(batch(input));
  return { segments, result: collector.assessment({ completeSession: true }) };
}

test("couvání v autě má stejnou dráhu a dobu jako jízda vpřed, callback dostává přesné vzorky", () => {
  const input = motionRecords(4);
  const windows = input.filter(row => row.kind === "frame-window").map(row => row.data);
  for (const [i, window] of windows.entries()) {
    window.contextAtMs = [1100, 2300, 3100, 4100][i];
  }
  const forward = assess(input);
  for (const { context } of windows) {
    context.speed *= -1;
    context.position.x *= -1;
  }
  const { segments, result } = collectMotion(input);
  assert.deepEqual(result.coverage, forward.coverage);
  assert.equal(result.coverage.travelMetres, 12);
  assert.equal(result.coverage.movementSeconds, 2.8);
  assert.deepEqual(segments.map(s => [s.fromMs, s.toMs, s.movementMs, s.distance]),
    [[1100, 2300, 1000, 4], [2300, 3100, 800, 4], [3100, 4100, 1000, 4]]);
  for (const [i, segment] of segments.entries()) {
    assert.equal(segment.previous, windows[i].context);
    assert.equal(segment.current, windows[i + 1].context);
  }
});

test("pozdní uzavření okna přiřadí i několik korekcí právě mezi příslušné vzorky polohy", () => {
  const input = motionRecords(6);
  for (const row of input) if (row.kind === "frame-window") row.data.contextAtMs = row.data.fromMs + 100;
  const correction = (atMs: number, correctionMetres: number, resync = false) => input.push({
    seq: 0, atMs, kind: "network-correction", data: { resync, correctionMetres, correctionAvailable: true },
  });
  // Okno s polohou z 2100 ms dorazí až v 3001 ms, po první korekci.
  correction(2250, 0.35);
  correction(3800, 0.01, true);
  correction(5100, 0.4);
  correction(5400, 0.1);
  input.sort((a, b) => a.atMs - b.atMs).forEach((row, seq) => { row.seq = seq; });
  const { segments, result } = collectMotion(input);
  assert.deepEqual(segments.map(s => [s.fromMs, s.toMs]), [[1100, 2100], [5100, 6100]]);
  assert.equal(result.coverage.travelMetres, 8);
  assert.equal(result.coverage.movementSeconds, 2);
  assert.equal(result.network.resyncs, 1);
  assert.equal(result.network.detailedCorrectionEvents, 4);
});

test("při couvání dál platí bariéry připojení, epochy, korekce, geometrie i návaznosti", () => {
  const cases: Record<string, (a: RecordRow["data"], b: RecordRow["data"]) => void> = {
    epoch: (_, b) => { b.context.network.timeline.inputEpoch++; },
    resync: (_, b) => { b.context.network.resyncs++; },
    disconnected: (_, b) => { b.context.connection = "disconnected"; },
    invalidContext: a => { delete a.context.rendering; },
    missingAuthorityAge: a => { delete a.context.network.authorityAgeMs; },
    hidden: (_, b) => { b.visibility = "hidden"; },
    gap: (_, b) => { b.fromMs += 5; },
    overlap: (_, b) => { b.fromMs -= 5; },
    repeatedSample: (a, b) => { b.contextAtMs = a.contextAtMs; },
    slow: (_, b) => { b.context.speed = -0.24; },
    stationary: (_, b) => { b.context.position.x = 0; },
    teleport: (_, b) => { b.context.position.x = -12; },
    onFoot: (_, b) => { b.context.vehicle = false; },
  };
  for (const [name, change] of Object.entries(cases)) {
    const input = motionRecords(2);
    for (const row of input) if (row.kind === "frame-window") {
      row.data.context.speed = -4;
      row.data.context.position.x *= -1;
    }
    change(input[3].data, input[4].data);
    const { segments, result } = collectMotion(input);
    assert.equal(segments.length, 0, name);
    assert.equal(result.coverage.travelMetres, 0, name);
    assert.equal(result.coverage.movementSeconds, 0, name);
  }
  const uncertain = records({ seconds: 2 });
  uncertain.splice(4, 0, { seq: 4, atMs: 2050, kind: "network-correction", data: { resync: true, correctionAvailable: false } });
  uncertain.forEach((row, seq) => { row.seq = seq; });
  const { segments, result } = collectMotion(uncertain);
  assert.equal(segments.length, 0);
  assert.ok(result.reasons.some((r: any) => r.code === "invalid-correction"));

  const regressed = motionRecords(3);
  regressed[4].data.contextAtMs = 1800;
  const reversedClock = collectMotion(regressed);
  assert.equal(reversedClock.segments.length, 0);
  assert.ok(reversedClock.result.reasons.some((r: any) => r.code === "invalid-context"));
});

test("krátký frame sample má vlastní scope a explicitní tolerance", () => {
  const good = assessFrameSample(Array(600).fill(1000 / 60));
  assert.equal(good.status, "passed"); assert.equal(good.scope, "frame-sample");
  const bad = assessFrameSample([...Array(599).fill(1000 / 60), 1000]);
  assert.equal(bad.status, "failed"); assert.ok(bad.reasons.some(reason => reason.code === "max-frame"));
  assert.equal(bad.metrics?.maxMs, 1000);
  const slow = assessFrameSample(Array(200).fill(50));
  assert.equal(slow.status, "failed"); assert.ok(slow.reasons.some(reason => reason.code === "average-fps"));
  assert.ok(slow.reasons.some(reason => reason.code === "hitch-fraction"));
});

test("chybějící, neplatné, řídké a příliš krátké intervaly nejsou zelené", () => {
  for (const input of [undefined, [], [NaN], [Infinity], [0], [-1], ["16"], [16, null], Array(1000)])
    assert.equal(assessFrameSample(input).status, "inconclusive");
  assert.equal(assessFrameSample(Array(10).fill(16)).status, "inconclusive");
  assert.throws(() => gameplayAcceptancePolicy({ targetFps: 0 }));
  assert.throws(() => gameplayAcceptancePolicy({ minMovementSeconds: 0 }));
  assert.throws(() => gameplayAcceptancePolicy({ maxHitchFraction: 2 }));
  assert.throws(() => gameplayAcceptancePolicy({ unknown: 1 } as any));
});

test("přejímka vyžaduje skutečnou viditelnou délku, trasu a síťové údaje", () => {
  const good = assess(records());
  assert.equal(good.status, "passed", JSON.stringify(good.reasons));
  assert.equal(good.observationScope, "complete-game-session");
  assert.ok(good.coverage.movementSeconds >= 20); assert.ok(good.coverage.travelMetres >= 20);
  assert.deepEqual(good.coverage.qualities, ["medium", "high", "low"]);
  const idle = assess(records({ moving: false }));
  assert.equal(idle.status, "inconclusive"); assert.ok(idle.reasons.some((r: any) => r.code === "missing-movement"));
  const short = assess(records({ seconds: 10 }));
  assert.equal(short.status, "inconclusive"); assert.equal(short.coverageComplete, false);
  const noNet = records(); delete noNet[3].data.context.network;
  assert.equal(assess(noNet).status, "inconclusive");
});

test("celá relace potřebuje ukončení, plánované měřicí okno ho nenahrazuje", () => {
  const input = records({ dispose: false });
  assert.equal(assess(input).status, "inconclusive");
  const collector = new GameplayAcceptanceCollector({ sourceHash: hash }); collector.addBatch(batch(input));
  assert.equal(collector.assessment().status, "passed");
  assert.equal(collector.assessment().observationScope, "planned-measurement-window");
});

test("skryté a přechodové snímky nevytvoří důkaz pohybu; změna kvality zásek neskryje", () => {
  const hidden = records(); for (const row of hidden.filter(r => r.kind === "frame-window")) row.data.visibility = "hidden";
  assert.equal(assess(hidden).status, "inconclusive"); assert.equal(assess(hidden).coverage.visibleSeconds, 0);
  const transition = records(); for (const row of transition.filter(r => r.kind === "frame-window")) row.data.afterVisibilityChange = true;
  assert.equal(assess(transition).status, "inconclusive");
  const high = records(); high[25].data.frameMs[0] = 1371;
  const result = assess(high);
  assert.equal(result.status, "failed"); assert.equal(result.coverageComplete, false);
  assert.ok(result.coverageIssues.some((r: any) => r.code === "window-duration"));
  assert.ok(result.reasons.some((r: any) => r.code === "max-frame"));
});

test("mezery, změna identity a pokles kumulativních čítačů neprojdou", () => {
  const gap = records(); gap.splice(20, 1); assert.equal(assess(gap).status, "inconclusive");
  const reset = records(); reset[20].data.context.network.corrections = 0; reset[20].data.context.network.timeline.inputEpoch = 2;
  const result = assess(reset); assert.equal(result.status, "inconclusive");
  assert.ok(result.reasons.some((r: any) => r.code === "network-counter-reset"));
  const collector = new GameplayAcceptanceCollector({ sourceHash: hash });
  collector.addBatch({ ...batch(records()), source: { buildSnapshotId: "b".repeat(64) } });
  assert.equal(collector.assessment().status, "inconclusive");
  const doubled = records(); doubled[20] = { ...doubled[20], kind: "game-ready", data: {} };
  assert.equal(assess(doubled).status, "inconclusive");
});

test("resync event a snapshot se nesčítají; korekce není cesta", () => {
  const input = records();
  const firstWindow = input[3];
  input.splice(4, 0, { seq: 4, atMs: firstWindow.atMs + 1, kind: "network-correction", data: { resync: true, correctionAvailable: true, correctionMetres: 1.5 } });
  input.forEach((row, index) => { row.seq = index; if (row.kind === "frame-window" && index > 4) row.data.context.network.resyncs = 1; });
  const result = assess(input);
  assert.equal(result.network.resyncEvents, 1); assert.equal(result.network.resyncCounterDelta, 1); assert.equal(result.network.resyncs, 1);
  assert.equal(result.status, "failed"); assert.ok(result.reasons.some((r: any) => r.code === "position-correction"));
  const teleports = records({ moving: false });
  for (const row of teleports.filter(row => row.kind === "frame-window")) row.data.context.position.x = row.seq * 20;
  assert.equal(assess(teleports).coverage.travelMetres, 0);
});

test("úplné seq nepovolí chybějící první, poslední ani navazující přechodová okna", () => {
  const renumber = (rows: RecordRow[]) => rows.map((row, seq) => ({ ...row, seq }));
  const leading = records(); leading.splice(3, 5);
  const leadResult = assess(renumber(leading));
  assert.equal(leadResult.status, "inconclusive"); assert.ok(leadResult.coverage.visibleSeconds >= 60);
  assert.ok(leadResult.coverageIssues.some((r: any) => r.code === "leading-window-gap"));
  const trailing = records(); trailing.splice(trailing.length - 6, 5);
  const tailResult = assess(renumber(trailing));
  assert.equal(tailResult.status, "inconclusive"); assert.ok(tailResult.coverageIssues.some((r: any) => r.code === "trailing-window-gap"));
  const transition = records(); transition[3].data.visibility = "transition"; transition[3].data.afterVisibilityChange = true;
  transition.splice(4, 5);
  assert.ok(assess(renumber(transition)).coverageIssues.some((r: any) => r.code === "window-gap"));
  const normalStart = records(); normalStart[3].data.visibility = "transition"; normalStart[3].data.afterVisibilityChange = true;
  assert.equal(assess(normalStart).status, "passed", "první doložený transition se smí výslovně vyloučit");
  const normalEnd = records(); normalEnd.at(-1)!.atMs += 200;
  assert.equal(assess(normalEnd).status, "passed", "ukončení uvnitř jednoho přípustného intervalu není chybějící pětisekundový konec");
});

test("doložené skrytí vysvětluje mezeru, ukončení respektuje CPU a network-left hranici", () => {
  const hidden = records(); hidden.splice(23, 5);
  hidden.push({ seq: 0, atMs: 21000, kind: "browser-state", data: { visibility: "hidden" } });
  hidden.push({ seq: 0, atMs: 26000, kind: "browser-state", data: { visibility: "visible" } });
  hidden.sort((a, b) => a.atMs - b.atMs); hidden.forEach((row, seq) => { row.seq = seq; });
  assert.equal(assess(hidden).status, "passed", JSON.stringify(assess(hidden).reasons));
  const tail = records(); const last = tail.at(-2)!; last.data.cpuMs = Array(60).fill(50);
  last.data.recorderMaxMs = 0.2; last.atMs = last.data.toMs + 51;
  tail.at(-1)!.atMs = last.atMs + 150;
  tail.splice(tail.length - 1, 0, { seq: 0, atMs: last.atMs + 0.2, kind: "network-left", data: {} });
  tail.forEach((row, seq) => { row.seq = seq; });
  assert.equal(assess(tail).status, "passed", JSON.stringify(assess(tail).reasons));
  const longTail = records(); longTail.at(-2)!.data.cpuMs = Array(60).fill(5000); longTail.at(-2)!.atMs += 5000; longTail.at(-1)!.atMs += 5000;
  assert.notEqual(assess(longTail).status, "passed", "dlouhý poslední callback nesmí zakrýt pětisekundovou chybějící frametime část");
});

test("zastaralá autorita nebo čekání bez resync odpovědi nesmí projít při zdravém FPS", () => {
  const stale = records();
  for (const row of stale.filter(row => row.kind === "frame-window" && row.atMs > 22000)) {
    row.data.context.speed = 0; row.data.context.position.x = 80; row.data.context.network.authorityAgeMs = 2000;
  }
  const result = assess(stale);
  assert.equal(result.status, "failed"); assert.equal(result.frameSample.status, "passed"); assert.equal(result.network.resyncs, 0);
  assert.ok(result.reasons.some((r: any) => r.code === "stale-authority"));
  const waiting = records();
  for (let i = 0; i < 3; i++) waiting.push({ seq: 0, atMs: 23000 + i * 1000, kind: "network-timeline-wait", data: { reason: "prediction-budget", recoveryRequested: true } });
  waiting.sort((a, b) => a.atMs - b.atMs); waiting.forEach((row, seq) => { row.seq = seq; });
  const waits = assess(waiting); assert.equal(waits.status, "failed"); assert.equal(waits.network.timelineWaits, 3); assert.equal(waits.network.resyncs, 0);
  assert.ok(waits.reasons.some((r: any) => r.code === "timeline-wait-rate"));
  const missing = records(); delete missing[20].data.context.network.authorityAgeMs;
  assert.equal(assess(missing).status, "inconclusive");
  const disconnected = records(); disconnected[20].data.context.connection = "disconnected";
  assert.equal(assess(disconnected).status, "failed");
});

test("archiv uživatelova hraní selže na skutečných zásecích a synchronizaci", async () => {
  const path = "docs/performance/evidence/gameplay-frame-cost-20261103/user-playtest-20261104/recording.jsonl.gz";
  const result = await evaluateGameplayLog(path, { sourceHash: "2cdef569736faa5d3af601db33363b4f2430d2f80937e8cf15c1e67ec912c144" });
  assert.equal(result.status, "failed", JSON.stringify(result.reasons));
  assert.equal(result.records, 7534); assert.equal(result.frameSample.metrics.maxMs, 6661.6);
  assert.equal(result.network.resyncs, 159); assert.ok(result.network.maxCorrectionMetres > 2.67);
  assert.equal(result.coverage.windows, 373); assert.equal(result.coverageComplete, false);
  assert.ok(result.coverage.movementSeconds >= 20); assert.ok(result.coverage.travelMetres >= 20);
  for (const code of ["average-fps", "p95-frame", "max-frame", "resync-rate", "position-correction", "window-duration"])
    assert.ok(result.reasons.some((r: any) => r.code === code), code);
});

test("přímý Node CLI čte TypeScript helper, neúplný JSONL nedostane PASS a výstup se nepřepíše", async () => {
  const dir = await mkdtemp(join(tmpdir(), "gameplay-gate-"));
  try {
    const input = join(dir, "sample.jsonl"), output = join(dir, "result.json");
    await writeFile(input, JSON.stringify(batch(records())) + "\n");
    const run = spawnSync(process.execPath, ["scripts/gameplay-acceptance.mjs", input, "--source", hash, "--output", output], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr); assert.equal(JSON.parse(await readFile(output, "utf8")).status, "passed");
    const rerun = spawnSync(process.execPath, ["scripts/gameplay-acceptance.mjs", input, "--source", hash, "--output", output], { encoding: "utf8" });
    assert.notEqual(rerun.status, 0); assert.match(rerun.stderr, /EEXIST/);
    await writeFile(input, JSON.stringify(batch(records())));
    const partial = await evaluateGameplayLog(input, { sourceHash: hash });
    assert.equal(partial.status, "inconclusive"); assert.ok(partial.reasons.some((r: any) => r.code === "unterminated-jsonl"));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
