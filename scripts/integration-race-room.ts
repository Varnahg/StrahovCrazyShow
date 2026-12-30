/** Standalone loopback integration. Only the child of this command changes
 * initial SDK spawns. No extra production endpoint, game flag or world. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Client, type Room } from "@colyseus/sdk";
// @ts-expect-error Existing JavaScript harness has no declarations.
import { assertOwnedFeedbackDirectory, createIsolatedIntegrationEnvironment } from "./test-integration.mjs";
import { ScriptTimelineClient } from "./timeline-client";
import { CAD_DOOR_DEFINITIONS, CAD_DOOR_DEFINITION_HASH } from "../shared/cad-buildings";
import { cadDoorDefinitionsById, validateCadDoorSnapshot, type CadDoorSnapshot } from "../shared/cad-doors";
import { MotionDecoder, type MotionWire } from "../shared/motion-codec";
import { ownerAuthorityProgress, PROTOCOL_VERSION, type Authority, type MotionPacket } from "../shared/netcode";
import { RACE_LIMIT, type RaceCommand, type RaceEvent, type RaceFrame } from "../shared/race/contract";
import { atRaceEntry, RACE_ENTRY } from "../shared/race/entry";
import { groundHeight } from "../shared/terrain";
import { DEFAULT_PROFILE, type Player, type Vec3 } from "../shared/types";

const endpoint = "http://127.0.0.1:2568";
const file = fileURLToPath(import.meta.url);
const doors = cadDoorDefinitionsById(CAD_DOOR_DEFINITIONS);
type Session = { id: string; token: string; worldId: string };

// First connection is the ordinary observer. The next nine distinct identities
// get separate walking positions, starting exactly at the centre of the gate.
// Never override a return from the race or the same account reconnecting.
export function raceSpawns() {
  const seen = new Set<string>();
  return (id: string, initial?: Vec3) => {
    if (!initial || seen.has(id)) return initial;
    const slot = seen.size - 1;
    seen.add(id);
    if (slot < 0 || slot > RACE_LIMIT) return initial;
    const offsets = [0, -1.5, 1.5];
    const x = RACE_ENTRY.x + offsets[slot % 3], z = RACE_ENTRY.z + offsets[Math.floor(slot / 3)];
    return { x, z, y: groundHeight(x, z) + 1 };
  };
}

async function fixture() {
  assert(process.connected && process.send && process.env.HOST === "127.0.0.1" &&
    process.env.PORT === "2568" && process.env.STRAHOV_TEST_URL === endpoint,
    "The SDK fixture must be the owned loopback child");
  process.once("disconnect", () => process.exit(1));
  const { Simulation } = await import("../shared/simulation");
  const add = Simulation.prototype.add, place = raceSpawns();
  Simulation.prototype.add = function (id, initial) {
    return add.call(this, id, place(id, initial));
  };
  await import("../server/index");
}

const sameIds = (ids: string[], expected: string[]) =>
  ids.length === expected.length && new Set(ids).size === ids.length && expected.every(id => ids.includes(id));

// Every message passes this boundary, including the first packet of a return.
// A later periodic keyframe may not repair a missing initial baseline.
export class RaceRoomAudit {
  readonly decoder = new MotionDecoder();
  readonly forwardRight = new Set<number>();
  authority?: Authority;
  motion?: MotionPacket;
  presence: string[] = [];
  frame?: RaceFrame;
  slot?: number;
  entering = false;
  returns = 0;
  snapshots = 0;
  errors: string[] = [];
  emotes: string[] = [];
  traffic = 0;
  carDriver?: string | null;
  expectedWorld?: string[];
  private snapshot?: CadDoorSnapshot;
  private baseline?: Authority;
  private waiting = true;
  private epoch: number;

  constructor(readonly id: string, readonly world: string, readonly name: string, previousEpoch = 0) {
    this.epoch = previousEpoch;
  }

  get lapRevision() {
    const revision = this.frame?.lapRevision;
    assert(this.frame?.phase === "lobby" && typeof revision === "number" &&
      Number.isSafeInteger(revision) && revision > 0, "Missing lobby lap revision");
    return revision;
  }

  sees(ids: string[]) {
    return sameIds(this.presence, ids) && !!this.motion && sameIds(this.motion.rows.map(row => row[0]), ids);
  }

  private race(event: RaceEvent) {
    if (event.type === "error") {
      this.errors.push(event.reason);
      return;
    }
    if (event.type === "left") {
      assert(this.frame && this.frame.heat === event.heat, "Unmatched race departure");
      this.frame = this.motion = this.snapshot = this.baseline = this.authority = undefined;
      this.presence = [];
      this.forwardRight.clear();
      this.slot = undefined;
      this.decoder.reset();
      this.waiting = true;
      this.returns++;
      return;
    }
    assert.equal(event.type, "frame");
    assert(!this.waiting && (this.entering || this.frame), "Race frame leaked to the ordinary world");
    const { frame, you } = event;
    if (this.frame) {
      assert.equal(frame.heat, this.frame.heat);
      assert.equal(you, this.slot);
      assert(frame.tick >= this.frame.tick);
    }
    assert(frame.drivers.length > 0 && frame.drivers.length <= RACE_LIMIT);
    assert.equal(new Set(frame.drivers.map(d => d.slot)).size, frame.drivers.length);
    assert.equal(frame.drivers.find(d => d.slot === you)?.name, this.name);
    // Keep evidence of the short pulse even if the SDK receives several
    // frames between polls. The driver's D input turns the wheels negative.
    for (const d of frame.drivers) {
      if (frame.phase === "running" && d.speed > 0.05 && d.steer < 0) this.forwardRight.add(d.slot);
    }
    this.frame = frame;
    this.slot = you;
    this.entering = false;
  }

  receive(type: string | number, payload: unknown) {
    if (type === "race") return this.race(payload as RaceEvent);
    assert(!this.frame, "World message during race: " + type);
    if (type === "doorSnapshot") {
      const snapshot = payload as CadDoorSnapshot;
      validateCadDoorSnapshot(snapshot, doors, { worldEpoch: this.world, definitionHash: CAD_DOOR_DEFINITION_HASH });
      this.snapshot = snapshot;
      this.snapshots++;
    } else if (type === "authoritative") {
      const a = payload as Authority;
      assert(this.snapshot && this.snapshot.tick <= a.tick, "Authority before doors");
      assert.equal(a.doorWorldEpoch, this.world);
      assert.equal(a.doorRevision, this.snapshot.revision);
      if (this.waiting) {
        assert(!this.baseline && a.resync && a.inputEpoch > this.epoch, "Missing new input epoch");
        assert.equal(a.resyncReason, this.returns ? "client-request" : "join");
        assert.equal(this.snapshot.tick, a.tick);
        assert.equal(a.inputTickBase, a.tick);
        assert.equal(a.ack, 0);
        assert.equal(a.state.vehicle, false);
        this.baseline = a;
      }
      this.epoch = a.inputEpoch;
      this.authority = a;
    } else if (type === "motion") {
      const wire = payload as MotionWire;
      if (this.waiting) {
        assert(this.baseline && wire.k === 1 && wire.n === this.baseline.tick, "Missing paired motion keyframe");
      }
      const motion = this.decoder.decode(wire);
      assert(motion, "Invalid motion baseline or delta");
      if (this.waiting) {
        const self = motion.rows.find(row => row[0] === this.id);
        const { x, y, z } = this.baseline!.state.position;
        assert(self && Math.abs(self[1]-x) <= 0.00051 && Math.abs(self[2]-y) <= 0.00051 &&
          Math.abs(self[3]-z) <= 0.00051 && !self[7], "Wrong walking pose in first motion");
        this.waiting = false;
      }
      if (this.expectedWorld) assert(sameIds(motion.rows.map(row => row[0]), this.expectedWorld), "World motion leak");
      this.motion = motion;
    } else if (type === "presence" || type === "welcome") {
      const players = type === "welcome" ? (payload as { players: Player[] }).players : payload as Player[];
      this.presence = players.map(player => player.id);
      if (this.expectedWorld) assert(sameIds(this.presence, this.expectedWorld), "World roster leak");
    } else if (type === "car") this.carDriver = (payload as { state: { driverId: string | null } }).state.driverId;
    else if (type === "emote") this.emotes.push((payload as { id: string }).id);
    else if (type === "traffic") this.traffic++;
  }
}

async function checkRoom(worldId: string) {
  const connections = new Set<Room>();
  let failure: Error | undefined;
  const fail = (error: unknown) => { failure ??= error instanceof Error ? error : Error("SDK callback failed"); };
  const clean = () => { if (failure) throw failure; };
  async function until(check: () => boolean | Promise<boolean>, label: string) {
    const end = performance.now() + 7000;
    for (;;) {
      clean();
      if (await check()) return;
      if (performance.now() >= end) throw Error("Timed out: " + label);
      await sleep(20);
    }
  }
  async function online(count: number) {
    const response = await fetch(endpoint + "/api/presence", { redirect: "error", signal: AbortSignal.timeout(3000) });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { online: count });
  }
  async function connect(name: string, resume?: { session: Session; epoch: number }) {
    const response = await fetch(endpoint + "/api/session", {
      method: "POST", headers: { "Content-Type": "application/json" }, redirect: "error",
      body: JSON.stringify({ mode: "multiplayer", profile: { ...DEFAULT_PROFILE, nickname: name },
        resumeToken: resume?.session.token }), signal: AbortSignal.timeout(3000),
    });
    assert.equal(response.status, 200);
    const session = await response.json() as Session;
    assert.equal(session.worldId, worldId, "A foreign server owns the endpoint");
    if (resume) assert.equal(session.id, resume.session.id);
    const room = await new Client(endpoint).joinById(worldId, {
      token: session.token, protocol: PROTOCOL_VERSION, authorityFlow: 1,
    });
    connections.add(room);
    room.reconnection.enabled = false;
    const audit = new RaceRoomAudit(session.id, worldId, name, resume?.epoch);
    const inputs = new ScriptTimelineClient({ send: batch => room.send("inputs", batch) });
    room.onMessage("*", (type, payload) => {
      try {
        audit.receive(type, payload);
        if (type === "authoritative") {
          const authority = audit.authority!;
          inputs.acceptAuthority(authority);
          const progress = ownerAuthorityProgress(authority);
          if (progress) room.send("authorityProgress", progress);
        }
      } catch (error) { fail(error); }
    });
    room.onError(code => fail(Error("SDK error " + code)));
    room.onLeave(() => { connections.delete(room); inputs.dispose(); });
    await until(() => !!audit.motion && !!audit.authority?.state.grounded, name + " initial doors, pose and ground");
    const command = (data: RaceCommand) => room.send("race", data);
    return { room, session, name, audit, inputs, command };
  }
  type Peer = Awaited<ReturnType<typeof connect>>;
  const pose = (p: Peer) => p.audit.authority!.state.position;
  const atGate = (p: Peer) => atRaceEntry(pose(p), groundHeight(pose(p).x, pose(p).z));
  const driver = (p: Peer, slot: number) => p.audit.frame?.drivers.find(d => d.slot === slot);
  async function denied(peer: Peer, reason: RegExp) {
    const tick = peer.audit.motion!.tick;
    peer.command({ type: "join" });
    await until(() => peer.audit.errors.length === 1 && peer.audit.motion!.tick > tick, "race denial");
    assert.match(peer.audit.errors.shift()!, reason);
    assert(!peer.audit.frame);
  }
  async function enter(peer: Peer) {
    assert(atGate(peer));
    peer.audit.entering = true;
    peer.command({ type: "join" });
    await until(() => !!peer.audit.frame && peer.audit.frame.phase === "lobby", peer.name + " lobby");
    return peer.audit.frame!.heat;
  }
  async function leave(peer: Peer, heat: number) {
    const { audit } = peer, { returns, snapshots } = audit;
    peer.command({ type: "leave", heat });
    await until(() => audit.returns === returns + 1 && !!audit.motion && !!audit.authority?.state.grounded,
      peer.name + " world restoration");
    assert(audit.snapshots > snapshots && atGate(peer));
  }
  const peers: Peer[] = [];
  try {
    assert.equal(RACE_LIMIT, 8);
    await online(0);
    const observer = await connect("SDK observer");
    assert(!atGate(observer));
    await denied(observer, /pěšky|bráně/);
    const racers: Peer[] = [];
    for (let i = 0; i < RACE_LIMIT; i++) racers.push(await connect("SDK racer " + i));
    const ninth = await connect("SDK ninth");
    peers.push(observer, ...racers, ninth);
    const ids = peers.map(p => p.session.id);
    await until(() => peers.every(p => p.audit.sees(ids)), "shared world before entry");
    await online(10);
    const before = racers.map(p => ({ epoch: p.audit.authority!.inputEpoch, position: pose(p) }));
    const [host, member] = racers;
    const heat = await enter(host);
    for (const p of racers.slice(1)) assert.equal(await enter(p), heat);
    const outside = [observer.session.id, ninth.session.id];
    await until(() => observer.audit.sees(outside) && ninth.audit.sees(outside) &&
      racers.every(p => p.audit.frame?.drivers.length === 8), "eight isolated entrants");
    for (const p of [observer, ninth]) p.audit.expectedWorld = outside;
    for (const [i, p] of racers.entries()) {
      assert.equal(p.audit.slot, i);
      assert.equal(p.audit.frame!.host, 0);
      assert.deepEqual(p.audit.frame!.drivers.map(d => d.name).sort(), racers.map(r => r.name).sort());
    }
    assert(atGate(ninth));
    await denied(ninth, /obsazený|běží/);
    await online(10);
    const traffic = observer.audit.traffic;
    observer.room.send("emote", "👋");
    observer.room.send("vehicle");
    member.room.send("motionResync");
    member.room.send("doorResync", { inputEpoch: before[1].epoch });
    member.room.send("respawn");
    member.room.send("emote", "👍");
    await until(() => ninth.audit.emotes.includes(observer.session.id) && observer.audit.traffic > traffic &&
      ninth.audit.carDriver === observer.session.id && ninth.audit.motion?.car?.driverId === observer.session.id,
      "ordinary emotes, traffic and car occupancy remain available outside the race");
    const all = (predicate: (f: RaceFrame) => boolean) => racers.every(p => predicate(p.audit.frame!));
    const ready = (p: Peer) => p.command({ type: "ready", heat, ready: true, lapRevision: p.audit.lapRevision });
    const initialRevision = host.audit.lapRevision;
    host.command({ type: "laps", heat, laps: 2 });
    await until(() => all(f => f.laps === 2 && f.lapRevision === initialRevision + 1), "host lap count");
    ready(member);
    await until(() => all(f => f.drivers.some(d => d.slot === 1 && d.ready)), "member ready");
    member.command({ type: "laps", heat, laps: 4 });
    member.command({ type: "choose", heat, style: "stripe", color: 5 });
    await until(() => racers.every(p => {
      const d = driver(p, 1);
      return d?.style === "stripe" && d.color === 5 && !d.ready;
    }), "paint selection clears ready");
    assert(all(f => f.laps === 2 && f.phase === "lobby"));
    host.command({ type: "start", heat, lapRevision: host.audit.lapRevision });
    await until(() => host.audit.errors.length === 1, "premature start rejected");
    assert.match(host.audit.errors.shift()!, /připravenost/);
    for (const p of racers) ready(p);
    await until(() => all(f => f.phase === "lobby" && f.drivers.every(d => d.ready)), "all ready");
    host.command({ type: "start", heat, lapRevision: host.audit.lapRevision });
    await until(() => all(f => f.phase === "countdown" && f.countdown > 0), "shared countdown");
    await until(() => all(f => f.phase === "running"), "shared start");
    // Ordered commands in a single socket. A replay of seq 1 must not
    // replace the valid forward command with reverse for the next tick.
    const drive = { type: "drive", heat, seq: 1, throttle: 1, steer: 1, brake: false, boost: false } as const;
    member.command(drive);
    member.command({ ...drive, throttle: -1 });
    await until(() => racers.every(p => p.audit.forwardRight.has(1)), "replicated forward and right input");
    assert(racers.every(p => p.audit.forwardRight.size === 1), "steering affected a different seat");
    assert(!observer.audit.emotes.includes(member.session.id));
    const lost = racers[7];
    await lost.room.leave(false);
    await until(() => racers.slice(0, 7).every(p => p.audit.frame?.drivers.length === 7 && !driver(p, 7)),
      "disconnect removes the seat");
    await online(9);
    for (const p of [observer, ninth]) p.audit.expectedWorld = undefined;
    const back = await connect(lost.name, { session: lost.session, epoch: before[7].epoch });
    peers[peers.indexOf(lost)] = back;
    assert.notEqual(back.room.sessionId, lost.room.sessionId);
    assert(Math.hypot(pose(back).x-before[7].position.x, pose(back).z-before[7].position.z) < 0.25);
    await until(() => observer.audit.sees([...outside, back.session.id]), "reconnected pedestrian");
    await denied(back, /běží|obsazený/);
    await online(10);
    await leave(member, heat);
    const a = member.audit.authority!, saved = before[1];
    assert(Math.hypot(a.state.position.x-saved.position.x, a.state.position.z-saved.position.z) < 0.25);
    assert(a.inputEpoch > saved.epoch);
    const walk = { x: 1, z: 0, yaw: Math.PI / 2, jump: false, vehicle: false };
    member.room.send("inputs", [{ ...walk, x: -1, inputEpoch: saved.epoch, seq: a.ack + 5 }]);
    await until(() => {
      const queue = member.audit.authority?.network?.queue;
      return !!queue && "rejected" in queue && queue.rejected.epoch > 0;
    }, "old world input rejected");
    await member.inputs.holdUntil(walk, () => pose(member).x > saved.position.x + 0.12, "new walking epoch");
    await until(() => observer.audit.motion!.rows.some(row => row[0] === member.session.id && row[1] > saved.position.x + 0.12),
      "walking replicated after return");
    for (const p of racers.slice(0, 7)) if (p !== member) await leave(p, heat);
    await until(() => peers.every(p => p.audit.sees(ids)), "world reunited");
    const solo = await enter(ninth);
    assert.notEqual(solo, heat);
    assert.equal(ninth.audit.frame!.drivers.length, 1);
    ninth.command({ type: "leave", heat });
    ninth.command({ type: "laps", heat: solo, laps: 1 });
    await until(() => ninth.audit.frame?.laps === 1, "solo lap count");
    const lapRevision = ninth.audit.lapRevision;
    ninth.command({ type: "ready", heat: solo, ready: true, lapRevision });
    ninth.command({ type: "start", heat: solo, lapRevision });
    await until(() => ninth.audit.frame?.phase === "running" && ninth.audit.frame.laps === 1, "solo start");
    await leave(ninth, solo);
    await until(() => peers.every(p => p.audit.sees(ids)), "solo world return");
    assert(peers.every(p => !p.audit.errors.length));
    assert.equal(connections.size, 10);
    clean();
  } finally {
    await Promise.allSettled([...connections].map(async room => {
      const deadline = setTimeout(() => room.connection.close(), 3000);
      try { await room.leave(); } finally { clearTimeout(deadline); }
    }));
  }
  await online(0);
  assert.equal(connections.size, 0);
  clean();
}

async function main() {
  const directory = await mkdtemp(join(tmpdir(), "strahov-integration-feedback-"));
  const isolated = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(?:STRAHOV_|STATIC_DIR$|DEBUG$|NODE_OPTIONS$|NODE_ENV$|VITE_(?!DORM_COPIES$))/i.test(key)));
  const child = spawn(process.execPath, ["--import", "tsx", file, "--fixture"], {
    cwd: resolve(import.meta.dirname, ".."), windowsHide: true,
    env: createIsolatedIntegrationEnvironment(isolated, directory),
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  const closed = new Promise<void>(done => child.once("close", () => done()));
  let output = "", stopped = false, expired = false;
  child.once("error", () => { stopped = true; });
  child.once("exit", () => { stopped = true; });
  child.stdout!.setEncoding("utf8").on("data", chunk => { output = (output + chunk).slice(-4096); });
  child.stderr!.on("data", chunk => process.stderr.write(chunk));
  const stop = () => { if (!stopped) child.kill(); };
  process.once("exit", stop);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const marker = /Strahov multiplayer: http:\/\/127\.0\.0\.1:2568 — world (\S+)/;
    for (let i = 0; i < 100 && !marker.test(output) && !stopped; i++) await sleep(100);
    const world = marker.exec(output)?.[1];
    assert(!stopped && world, "Isolated race room did not start or port 2568 is already occupied");
    const health = await fetch(endpoint + "/api/health", { redirect: "error", signal: AbortSignal.timeout(3000) });
    assert(health.ok && (await health.json() as { ok?: boolean }).ok);
    timeout = setTimeout(() => { expired = true; stop(); }, 90000);
    await checkRoom(world);
    assert(!expired && !stopped, "Race SDK test or server expired");
  } finally {
    clearTimeout(timeout);
    process.removeListener("exit", stop);
    stop();
    await closed;
    assertOwnedFeedbackDirectory(directory);
    await rm(directory, { recursive: true, force: true });
  }
  console.log("Race room SDK passed", { participants: 8, onlinePeak: 10, onlineAfterCleanup: 0,
    solo: true, doors: doors.size, protocol: PROTOCOL_VERSION });
}

if (process.argv[1] && resolve(process.argv[1]) === file) {
  if (process.argv.length === 2) await main();
  else if (process.argv.length === 3 && process.argv[2] === "--fixture") await fixture();
  else throw Error("Usage: node --import tsx scripts/integration-race-room.ts");
}
