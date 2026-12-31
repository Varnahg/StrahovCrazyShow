/** node --no-experimental-websocket --import tsx scripts/integration-link-recovery.ts
 * Use the SDK's own Node ws transport to break one real socket with terminate().
 * No game, renderer, browser, credentials or remote services. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Client, CloseCode, type Room } from "@colyseus/sdk";
import { AutoReconnect, disableSdkReconnect } from "../client/auto-reconnect";
import { DoorConnection } from "../client/door-connection";
import { currentRoomCallbacks } from "../client/room-callbacks";
import { CAD_DOOR_DEFINITIONS, CAD_DOOR_DEFINITION_HASH } from "../shared/cad-buildings";
import type { CadDoorSnapshot } from "../shared/cad-doors";
import { validTimelineAuthority } from "../shared/input-timeline";
import { MotionDecoder } from "../shared/motion-codec";
import { ownerAuthorityProgress, PROTOCOL_VERSION, type Authority } from "../shared/netcode";
import { DEFAULT_PROFILE } from "../shared/types";

const endpoint = "http://127.0.0.1:2568";
type Session = { id: string; token: string; worldId: string };
const log: { event: string; connection: number; code?: number }[] = [];
const counts: number[] = [];
let world = "", failure: Error | undefined;

function fail(error: unknown) {
  failure ??= error instanceof Error ? error : Error(String(error));
}
async function until(check: () => boolean, label: string, budget = 5000) {
  const end = performance.now() + budget;
  while (!check()) {
    if (failure) throw failure;
    if (performance.now() >= end) throw Error("Timeout: " + label);
    await sleep(10);
  }
  if (failure) throw failure;
}
const request = (path: string, options: RequestInit = {}) =>
  fetch(endpoint + path, { signal: AbortSignal.timeout(3000), ...options, redirect: "error" });
async function online(expected: number) {
  const response = await request("/api/presence");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { online: expected });
  counts.push(expected);
}
async function session(nickname: string, previous?: Session, signal?: AbortSignal) {
  const response = await request("/api/session", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ mode: "multiplayer", profile: { ...DEFAULT_PROFILE, nickname }, resumeToken: previous?.token }),
    ...(signal && { signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]) }),
  });
  assert.equal(response.status, 200);
  const s = await response.json() as Session;
  assert(s.id && s.token && s.worldId === world);
  if (previous) assert(s.id === previous.id && s.token === previous.token, "identity changed on resume");
  return s;
}
async function join(s: Session) {
  return new Client(endpoint).joinById(s.worldId, {
    token: s.token, protocol: PROTOCOL_VERSION, authorityFlow: 1,
  });
}

class Probe {
  readonly drops: number[] = [];
  readonly errors: number[] = [];
  readonly avatars: number[] = [];
  private readonly motion = new MotionDecoder();
  readonly doors = new DoorConnection({
    definitions: CAD_DOOR_DEFINITIONS, definitionHash: CAD_DOOR_DEFINITION_HASH,
    isCurrent: () => this.closed === undefined,
    onTimeline() {},
    requestResync: () => fail(Error("Unexpected door resync")),
    onNotice: () => fail(Error("Incompatible door history")),
  });
  snapshot?: CadDoorSnapshot;
  first?: Authority;
  latest?: Authority;
  closed?: number;
  welcomed = false;
  authorities = 0;
  constructor(readonly room: Room, identity: string, other: string) {
    assert(room.roomId === world);
    room.onError(code => this.errors.push(code));
    room.onDrop(code => this.drops.push(code));
    room.onReconnect(() => fail(Error("Unexpected same-seat reconnect")));
    room.onLeave(code => { this.closed = code; this.doors.dispose(); });
    room.onMessage("*", (channel, data) => {
      try {
        if (channel === "doorSnapshot") {
          assert(!this.snapshot && this.doors.receiveSnapshot(data));
          this.snapshot = this.doors.timeline!.currentSnapshot()!;
          assert(this.snapshot.worldEpoch === world);
          assert.equal(this.snapshot.states.length, CAD_DOOR_DEFINITIONS.length);
        } else if (channel === "welcome") {
          assert(this.snapshot && !this.welcomed && data.id === identity, "expected owner welcome after doors");
          this.welcomed = true;
        } else if (channel === "authoritative") {
          this.accept(data);
        } else if (channel === "motion") {
          // Only the two authenticated SDK clients see motion. Ignore all rosters.
          const packet = this.motion.decode(data);
          assert(packet, "motion must decode from this connection's keyframe");
          const ids = packet.rows.map(row => row[0]);
          assert(ids.length <= 2 && ids.includes(identity) && (ids.length === 1 || ids.includes(other)),
            "duplicate, missing or unexpected avatar");
          if (ids.length !== this.avatars.at(-1)) this.avatars.push(ids.length);
        }
      } catch (error) { fail(error); }
    });
  }
  private accept(packet: Authority) {
    assert(this.welcomed && this.snapshot && validTimelineAuthority(packet));
    assert(packet.doorWorldEpoch === world && packet.doorRevision === this.snapshot.revision);
    assert(this.doors.timeline!.snapshotAt(packet.tick, packet.doorRevision));
    if (!this.first) {
      assert(packet.resync && packet.resyncReason === "join");
      assert.equal(packet.tick, this.snapshot.tick);
      assert.equal(packet.ack, 0);
      assert.equal(packet.receivedSeq, 0);
      assert.equal(packet.network?.queue.consumed, 0);
      this.first = packet;
    } else {
      assert(!packet.resync && packet.inputEpoch === this.first.inputEpoch, "unexpected authority reset");
      assert(packet.tick >= this.latest!.tick);
    }
    this.authorities++;
    this.latest = packet;
    const progress = ownerAuthorityProgress(packet);
    if (progress) this.room.send("authorityProgress", progress);
  }
  async confirmInput() {
    await until(() => !!this.latest, "join authority");
    const { ack, inputTickBase, inputEpoch, state } = this.latest!;
    const seq = ack + 12;
    this.room.send("inputs", [{ seq, inputEpoch, x: 0, z: 0, yaw: state.yaw, jump: false, vehicle: false }]);
    await until(() => this.latest!.ack >= seq, "neutral input");
    const q = this.latest!.network?.queue;
    assert(q && "resolution" in q && q.resolution === "scheduled-tick");
    assert.equal(q.receivedSeq, seq);
    assert.equal(q.lastAppliedTick, inputTickBase + seq, "ack alone also advances on an idle tick");
    return { inputEpoch, inputTickBase, seq, appliedTick: q.lastAppliedTick, consumed: q.consumed };
  }
  interrupt() {
    const { ws } = this.room.connection.transport as unknown as { ws: { terminate(): void } };
    assert(this.room.connection.isOpen);
    ws.terminate();
  }
}

async function exercise() {
  await online(0);
  const guest = await request("/api/session", { method: "POST", body: JSON.stringify({ mode: "guest" }) });
  assert.equal(guest.status, 403);
  const b = await session("Link peer"), a = await session("Link owner");
  assert(a.id !== b.id);
  const peer = new Probe(await join(b), b.id, a.id);
  disableSdkReconnect(peer.room);
  const peerBefore = await peer.confirmInput();
  await until(() => peer.avatars.at(-1) === 1, "peer alone");

  const links: Probe[] = [], exits: number[] = [];
  let current: Probe | undefined, attempts = 0, cancelNext = false, lateClosed = false;
  let staleLeave: (code: number) => void;
  function bind(room: Room) {
    assert(!current);
    const probe = current = new Probe(room, a.id, b.id);
    links.push(probe);
    // Keep the actual guarded callback to deliver one late event after replacement.
    const callbacks = currentRoomCallbacks({
      onMessage: room.onMessage.bind(room), onError: room.onError, onDrop: room.onDrop,
      onLeave(listener) { staleLeave = listener; room.onLeave(listener); },
    }, () => current === probe);
    let dropped = false;
    callbacks.onDrop(() => { dropped = true; });
    callbacks.onLeave(code => {
      if (!dropped) return fail(Error("Leave without transport drop"));
      current = undefined;
      exits.push(code);
      if (!recovery.onLeave(code)) fail(Error("Recovery not scheduled"));
    });
  }
  const recovery = new AutoReconnect({
    onFailure: fail,
    async connect(signal) {
      attempts++;
      assert(!current && attempts === exits.length);
      await online(1);
      assert.equal(peer.avatars.at(-1), 1, "old avatar still present");
      const resumed = await session("Link owner", a, signal);
      const joining = join(resumed);
      // joinById cannot be aborted. Cancel while this actual join is pending.
      if (cancelNext) recovery.cancel();
      const room = await joining;
      disableSdkReconnect(room);
      if (signal.aborted) {
        room.onMessage("*", () => {});
        await room.leave();
        lateClosed = !room.connection.isOpen;
        return false;
      }
      bind(room);
      return true;
    },
  });
  const recoveries = [];
  try {
    // Only the initial connection keeps the original SDK behavior. From here
    // every application join must originate in AutoReconnect.onLeave().
    bind(await join(a));
    const initial = await links[0].confirmInput();
    await online(2);
    for (const [index, code] of [CloseCode.FAILED_TO_RECONNECT, CloseCode.ABNORMAL_CLOSURE].entries()) {
      const old = links[index], retained = staleLeave!;
      assert.equal(old.room.reconnection.enabled, index === 0);
      await sleep(old.room.reconnection.minUptime + 50);
      const before = peer.authorities;
      old.interrupt();
      await until(() => links.length > index + 1, "automatic fresh join");
      const next = links[index + 1];
      await until(() => !!next.first && peer.avatars.at(-1) === 2 && next.avatars.at(-1) === 2, "two avatars");
      assert.deepEqual(old.drops, [CloseCode.ABNORMAL_CLOSURE]);
      assert.equal(old.closed, code);
      assert.equal(old.room.reconnection.retryCount, index === 0 ? 1 : 0);
      assert(!old.room.connection.isOpen && !old.doors.timeline);
      assert(next.room.sessionId !== old.room.sessionId && !next.room.reconnection.enabled);
      assert(next.first!.inputEpoch > old.latest!.inputEpoch);
      assert.notEqual(next.snapshot!.states, old.snapshot!.states);
      assert.deepEqual(next.snapshot!.states, peer.snapshot!.states);
      assert(peer.authorities > before && !peer.closed);
      retained(CloseCode.FAILED_TO_RECONNECT);
      assert(current === next && !recovery.signal && attempts === index + 1);
      const input = await next.confirmInput();
      assert.equal(input.consumed, 1);
      assert.deepEqual(next.errors, []);
      await online(2);
      recoveries.push({ drop: old.drops[0], sdkRetries: old.room.reconnection.retryCount,
        sdkErrors: old.errors, leave: old.closed, peerAuthorities: peer.authorities - before, input });
    }

    cancelNext = true;
    links[2].interrupt();
    await until(() => lateClosed && peer.avatars.at(-1) === 1, "late room retired after cancellation");
    const peerAfter = await peer.confirmInput();
    assert.equal(peerBefore.inputEpoch, peerAfter.inputEpoch);
    assert.deepEqual(peer.drops, []);
    assert.deepEqual(peer.errors, []);
    assert.deepEqual(exits, [4003, 1006, 1006]);
    assert.equal(attempts, 3);
    assert.equal(links.length, 3);
    assert(!current && !recovery.signal);
    await online(1);
    await peer.room.leave();
    await online(0);
    await until(() => log.filter(row => row.event === "ws.close").length >= 6, "complete server log");
    const connections = (event: string) => log.filter(row => row.event === event).map(row => row.connection);
    assert.deepEqual(connections("ws.open"), [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(connections("player.join"), [1, 2, 4, 5, 6], "failed SDK retry must not join");
    assert.deepEqual(connections("player.leave"), [2, 4, 5, 6, 1]);
    assert.deepEqual(log.filter(row => row.event === "ws.close").map(row => [row.connection, row.code]),
      [[2, 1006], [3, 4003], [4, 1006], [5, 1006], [6, 4000], [1, 4000]]);
    return { initial, recoveries, doors: peer.snapshot!.states.length, peerBefore, peerAfter,
      peerAvatars: peer.avatars, attempts, lateClosed, counts, log };
  } finally {
    recovery.cancel();
  }
}

await test("SDK seat rejection, automatic fresh joins and cancellation with a live peer", { timeout: 45000 }, async t => {
  assert.equal(typeof globalThis.WebSocket, "undefined", "Use node --no-experimental-websocket --import tsx");
  const { createIsolatedIntegrationEnvironment } = await import(new URL("./test-integration.mjs", import.meta.url).href);
  const environment = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => /^(?:SystemRoot|Path|PATHEXT|WINDIR|COMSPEC|NUMBER_OF_PROCESSORS|OS|PROCESSOR_ARCHITECTURE|TEMP|TMP)$/i.test(key)));
  const env = createIsolatedIntegrationEnvironment(environment, resolve(".cache/smooth-linklab-check-20261231/feedback"));
  assert.equal(env.STRAHOV_TEST_URL, endpoint);
  const server = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    env: { ...env, STRAHOV_COMMUNICATION_LOG: "1", VITE_DORM_COPIES: "0" },
    stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  const stopped = once(server, "close");
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) server.kill();
    await stopped;
  });
  const stages: string[] = [];
  server.on("exit", () => fail(Error("Owned server exited after " + stages.join("/"))));
  server.stderr.on("data", chunk => {
    if (String(chunk).includes("EADDRINUSE")) fail(Error("Port 2568 already occupied"));
  });
  createInterface({ input: server.stdout }).on("line", line => {
    const prefix = "Strahov multiplayer: " + endpoint + " — world ";
    if (line.startsWith(prefix)) world = line.slice(prefix.length);
    if (line.startsWith("[feedback] configuration")) stages.push("feedback");
    if (!line.startsWith("{")) return;
    try {
      const { event, connection, code } = JSON.parse(line);
      if (event === "service.start") stages.push("service.start");
      if (["ws.open", "ws.close", "player.join", "player.leave"].includes(event))
        log.push({ event, connection, code });
    } catch (error) { fail(error); }
  });
  try {
    await until(() => !!world, "owned server on loopback", 12000);
  } catch (error) {
    t.diagnostic("Server milestones: " + JSON.stringify(stages));
    throw error;
  }
  assert.deepEqual(await (await request("/api/health")).json(), { ok: true, demo: true });
  const result = await exercise();
  console.log(JSON.stringify({ protocol: PROTOCOL_VERSION, endpoint, ...result }));
});
