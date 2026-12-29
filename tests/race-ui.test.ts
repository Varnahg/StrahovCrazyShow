import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RacePanel, raceTime } from "../client/race/panel";
import { RaceSession } from "../client/race/session";
import { RaceManager } from "../server/race/manager";

test("the pedestrian entrance, full roster, timed race, standings and return render on the same visit", () => {
  const session = new RaceSession(() => true, () => {}, () => {});
  const manager = new RaceManager((id, event) => {
    if (id === "0") session.receive(event);
  }, () => {});
  const html = (english = false) => renderToStaticMarkup(createElement(RacePanel, {
    session, stats: { x:134, z:8, yaw:0, vehicle:false }, showEntry:true, join:() => {}, english,
  }));
  assert.match(html(), /Přidat se/);
  for (let i = 0; i < 8; i++) manager.join(String(i), "Pilot <" + i + ">");
  for (let i = 0; i < 3; i++) manager.step();
  const grid = html();
  assert.match(grid, /Octavia RS/);
  assert.match(grid, /Pilot &lt;7&gt;/);
  assert.match(grid, /Počet kol/);
  assert.equal((grid.match(/aria-pressed=/g) ?? []).length, 11);
  const { frame, you } = session.snapshot()!;
  session.receive({ type: "frame", frame: { ...frame, phase: "running" }, you });
  assert.match(html(), /Shift|Drift/);
  assert.match(html(true), /Cockpit/);
  session.toggleExit();
  assert.ok(session.snapshot()?.confirmExit);
  const second = { ...frame.drivers.find(d => d.slot === you)!, rank: 2, finishMs: 92500 };
  const winner = { slot: 1, name: "First home", color: 2, rank: 1, finishMs: 89000 };
  session.receive({ type: "frame", frame: { ...frame, phase: "results", entrants: 2,
    finishers: [winner, second], drivers: [second] }, you });
  assert.equal(session.snapshot()?.confirmExit, false);
  assert.match(html(), /First home/);
  assert.match(html(), /2\. místo/);
  assert.match(html(), /Zpět na Strahov/);
  session.close();
  assert.match(html(true), /Join/);
  assert.equal(raceTime(123004), "2:03.004");
});
