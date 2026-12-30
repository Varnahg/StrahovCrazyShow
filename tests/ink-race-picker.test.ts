import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RacePanel, confirmRace } from "../client/race/panel";
import { RaceSession } from "../client/race/session";
import type { RaceWorld } from "../client/race/world-visit";
import { RaceManager } from "../server/race/manager";
import type { RaceCommand } from "../shared/race/contract";
import { RACE_TRACKS } from "../shared/race/route-catalog";

function panel(session: RaceSession, english = false) {
  return renderToStaticMarkup(createElement(RacePanel, {
    session, stats: null, showEntry: false, join() {}, english,
  }));
}

async function lobby(guestSupportsTracks = true) {
  const sent: RaceCommand[] = [];
  const clients: RaceSession[] = [];
  const server = new RaceManager((id, event) => clients[Number(id)].receive(event), () => {});
  const flush = () => { for (let i = 0; i < 3; i++) server.step(); };
  const world = { draw() {} } as RaceWorld;
  for (const id of ["0", "1"]) {
    const client = new RaceSession(message => {
      sent.push(message);
      server.handle(id, message);
      return true;
    }, () => {}, () => {}, async () => () => ({
      camera: null!, render() {}, dispose() {}, look: { cancel() {} },
    }));
    clients.push(client);
    assert.ok(server.join(id, "Pilot " + id, id === "0" || guestSupportsTracks));
    client.render(world, .05);
    await new Promise(resolve => setImmediate(resolve));
    client.render(world, .05);
  }
  flush();
  return { host: clients[0], guest: clients[1], server, sent, flush };
}

test("the host changes the actual course, both menus wait for the frame and prior consent expires", async () => {
  const { host, guest, sent, flush } = await lobby();
  const original = host.snapshot()!.frame;
  const choices = panel(host);
  assert.match(choices, /<select aria-label="Trať"/);
  assert.equal(choices.match(/<option /g)?.length, 5);
  for (const route of RACE_TRACKS) assert.ok(choices.includes(">" + route.name + "</option>"));
  assert.doesNotMatch(panel(guest), /<select/);
  guest.action({ type: "track", trackId: 1 });
  host.action({ type: "track", trackId: 0 });
  host.action({ type: "track", trackId: 9 });
  assert.equal(sent.length, 0);

  const plans = new Set<string>();
  for (const route of [...RACE_TRACKS.slice(1), RACE_TRACKS[0]]) {
    confirmRace(guest);
    flush();
    const shown = host.snapshot()!.frame;
    const before = panel(guest, true);
    host.action({ type: "track", trackId: route.id });
    assert.deepEqual(sent.at(-1), { type: "track", heat: original.heat, trackId: route.id });
    assert.equal(panel(guest, true), before);
    assert.equal(host.snapshot()!.frame, shown);
    flush();
    const current = host.snapshot()!.frame;
    assert.equal(current.trackId, route.id);
    assert.equal(current.lapRevision, shown.lapRevision! + 1);
    assert.ok(current.drivers.every(d => !d.ready));
    const menu = panel(host);
    assert.ok(menu.includes('value="' + route.id + '" selected="">' + route.name));
    assert.ok(menu.includes((route.length * current.laps / 1000).toFixed(2).replace(".", ",") + " km"));
    assert.match(menu, /disabled="">Spustit závod/);
    const other = panel(guest, true);
    assert.ok(other.includes(route.nameEn));
    assert.ok(other.includes(Math.round(route.length) + " m per lap"));
    const path = menu.match(/class="rc-track"><svg .+?<path d="([^"]+)"/)![1];
    assert.ok(other.includes(path));
    assert.ok(path.startsWith("M" + route.track[0].x.toFixed(1) + "," + route.track[0].z.toFixed(1)));
    plans.add(path);
    const size: number = sent.length;
    confirmRace(guest, shown);
    confirmRace(host, shown);
    assert.equal(sent.length, size);
  }
  assert.equal(plans.size, 5);
  confirmRace(guest);
  flush();
  confirmRace(host);
  flush();
  assert.equal(guest.snapshot()!.frame.phase, "countdown");
  assert.doesNotMatch(panel(host), /<select/);
  const size = sent.length;
  host.action({ type: "track", trackId: 1 });
  assert.equal(sent.length, size);
});

test("a host on an older server keeps the original circuit without sending track commands", async () => {
  const { host, sent } = await lobby();
  const { frame, you } = host.snapshot()!;
  const legacy = { ...frame };
  delete legacy.trackId;
  host.receive({ type: "frame", frame: legacy, you });
  const menu = panel(host);
  assert.doesNotMatch(menu, /<select/);
  assert.ok(menu.includes("<strong>" + RACE_TRACKS[0].name + "</strong>"));
  assert.match(menu, /Více kol/);
  host.action({ type: "track", trackId: 1 });
  assert.equal(sent.length, 0);
  host.receive({ type: "frame", frame: { ...legacy, trackId: 0 }, you });
  assert.match(panel(host), /<select aria-label="Trať"/);
});

test("a mixed lobby shows the refusal, stays on track zero and can switch once the old client leaves", async () => {
  const { host, server, flush } = await lobby(false);
  host.action({ type: "track", trackId: 3 });
  flush();
  assert.equal(host.snapshot()!.frame.trackId, 0);
  assert.match(panel(host), /role="alert"/);
  assert.match(panel(host), /value="0" selected=""/);
  server.drop("1");
  flush();
  host.action({ type: "track", trackId: 3 });
  flush();
  assert.equal(host.snapshot()!.frame.trackId, 3);
  assert.doesNotMatch(panel(host), /role="alert"/);
});

test("only the chosen route, its next gate and the current car appear in the HUD, including legacy frames", async () => {
  const { host } = await lobby();
  const { frame, you } = host.snapshot()!;
  const paths = new Set<string>();
  for (const route of RACE_TRACKS) {
    const nextGate = route.gates.length - 1;
    const gate = route.gates[nextGate];
    const me = { ...frame.drivers.find(d => d.slot === you)!, ...route.track[0], nextGate };
    const current = { ...frame, trackId: route.id || undefined, drivers: [me], phase: "running" as const };
    host.receive({ type: "frame", frame: current, you });
    const html = panel(host);
    assert.equal(html.match(/class="rc-plan"/g)?.length, 1);
    assert.ok(html.includes('cx="' + gate.x + '" cy="' + gate.z + '"'));
    assert.ok(html.includes("Brána " + nextGate + " / " + nextGate));
    assert.ok(html.includes("translate(" + me.x + " " + me.z + ")"));
    const path = html.match(/class="rc-plan".+?<path d="([^"]+)"/)![1];
    assert.ok(path.includes(gate.x.toFixed(1) + "," + gate.z.toFixed(1)));
    paths.add(path);
    host.receive({ type: "frame", frame: { ...current, trackId: -1 }, you });
    assert.equal(host.snapshot()!.frame, current);
  }
  assert.equal(paths.size, 5);
});
