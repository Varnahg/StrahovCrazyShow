// In-memory checks of the SDK acceptance criteria. Importing the fixture
// must not start a server, mutate Simulation or open any SDK connection.
import assert from "node:assert/strict";
import test from "node:test";
import { RaceRoomAudit, raceSpawns } from "../scripts/integration-race-room";
import { RaceManager } from "../server/race/manager";
import { CAD_DOOR_DEFINITIONS, CAD_DOOR_DEFINITION_HASH } from "../shared/cad-buildings";
import { CadDoorStateStore } from "../shared/cad-doors";
import { MotionEncoder } from "../shared/motion-codec";
import type { Authority } from "../shared/netcode";
import { RACE_HZ } from "../shared/race/contract";
import { atRaceEntry, RACE_ENTRY } from "../shared/race/entry";
import { groundHeight } from "../shared/terrain";
import { SPAWN } from "../shared/world";

const world = "sdk-race-room", id = "racer", name = "SDK racer";
const point = { x: 134, y: groundHeight(134, 8) + 0.8, z: 8 };
const registry = new CadDoorStateStore(CAD_DOOR_DEFINITIONS, {
  worldEpoch: world, definitionHash: CAD_DOOR_DEFINITION_HASH,
});
function packets(epoch: number) {
  const tick = epoch * 10, time = 1700000000000 + tick * 1000 / 60;
  const snapshot = registry.snapshot(tick);
  const authority: Authority = {
    inputEpoch: epoch, inputTickBase: tick, tick, time, ack: 0, receivedSeq: 0,
    doorWorldEpoch: world, doorRevision: snapshot.revision,
    resync: true, resyncReason: epoch === 1 ? "join" : "client-request",
    state: { position: point, yaw: 0, speed: 0, vertical: 0, grounded: true, vehicle: false },
  };
  const motion = new MotionEncoder().keyframe({
    tick, time, rows: [[id, point.x, point.y, point.z, 0, 0, 0, 0, "outside", true]],
  });
  return { snapshot, authority, motion };
}
const initial = packets(1), restored = packets(2);
function connected() {
  const audit = new RaceRoomAudit(id, world, name);
  audit.receive("doorSnapshot", initial.snapshot);
  audit.receive("authoritative", initial.authority);
  audit.receive("motion", initial.motion);
  audit.receive("presence", [{ id }]);
  assert(audit.sees([id]));
  return audit;
}
function admitted() {
  const audit = connected();
  const race = new RaceManager(
    (_id, event) => audit.receive("race", event),
    (_id, heat, reason) => audit.receive("race", { type: "left", heat, reason }),
  );
  audit.entering = true;
  assert(race.join(id, name));
  const leave = () => race.handle(id, { type: "leave", heat: audit.frame!.heat });
  return { audit, leave, race };
}

test("only first joins near the gate are placed, never the observer, a return or a reconnect", () => {
  const place = raceSpawns();
  assert.equal(place("outside", SPAWN), SPAWN);
  assert(!atRaceEntry(SPAWN, groundHeight(SPAWN.x, SPAWN.z)));
  const points = Array.from({ length: 9 }, (_, i) => place("p" + i, SPAWN)!);
  assert.equal(points[0].x, RACE_ENTRY.x);
  assert.equal(points[0].z, RACE_ENTRY.z);
  for (const [i, p] of points.entries()) {
    assert(atRaceEntry(p, groundHeight(p.x, p.z)));
    assert(points.slice(0, i).every(other => Math.hypot(p.x - other.x, p.z - other.z) > 1));
    assert.equal(place("p" + i), undefined);
    assert.equal(place("p" + i, SPAWN), SPAWN);
  }
  assert.equal(place("extra", SPAWN), SPAWN);
});

test("race and world messages cannot cross the membership boundary even for one packet", () => {
  const { audit, leave } = admitted();
  for (const type of ["motion", "authoritative", "presence", "doorSnapshot", "doorDelta",
    "emote", "traffic", "car", "social", "chat", "activity", "events"]) {
    assert.throws(() => audit.receive(type, {}), /World message during race/);
  }
  const delayed = { type: "frame", frame: audit.frame, you: audit.slot };
  assert.throws(() => connected().receive("race", delayed), /leaked/);
  assert.throws(() => audit.receive("race", { type: "left", heat: audit.frame!.heat + 1 }), /Unmatched/);
  leave();
  assert.equal(audit.returns, 1);
  assert.throws(() => audit.receive("race", delayed), /leaked/);
  const outsider = connected();
  outsider.expectedWorld = [id];
  assert.throws(() => outsider.receive("presence", [{ id }, { id: "another" }]), /roster leak/);
  outsider.expectedWorld = ["another"];
  assert.throws(() => outsider.receive("motion", { ...initial.motion, s: 2 }), /motion leak/);
});

test("the observer captures a brief steering pulse once and retires it with the heat", () => {
  const { audit, race, leave } = admitted();
  const heat = audit.frame!.heat;
  const lapRevision = audit.lapRevision;
  race.handle(id, { type: "ready", heat, ready: true, lapRevision });
  race.handle(id, { type: "start", heat, lapRevision });
  for (let i = 0; i < 3 * RACE_HZ; i++) race.step();
  assert.equal(audit.frame!.phase, "running");
  assert.throws(() => audit.lapRevision, /Missing lobby lap revision/);
  assert.equal(audit.forwardRight.size, 0);
  const drive = { type: "drive", heat, seq: 1, steer: 1, throttle: 1, brake: false, boost: false };
  race.handle(id, drive);
  race.handle(id, { ...drive, throttle: -1 });
  for (let i = 0; i < RACE_HZ; i++) race.step();
  assert.deepEqual([...audit.forwardRight], [0]);
  leave();
  assert.equal(audit.forwardRight.size, 0);
});

test("return requires fresh complete doors, a newer input epoch and an immediate full motion for that tick", () => {
  const { audit, leave } = admitted();
  leave();
  assert(!audit.authority && !audit.motion && !audit.sees([id]));
  assert.throws(() => audit.receive("authoritative", restored.authority), /before doors/);
  assert.throws(() => audit.receive("doorSnapshot", { ...restored.snapshot, worldEpoch: "another" }), /snapshot/);
  assert.throws(() => audit.receive("doorSnapshot", { ...restored.snapshot, states: restored.snapshot.states.slice(1) }), /snapshot/);
  audit.receive("doorSnapshot", restored.snapshot);
  assert.throws(() => audit.receive("authoritative", { ...restored.authority, inputEpoch: 1 }), /epoch/);
  assert.throws(() => audit.receive("authoritative", { ...restored.authority, doorRevision: 42 }));
  assert.throws(() => audit.receive("motion", restored.motion), /keyframe/);
  audit.receive("authoritative", restored.authority);
  assert.throws(() => audit.receive("motion", { ...restored.motion, k: undefined }), /keyframe/);
  assert.throws(() => audit.receive("motion", { ...restored.motion, n: restored.motion.n + 1 }), /keyframe/);
  audit.receive("motion", restored.motion);
  audit.receive("presence", [{ id }]);
  assert(audit.sees([id]));
  assert.equal(audit.snapshots, 2);
});

test("reconnecting the old account requires another epoch and must restore the actor, not a race car", () => {
  const audit = new RaceRoomAudit(id, world, name, 1);
  audit.receive("doorSnapshot", initial.snapshot);
  assert.throws(() => audit.receive("authoritative", initial.authority), /epoch/);
  const join = { ...restored.authority, resyncReason: "join" };
  audit.receive("doorSnapshot", restored.snapshot);
  assert.throws(() => audit.receive("authoritative", { ...join, state: { ...join.state, vehicle: true } }));
  audit.receive("authoritative", join);
  const other = new MotionEncoder().keyframe({ time: join.time, tick: join.tick,
    rows: [[id, -30, 0, -103, 0, 0, 0, 0, "outside", true]] });
  assert.throws(() => audit.receive("motion", other), /walking pose/);
});
