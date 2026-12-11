// Real Colyseus room and three SDK connections, isolated from the game and renderer.
// Run with: node --import tsx scripts/integration-authority-flow.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { DEFAULT_PROFILE } from "../shared/types.ts";
import { ownerAuthorityProgress, PROTOCOL_VERSION } from "../shared/netcode.ts";
import { AuthorityBuffer } from "../client/authority-buffer.ts";
import { MAX_OUTSTANDING_OWNER_STATES } from "../server/authority-flow.ts";
import { createIsolatedIntegrationEnvironment } from "./test-integration.mjs";

// Select the SDK's own Node ws transport. Its pause/resume controls the real
// socket's read side independently for each peer; the server and observer run on.
const browserSocket = globalThis.WebSocket;
globalThis.WebSocket = undefined;
const { Client } = await import("@colyseus/sdk");
globalThis.WebSocket = browserSocket;
const endpoint = "http://127.0.0.1:2613", clients = [], delayed = new Set();
async function until(check, label, timeout = 8000) {
  const end = performance.now() + timeout;
  while (!check()) {
    if (performance.now() >= end) throw new Error("Timed out: " + label);
    await sleep(10);
  }
}

async function connect(nickname, negotiated) {
  const response = await fetch(endpoint + "/api/session", {method:"POST", headers:{"content-type":"application/json"},
    body:JSON.stringify({ mode:"multiplayer", profile:{...DEFAULT_PROFILE,nickname} })});
  assert.equal(response.status, 200);
  const session = await response.json();
  const room = await new Client(endpoint).joinById(session.worldId, {token:session.token,protocol:PROTOCOL_VERSION,
    ...(negotiated ? {authorityFlow:1} : {})});
  const buffer = new AuthorityBuffer();
  const p = {room,buffer,history:[],barriers:[],messages:[],hold:false,delay:0,latest:null};
  clients.push(p);
  function consume(delivery) {
    if (!delivery) return;
    p.consumeAuthority?.(delivery);
    const progress = ownerAuthorityProgress(delivery.packet);
    if (!progress) return;
    if (!p.delay) { room.send("authorityProgress",progress); return; }
    const handle = setTimeout(() => { delayed.delete(handle); room.send("authorityProgress",progress); }, p.delay);
    delayed.add(handle);
  }
  p.drain = () => { const latest=buffer.takeLatest();consume(latest);return latest; };
  room.onMessage("*", () => {});
  room.onMessage("doorSnapshot",snapshot => { p.doorSnapshot=snapshot;p.messages.push("doorSnapshot"); });
  room.onMessage("authoritative",packet => {
    const result = buffer.offer(packet,performance.now());
    if (result.kind === "rejected") return;
    const info={tick:packet.tick,epoch:packet.inputEpoch,marked:packet.ownerProgressTick !== undefined};
    p.latest=info;
    p.queue=packet.network?.queue;
    if (result.kind === "barrier") {
      p.barriers.push({...info,reason:packet.resyncReason});p.messages.push(packet.resyncReason);
      consume(result.authority);
    } else p.history.push(info);
  });
  p.interval=setInterval(()=>{if(!p.hold)p.drain();},16);
  await until(()=>p.barriers.some(b=>b.reason==="join") && p.history.length>=2,nickname+" join plus ordinary packets");
  return p;
}

async function study() {
  const legacy=await connect("flow-baseline",false), bounded=await connect("flow-window",true), observer=await connect("flow-control",true);
  const all=[legacy,bounded,observer];
  const healthStarts=all.map(p=>p.history.length);
  await until(()=>observer.history.length>=healthStarts[2]+25,"healthy 20 Hz sample");
  const healthy=all.map((p,i)=>p.history.length-healthStarts[i]);
  assert(healthy.every(n=>n>=23&&n<=27),"healthy peers must keep each ordinary send");
  assert(legacy.history.every(x=>!x.marked) && bounded.history.every(x=>x.marked));

  const begin=observer.latest.tick, baselineBarriers=all.map(p=>p.barriers.length), observed=observer.history.length;
  for(const p of [legacy,bounded]) {
    p.drain();p.hold=true;
    assert.equal(typeof p.room.connection.transport.ws.pause,"function");
    p.room.connection.transport.ws.pause();
  }
  const atPause=[legacy.history.length,bounded.history.length];
  await until(()=>observer.history.length>=observed+76,"independent observer while both sockets are stopped");
  assert.deepEqual([legacy.history.length,bounded.history.length],atPause);
  const cut=observer.latest.tick;
  for(const p of [legacy,bounded]) p.room.connection.transport.ws.resume();
  await until(()=>legacy.latest.tick>=cut&&bounded.history.length>atPause[1],"deliver already queued wire data");
  const deliveries=p=>p.history.filter(x=>x.tick>begin&&x.tick<=cut).map(x=>x.tick);
  const a=deliveries(legacy),b=deliveries(bounded);
  assert(a.length>=70,"legacy reproduces at least 69 superseded updates");
  assert(b.length>0&&b.length<=MAX_OUTSTANDING_OWNER_STATES,"bounded owner exceeded its outstanding window");
  const legacyPending=legacy.drain(), boundedPending=bounded.drain();
  assert(legacyPending.supersededOrdinary>=69);
  assert(boundedPending.supersededOrdinary<MAX_OUTSTANDING_OWNER_STATES);
  legacy.hold=bounded.hold=false;
  await until(()=>bounded.latest.tick>=cut,"fresh owner sample after cumulative credit");
  const firstFresh=bounded.history.find(r=>r.tick>b.at(-1)).tick;
  assert(firstFresh>=cut,"the server replayed snapshots held behind the bounded window");
  assert.deepEqual(all.map(p=>p.barriers.length),baselineBarriers);

  // An ACK round-trip longer than the six 50 ms slots must slow only this
  // owner. It must keep progressing without sending a recovery barrier.
  bounded.delay=500;
  const slowStart=bounded.history.length,fastStart=observer.history.length;
  await until(()=>observer.history.length>=fastStart+36,"long RTT ordinary flow");
  const slow=bounded.history.length-slowStart,fast=observer.history.length-fastStart;
  assert(slow>=12&&slow<fast,"high-latency owner must continue at a bounded cadence");
  bounded.delay=0;await sleep(550);
  assert.deepEqual(all.map(p=>p.barriers.length),baselineBarriers);

  async function saturate() {
    bounded.hold=true;bounded.drain();
    const start=observer.history.length;
    await until(()=>observer.history.length>=start+11,"saturate owner window");
    const count=bounded.history.length,other=observer.history.length;
    bounded.room.send("authorityProgress",{inputEpoch:bounded.latest.epoch,tick:bounded.latest.tick+5000});
    await until(()=>observer.history.length>=other+3,"invalid receipt must not grant capacity");
    assert.equal(bounded.history.length,count);
  }
  await saturate();
  const old=bounded.latest.epoch,before=bounded.barriers.length;
  bounded.room.send("doorResync",{inputEpoch:old});
  await until(()=>bounded.barriers.length>before,"immediate door/epoch recovery barrier");
  assert(bounded.latest.epoch>old);
  assert.deepEqual(bounded.messages.slice(-2),["doorSnapshot","client-request"]);
  bounded.hold=false;
  await until(()=>bounded.history.at(-1).epoch>old,"new epoch sends ordinary states");
  await saturate();
  const epoch=bounded.latest.epoch;
  bounded.room.send("respawn");
  await until(()=>bounded.barriers.at(-1).reason==="respawn","immediate respawn under saturation");
  assert.deepEqual(bounded.messages.slice(-2),["doorSnapshot","respawn"]);
  bounded.hold=false;
  await until(()=>bounded.history.at(-1).epoch>epoch,"ordinary state after respawn");
  assert.equal(observer.barriers.length,baselineBarriers[2]);
  return {healthy,paused:{observerTicks:[begin,cut],legacySent:a.length,boundedSent:b.length,prevented:a.length-b.length,
    legacyTicks:[a[0],a.at(-1)],boundedTicks:[b[0],b.at(-1)],legacySuperseded:legacyPending.supersededOrdinary,
    boundedSuperseded:boundedPending.supersededOrdinary,firstFreshTick:firstFresh,simulationTickHz:60},
    highLatency:{receiptDelayMs:500,ordinary:slow,independent:fast},recoveries:bounded.barriers.map(b=>b.reason)};
}

// Exercise the real prediction/timer methods and ordinary SDK traffic without
// constructing a renderer. Both peers withhold frame service for the same interval.
async function renderGapStudy() {
  const {Game}=await import("../client/game.ts");
  const {Simulation,initPhysics}=await import("../shared/simulation.ts");
  const {PredictionHistory}=await import("../shared/netcode.ts");
  const {NetworkTimeline}=await import("../client/network-timeline.ts");
  const {FrameInputBuffer}=await import("../client/network-input-buffer.ts");
  const {CadDoorTimeline}=await import("../shared/cad-door-timeline.ts");
  const {CAD_DOOR_DEFINITIONS}=await import("../shared/cad-buildings.ts");
  const {Vector3}=await import("@babylonjs/core/Maths/math.vector.js");
  await initPhysics();
  const doc=Object.getOwnPropertyDescriptor(globalThis,"document");
  Object.defineProperty(globalThis,"document",{configurable:true,value:{hidden:false,hasFocus:()=>true}});
  const drivers=[];
  try {
    for (const enabled of [false,true]) {
      const peer=await connect(enabled?"gap-serviced":"gap-original",true);
      peer.hold=true;
      const game=Object.create(Game.prototype),sim=new Simulation(),actor=sim.add("test-owner");
      drivers.push({peer,game,sim,enabled,sent:[],timerCalls:0});
      const d=drivers.at(-1), snap=peer.doorSnapshot;
      assert(snap && peer.queue);
      const doorTimeline=new CadDoorTimeline(CAD_DOOR_DEFINITIONS,{worldEpoch:snap.worldEpoch,definitionHash:snap.definitionHash});
      assert.equal(doorTimeline.acceptSnapshot(snap).status,"accepted");
      const sender=new FrameInputBuffer({now:()=>performance.now(),canSend:()=>true,send(batch){
        peer.room.send("inputs",batch);d.sent.push(...batch.map(i=>[i.inputEpoch,i.seq]));
      }});
      d.sender=sender;
      Object.assign(game,{sim,actor,network:true,ready:true,keys:new Set(["KeyW"]),yaw:0,accumulator:0,networkTimeline:new NetworkTimeline(),
        seq:0,lastTimelineRecoveryAt:-Infinity,previousPosition:Vector3.Zero(),prediction:new PredictionHistory(),predictionDoorRevisions:new Map(),
        doorTimeline,doorSnapshot:snap,onInput:i=>sender.enqueue(i),onInputFrame:()=>sender.flush("frame"),
        onBeforeInputFrame:()=>peer.drain()});
      peer.consumeAuthority=delivery=>{
        const authority=delivery.packet;
        const accepted=game.networkTimeline.acceptAuthority(authority,delivery.receivedAt,{yaw:authority.state.yaw,vehicle:authority.state.vehicle});
        if(!accepted.accepted)return;
        if(accepted.rebase){actor.restore(authority.state);game.seq=authority.ack;sender.reset("rebase",{priority:true});}
        game.doorInputTickBase=authority.inputTickBase;sender.acknowledge(authority.ack);
      };
    }
    const timerTick=d=>{
      d.timerCalls++;
      if(d.enabled)d.game.serviceNetworkDuringFrameGap(performance.now());
      d.sender.flush("timer");
    };
    for(const d of drivers)d.timer=setInterval(()=>timerTick(d),1000/30);
    async function frame(d) {
      const now=performance.now();d.game.onBeforeInputFrame();d.game.advanceSimulation(1/60,now);d.game.finishDiagnosticCallback(now);
    }
    const warm=performance.now()+1200;
    while(performance.now()<warm){for(const d of drivers)await frame(d);await sleep(14);}
    for(const d of drivers)assert(d.sent.length>12);
    const before=drivers.map(d=>({sent:d.sent.length,produced:d.sender.snapshot().produced,timers:d.timerCalls,epoch:d.peer.latest.epoch,queue:d.peer.queue}));
    const start=performance.now();
    await sleep(486);
    const actual=performance.now()-start;
    const result=drivers.map((d,i)=>({fallback:d.enabled,elapsedMs:Math.round(actual),timers:d.timerCalls-before[i].timers,
      newInputs:d.sender.snapshot().produced-before[i].produced,sentInputs:d.sent.length-before[i].sent,consumed:d.peer.queue.consumed-before[i].queue.consumed,
      idle:d.peer.queue.idleTicks-before[i].queue.idleTicks,epoch:d.peer.latest.epoch}));
    // The control can saturate its six authority credits too: use the fresh
    // packet after reopening to compare actual server counters over the interval.
    for(const d of drivers){clearInterval(d.timer);d.peer.drain();}
    const old=drivers.map(d=>d.peer.latest.tick);
    await until(()=>drivers.every((d,i)=>d.peer.latest.tick>old[i]),"post-gap current owner state");
    for(const [i,d] of drivers.entries()){
      result[i].consumed=d.peer.queue.consumed-before[i].queue.consumed;
      result[i].idle=d.peer.queue.idleTicks-before[i].queue.idleTicks;
      assert.equal(d.peer.latest.epoch,before[i].epoch);
      assert.equal(new Set(d.sent.map(([e,s])=>e+"/"+s)).size,d.sent.length,"duplicate emitted input");
      assert(result[i].timers>=9);
    }
    assert.equal(result[0].newInputs,0);
    assert(result[1].newInputs>=16 && result[1].consumed>result[0].consumed+12,JSON.stringify(result));
    assert(result[1].idle+10<result[0].idle,JSON.stringify(result));
    return {renderGap:result,scope:"isolated foreground SDK components; no render callback during the common gap"};
  } finally {
    for(const d of drivers){clearInterval(d.timer);d.peer.consumeAuthority=undefined;d.sender?.dispose();d.sim.dispose();}
    if(doc)Object.defineProperty(globalThis,"document",doc);else delete globalThis.document;
  }
}

const directory=await mkdtemp(join(tmpdir(),"strahov-authority-flow-"));
const env={...createIsolatedIntegrationEnvironment(process.env,directory),PORT:"2613",STRAHOV_TEST_URL:endpoint};
const server=spawn(process.execPath,["--import","tsx","server/index.ts"],{env,stdio:["ignore","pipe","pipe"],windowsHide:true});
const stopped=once(server,"exit");let output="";
for(const pipe of [server.stdout,server.stderr])pipe.on("data",chunk=>{output=(output+chunk).slice(-16000);});
try {
  await until(()=>{if(server.exitCode!==null)throw Error("Owned server exited: "+output);return output.includes("Strahov multiplayer: "+endpoint);},"owned server",30000);
  assert((await fetch(endpoint+"/api/health")).ok);
  assert(process.argv.length===2 || (process.argv.length===3&&process.argv[2]==="--render-gap"));
  console.log(JSON.stringify(await (process.argv[2] ? renderGapStudy() : study())));
} finally {
  for(const t of delayed)clearTimeout(t);
  for(const p of clients){clearInterval(p.interval);p.room.connection.transport.ws.resume();p.buffer.dispose();}
  await Promise.allSettled(clients.map(p=>p.room.leave()));
  if(server.exitCode===null&&server.signalCode===null)server.kill();
  await stopped;
  assert.equal(dirname(resolve(directory)),resolve(tmpdir()));assert(basename(directory).startsWith("strahov-authority-flow-"));
  await rm(directory,{recursive:true,force:true});
}
