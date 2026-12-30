/** SDK only. The existing loopback fixture places clients at the race gate
 * so that the two activities can be tested concurrently without playing. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Client, type Room } from "@colyseus/sdk";
// @ts-expect-error The JavaScript harness has no declaration file.
import { assertOwnedFeedbackDirectory, createIsolatedIntegrationEnvironment } from "./test-integration.mjs";
import { DEFAULT_PROFILE } from "../shared/types";
import { ownerAuthorityProgress, PROTOCOL_VERSION, type Authority } from "../shared/netcode";
import { MotionDecoder, type MotionWire } from "../shared/motion-codec";
import { CAD_DOOR_DEFINITION_HASH, CAD_DOOR_DEFINITIONS } from "../shared/cad-buildings";
import { cadDoorDefinitionsById, validateCadDoorSnapshot, type CadDoorSnapshot } from "../shared/cad-doors";
import type { SignalCommand, SignalEvent, SignalFrame } from "../shared/signal/contract";
import type { RaceEvent } from "../shared/race/contract";

const base = "http://127.0.0.1:2568";
const open = new Set<Room>();
const doors = cadDoorDefinitionsById(CAD_DOOR_DEFINITIONS);
let failure: unknown;
async function until(test: () => boolean, reason: string) {
  const end = performance.now() + 7000;
  while (!test()) {
    if (failure) throw failure;
    if (performance.now() > end) throw new Error(reason);
    await sleep(20);
  }
  if (failure) throw failure;
}

async function connect(world: string, name: string, resume?: { id: string; token: string }) {
  const response = await fetch(base + "/api/session", { method: "POST", redirect: "error",
    headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(3000),
    body: JSON.stringify({ mode: "multiplayer", resumeToken: resume?.token, profile: { ...DEFAULT_PROFILE, nickname: name } }) });
  assert.equal(response.status, 200);
  const credentials = await response.json() as { token: string; id: string; worldId: string };
  assert.equal(credentials.worldId, world);
  if (resume) assert.equal(credentials.id, resume.id);
  const room = await new Client(base).joinById(world, {
    token: credentials.token, protocol: PROTOCOL_VERSION, authorityFlow: 1,
  });
  open.add(room);
  room.reconnection.enabled = false;
  room.onLeave(() => open.delete(room));
  room.onError(code => { failure ??= Error("Room error " + code); });
  const decoder = new MotionDecoder();
  let baseline: Authority | undefined, snapshot: CadDoorSnapshot | undefined;
  const peer = {
    credentials,
    room, name, signal: (command: SignalCommand) => room.send("signal", command),
    frame: undefined as SignalFrame | undefined, you: -1, raceHeat: -1, track: -1, oldTrackDenied: false,
    lastAuthority: undefined as Authority | undefined, doors: 0, motion: 0, denied: 0, returns: 0,
    expected: "world" as "world" | "race" | "signal", awaitingReturn: false,
  };
  room.onMessage("*", (channel, payload) => {
    try {
      if (channel === "signal") {
        const event = payload as SignalEvent;
        if (event.type === "error") {
          assert.equal(peer.expected, "world", event.reason);
          peer.denied++;
          return;
        }
        assert.equal(peer.expected, "signal", "night session leaked");
        if (event.type === "frame") {
          assert.equal(event.frame.players.find(p => p.slot === event.you)?.name, name);
          peer.frame = event.frame; peer.you = event.you;
        } else {
          assert.equal(event.heat, peer.frame?.heat);
          peer.frame = undefined;
          peer.expected = "world";
          peer.returns++;
          peer.awaitingReturn = true;
          peer.doors = 0;
          peer.motion = 0;
          decoder.reset();
          baseline = snapshot = undefined;
        }
        return;
      }
      if (channel === "race") {
        const event = payload as RaceEvent;
        if (event.type === "error" && peer.expected === "world") {
          peer.oldTrackDenied = true;
          return;
        }
        assert.equal(peer.expected, "race", "race message leaked");
        assert.equal(event.type, "frame");
        if (event.type === "frame") {
          peer.raceHeat = event.frame.heat;
          peer.track = event.frame.trackId ?? -1;
        }
        return;
      }
      assert(!peer.frame && peer.raceHeat < 0, "main world packet in private activity: " + channel);
      if (channel === "doorSnapshot") {
        snapshot = payload as CadDoorSnapshot;
        validateCadDoorSnapshot(snapshot, doors, { worldEpoch: world, definitionHash: CAD_DOOR_DEFINITION_HASH });
        peer.doors++;
      }
      if (channel === "authoritative") {
        assert(peer.doors > 0);
        const packet = payload as Authority;
        if (peer.motion === 0) {
          assert(!baseline && snapshot && snapshot.tick === packet.tick && !!packet.resync);
          assert.equal(packet.doorWorldEpoch, world);
          assert.equal(packet.doorRevision, snapshot.revision);
          baseline = packet;
        }
        if (peer.awaitingReturn) {
          assert.equal(packet.resyncReason, "client-request");
          assert(packet.inputEpoch > peer.lastAuthority!.inputEpoch);
          assert.equal(packet.state.vehicle, false);
          const before = peer.lastAuthority!.state.position;
          assert(Math.hypot(packet.state.position.x - before.x, packet.state.position.z - before.z) < 2,
            "unexpected displacement on return");
          peer.awaitingReturn = false;
        }
        peer.lastAuthority = packet;
        const progress = ownerAuthorityProgress(packet);
        if (progress) room.send("authorityProgress", progress);
      }
      if (channel === "motion") {
        assert(!peer.awaitingReturn, "motion before fresh authority");
        const wire = payload as MotionWire;
        const decoded = decoder.decode(wire);
        assert(decoded, "invalid motion baseline");
        if (peer.motion === 0) {
          assert(baseline && wire.k === 1 && wire.n === baseline.tick, "missing first motion keyframe");
          const row = decoded.rows.find(r => r[0] === credentials.id);
          const {x,y,z} = baseline.state.position;
          assert(row && !row[7] && Math.abs(row[1]-x) <= .00051 && Math.abs(row[2]-y) <= .00051 &&
            Math.abs(row[3]-z) <= .00051, "first motion disagrees with walking pose");
        }
        peer.motion++;
      }
    } catch (e) { failure ??= e; }
  });
  await until(() => !!peer.lastAuthority?.state.grounded && peer.motion > 0, "SDK spawn");
  return peer;
}
type Peer = Awaited<ReturnType<typeof connect>>;
async function joinHunt(peer: Peer) {
  peer.expected = "signal";
  peer.signal({ type: "join" });
  await until(() => peer.frame?.phase === "lobby", "night lobby");
  return peer.frame!.heat;
}
async function leaveHunt(peer: Peer) {
  const before = peer.returns;
  peer.signal({ type: "leave", heat: peer.frame!.heat });
  await until(() => peer.returns === before + 1 && peer.motion > 0 && !peer.awaitingReturn &&
    peer.lastAuthority?.state.grounded === true, "walking return");
}
async function check(world: string) {
  const one = await connect(world, "Hana");
  const two = await connect(world, "Milan");
  const three = await connect(world, "Zora");
  const outside = await connect(world, "Jura");
  const racer = await connect(world, "Karel");
  racer.expected = "race";
  racer.room.send("race", { type: "join", tracks: true });
  await until(() => racer.raceHeat >= 0, "race lobby");
  assert.equal(racer.track, 0);
  for (const trackId of [1,2,3,4]) {
    racer.room.send("race", { type: "track", heat: racer.raceHeat, trackId });
    await until(() => racer.track === trackId, "track selection " + trackId);
  }
  outside.room.send("race", { type: "join" });
  await until(() => outside.oldTrackDenied, "client without track support");
  const heat = await joinHunt(one);
  assert.equal(await joinHunt(two), heat);
  assert.equal(await joinHunt(three), heat);
  await until(() => one.frame?.players.length === 3, "three players");
  outside.signal({ type: "join" });
  await until(() => outside.denied === 1, "capacity");
  const before = outside.motion;
  // Same command shape and valid ID, but the wrong activity must not dispatch it.
  one.room.send("race", { type: "leave", heat });
  racer.signal({ type: "leave", heat: racer.raceHeat });
  one.signal({ type: "map", heat, mapIndex: 2 });
  await until(() => three.frame?.mapIndex === 2, "map not broadcast");
  one.signal({ type: "start", heat });
  await until(() => two.frame?.phase === "running", "team start");
  await until(() => outside.motion > before, "main world stalled");
  const online = await fetch(base + "/api/presence", { redirect: "error", signal: AbortSignal.timeout(3000) });
  assert.deepEqual(await online.json(), { online: 5 });
  await one.room.leave(true);
  await until(() => two.frame?.players.length === 2 && two.frame.host === two.you, "host transfer");
  const back = await connect(world, one.name, one.credentials);
  assert(back.lastAuthority!.inputEpoch > one.lastAuthority!.inputEpoch);
  assert(!back.frame && !back.lastAuthority!.state.vehicle);
  await leaveHunt(two);
  await leaveHunt(three);
  const next = await joinHunt(three);
  assert(next > heat);
  three.signal({ type: "start", heat: next });
  await until(() => three.frame?.phase === "running" && three.frame.players.length === 1, "solo start");
  three.signal({ type: "leave", heat });
  const tick = three.frame!.tick;
  await until(() => !!three.frame && three.frame.tick > tick, "stale command");
  await leaveHunt(three);
  assert.equal(three.returns, 2);
  assert.equal(one.returns, 0);
  assert.equal(racer.expected, "race");
  if (failure) throw failure;
  console.log("Signal room SDK passed: 3 seekers + 1 race + 1 outside, host transfer, solo, 3 returns");
}

const dir = await mkdtemp(join(tmpdir(), "strahov-integration-feedback-"));
const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(?:STRAHOV_|STATIC_DIR$|DEBUG$|NODE_OPTIONS$|NODE_ENV$|VITE_(?!DORM_COPIES$))/i.test(key)));
const child = spawn(process.execPath, ["--import", "tsx", resolve(import.meta.dirname, "integration-race-room.ts"), "--fixture"], {
  cwd: resolve(import.meta.dirname, ".."), windowsHide: true,
  env: createIsolatedIntegrationEnvironment(clean, dir), stdio: ["ignore", "pipe", "pipe", "ipc"],
});
const exited = new Promise<void>(done => child.once("close", () => done()));
let world = "", log = "";
child.stdout!.setEncoding("utf8").on("data", chunk => {
  log = (log + chunk).slice(-4096);
  world ||= /Strahov multiplayer: http:\/\/127\.0\.0\.1:2568 — world (\S+)/.exec(log)?.[1] ?? "";
});
child.stderr!.on("data", b => process.stderr.write(b));
child.on("error", err => { failure ??= err; });
try {
  for (let i=0; i<100 && child.exitCode === null && !world; i++) await sleep(100);
  assert(world, "No owned SDK fixture on port 2568, exit " + child.exitCode + ", log " + log.slice(-512));
  await check(world);
} finally {
  await Promise.allSettled([...open].map(room => room.leave(true)));
  if (child.exitCode === null && !child.signalCode) child.kill();
  await exited;
  assertOwnedFeedbackDirectory(dir);
  await rm(dir, { recursive: true, force: true });
}
