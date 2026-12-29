import { test } from "node:test";
import assert from "node:assert/strict";
import type { RaceWorld } from "../client/race/world-visit";
import { RaceSession } from "../client/race/session";
import { RaceControls } from "../client/race/controls";
import { RaceManager } from "../server/race/manager";
import type { RaceCommand, RaceEvent } from "../shared/race/contract";

test("controls transmit held Shift, cancel opposite axes and clear held keys on blur", () => {
  const controls = new RaceControls();
  controls.hold("KeyW", true);
  controls.hold("ArrowRight", true);
  controls.hold("Space", true);
  controls.hold("ShiftRight", true);
  assert.deepEqual(controls.read(0), { throttle: 1, steer: 1, brake: true, boost: true });
  controls.hold("KeyA", true);
  controls.hold("ShiftRight", true);
  assert.equal(controls.read(.01), undefined);
  assert.deepEqual(controls.read(.03), { throttle: 1, steer: 0, brake: true, boost: true });
  controls.hold("ShiftRight", false);
  controls.hold("ShiftLeft", true);
  controls.hold("ShiftLeft", false);
  assert.equal(controls.read(.05)?.boost, false);
  controls.clear();
  assert.deepEqual(controls.read(0), { throttle: 0, steer: 0, brake: false, boost: false });
});

const world = { draw() {} } as RaceWorld;
const settle = () => new Promise(resolve => setImmediate(resolve));
function fixture(fail = false) {
  const commands: RaceCommand[] = [], changes: boolean[] = [], notices: string[] = [];
  let created = 0, rendered = 0, disposed = 0, cancelled = 0;
  let latest!: RaceEvent;
  const manager = new RaceManager((_, event) => { latest = event; }, () => {});
  const session = new RaceSession(message => { commands.push(message); return true; },
    value => changes.push(value), value => notices.push(value), async () => () => {
      created++;
      if (fail) throw Error("renderer unavailable");
      return { render() { rendered++; }, dispose() { disposed++; }, camera: null!,
        look: { cancel() { cancelled++; } } };
    });
  assert.ok(manager.join("me", "Pilot"));
  const start = () => session.receive(latest);
  const render = () => session.render(world, .05);
  const totals = () => [created, rendered, disposed];
  return { start, session, notices, changes, commands, render, totals, cancelled: () => cancelled };
}

test("cancel while loading, re-enter and release exactly one scene even after duplicate exit", async () => {
  const f = fixture();
  assert.ok(!f.session.tryJoin({ x: 0, z: 0, y: .8 }, 0));
  for (let i=0; i<3; i++) f.session.tryJoin({ x: 134, z: 8, y: .8 }, 0);
  assert.deepEqual(f.commands, [{ type: "join" }]);
  f.start();
  f.render();
  f.session.close();
  await settle();
  assert.deepEqual(f.totals(), [0,0,0]);
  f.start();
  f.render();
  await settle();
  f.render();
  const view = f.session.snapshot()!;
  assert.ok(view.loaded);
  f.session.neutral();
  assert.equal(f.cancelled(),1);
  const heat = view.frame.heat;
  f.session.receive({ type: "left", heat: heat - 1, reason: "old" });
  assert.equal(f.session.snapshot(), view);
  f.session.receive({ type: "frame", frame: { ...view.frame, phase: "running" }, you: view.you });
  f.session.controls.hold("KeyW", true);
  f.render();
  f.session.toggleExit();
  assert.ok(f.session.snapshot()?.confirmExit);
  assert.deepEqual(f.commands.at(-1), { type: "drive", heat, seq: 2, throttle: 0, steer: 0, brake: false, boost: false });
  f.session.action({ type: "leave" });
  f.session.receive({ type: "left", heat, reason: "bye" });
  f.session.close();
  assert.deepEqual(f.changes, [true,false,true,false]);
  assert.deepEqual(f.notices, ["bye"]);
  assert.deepEqual(f.totals(), [1,2,1]);
});

test("failed scene creation requests an authoritative return without retrying every frame", async t => {
  t.mock.method(console, "error", () => {});
  const f = fixture(true);
  f.start();
  f.render();
  await settle();
  f.render();
  const heat = f.session.snapshot()!.frame.heat;
  assert.deepEqual(f.commands, [{ type: "leave", heat }]);
  assert.deepEqual(f.totals(), [1,0,0]);
  f.session.receive({ type: "left", heat, reason: "bye" });
  assert.match(f.notices[0], /nepodařilo/);
});
