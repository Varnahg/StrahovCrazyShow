import { strict as assert } from "node:assert";
import test from "node:test";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import ts from "typescript";
import { textEntryTarget, worldKeyboardAllowed } from "../client/interaction";
import { NetworkTimeline } from "../client/network-timeline";
import { TimelineInputQueue } from "../shared/input-timeline";
import { initPhysics } from "../shared/simulation";
import { CAD_DOOR_DEFINITIONS, CAD_DOOR_DEFINITION_HASH } from "../shared/cad-buildings";
import { CadDoorTimeline } from "../shared/cad-door-timeline";
import { createReplayFixture } from "./helpers/prediction-replay-fixture";
import { Game } from "../client/game";
import { ProductionPlayback } from "../client/production-playback";

await initPhysics();

// Prototype-only Rapier fixtures do not construct the renderer or install
// the DOM handlers. Bind the real arrow initializers to the fixture instead.
function bindKeys(game: Game) {
  const file = ts.createSourceFile("game.ts", readFileSync(new URL("../client/game.ts", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest, true);
  const cls = file.statements.find(n => ts.isClassDeclaration(n) && n.name?.text === "Game");
  assert.ok(cls && ts.isClassDeclaration(cls));
  for (const name of ["keyDown", "keyUp"] as const) {
    const member = cls.members.find(m => ts.isPropertyDeclaration(m) && m.name.getText(file) === name);
    assert.ok(member && ts.isPropertyDeclaration(member) && member.initializer);
    const body = "(function(){return " + member.initializer.getText(file) + ";})";
    const js = ts.transpileModule(body, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
    game[name] = new Script(js).runInNewContext({textEntryTarget, worldKeyboardAllowed}).call(game);
  }
}

test("a short keyboard jump between held-back frames reaches the server exactly once", () => {
  const {game, sim, prediction} = createReplayFixture("stationary");
  try {
    const plan = new NetworkTimeline(), queue = new TimelineInputQueue(1, 0);
    prediction.clear();
    Object.assign(game, {keys: new Set<string>(), yaw: 0, seq: 0, networkTimeline: plan});
    bindKeys(game);
    const mode = {vehicle: false, yaw: 0};
    const at = (tick: number) => tick * 1000 / 60;
    const sample = (tick: number) => {
      assert.ok(plan.acceptAuthority({inputEpoch: 1, inputTickBase: 0, time: at(tick),
        tick, ack: tick, receivedSeq: tick ? 1 : 0}, at(tick), mode).accepted);
    };
    plan.setRtt(200, 0);
    sample(0);
    plan.setRtt(0, 1);
    for (let tick = 0; tick <= 60; tick += 3) {
      if (tick) sample(tick);
      game.advanceSimulation(0, at(tick));
    }
    assert.equal(game.seq, 76);
    for (let tick = 1; tick <= 60; tick++) queue.consume(tick, mode);
    game.onInput = input => { assert.equal(queue.push(input), "accepted"); };
    const space = {code: "Space", repeat: false, preventDefault() {}} as KeyboardEvent;
    game.keyDown(space);
    game.advanceSimulation(0, at(61));
    game.keyUp(space);
    game.advanceSimulation(0, at(62));
    assert.equal(game.seq, 76);
    for (let tick = 61; tick <= 63; tick++) queue.consume(tick, mode);
    sample(63);
    game.advanceSimulation(0, at(63));
    const jumps: number[] = [];
    for (let tick = 64; tick <= 79; tick++) if (queue.consume(tick, mode).input.jump) jumps.push(tick);
    assert.deepEqual(jumps, [77]);
    assert.equal(queue.diagnostics().rejected.ahead, 0);
    game.keyDown(space);
    game.keyUp(space);
    game["clearHeldInput"]();
    sample(66);
    game.advanceSimulation(0, at(66));
    for (let tick = 80; tick <= 82; tick++) assert.equal(queue.consume(tick, mode).input.jump, false);
  } finally { sim.dispose(); }
});

test("the input timer is observed during a frame gap even when the network has no work", () => {
  const game = Object.create(Game.prototype) as Game;
  const playback = new ProductionPlayback("sha256-" + "7".repeat(64), () => true);
  Object.assign(game, { productionPlayback: playback, lastNetworkFrameEndMs: undefined });
  playback.frame(0, true);
  playback.finishFrame(0, 9, 30, 30, 4, 4);
  game.serviceNetworkDuringFrameGap(70);
  game.serviceNetworkDuringFrameGap(104);
  playback.frame(4039, true);
  for (let time = 4059; time < 15100; time += 20) playback.frame(time, true);
  const report = playback.takeProbe(15101);
  assert.ok(report?.frameGaps);
  assert.equal(report.playback.maxFrameMs, 4039);
  assert.equal(report.frameGaps?.maxGapTimerCalls, 2);
  assert.equal(report.frameGaps?.from500.outsideUs, 4_009_000);
  assert.equal(report.frameGaps?.pipelineN, 0);
});

test("a new room can restart ticks for the same account without replaying the old owner", () => {
  const {game, sim, prediction, authority, doors} = createReplayFixture("walking");
  const identity = { worldEpoch: "different-world", definitionHash: CAD_DOOR_DEFINITION_HASH };
  const timeline = new CadDoorTimeline(CAD_DOOR_DEFINITIONS, identity);
  try {
    assert.equal(game.reconcile(authority(9), 250), true);
    const previous = game.networkTimeline;
    assert.ok(prediction.inputs.length);
    assert.ok(doors.revisions.size);
    game.setLocalId(game.localId);
    assert.equal(game.networkTimeline, previous);
    assert.equal(game.reconcile(authority(1), 251), false, "same room keeps its frontier");
    const keys = new Set(["KeyW","Space"]);
    const snapshots = Reflect.get(game,"snapshots");
    snapshots.entities.set("somebody",[]);
    snapshots.offset = 15;
    Object.assign(game, {keys, jumpWasDown:true, respawnPending:true,
      minimumMotionTick:9, lastDoorResync:240, lastNetworkFrameEndMs:249, lastTimelineRecoveryAt:246});
    game.resetRoomPrediction();
    assert.notEqual(game.networkTimeline, previous);
    assert.equal(game.networkTimeline.snapshot().inputEpoch, null);
    assert.equal(game.lastAuthorityTick,-1);
    assert.equal(Reflect.get(game,"minimumMotionTick"),-1);
    assert.equal(Reflect.get(game,"lastNetworkFrameEndMs"),undefined);
    assert.equal(Reflect.get(game,"lastTimelineRecoveryAt"),-Infinity);
    assert.equal(Reflect.get(game,"doorTimeline"),null);
    assert.equal(Reflect.get(game,"doorSnapshot"),null);
    assert.equal(Reflect.get(game,"doorStates").size,0);
    assert.equal(Reflect.get(game,"lastDoorResync"),-Infinity);
    assert.equal(doors.revisions.size,0);
    assert.equal(prediction.inputs.length,0);
    assert.equal(prediction.states.size,0);
    assert.equal(game.respawnPending,false);
    assert.equal(keys.size,0);
    assert.equal(Reflect.get(game,"jumpWasDown"),false);
    assert.equal(snapshots.entities.size,0);
    assert.equal(snapshots.offset,undefined);
    const first = {...authority(1), doorWorldEpoch:identity.worldEpoch,receivedSeq:1,resync:true};
    assert.equal(game.reconcile(first,252),false,"a verified door snapshot must precede the authority");
    assert.equal(timeline.acceptSnapshot({...doors.guest.snapshot(0),...identity}).status,"accepted");
    game.attachDoorTimeline(timeline);
    assert.equal(game.reconcile(authority(10),253),false,"old world has no authority in the new room");
    assert.equal(game.reconcile(first,254),true);
    assert.equal(game.lastAuthorityTick,1);
    assert.equal(game.seq,1);
    assert.equal(game.reconcile(first,255),false,"duplicate cannot rewind");
  } finally {timeline.dispose();sim.dispose();}
});

test("a guest or a disposed game cannot lose its state through a stale reconnect",()=>{
  const {game,sim}=createReplayFixture();
  try {
    const timeline=game.networkTimeline;
    const seq=game.seq;
    for(const flags of [{network:false,disposed:false},{network:true,disposed:true}]){
      Object.assign(game,flags);
      game.resetRoomPrediction();
      assert.equal(game.networkTimeline,timeline);
      assert.equal(game.seq,seq);
    }
  } finally {sim.dispose();}
});
