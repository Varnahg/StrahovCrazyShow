import { test } from "node:test";
import assert from "node:assert/strict";
import { RaceTelemetry } from "../client/race/telemetry";
import { SessionDiagnostics } from "../client/session-diagnostics";
import { validateDiagnosticsBatch, type DiagnosticsBatch } from "../shared/session-diagnostics";
import type { RaceSession } from "../client/race/session";
import type { RaceDriver } from "../shared/race/contract";

async function setup() {
  let clock = 100;
  const posts: DiagnosticsBatch[] = [];
  const now = () => clock;
  const recorder = new SessionDiagnostics({
    hostname: "127.0.0.1", now,
    wallNow: () => 1_798_000_000_000 + clock,
    makeSessionId: () => "0b8c490b-1740-4aba-8a1c-f36d0b28108a",
    setInterval: () => 0, clearInterval: () => {},
    fetch: async (url, init) => {
      if (String(url).endsWith("/status"))
        return Response.json({ enabled: true, schemaVersion: 1, sourceId: "abc", source: { gitHead: "def", dirty: true } });
      const batch = JSON.parse(String(init?.body)) as DiagnosticsBatch;
      posts.push(batch);
      return Response.json({ saved: true, sessionId: batch.sessionId, batchId: batch.batchId,
        savedAt: new Date(clock + 1_798_000_000_000).toISOString() });
    },
  });
  recorder.start();
  await new Promise(resolve => setImmediate(resolve));
  const driver: RaceDriver = {
    slot: 2, name: "SecretDriver", color: 0, style: "sport", ready: true, x: 4, z: 9, yaw: .1,
    vx: 10, vz: 0, speed: 10, steer: 0, drifting: false, charge: 0, boosting: true, progress: 5,
    lap: 1, nextGate: 2, wrongWay: false, rank: 1, bestMs: null, finishMs: null,
  };
  const view: NonNullable<ReturnType<RaceSession["snapshot"]>> = {
    frame: { phase: "lobby", tick: 17, heat: 1, elapsedMs: 0, laps: 3, host: 2, countdown: 0, remainingMs: 500,
      drivers: [{ ...driver, slot: 0, name: "HiddenCompetitor", x: 9999 }, driver] },
    you: 2, cockpit: false, confirmExit: false, loaded: true, leaving: false,
  };
  const enter = () => new RaceTelemetry(recorder, { snapshot: () => view }, now);
  const draw = (t: RaceTelemetry, at: number, complete = true) => {
    clock = at;
    const start = t.begin();
    if (complete) {
      clock += 2; t.beforeDraw();
      clock += 7; t.afterDraw();
      clock += 1;
    }
    t.finish(start, view);
  };
  const finish = async () => {
    await recorder.flush();
    assert.ok(posts.length > 0);
    for (const batch of posts) assert.ok(validateDiagnosticsBatch(batch));
    assert.doesNotMatch(JSON.stringify(posts), /SecretDriver|HiddenCompetitor|"x":9999/);
    const records = posts.flatMap(p => p.records);
    return { records, windows: records.filter(r => r.kind === "frame-window").map(r => r.data) };
  };
  return { view, enter, draw, finish, recorder };
}

test("actual local batches separate race phases and pair slow frames with completed callbacks", async () => {
  const { enter, draw, finish, view } = await setup();
  const t = enter();
  draw(t, 120, false);
  draw(t, 160); draw(t, 176);
  view.frame.phase = "countdown"; draw(t, 192); draw(t, 208);
  view.frame.phase = "running"; view.cockpit = true;
  draw(t, 224); draw(t, 240); draw(t, 416);
  view.frame.phase = "results"; draw(t, 432); draw(t, 448);
  t.close();
  const { records, windows } = await finish();
  assert.deepEqual(windows.map(w => w.frameMs), [[16], [16], [16], [16], [16, 176], [16], [16]]);
  assert.deepEqual(windows.map(w => (w.context as {phase:string}).phase),
    ["lobby","transition","countdown","transition","running","transition","results"]);
  assert.deepEqual(windows[4].phaseTotals, { racePrepare: 4, render: 14, raceTail: 2 });
  assert.deepEqual(windows[4].previousCallbackCpuMs, [null, 10]);
  assert.deepEqual(windows[4].gpuMs, [null, null]);
  const context = windows[4].context as Record<string, unknown>;
  assert.deepEqual(context.position, { x: 4, z: 9 });
  assert.equal(context.cockpit, true);
  assert.equal(records.filter(r => r.kind === "frame-hitch" && r.data.frameMs === 176).length, 1);
});

test("a stall while changing cameras stays in its own transition even within one race phase", async () => {
  const { enter, draw, finish, view } = await setup();
  const t = enter();
  view.frame.phase = "running";
  draw(t, 110); draw(t, 126);
  view.cockpit = true;
  draw(t, 302); draw(t, 318);
  t.close();
  const { windows } = await finish();
  assert.deepEqual(windows.map(w => w.frameMs), [[16], [176], [16]]);
  assert.deepEqual(windows[1].context, {
    mode: "race", phase: "transition", fromPhase: "running", fromCockpit: false,
    toPhase: "running", toCockpit: true, precedingCallbackMs: 10,
  });
  assert.equal((windows[0].context as { cockpit: boolean }).cockpit, false);
  assert.equal((windows[2].context as { cockpit: boolean }).cockpit, true);
});

test("hidden time, failed draws and repeated visits never leak into another frame group", async () => {
  const { enter, draw, finish, view, recorder } = await setup();
  const t = enter();
  draw(t, 130); draw(t, 150);
  t.visibilityChanged();
  draw(t, 9000); draw(t, 9017);
  draw(t, 9040, false);
  view.leaving = true;
  draw(t, 9500, false);
  t.close();
  view.leaving = false;
  const next = enter();
  draw(next, 10010); draw(next, 10029);
  next.close();
  recorder.recordFrame({ frameMs: 21, cpuMs: 1, gpuMs: null, phases: { render: 1 } }, () => ({ mode: "multiplayer" }));
  recorder.resetFrameContext();
  const { records, windows } = await finish();
  assert.deepEqual(windows.map(w => w.frameMs), [[20], [17], [19], [21]]);
  assert.deepEqual(windows[3].context, { mode: "multiplayer" });
  assert.equal(records.filter(r => r.kind === "action" && r.data.action === "race-leave").length, 2);
});
