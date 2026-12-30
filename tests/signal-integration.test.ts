import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import ts from "typescript";
import { Minigames } from "../server/minigames";
import { SignalManager } from "../server/signal/manager";
import { RaceManager } from "../server/race/manager";
import type { SignalEvent } from "../shared/signal/contract";

// Exercise the room dispatch without constructing a public HTTP listener.
const source = ts.createSourceFile("index.ts", readFileSync(new URL("../server/index.ts", import.meta.url), "utf8"),
  ts.ScriptTarget.Latest, true);
const room = source.statements.find((n): n is ts.ClassDeclaration => ts.isClassDeclaration(n) && n.name?.text === "StrahovRoom");
const method = room?.members.find(n => ts.isMethodDeclaration(n) && n.name.getText(source) === "handleActivity");
const social = room?.members.find(n => ts.isMethodDeclaration(n) && n.name.getText(source) === "changeSocial");
assert(method && social);
const roomScript = new Script(ts.transpileModule("class TestRoom { " + method.getText(source) + "\n" + social.getText(source) + " }; TestRoom;", {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText);

function setup() {
  const events: { type: string; data: SignalEvent }[] = [];
  const id = "person";
  const client = { auth: { id }, send(type: string, data: SignalEvent) { events.push({ type, data }); } };
  const actor = { vehicle: false, grounded: true, position: { x: 0, z: 0 }, capture: () => ({ vehicle: false }) };
  const removed: string[] = [];
  const players = new Map([[id, { id, nickname: "Tester" }]]);
  const Constructor = roomScript.runInNewContext({
    store: { players, rate: () => true }, atRaceEntry: () => false, RaceManager, SignalManager,
  });
  const minigames = new Minigames<typeof client>();
  const current = Object.assign(new Constructor(), {
    minigames, connections: new Map([[id, client]]), socialWrites: Promise.resolve(),
    sim: { actors: new Map([[id, actor]]), surfaceHeight: () => 0, remove: (who: string) => removed.push(who) },
    emoteExpiry: new Map(), inputQueues: new Map(), doorInteractions: { forgetActor() {} },
    captureCheckpoint() {}, broadcastPresence() {}, syncSocial() {},
  });
  const send = (kind: "race" | "signal", data: unknown, from = client) => current.handleActivity(kind, from, data);
  return { send, events, removed, actor, players, client, minigames, current };
}

test("pending social commands and delayed notices stop at the minigame boundary", async () => {
  for (const alreadyRunning of [false, true]) {
    const { send, events, current, client } = setup();
    let ran = false;
    current.changeSocial(client, "other", async () => {
      ran = true;
      if (alreadyRunning) send("signal", { type: "join" });
      throw new Error("delayed");
    });
    if (!alreadyRunning) send("signal", { type: "join" });
    await current.socialWrites;
    assert.equal(ran, alreadyRunning);
    assert.deepEqual(events.map(e => e.type), ["signal"]);
  }
});

test("a private night activity accepts an on-foot player outside the race gate and isolates equal heat IDs", () => {
  const { send, events, removed, players, client, minigames } = setup();
  send("race", { type: "join" });
  assert.equal(events.at(-1)?.data.type, "error");
  send("signal", { type: "join" });
  const frame = events.at(-1)?.data;
  assert(frame?.type === "frame");
  assert.equal(frame.frame.phase, "lobby");
  assert.equal(minigames.size, 1);
  assert.deepEqual(minigames.absent, [client]);
  assert.equal(players.size, 0);
  assert.deepEqual(removed, ["person"]);
  const start = { type: "start", heat: frame.frame.heat };
  send("race", start);
  send("signal", start, { ...client });
  for (let i=0; i<6; i++) minigames.step();
  assert.equal(events.some(e => e.data.type === "frame" && e.data.frame.phase === "running"), false);
  send("signal", start);
  for (let i=0; i<6; i++) minigames.step();
  assert(events.some(e => e.type === "signal" && e.data.type === "frame" && e.data.frame.phase === "running"));
  minigames.dispose();
});

test("replaced socket, malformed join, vehicle and midair cannot withdraw the player's main-world actor", () => {
  const { send, events, removed, actor, players, client, minigames } = setup();
  send("signal", { type: "join" }, { ...client });
  send("signal", null);
  send("signal", { type: "start" });
  assert.equal(events.length, 0);
  actor.grounded = false;
  send("signal", { type: "join" });
  actor.grounded = true;
  actor.vehicle = true;
  send("signal", { type: "join" });
  assert.deepEqual(events.map(e => e.data.type), ["error", "error"]);
  assert.equal(minigames.size, 0);
  assert.equal(players.size, 1);
  assert.deepEqual(removed, []);
});
