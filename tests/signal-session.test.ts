import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.pure.js";
import { SignalSession } from "../client/signal/session";
import { SignalManager } from "../server/signal/manager";
import type { SignalCommand, SignalEvent, SignalFrame, SignalPlayer } from "../shared/signal/contract";
import { SIGNAL_MAPS, signalMap } from "../shared/signal/maps";
import { isSignalThreat } from "../shared/signal/messages";

const settle = () => new Promise(resolve => setImmediate(resolve));
const player = (slot = 0): SignalPlayer => ({
  slot, name: "Člen " + slot, x: 0, z: 0, yaw: 0, pitch: 0, alive: true, light: true, stamina: 1, noise: 0,
});
function frame(changes: Partial<SignalFrame> = {}): SignalFrame {
  return {
    heat: 7, tick: 20, phase: "lobby", host: 0, mapIndex: 0, elapsedMs: 0, collected: 0,
    players: [player()], collector: { x: 5, z: 9, yaw: 0, frozen: false }, ...changes,
  };
}

function fixture(send: (cmd: SignalCommand) => boolean = () => true, fail = false) {
  const commands: SignalCommand[] = [], changes: boolean[] = [], notices: string[] = [];
  let created = 0, rendered = 0, disposed = 0;
  const session = new SignalSession(cmd => { commands.push(cmd); return send(cmd); },
    active => changes.push(active), message => notices.push(message), async () => () => {
      created++;
      if (fail) throw Error("cannot create scene");
      return { render() { rendered++; }, dispose() { disposed++; } };
    });
  const canvas = { ownerDocument: { defaultView: null } } as unknown as HTMLCanvasElement;
  const render = () => session.render({} as AbstractEngine, canvas, 1 / 60);
  const load = async () => { render(); await settle(); render(); };
  const publish = (changes: Partial<SignalFrame> = {}, you = 0) =>
    session.receive({ type: "frame", frame: frame(changes), you });
  const left = (heat: number) => session.receive({ type: "left", heat, reason: "návrat" });
  return { session, commands, changes, notices, publish, left, load, render, totals: () => [created, rendered, disposed] };
}

test("late load, old frame and duplicate return never capture a new world visit", async () => {
  const f = fixture();
  f.render();
  f.publish();
  assert.equal(f.session.snapshot(), null);
  f.session.join();
  f.session.join();
  assert.deepEqual(f.commands, [{ type: "join" }]);
  f.publish();
  f.render();
  f.session.close();
  f.publish();
  await settle();
  assert.deepEqual(f.totals(), [0, 0, 0]);
  f.session.join();
  f.publish({ heat: 8 });
  await f.load();
  const view = f.session.snapshot();
  assert.ok(view?.loaded);
  f.publish({ heat: 8, tick: 19 });
  f.publish({ heat: 8, players: [player(1)] }, 1);
  f.publish({ heat: 9 });
  f.left(7);
  assert.equal(f.session.snapshot(), view);
  f.session.leave();
  f.session.leave();
  f.left(8);
  f.session.close();
  assert.deepEqual(f.totals(), [1, 1, 1]);
  assert.deepEqual(f.changes, [true, false, true, false]);
  assert.deepEqual(f.notices, ["návrat"]);
  assert.deepEqual(f.commands.at(-1), { type: "leave", heat: 8 });
});

test("exit during last running tick follows the next heat even if results arrived while leaving", () => {
  const f = fixture();
  f.session.join();
  f.publish({ phase: "running" });
  f.session.leave();
  f.publish({ phase: "won", tick: 23, collected: 255 });
  f.publish({ heat: 8, tick: 3 });
  assert.deepEqual(f.commands.slice(1), [{ type: "leave", heat: 7 }, { type: "leave", heat: 8 }]);
  f.left(7);
  assert.ok(f.session.snapshot()?.leaving);
  f.left(8);
  f.session.join();
  f.publish({ heat: 9 });
  assert.deepEqual(f.changes, [true, false, true]);
  assert.equal(f.session.snapshot()?.leaving, false);
  f.session.close();
});

test("one server manager, three clients, host transfer and a new solo visit", async () => {
  const clients = new Map<string, SignalSession>();
  const receive = (id: string, event: SignalEvent) => clients.get(id)!.receive(event);
  const manager = new SignalManager(receive, (id, heat, reason) => receive(id, { type: "left", heat, reason }));
  const step = () => { for (let i = 0; i < 3; i++) manager.step(); };
  const connect = (id: string) => {
    const f = fixture(cmd => {
      if (cmd.type === "join") return manager.join(id, id);
      manager.handle(id, cmd);
      return true;
    });
    clients.set(id, f.session);
    f.session.join();
    return f;
  };
  const a = connect("A"), b = connect("B"), c = connect("C");
  step();
  await Promise.all([a.load(), b.load(), c.load()]);
  const before = b.session.snapshot()!.frame;
  b.session.hostAction("map", before, 2);
  b.session.hostAction("start", before);
  assert.equal(b.commands.length, 1);
  a.session.leave();
  step();
  b.session.hostAction("start", before);
  assert.equal(b.commands.length, 1);
  const current = () => b.session.snapshot()!.frame;
  assert.equal(current().host, 1);
  b.session.hostAction("map", current(), 2);
  step();
  assert.equal(c.session.snapshot()?.frame.mapIndex, 2);
  b.session.hostAction("start", current());
  step();
  assert.equal(c.session.snapshot()?.frame.phase, "running");
  b.session.leave();
  c.session.leave();
  assert.deepEqual([a.changes, b.changes, c.changes], [[true, false], [true, false], [true, false]]);
  a.session.join();
  await a.load();
  a.session.hostAction("start", a.session.snapshot()!.frame);
  step();
  assert.equal(a.session.snapshot()?.frame.phase, "running");
  // An idle client with no input loses. Drive only the server clock in memory.
  for (let i = 0; i < 1800 && a.session.snapshot()?.frame.phase === "running"; i++) step();
  const loss = a.session.snapshot()!.frame;
  assert.equal(loss.phase, "lost");
  a.session.hostAction("restart", loss);
  step();
  const next = a.session.snapshot()!.frame;
  assert.ok(next.phase === "lobby" && next.heat > loss.heat && next.tick < loss.tick);
  a.session.hostAction("start", next);
  step();
  assert.equal(a.session.snapshot()?.frame.phase, "running");
  a.session.leave();
  assert.deepEqual(a.changes, [true, false, true, false]);
  manager.dispose();
});

test("pickup uses local look, ordered move, shared front-side reach and server confirmation", async () => {
  const f = fixture();
  f.session.join();
  const note = signalMap(0).notes[0];
  const me = { ...player(), x: note.x, z: note.z - 1.5, yaw: Math.PI };
  f.publish({ phase: "running", players: [me] });
  await f.load();
  f.render();
  f.session.pickup();
  assert.equal(f.commands.at(-1)?.type, "move");
  f.session.controls.look(Math.PI / .0028, 0);
  f.session.pickup();
  assert.deepEqual(f.commands.slice(-2).map(c => c.type), ["move", "pickup"]);
  assert.deepEqual(f.commands.at(-1), { type: "pickup", heat: 7, note: 0 });
  assert.equal(f.session.snapshot()?.found, undefined);
  f.publish({ phase: "running", players: [me], tick: 23, collected: 1 });
  assert.equal(f.session.snapshot()?.found?.text, note.text);
  const sent = f.commands.length;
  f.session.pickup();
  assert.equal(f.commands.length, sent);
  f.publish({ phase: "running", tick: 26, collected: 1, elapsedMs: 5600 });
  assert.equal(f.session.snapshot()?.found, undefined);
  f.session.close();
});

test("the prompt and ordered pickup agree at all 24 local courtyard positions", async () => {
  for (const map of SIGNAL_MAPS) {
    const f = fixture();
    f.session.join();
    f.publish({ mapIndex: map.id, players: [{ ...player(), ...map.spawns[0] }] });
    await f.load();
    const run = { phase: "running" as const, mapIndex: map.id };
    f.publish({ ...run, players: [{ ...player(), ...map.spawns[0] }] });
    assert.equal(f.session.snapshot()?.target, undefined);
    for (const note of map.notes) {
      const me = { ...player(), x: note.x + 1.25 * Math.sin(note.yaw), z: note.z + 1.25 * Math.cos(note.yaw),
        yaw: note.yaw + Math.PI };
      f.session.controls.reset(me);
      f.publish({ ...run, tick: 23 + note.id * 3, players: [me], collected: (1 << note.id) - 1 });
      assert.equal(f.session.snapshot()?.target?.id, note.id);
      f.session.pickup();
      assert.equal(f.commands.at(-2)?.type, "move");
      assert.deepEqual(f.commands.at(-1), { type: "pickup", heat: 7, note: note.id });
    }
    f.session.close();
  }
});

test("loss and win can restart only through a newer lobby, with no inherited motion", async () => {
  const f = fixture();
  f.session.join();
  f.publish({ mapIndex: 2 });
  await f.load();
  for (const [i, phase] of (["lost", "won"] as const).entries()) {
    const heat = 7 + i;
    f.publish({ heat, phase: "running", mapIndex: 2, tick: 30 });
    f.render();
    assert.deepEqual(f.commands.at(-1), { type: "move", heat, seq: 1, forward: 0, right: 0,
      yaw: 0, pitch: 0, sprint: false, light: true });
    f.session.controls.hold("KeyW", true);
    f.session.toggleLight();
    f.session.toggleMenu();
    assert.equal(f.session.snapshot()?.menu, true);
    const neutral = f.commands.at(-1);
    assert.ok(neutral?.type === "move" && !neutral.forward && !neutral.light);
    f.publish({ heat, phase, mapIndex: 2, tick: 60, collected: phase === "lost" ? 1 : 255 });
    const result = f.session.snapshot()!;
    assert.equal(result.menu, false);
    f.session.hostAction("restart", result.frame);
    assert.deepEqual(f.commands.at(-1), { type: "restart", heat });
    f.publish({ heat: heat + 1, mapIndex: 2, tick: 0 });
    f.publish({ heat, mapIndex: 2, tick: 63, phase });
    assert.equal(f.session.snapshot()?.frame.phase, "lobby");
    assert.equal(f.session.snapshot()?.frame.mapIndex, 2);
    assert.equal(f.session.snapshot()?.found, undefined);
  }
  f.session.close();
  assert.deepEqual(f.changes, [true, false]);
});

test("a silent join can be retried manually but never by a render or rapid clicks", t => {
  let now = 5000;
  t.mock.method(performance, "now", () => now);
  const f = fixture();
  f.session.join();
  now += 1499;
  f.session.join();
  f.render();
  assert.deepEqual(f.commands, [{ type: "join" }]);
  now++;
  f.render();
  assert.equal(f.commands.length, 1);
  f.session.join();
  f.session.join();
  assert.deepEqual(f.commands, [{ type: "join" }, { type: "join" }]);
  f.publish();
  assert.deepEqual(f.changes, [true]);
  f.session.close();
});

test("join refusal and scene failure recover without retries per render", async t => {
  let now = 100;
  t.mock.method(performance, "now", () => now);
  t.mock.method(console, "error", () => {});
  const f = fixture(undefined, true);
  f.session.join();
  f.session.receive({ type: "error", reason: "Obsazeno" });
  assert.deepEqual(f.notices, ["Obsazeno"]);
  assert.equal(f.session.isActive(), false);
  now += 1500;
  f.session.join();
  f.publish();
  await f.load();
  assert.deepEqual(f.commands.at(-1), { type: "leave", heat: 7 });
  assert.deepEqual(f.totals(), [1, 0, 0]);
  f.left(7);
  assert.match(f.notices.at(-1)!, /nepodařilo/);
  const broken = fixture(cmd => cmd.type === "join");
  broken.session.join();
  broken.publish();
  broken.session.leave();
  assert.deepEqual(broken.changes, [true, false]);
});

test("the disappearance never resets held input, accepts stale gaze or carries a cue to another heat", async t => {
  let now = 100;
  t.mock.method(performance, "now", () => now);
  const f = fixture();
  f.session.join();
  f.publish();
  await f.load();
  const viewed = { x: 0, z: 2, yaw: Math.PI, frozen: true };
  f.publish({ phase: "running", collector: viewed, tick: 23 });
  f.session.controls.hold("KeyW", true);
  f.session.toggleLight();
  f.render();
  f.publish({ phase: "running", collector: { ...viewed, frozen: false, hidden: true },
    players: [{ ...player(), mustMove: true }], tick: 26 });
  const hidden = f.session.snapshot()!;
  assert.ok(hidden.me.mustMove && !hidden.inSight);
  f.publish({ phase: "running", collector: viewed, tick: 23 });
  assert.equal(f.session.snapshot(), hidden);
  now += 50;
  f.render();
  const move = f.commands.at(-1);
  assert.ok(move?.type === "move" && move.forward === 1 && !move.light);
  f.publish({ phase: "won", collected: 255, tick: 29 });
  f.publish({ heat: 8, tick: 0 });
  assert.equal(f.session.snapshot()?.me.mustMove, undefined);
  f.session.close();
});

test("the Czech guest book follows the three courtyards, team gaze and confirmed messages", async () => {
  const hook = registerHooks({ load: (url, ctx, next) => url.endsWith("/signal/panel.css")
    ? { format: "module", source: "export default {}", shortCircuit: true } : next(url, ctx) });
  try {
    const { SignalPanel } = await import("../client/signal/panel");
    const f = fixture();
    const html = () => renderToStaticMarkup(createElement(SignalPanel, { session: f.session }));
    assert.equal(html(), "");
    f.session.join();
    f.publish();
    await f.load();
    const lobby = html();
    assert.match(lobby, /Strahov po půlnoci/);
    assert.match(lobby, /Dívej se přímo na Klíčníka, dokud nezmizí/);
    const rule = "Kdo Klíčníka zahnal, musí před dalším zahnáním popojít aspoň o 3 m.";
    assert.ok(lobby.includes(rule));
    assert.match(lobby, /Může být i za tebou/);
    assert.match(lobby, /Začít sám/);
    for (const map of SIGNAL_MAPS) assert.ok(lobby.includes(map.name));
    const dorms = [...lobby.matchAll(/<text [^>]+>(\d+)<\/text>/g)].map(m => Number(m[1]));
    assert.deepEqual(dorms, [2,3,4,5,6,7,8,9,10]);
    const me = { ...player(), ...signalMap(0).spawns[0], noise: .9 };
    const friend = { ...player(1), ...signalMap(0).spawns[1], yaw: Math.atan2(me.x - signalMap(0).spawns[1].x, 3) };
    const gaze = { phase: "running" as const, collector: { x: me.x, z: me.z + 3, yaw: 0, frozen: true } };
    f.publish({ ...gaze, players: [me, friend] });
    assert.match(html(), /Neuhýbej pohledem/);
    f.publish({ ...gaze, players: [{ ...me, yaw: Math.PI }, friend] });
    assert.match(html(), /Spoluhráč zahání Klíčníka/);
    assert.doesNotMatch(html(), /Neuhýbej pohledem/);
    const hidden = { ...gaze.collector, hidden: true, frozen: false };
    const mustMove = /Popojdi aspoň o 3 m/;
    const marked = { ...me, mustMove: true };
    // The last published frame can be the break between two short stares.
    f.publish({ phase: "running", players: [me, friend], elapsedMs: 300 });
    f.publish({ phase: "running", collector: hidden, players: [marked, friend], elapsedMs: 350 });
    const absent = html();
    assert.match(absent, mustMove);
    assert.match(html(), /data-idle="true" style="opacity:0"/);
    assert.equal(f.session.snapshot()?.inSight, false);
    f.publish({ phase: "running", collector: { ...hidden, x: -18.4, z: 32.7 }, players: [marked, friend], elapsedMs: 350 });
    assert.equal(html(), absent, "hidden position must not change any cue or reveal coordinates");
    f.publish({ ...gaze, players: [marked, friend], elapsedMs: 6000 });
    assert.match(html(), mustMove);
    assert.doesNotMatch(html(), /Neuhýbej pohledem|Spoluhráč zahání/);
    assert.equal(f.session.snapshot()?.inSight, false);
    assert.match(html(), /data-idle="false" style="opacity:0.9"/);
    f.session.toggleMenu();
    assert.match(html(), mustMove);
    assert.doesNotMatch(html(), /Dívej se přímo/);
    f.session.toggleMenu();
    f.publish({ ...gaze, players: [me, { ...friend, mustMove: true }], elapsedMs: 6050 });
    assert.doesNotMatch(html(), mustMove);
    assert.match(html(), /Neuhýbej pohledem/);
    assert.equal(f.session.snapshot()?.inSight, true);
    f.publish({ phase: "running", collector: hidden, players: [me, { ...friend, mustMove: true }], elapsedMs: 6100 });
    assert.doesNotMatch(html(), mustMove);
    f.publish({ ...gaze, players: [{ ...me, alive: false }, { ...friend, mustMove: true }], elapsedMs: 6150 });
    assert.match(html(), /Sleduješ hráče/);
    assert.doesNotMatch(html(), /Popojdi|Neuhýbej pohledem|Spoluhráč zahání/);
    assert.equal(f.session.snapshot()?.inSight, false);
    f.publish({ phase: "running", collected: 2, elapsedMs: 62000 });
    assert.match(html(), /01:02/);
    assert.match(html(), /role="meter"/);
    assert.ok(html().includes(signalMap(0).notes[1].text));
    f.session.toggleMenu();
    assert.ok(html().includes(rule));
    assert.ok(html().includes(signalMap(0).notes[1].text));
    assert.ok(!html().includes(signalMap(0).notes[0].text));
    f.publish({ phase: "lost", collected: 2 });
    assert.match(html(), /Klíčník tě dostihl/);
    for (const map of SIGNAL_MAPS) {
      const heat = 8 + map.id;
      f.publish({ heat, mapIndex: map.id, tick: 0 });
      const note = map.notes.find(n => isSignalThreat(n.text))!;
      f.publish({ heat, mapIndex: map.id, phase: "running", collected: 1 << note.id });
      assert.match(html(), /class="sf-note" data-threat="true"/);
      assert.ok(html().includes(note.text));
      f.publish({ heat, mapIndex: map.id, phase: "won", collected: 255 });
      const page = html();
      assert.match(page, /Znovu do čekárny/);
      assert.match(page, /Vyhráváš/);
      assert.equal(page.match(/data-threat="true"/g)?.length, 1);
      assert.ok(page.includes(map.name));
      for (const message of map.notes) assert.ok(page.includes(message.text));
    }
    f.session.close();
    assert.equal(html(), "");
  } finally { hook.deregister(); }
});
