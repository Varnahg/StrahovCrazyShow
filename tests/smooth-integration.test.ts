import { strict as assert } from "node:assert";
import test from "node:test";
import { initPhysics } from "../shared/simulation";
import { CAD_DOOR_DEFINITIONS, CAD_DOOR_DEFINITION_HASH } from "../shared/cad-buildings";
import { CadDoorTimeline } from "../shared/cad-door-timeline";
import { createReplayFixture } from "./helpers/prediction-replay-fixture";
import { Game } from "../client/game";
import { ProductionPlayback } from "../client/production-playback";

await initPhysics();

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
