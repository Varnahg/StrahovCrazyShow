import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { confirmRace, RacePanel, raceTime } from "../client/race/panel";
import { RaceSession } from "../client/race/session";
import { RaceManager } from "../server/race/manager";
import { RACE_LIMIT, RACE_MAX_LAPS, type RaceCommand } from "../shared/race/contract";

function markup(session: RaceSession, english = false) {
  return renderToStaticMarkup(createElement(RacePanel, {
    session, stats: { x:134, z:8, yaw:0, vehicle:false }, showEntry:true, join:() => {}, english,
  }));
}

/** Use the actual lobby and ordered send path. Only renderer readiness is simulated. */
function grid(count: number) {
  const clients: RaceSession[] = [];
  const sent: RaceCommand[] = [];
  const manager = new RaceManager((id, event) => clients[Number(id)].receive(event), () => {});
  const flush = () => { for (let n = 0; n < 3; n++) manager.step(); };
  for (let i = 0; i < count; i++) {
    const client = new RaceSession(message => {
      sent.push(message);
      manager.handle(String(i), message);
      return true;
    }, () => {}, () => {});
    clients.push(client);
    assert.ok(manager.join(String(i), "Driver " + i));
  }
  flush();
  function markLoaded() {
    for (const client of clients) {
      const snapshot = client.snapshot;
      client.snapshot = () => {
        const current = snapshot();
        return current && { ...current, loaded: true };
      };
    }
  }
  return { clients, sent, flush, markLoaded, manager };
}

test("the pedestrian entrance, full roster, timed race, standings and return render on the same visit", () => {
  const session = new RaceSession(() => true, () => {}, () => {});
  const manager = new RaceManager((id, event) => {
    if (id === "0") session.receive(event);
  }, () => {});
  const html = (english = false) => markup(session, english);
  assert.match(html(), /Přidat se/);
  for (let i = 0; i < 8; i++) manager.join(String(i), "Pilot <" + i + ">");
  for (let i = 0; i < 3; i++) manager.step();
  const grid = html();
  assert.equal((grid.match(/<dialog /g) ?? []).length, 1);
  assert.match(grid, /home-dialog home-glass/);
  assert.doesNotMatch(grid, /rc-overlay|rc-plan|rc-brand|rc-tips/);
  assert.match(grid, /Octavia RS/);
  assert.match(grid, /Pilot &lt;7&gt;/);
  assert.match(grid, /Počet kol/);
  assert.equal((grid.match(/aria-pressed=/g) ?? []).length, 11);
  const { frame, you } = session.snapshot()!;
  session.receive({ type: "frame", frame: { ...frame, phase: "running" }, you });
  assert.match(html(), /Shift|Drift/);
  assert.match(html(true), /Cockpit/);
  assert.doesNotMatch(html(), /<dialog /);
  session.toggleExit();
  assert.ok(session.snapshot()?.confirmExit);
  assert.match(html(), /Opustit závod\?/);
  assert.equal((html().match(/<dialog /g) ?? []).length, 1);
  const second = { ...frame.drivers.find(d => d.slot === you)!, rank: 2, finishMs: 92500 };
  const winner = { slot: 1, name: "First home", color: 2, rank: 1, finishMs: 89000 };
  session.receive({ type: "frame", frame: { ...frame, phase: "results", entrants: 2,
    finishers: [winner, second], drivers: [second] }, you });
  assert.equal(session.snapshot()?.confirmExit, false);
  assert.match(html(), /First home/);
  assert.match(html(), /2\. místo/);
  assert.match(html(), /Zpět na Strahov/);
  assert.doesNotMatch(html(), /Opustit závod\?/);
  assert.equal((html().match(/<dialog /g) ?? []).length, 1);
  session.close();
  assert.match(html(true), /Join/);
  assert.equal(raceTime(123004), "2:03.004");
});

test("one action starts a solo time trial only after the renderer is ready", () => {
  const { clients: [host], sent, flush, markLoaded } = grid(1);
  const { heat, lapRevision } = host.snapshot()!.frame;
  assert.match(markup(host), /disabled="">Spustit časovku/);
  confirmRace(host);
  assert.equal(sent.length, 0);
  markLoaded();
  assert.match(markup(host, true), /Start time trial/);
  confirmRace(host);
  assert.deepEqual(sent, [{ type:"ready", ready:true, heat, lapRevision }, { type:"start", heat, lapRevision }]);
  flush();
  assert.equal(host.snapshot()?.frame.phase, "countdown");
  confirmRace(host);
  assert.equal(sent.length, 2);
});

test("one host starts all eight together after the others confirm and reconfirm changed laps", () => {
  const { clients, sent, flush, markLoaded } = grid(RACE_LIMIT);
  const [host, ...others] = clients;
  markLoaded();
  assert.match(markup(host), /disabled="">Spustit závod/);
  assert.match(markup(others[0], true), /Ready/);
  assert.doesNotMatch(markup(others[0], true), /Fewer laps|More laps|Start race/);
  confirmRace(host);
  assert.equal(sent.length, 0);
  others.forEach(other => confirmRace(other));
  flush();
  assert.match(markup(others[0], true), /Cancel ready/);
  assert.doesNotMatch(markup(host), /disabled="">Spustit závod/);
  host.action({ type: "laps", laps: RACE_MAX_LAPS });
  flush();
  assert.match(markup(host), /disabled="" aria-label="Více kol">\+/);
  assert.match(markup(host), /disabled="">Spustit závod/);
  confirmRace(host);
  assert.ok(sent.every(msg => msg.type !== "start"));
  others.forEach(other => confirmRace(other));
  flush();
  assert.doesNotMatch(markup(host), /disabled="">Spustit závod/);
  others[0].action({ type: "choose", color: 4, style: "club" });
  flush();
  assert.match(markup(others[0]), /<pattern /);
  assert.match(markup(others[0]), /aria-label="Fialová" aria-pressed="true"/);
  assert.match(markup(host), /disabled="">Spustit závod/);
  confirmRace(others[0]);
  flush();
  confirmRace(host);
  flush();
  for (const client of clients) {
    const { frame } = client.snapshot()!;
    assert.equal(frame.phase, "countdown");
    assert.equal(frame.laps, RACE_MAX_LAPS);
    assert.equal(frame.entrants, RACE_LIMIT);
    assert.equal(frame.tick, host.snapshot()?.frame.tick);
    assert.equal(frame.countdown, 3);
    assert.doesNotMatch(markup(client), /<dialog /);
    assert.match(markup(client), /Start \/ cíl/);
  }
});

test("a driver still seeing three laps cannot consent to ten before the next lobby frame", () => {
  const { clients: [host, member], sent, flush, markLoaded } = grid(2);
  markLoaded();
  const shown = member.snapshot()!.frame;
  host.action({ type: "laps", laps: 10 });
  assert.equal(member.snapshot()!.frame.laps, 3);
  confirmRace(member);
  flush();
  assert.equal(member.snapshot()!.frame.laps, 10);
  assert.ok(member.snapshot()!.frame.drivers.every(d => !d.ready));
  const before = sent.length;
  confirmRace(member, shown);
  assert.equal(sent.length, before);
  confirmRace(host);
  assert.ok(!sent.some(command => command.type === "start"));
  confirmRace(member);
  flush();
  confirmRace(host);
  flush();
  assert.equal(member.snapshot()!.frame.phase, "countdown");
});

test("after the organizer leaves a ready driver inherits Start without toggling their consent", () => {
  const { clients: [, next, last], manager, sent, flush, markLoaded } = grid(3);
  markLoaded();
  confirmRace(next);
  confirmRace(last);
  flush();
  const previous = next.snapshot()!.frame;
  manager.drop("0");
  flush();
  assert.match(markup(next), /Spustit závod/);
  assert.doesNotMatch(markup(last), /Spustit závod/);
  sent.length = 0;
  confirmRace(next, previous);
  assert.equal(sent.length, 0);
  confirmRace(next);
  assert.deepEqual(sent.map(s => s.type), ["start"]);
  flush();
  assert.equal(last.snapshot()?.frame.phase, "countdown");
});

test("a held lobby action cannot switch from ready to cancel or from solo to a group", () => {
  const { clients: [host, member], sent, flush, markLoaded } = grid(2);
  markLoaded();
  const before = member.snapshot()!.frame;
  confirmRace(member, before);
  flush();
  assert.ok(member.snapshot()!.frame.drivers.find(d => d.slot === member.snapshot()!.you)?.ready);
  sent.length = 0;
  confirmRace(member, before);
  const current = host.snapshot()!.frame;
  confirmRace(host, { ...current, drivers: current.drivers.filter(d => d.slot === current.host) });
  assert.deepEqual(sent, []);
});

test("the first fraction of the single nitro meter can be spent immediately", () => {
  const { clients: [host], markLoaded } = grid(1);
  markLoaded();
  const { frame, you } = host.snapshot()!;
  const setCharge = (charge: number) => host.receive({
    type: "frame", you,
    frame: { ...frame, phase: "running", drivers: [{ ...frame.drivers[0], charge }] },
  });
  setCharge(0);
  assert.match(markup(host), /Mezerník · Drift/);
  setCharge(.375);
  const html = markup(host);
  assert.equal((html.match(/role="meter"/g) ?? []).length, 1);
  assert.match(html, /aria-valuenow="0.375"/);
  assert.match(html, /scaleX\(0\.125\)/);
  assert.match(html, /Přidrž Shift · Nitro/);
  assert.match(markup(host, true), /Hold Shift · Nitro/);
  setCharge(3);
  assert.match(markup(host), /scaleX\(1\)/);
});
