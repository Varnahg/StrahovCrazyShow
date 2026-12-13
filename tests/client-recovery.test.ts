import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import ts from "typescript";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Game } from "../client/game";
import { NetworkTimeline } from "../client/network-timeline";
import { sessionDiagnostics } from "../client/session-diagnostics";
import { sanitizeDiagnosticsData } from "../shared/session-diagnostics";
import { CHARACTER_RADIUS, initPhysics, Simulation } from "../shared/simulation";
import {
  FIXED_DT,
  PredictionHistory,
  SnapshotBuffer,
  type Authority,
} from "../shared/netcode";
import { SPAWN } from "../shared/world";
import { NetworkClockTiming } from "../shared/network-diagnostics";
import { TimelineInputQueue } from "../shared/input-timeline";
import { installFixtureDoorHistory } from "./helpers/prediction-replay-fixture";

await initPhysics();
function context(network = true) {
  const simulation = new Simulation(),
    actor = simulation.add("local");
  // Exercise the actual Game recovery methods with real Rapier, without a
  // browser/WebGL constructor. These are not rendered/GPU tests.
  const game = Object.create(Game.prototype) as Game;
  const diagnosticNetwork = {
    motionPackets: 0,
    authorityPackets: 0,
    corrections: 0,
    resyncs: 0,
    lastCorrectionMetres: 0,
    lastMotionAtMs: 0,
  };
  let bufferClears = 0,
    animationResets = 0,
    avatarDisposals = 0;
  Object.assign(game, {
    sim: simulation,
    actor,
    ready: true,
    network,
    disposed: false,
    localId: "session-local",
    localPlayer: { id: "session-local" },
    diagnosticNetwork,
    contactShadows: { remove() {} },
    lastAuthorityTick: -1,
    minimumMotionTick: -1,
    respawnPending: false,
    prediction: new PredictionHistory(),
    networkTimeline: new NetworkTimeline(),
    lastTimelineRecoveryAt: -Infinity,
    snapshots: new SnapshotBuffer(),
    seq: 20,
    accumulator: 0.05,
    jumpWasDown: true,
    keys: new Set(["KeyW", "Space"]),
    orbiting: true,
    pointerPress: {},
    canvas: { style: { cursor: "grabbing" }, dataset: {} },
    visualOffset: new Vector3(8, 3, -9),
    previousPosition: new Vector3(40, 50, 60),
    carSnapshots: [{ time: 100, state: simulation.car.capture() }],
    previousCarPose: { position: new Vector3(300, 90, 200) },
    distance: 8,
    cameraArm: 0.22,
    yaw: -2,
    vehicleCameraSnap: false,
    avatars: new Map([
      [
        "session-local",
        {
          target: {},
          root: { dispose: () => avatarDisposals++ },
          animation: { reset: () => animationResets++ },
        },
      ],
    ]),
    onPredictionReset: () => bufferClears++,
  });
  const doors = installFixtureDoorHistory(game);
  game.snapshots.push(
    {
      time: 100,
      tick: 1,
      rows: [
        [game.localId, 40, 50, 60, 0, 0, 1, 0, "outside"],
        ["other-player", 12, 1, 15, 0, 0, 1, 0, "outside"],
      ],
    },
    100,
  );
  for (let seq = 13; seq <= 20; seq++)
    game.prediction.push(
      { x: 0, z: 1, yaw: 0, seq, vehicle: false, jump: false },
      actor.capture(),
    );
  doors.rememberPrediction();
  return {
    game,
    simulation,
    actor,
    diagnosticNetwork,
    doors,
    counts: () => ({ bufferClears, animationResets, avatarDisposals }),
    dispose: () => simulation.dispose(),
  };
}

test("actual Game keeps only accepted independent telemetry and optional getters cannot affect authority", (t) => {
  const c = context();
  t.after(() => c.dispose());
  const clock = new NetworkClockTiming();
  clock.record({ elapsedMs: 20, cpuMs: 2, steps: 1, droppedMs: 3, accumulatorMs: 0 });
  const network = { clock: clock.snapshot(), queue: new TimelineInputQueue(1, 0).diagnostics(100) };
  const packet = (tick: number): Authority => ({ inputEpoch: 1, inputTickBase: 0, tick, ack: tick, receivedSeq: tick, time: 1000 + tick * 1000 / 60, resync: true, state: c.actor.capture(), network });
  const read = () => (c.game as any).diagnosticNetworkContext();
  assert.equal(c.game.reconcile(c.doors.withAuthority(packet(1)), 100), true);
  const accepted = read().server;
  assert.equal(accepted.clock.droppedTotalMs, 3);
  network.clock.droppedTotalMs = 9999;
  assert.equal(read().server.clock.droppedTotalMs, 3, "accepted telemetry is detached from source mutation");
  let getters = 0;
  const withGetter = (tick: number) => Object.defineProperty(packet(tick), "network", { enumerable: true, get() { getters++; throw new Error("optional telemetry getter"); } });
  assert.equal(c.game.reconcile(c.doors.withAuthority(withGetter(0)), 101), false);
  assert.equal(c.game.reconcile(c.doors.withAuthority(withGetter(1)), 102), false);
  assert.equal(read().server, accepted, "both stale tick and stale timeline rejection retain accepted telemetry");
  c.game.respawnPending = true;
  assert.equal(c.game.reconcile(c.doors.withAuthority({ ...packet(2), resync: false }), 103), false);
  c.game.respawnPending = false;
  c.game.ready = false;
  assert.equal(c.game.reconcile(c.doors.withAuthority(withGetter(2)), 104), false);
  c.game.ready = true;
  assert.equal(c.game.reconcile(c.doors.withAuthority(withGetter(2)), 105), true, "optional telemetry must not prevent a valid correction");
  assert.equal(getters, 0, "neither accepted nor rejected authority invokes optional getters");
  assert.equal(read().server, null);
  const missing = packet(3);
  delete missing.network;
  assert.equal(c.game.reconcile(c.doors.withAuthority(missing), 106), true);
  assert.equal(read().server, null);
  c.game.disposed = true;
  assert.equal(c.game.reconcile(c.doors.withAuthority(withGetter(4)), 107), false);
  assert.equal(getters, 0);
  assert.equal(read(), null);
});

test("diagnostic-only reset clears connection evidence while same identity retains prediction frontier", (t) => {
  const c = context();
  t.after(() => c.dispose());
  const packet: Authority = { inputEpoch: 1, inputTickBase: 0, tick: 10, ack: 10, receivedSeq: 10, time: 1000, resync: true, state: c.actor.capture(), network: { clock: new NetworkClockTiming().snapshot(), queue: new TimelineInputQueue(1, 0).diagnostics() } };
  c.game.reconcile(c.doors.withAuthority(packet), 100);
  const read = () => (c.game as any).diagnosticNetworkContext();
  const timeline = c.game.networkTimeline;
  const frontier = timeline.snapshot();
  const prediction = c.game.prediction;
  assert.ok(read().server);
  c.game.setLocalId(c.game.localId);
  assert.ok(read().server, "same ID alone is not a transport transition");
  c.game.resetDiagnosticContext();
  assert.equal(read().server, null);
  assert.equal(read().authorityAgeMs, null);
  assert.equal(c.diagnosticNetwork.authorityPackets, 0);
  assert.equal(c.game.networkTimeline, timeline);
  assert.deepEqual(timeline.snapshot(), frontier);
  assert.equal(c.game.prediction, prediction);
  assert.equal(c.game.lastAuthorityTick, 10);
  c.game.setLocalId("new-local-identity");
  assert.equal(read().server, null);
  assert.equal(c.game.lastAuthorityTick, -1);
});

test("forced correction logs the actual displacement and authority frontier", (t) => {
  const c = context();
  t.after(() => c.dispose());
  const events: { kind: string; data: any }[] = [];
  t.mock.method(sessionDiagnostics, "event", (kind: string, data: unknown) =>
    events.push({ kind, data }),
  );
  const before = { ...c.actor.position };
  c.game.reconcile(c.doors.withAuthority({
    tick: 50,
    time: 2000,
    ack: 19,
    inputEpoch: 1,
    inputTickBase: 31,
    receivedSeq: 19,
    resync: true,
    resyncReason: "input-backlog",
    state: {
      ...c.actor.capture(),
      position: { x: before.x + 2, y: before.y, z: before.z },
    },
  }));
  const incident = events.find(
    (event) => event.kind === "network-correction",
  )!.data;
  assert.equal(incident.resyncReason, "input-backlog");
  assert.equal(incident.authorityAck, 19);
  assert.equal(incident.pendingInputs, 8);
  assert.equal(incident.localSequence, 20);
  assert.equal(incident.correctionAvailable, true);
  assert.ok(Math.abs(incident.correctionMetres - 2) < 0.0001);
  assert.equal(
    c.game.visualOffset.length(),
    0,
    "diagnostics do not change hard correction presentation",
  );
});

test("interaction projects a Rapier position into retained diagnostic JSON", (t) => {
  const c = context();
  t.after(() => c.dispose());
  const events: { kind: string; data: any }[] = [];
  t.mock.method(sessionDiagnostics, "event", (kind: string, data: unknown) =>
    events.push({ kind, data: sanitizeDiagnosticsData(data) }),
  );
  c.game.found = new Set();
  c.game.onAction = () => true;
  const before = { ...c.actor.position };
  c.game.interact();
  const incident = events.find((event) => event.kind === "action")!.data;
  assert.deepEqual(incident.position, before);
  assert.equal(incident.action, "interact");
});

test("network respawn clears held controls and transport history before sending one request", () => {
  const c = context();
  let sent = 0;
  c.game.onAction = (action) => {
    assert.equal(action, "respawn");
    assert.equal(c.game.respawnPending, true);
    assert.equal(c.game.keys.size, 0);
    assert.equal(c.game.prediction.inputs.length, 0);
    assert.equal(c.game.accumulator, 0);
    assert.equal(c.counts().bufferClears, 1);
    sent++;
    return true;
  };
  assert.equal(c.game.requestRespawn(), true);
  assert.equal(c.game.requestRespawn(), false);
  assert.equal(sent, 1);
  const old = { ...c.actor.position };
  c.game.reconcile(c.doors.withAuthority({
    tick: 10,
    time: 1000,
    ack: 12,
    inputEpoch: 1,
    inputTickBase: 0,
    receivedSeq: 12,
    state: { ...c.actor.capture(), position: { x: 500, y: 100, z: 500 } },
  }));
  assert.deepEqual(
    { ...c.actor.position },
    old,
    "an ordinary in-flight packet cannot complete/replay a pending recovery",
  );
  assert.equal(c.game.respawnPending, true);
  c.dispose();
});

test("forced authority restores safely without reading the old vehicle pose, replay, or stale camera/car history", () => {
  const c = context(),
    server = new Simulation(),
    authoritative = server.add("server-local");
  c.actor.setVehicle(true);
  c.game.actor = new Proxy(c.actor, {
    get(target, key, receiver) {
      if (key === "position" && target.vehicle)
        throw Error("old vehicle pose was read");
      return Reflect.get(target, key, receiver);
    },
  });
  c.game.onAction = () => true;
  c.game.requestRespawn();
  const oldStep = c.actor.step;
  let replayed = 0;
  c.actor.step = function (...args) {
    replayed++;
    return oldStep.apply(this, args);
  };
  const state = {
    ...authoritative.capture(),
    vehicleState: server.car.capture(),
  };
  const packet: Authority = {
    tick: 40,
    time: 2000,
    ack: 12,
    inputEpoch: 1,
    inputTickBase: 28,
    receivedSeq: 12,
    resync: true,
    respawn: true,
    state,
  };
  assert.doesNotThrow(() => c.game.reconcile(c.doors.withAuthority(packet)));
  assert.equal(c.actor.vehicle, false);
  assert.deepEqual({ ...c.actor.position }, state.position);
  assert.equal(c.game.seq, 12);
  assert.equal(c.game.respawnPending, false);
  assert.equal(replayed, 0);
  assert.equal(c.game.carSnapshots.length, 0);
  assert.equal(c.game.snapshots.entities.has(c.game.localId), false);
  assert.equal(
    c.game.snapshots.entities.has("other-player"),
    true,
    "recovery preserves remote/world identity history",
  );
  assert.deepEqual(c.game.visualOffset.asArray(), [0, 0, 0]);
  assert.deepEqual(c.game.previousPosition.asArray(), [
    state.position.x,
    state.position.y,
    state.position.z,
  ]);
  assert.equal(c.game.vehicleCameraSnap, true);
  assert.equal(c.game.cameraArm, 8);
  assert.equal(c.game.yaw, state.yaw);
  assert.equal(c.game.orbiting, false);
  assert.equal(c.game.pointerPress, undefined);
  assert.equal(c.game.keys.size, 0);
  assert.equal(c.counts().animationResets, 1);
  assert.equal(c.game.canvas.dataset.recoveryStage, "restored");
  const expectedCar = c.simulation.car.capture();
  c.game.syncMotion({
    tick: 39,
    time: 1999,
    rows: [],
    car: { ...expectedCar, position: { x: 999, y: 999, z: 999 } },
  });
  assert.deepEqual({ ...c.simulation.car.position }, expectedCar.position);
  assert.equal(c.game.carSnapshots.length, 0);
  assert.equal(c.diagnosticNetwork.motionPackets, 0);
  c.game.syncMotion({ tick: 41, time: 2016, rows: [], car: expectedCar });
  assert.equal(c.game.carSnapshots.length, 1);
  assert.equal(c.diagnosticNetwork.motionPackets, 1);
  server.dispose();
  c.dispose();
});

for (const occupied of [false, true]) {
  test(`the shared local recovery action restores on foot with ${occupied ? "occupied" : "free"} spawn`, (t) => {
    const c = context(false);
    t.after(() => c.dispose());
    const other = c.simulation.add("other", occupied ? SPAWN : { ...SPAWN, x: SPAWN.x + 5 });
    const body = other.body, otherBefore = other.capture();
    c.actor.setVehicle(true);

    assert.equal(c.game.requestRespawn(), true);
    assert.equal(c.game.actor, c.actor);
    assert.equal(c.actor.vehicle, false);
    // The occupied fixture leaves the first candidate on the nearest ring free.
    const x = occupied ? SPAWN.x + 2 * CHARACTER_RADIUS + 0.1 : SPAWN.x;
    const y = occupied ? c.simulation.surfaceHeight(x, SPAWN.z) + 1 : SPAWN.y;
    assert.deepEqual({ ...c.actor.position }, {
      x: Math.fround(x), y: Math.fround(y), z: Math.fround(SPAWN.z),
    });
    assert.equal(c.actor.collider.contactCollider(other.collider, 0), null);
    assert.equal(c.game.carSnapshots.length, 0);
    assert.equal(c.game.previousCarPose, undefined);
    assert.equal(c.game.vehicleCameraSnap, true);
    assert.equal(c.simulation.actors.get("other"), other);
    assert.equal(other.body, body);
    assert.deepEqual(other.capture(), otherBefore);
  });
}

test("rejected or disconnected respawn does not strand a client in a pending state", () => {
  const c = context();
  let notices = 0;
  c.game.onNotice = () => notices++;
  c.game.onAction = () => false;
  assert.equal(c.game.requestRespawn(), false);
  assert.equal(c.game.respawnPending, false);
  assert.equal(notices, 1);
  c.game.onAction = () => true;
  c.game.requestRespawn();
  assert.equal(c.game.respawnPending, true);
  c.game.cancelRespawn();
  assert.equal(c.game.respawnPending, false);
  assert.equal(c.game.keys.size, 0);
  c.dispose();
});

test("generic forced correction preserves held controls and manual camera intent on foot and in a stopped car", () => {
  for (const driving of [false, true]) {
    const c = context();
    if (driving) c.actor.setVehicle(true);
    c.game.yaw = 2.1;
    c.game.pitch = -0.12;
    c.game.distance = 11;
    c.game.lastCameraInput = 4567;
    const pointer = c.game.pointerPress,
      keys = [...c.game.keys];
    c.game.reconcile(c.doors.withAuthority({
      tick: 50,
      time: 2500,
      ack: 12,
      inputEpoch: 1,
      inputTickBase: 38,
      receivedSeq: 12,
      resync: true,
      state: c.actor.capture(),
    }));
    assert.equal(c.game.respawnPending, false);
    assert.deepEqual([...c.game.keys], keys);
    assert.equal(
      c.game.jumpWasDown,
      true,
      "held Space must not become a fresh jump after ordinary resync",
    );
    assert.equal(c.game.orbiting, true);
    assert.equal(c.game.pointerPress, pointer);
    assert.equal(c.game.canvas.style.cursor, "grabbing");
    assert.equal(c.game.yaw, 2.1);
    assert.equal(c.game.pitch, -0.12);
    assert.equal(c.game.distance, 11);
    assert.equal(c.game.lastCameraInput, 4567);
    assert.equal(c.game.vehicleCameraSnap, false);
    assert.equal(c.game.cameraArm, 0.22);
    assert.equal(c.counts().animationResets, 0);
    assert.equal(c.game.seq, 12);
    assert.equal(c.game.accumulator, 0);
    assert.equal(c.game.prediction.inputs.length, 0);
    assert.equal(c.game.carSnapshots.length, 0);
    assert.deepEqual(c.game.visualOffset.asArray(), [0, 0, 0]);
    assert.equal(c.counts().bufferClears, 1);
    c.dispose();
  }
});

test("new local identity accepts a low-tick server epoch after a prior tick 100000", () => {
  const c = context();
  c.game.reconcile(c.doors.withAuthority({
    tick: 100000,
    time: 3000,
    ack: 300,
    inputEpoch: 1,
    inputTickBase: 99700,
    receivedSeq: 300,
    resync: true,
    state: c.actor.capture(),
  }));
  c.game.seq = 301;
  c.game.prediction.push(
    { x: 0, z: 1, yaw: 0, seq: 301, jump: false },
    c.actor.capture(),
  );
  c.game.carSnapshots.push({ time: 3016, state: c.simulation.car.capture() });
  const previousClears = c.counts().bufferClears;
  c.game.setLocalId("new-session");
  assert.equal(c.game.localId, "new-session");
  assert.equal(c.game.localPlayer.id, "new-session");
  assert.equal(c.game.lastAuthorityTick, -1);
  assert.equal(c.game.seq, 0);
  assert.equal(c.game.prediction.inputs.length, 0);
  assert.equal(c.game.carSnapshots.length, 0);
  assert.equal(c.game.previousCarPose, undefined);
  assert.equal(c.game.snapshots.entities.size, 0);
  assert.equal(c.game.snapshots.offset, undefined);
  assert.equal(c.counts().bufferClears, previousClears + 1);
  assert.equal(c.counts().avatarDisposals, 1);
  const freshState = {
    ...c.actor.capture(),
    position: { ...c.actor.position, x: SPAWN.x + 1 },
  };
  c.game.reconcile(c.doors.withAuthority({
    tick: 1,
    time: 4000,
    ack: 0,
    inputEpoch: 1,
    inputTickBase: 1,
    receivedSeq: 0,
    resync: true,
    state: freshState,
  }));
  assert.equal(c.game.lastAuthorityTick, 1);
  assert.equal(c.actor.position.x, SPAWN.x + 1);
  c.game.syncMotion({
    tick: 1,
    time: 4001,
    rows: [["new-peer", 20, 1, 25, 0, 0, 0, 0, "outside"]],
    car: c.simulation.car.capture(),
  });
  assert.equal(c.game.carSnapshots.length, 1);
  assert.ok(c.game.snapshots.entities.has("new-peer"));
  c.dispose();
});

test("same-identity reconnect keeps its tick frontier, prediction and avatar against delayed packets", () => {
  const c = context();
  c.game.reconcile(c.doors.withAuthority({
    tick: 100000,
    time: 3000,
    ack: 300,
    inputEpoch: 1,
    inputTickBase: 99700,
    receivedSeq: 300,
    resync: true,
    state: c.actor.capture(),
  }));
  c.game.seq = 301;
  c.game.prediction.push(
    { x: 0, z: 1, yaw: 0, seq: 301, jump: false },
    c.actor.capture(),
  );
  c.game.carSnapshots.push({ time: 3016, state: c.simulation.car.capture() });
  const avatar = c.game.avatars.get(c.game.localId),
    clears = c.counts().bufferClears,
    diagnostics = { ...c.diagnosticNetwork },
    position = { ...c.actor.position };
  c.game.setLocalId(c.game.localId);
  c.game.reconcile(c.doors.withAuthority({
    tick: 1,
    time: 10,
    ack: 0,
    inputEpoch: 1,
    inputTickBase: 1,
    receivedSeq: 0,
    resync: true,
    state: { ...c.actor.capture(), position: { x: 999, y: 10, z: 999 } },
  }));
  c.game.syncMotion({
    tick: 1,
    time: 10,
    rows: [],
    car: { ...c.simulation.car.capture(), position: { x: 999, y: 10, z: 999 } },
  });
  assert.equal(c.game.lastAuthorityTick, 100000);
  assert.equal(c.game.seq, 301);
  assert.equal(c.game.prediction.inputs.length, 1);
  assert.equal(c.game.carSnapshots.length, 1);
  assert.deepEqual({ ...c.actor.position }, position);
  assert.equal(c.game.avatars.get(c.game.localId), avatar);
  assert.equal(c.counts().avatarDisposals, 0);
  assert.equal(c.counts().bufferClears, clears);
  assert.deepEqual(
    c.diagnosticNetwork,
    diagnostics,
    "stale packets must not be reported as current network activity",
  );
  c.dispose();
});

test("an unrelated forced resync cannot finish an outstanding respawn or consume its camera snap", () => {
  const c = context();
  c.actor.setVehicle(true);
  c.game.onAction = () => true;
  const before = { ...c.actor.position },
    oldYaw = c.game.yaw;
  c.game.requestRespawn();
  // Already in flight before the request: a normal input-gap/visibility reply.
  c.game.reconcile(c.doors.withAuthority({
    tick: 40,
    time: 2000,
    ack: 10,
    inputEpoch: 1,
    inputTickBase: 30,
    receivedSeq: 10,
    resync: true,
    state: c.actor.capture(),
  }));
  assert.equal(c.game.respawnPending, true);
  assert.equal(c.game.seq, 20);
  assert.equal(c.game.vehicleCameraSnap, false);
  assert.equal(c.game.yaw, oldYaw);
  assert.deepEqual({ ...c.actor.position }, before);
  assert.equal(c.counts().animationResets, 0);
  const reply: Authority & { respawn: true } = {
    tick: 41,
    time: 2020,
    ack: 12,
    inputEpoch: 1,
    inputTickBase: 29,
    receivedSeq: 12,
    resync: true,
    respawn: true,
    state: {
      ...c.actor.capture(),
      position: { ...SPAWN },
      vehicle: false,
      yaw: 0,
      speed: 0,
      vertical: 0,
      grounded: false,
      vehicleState: c.simulation.car.capture(),
    },
  };
  c.game.reconcile(c.doors.withAuthority(reply));
  assert.equal(c.game.respawnPending, false);
  assert.equal(c.actor.vehicle, false);
  assert.equal(c.game.seq, 12);
  assert.equal(c.game.vehicleCameraSnap, true);
  assert.equal(c.game.yaw, 0);
  assert.equal(c.game.keys.size, 0);
  assert.equal(c.counts().animationResets, 1);
  c.dispose();
});

test("generic forced exit keeps the car where it stopped instead of emergency-resetting it to spawn", () => {
  const c = context();
  c.actor.setVehicle(true);
  c.simulation.car.reset({ x: 145, y: 2, z: 35 }, 0.3);
  const expectedCar = { ...c.simulation.car.position };
  const state = {
    ...c.actor.capture(),
    vehicle: false,
    vehicleState: undefined,
    position: { x: 148, y: 3, z: 35 },
    yaw: 0.3,
    speed: 0,
    vertical: 0,
    grounded: false,
  };
  c.game.reconcile(c.doors.withAuthority({
    tick: 40,
    time: 2000,
    ack: 12,
    inputEpoch: 1,
    inputTickBase: 28,
    receivedSeq: 12,
    resync: true,
    state,
  }));
  assert.equal(c.actor.vehicle, false);
  assert.deepEqual({ ...c.simulation.car.position }, expectedCar);
  assert.equal(c.game.yaw, -2);
  assert.equal(c.game.vehicleCameraSnap, false);
  c.dispose();
});

test("marked recovery remains an authoritative hard restore outside pending without taking camera control", () => {
  const c = context();
  c.actor.setVehicle(true);
  c.game.actor = new Proxy(c.actor, {
    get(target, key, receiver) {
      if (key === "position" && target.vehicle)
        throw Error("old car pose was read");
      return Reflect.get(target, key, receiver);
    },
  });
  c.game.reconcile(c.doors.withAuthority({
    tick: 41,
    time: 2020,
    ack: 12,
    inputEpoch: 1,
    inputTickBase: 29,
    receivedSeq: 12,
    resync: true,
    respawn: true,
    state: {
      position: { ...SPAWN },
      vehicle: false,
      yaw: 0,
      speed: 0,
      vertical: 0,
      grounded: false,
      vehicleState: c.simulation.car.capture(),
    },
  }));
  assert.equal(c.actor.vehicle, false);
  assert.equal(c.actor.position.x, SPAWN.x);
  assert.equal(c.game.yaw, -2);
  assert.equal(c.game.vehicleCameraSnap, false);
  assert.equal(c.game.orbiting, true);
  assert.ok(c.game.keys.has("KeyW"));
  c.dispose();
});

test("13 sender timers during a 486 ms render gap service the actual held-input timeline and Rapier steps", (t) => {
  const documentBefore = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { hidden: false, hasFocus: () => true } });
  t.after(() => { if (documentBefore) Object.defineProperty(globalThis, "document", documentBefore); else Reflect.deleteProperty(globalThis, "document"); });
  function run(enabled: boolean, fresh = true) {
    const c = context(), server = new Simulation(), actor = server.add("server");
    t.after(() => { c.dispose(); server.dispose(); });
    const queue = new TimelineInputQueue(1, 100), initial = c.actor.capture();
    actor.restore(initial);
    const packet = (at: number) => c.doors.withAuthority({ ...queue.frontier(), time: 10000 + at, state: actor.capture() });
    c.game.reconcile({ ...packet(0), resync: true }, 0);
    c.game.keys = new Set(["KeyW"]); c.game.yaw = 0;
    const sent: number[] = [], recovery: string[] = [];
    let callbackFlushes = 0, drains = 0, now = 0, tick = 0, latest: Authority | null = null, receivedAt = 0;
    c.game.onInput = input => { assert.equal(queue.push(input, now), "accepted"); sent.push(input.seq); };
    c.game.onInputFrame = () => { callbackFlushes++; };
    c.game.onAction = action => { recovery.push(action); return true; };
    c.game.onBeforeInputFrame = () => {
      drains++;
      if (latest) { c.game.reconcile(latest, receivedAt); latest = null; }
    };
    c.game.advanceSimulation(0, 0);
    const initialInputs = sent.length;
    Object.assign(c.game, {lastNetworkFrameEndMs: 0});
    for (now = 1; now <= 486; now++) {
      while ((tick + 1) * 1000 / 60 <= now) {
        tick++;
        const step = queue.consume(100 + tick, { vehicle: false, yaw: 0 });
        actor.step(step.input, FIXED_DT); server.tick(10000 + tick * 1000 / 60);
        if (fresh && tick % 3 === 0) { latest = packet(tick * 1000 / 60); receivedAt = now; }
      }
      if (enabled && now <= 455 && now % 35 === 0) c.game.serviceNetworkDuringFrameGap(now);
    }
    assert.equal(callbackFlushes, 1, "timer servicing never calls the render-frame flush hook");
    assert.equal(new Set(sent).size, sent.length);
    assert.deepEqual(recovery, []);
    const gap = {produced:sent.length - initialInputs, drains, idle:queue.diagnostics(486).idleTicks, newest:sent.at(-1)!};
    if (enabled && fresh) {
      c.game.serviceNetworkDuringFrameGap(486);
      const position = {...c.actor.position}, count = sent.length, seq = c.game.seq;
      c.game.advanceSimulation(0.1, 486);
      assert.deepEqual({...c.actor.position}, position); assert.equal(sent.length, count); assert.equal(c.game.seq, seq);
      // The room can deliver an epoch barrier between real render callbacks.
      // Drain it before making controls; nothing from epoch 1 may be resent.
      const newEpochInputs: number[] = [];
      c.game.onInput = input => { assert.equal(input.inputEpoch, 2); newEpochInputs.push(input.seq); };
      c.game.onBeforeInputFrame = () => {
        const tickBase = queue.frontier().tick;
        assert(c.game.reconcile(c.doors.withAuthority({ ...packet(620), inputEpoch: 2, inputTickBase: tickBase,
          tick: tickBase, ack: 0, receivedSeq: 0, resync: true }), 620));
      };
      c.game.serviceNetworkDuringFrameGap(620);
      assert(newEpochInputs.length > 0);
      assert.equal(new Set(newEpochInputs).size,newEpochInputs.length);
    }
    return gap;
  }
  const original = run(false), serviced = run(true), noMoreAuthority = run(true, false);
  t.diagnostic(JSON.stringify({original,serviced,noMoreAuthority}));
  assert.equal(original.produced, 0); assert.equal(original.drains, 0);
  assert.ok(serviced.produced >= 20, JSON.stringify(serviced));
  assert.ok(serviced.idle < original.idle - 15);
  assert.equal(serviced.drains, 12, "first of the 13 ticks remains below the two-interval threshold");
  assert.ok(noMoreAuthority.produced < serviced.produced);
  assert.ok(noMoreAuthority.newest < serviced.newest);
});

test("healthy frame rates do not service the gap; background, modal and destroyed lifecycles must rearm on a new frame", (t) => {
  const c = context(); t.after(() => c.dispose());
  const doc = {hidden:false, focused:true, hasFocus() {return this.focused;}};
  const previous = Object.getOwnPropertyDescriptor(globalThis,"document");
  Object.defineProperty(globalThis,"document",{configurable:true,value:doc});
  t.after(() => { if (previous) Object.defineProperty(globalThis,"document",previous); else Reflect.deleteProperty(globalThis,"document"); });
  let drains=0, advances=0;
  c.game.onBeforeInputFrame=()=>{drains++;};
  c.game.advanceSimulation=(dt,_now,source)=>{assert.equal(dt,0);assert.equal(source,"timer");advances++;};
  for(const hz of [30,60,144]){
    for(let timer=0;timer<1000;timer+=1000/30){
      Object.assign(c.game,{lastNetworkFrameEndMs:Math.floor(timer/(1000/hz))*(1000/hz)});
      c.game.serviceNetworkDuringFrameGap(timer);
    }
  }
  for(const flag of ["disposed","rendererFailed","uiModal","graphicsApplying","benchmark","respawnPending"]){
    Object.assign(c.game,{[flag]:true,lastNetworkFrameEndMs:0});c.game.serviceNetworkDuringFrameGap(100);
    Object.assign(c.game,{[flag]:false});c.game.serviceNetworkDuringFrameGap(140);
  }
  for(const flag of ["ready","network"]){
    Object.assign(c.game,{[flag]:false,lastNetworkFrameEndMs:0});c.game.serviceNetworkDuringFrameGap(100);
    Object.assign(c.game,{[flag]:true});c.game.serviceNetworkDuringFrameGap(140);
  }
  for(const hidden of [false,true]){
    Object.assign(doc,{hidden,focused:false});Object.assign(c.game,{lastNetworkFrameEndMs:0});c.game.serviceNetworkDuringFrameGap(100);
    Object.assign(doc,{hidden:false,focused:true});c.game.serviceNetworkDuringFrameGap(140);
  }
  assert.equal(drains,0);assert.equal(advances,0);
  Object.assign(c.game,{lastNetworkFrameEndMs:200});c.game.serviceNetworkDuringFrameGap(275);
  assert.equal(drains,1);assert.equal(advances,1);
  c.game.onBeforeInputFrame=()=>{c.game.ready=false;};
  c.game.serviceNetworkDuringFrameGap(310);
  assert.equal(advances,1,"a renderer retired while draining must not advance afterward");
});

test("a render stall preserves held controls, bounds recovery requests and resumes only future ticks", (t) => {
  const c = context();
  t.after(() => c.dispose());
  c.game.keys = new Set(["KeyW", "Space"]);
  c.game.jumpWasDown = false;
  const start = c.actor.capture();
  const packet: Authority = {
    inputEpoch: 1,
    inputTickBase: 100,
    tick: 100,
    ack: 0,
    receivedSeq: 0,
    time: 10000,
    resync: true,
    state: start,
  };
  c.game.reconcile(c.doors.withAuthority(packet), 0);
  const sent: any[] = [];
  c.game.onInput = (input) => sent.push(input);
  const requests: { action: string; data: unknown }[] = [];
  c.game.onAction = (action, data) => {
    requests.push({ action, data });
    return true;
  };
  c.game.advanceSimulation(1 / 60, 0);
  assert.equal(sent.filter((input) => input.jump).length, 1);
  const beforeStall = sent.length;
  c.game.advanceSimulation(0.1, 1500);
  c.game.advanceSimulation(0.1, 1550);
  c.game.advanceSimulation(0.1, 2502);
  assert.equal(
    sent.length,
    beforeStall,
    "stale authority cannot generate elapsed commands",
  );
  assert.deepEqual([...c.game.keys], ["KeyW", "Space"]);
  assert.deepEqual(
    requests,
    [{ action: "resync", data: { inputEpoch: 1 } }, { action: "resync", data: { inputEpoch: 1 } }],
    "1s retry repeats the same accepted epoch until new authority arrives",
  );
  c.game.reconcile(
    c.doors.withAuthority({ ...packet, inputEpoch: 2, inputTickBase: 190, tick: 190, time: 11500 }),
    2502,
  );
  c.game.advanceSimulation(1 / 60, 2502);
  const fresh = sent.slice(beforeStall);
  assert.equal(fresh.length, 6);
  assert.ok(fresh.every((input) => input.inputEpoch === 2 && input.z !== 0));
  assert.ok(
    fresh.every((input) => !input.jump),
    "held Space does not create another jump on epoch recovery",
  );
  const state = c.actor.capture();
  assert.equal(
    c.game.reconcile(c.doors.withAuthority({ ...packet, tick: 191, ack: 91, time: 11516 }), 2512),
    false,
  );
  assert.deepEqual(
    c.actor.capture(),
    state,
    "old epoch is rejected even with newer tick",
  );
});

test("actual visibility producer waits for authority and sends its epoch only on visible multiplayer return", (t) => {
  const c = context();
  t.after(() => c.dispose());
  const source = ts.createSourceFile("game.ts", readFileSync(new URL("../client/game.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
  const gameClass = source.statements.find((n): n is ts.ClassDeclaration => ts.isClassDeclaration(n) && n.name?.text === "Game")!;
  const initializer = (name: string) => {
    const member = gameClass.members.find((n): n is ts.PropertyDeclaration => ts.isPropertyDeclaration(n) && n.name.getText(source) === name);
    assert.ok(member?.initializer);
    return member.initializer.getText(source);
  };
  // Arrow instance fields are absent from the constructor-free Rapier fixture.
  new Script(ts.transpileModule(`(function() { this.blur = ${initializer("blur")}; this.visibility = ${initializer("visibility")}; }).call(game)`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText).runInNewContext({ game: c.game, document: { get hidden() { return hidden; } } });
  let hidden = false;
  const requests: unknown[] = [];
  c.game.onAction = (action, data) => { requests.push({ action, data }); };
  c.game.visibility();
  assert.equal(c.game.keys.size, 0);
  assert.deepEqual(requests, [], "no epoch means no recovery request");
  c.game.reconcile(c.doors.withAuthority({ inputEpoch: 4, inputTickBase: 0, tick: 1, ack: 1, receivedSeq: 1, time: 1000, state: c.actor.capture(), resync: true }), 0);
  hidden = true;
  c.game.visibility();
  assert.equal(requests.length, 0);
  hidden = false;
  c.game.visibility();
  assert.deepEqual(JSON.parse(JSON.stringify(requests)), [{ action: "resync", data: { inputEpoch: 4 } }]);
  c.game.network = false;
  c.game.visibility();
  assert.equal(requests.length, 1);
});

test("unsupported clean transport latency preserves controls without resetting the server epoch every second", (t) => {
  const c = context();
  t.after(() => c.dispose());
  c.game.reconcile(
    c.doors.withAuthority({
      inputEpoch: 1,
      inputTickBase: 100,
      tick: 100,
      ack: 0,
      receivedSeq: 0,
      time: 10000,
      state: c.actor.capture(),
      resync: true,
    }),
    0,
  );
  assert.equal(c.game.networkTimeline.setRtt(3000), true);
  const actions: string[] = [];
  const inputs: unknown[] = [];
  c.game.onAction = (action) => {
    actions.push(action);
    return true;
  };
  c.game.onInput = (input) => inputs.push(input);
  const before = [...c.game.keys];
  c.game.advanceSimulation(1 / 60, 0);
  c.game.advanceSimulation(0.1, 1100);
  assert.deepEqual(
    actions,
    [],
    "epoch reset cannot repair unsupported transport RTT",
  );
  assert.deepEqual(inputs, []);
  assert.deepEqual([...c.game.keys], before);
  assert.equal(c.game.networkTimeline.snapshot().deliveryBudgetExceeded, true);
});
