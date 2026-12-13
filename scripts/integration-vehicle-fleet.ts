/** A separate SDK-only exercise against the isolated server. No test hooks
 * move a car or actor. All commands follow the production timeline. */
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { Client, type Room } from "@colyseus/sdk";
import { DEFAULT_PROFILE } from "../shared/types";
import { PROTOCOL_VERSION, type MotionPacket } from "../shared/netcode";
import { MotionDecoder, type MotionWire } from "../shared/motion-codec";
import { PARKING_SLOTS } from "../shared/terrain";
import { ScriptTimelineClient, type ScriptAuthority } from "./timeline-client";

const endpoint=process.env.STRAHOV_TEST_URL;
assert.equal(endpoint,"http://127.0.0.1:2568");
const clients=new Set<Room>(), sdk=new Client(endpoint);
const faults: string[]=[];
async function until(test:()=>boolean,label:string){
  for(let i=0;i<200;i++){
    if(faults.length) throw Error(faults.join(", "));
    if(test())return;
    await sleep(25);
  }
  throw Error("Missing "+label);
}
async function join(nickname:string) {
  const request = await fetch(endpoint+"/api/session",{method:"POST",
    headers:{"Content-Type":"application/json"},
    body:JSON.stringify({mode:"multiplayer",profile:{...DEFAULT_PROFILE,nickname}})});
  assert.equal(request.status,200);
  const {worldId,token,id}=await request.json() as {worldId:string;token:string;id:string};
  const room=await sdk.joinById(worldId,{token,protocol:PROTOCOL_VERSION});
  clients.add(room);
  const inputs=new ScriptTimelineClient({send:batch=>room.send("inputs",batch)});
  const decoder=new MotionDecoder();
  const updates:MotionPacket[]=[];
  const notices:string[]=[];
  const events:ScriptAuthority[]=[];
  let idleFleetMessages=0;
  room.onMessage("*",()=>{});
  room.onMessage("notice",(n:string)=>notices.push(n));
  room.onMessage("authoritative",(p:ScriptAuthority)=>{
    if(inputs.acceptAuthority(p))events.push(p);
  });
  room.onMessage("motion",(wire:MotionWire)=>{
    const p=decoder.decode(wire);
    if(!p) {faults.push("invalid motion");return;}
    updates.push(p);
    if(!wire.k && wire.f?.some(row=>row[1]===null))idleFleetMessages++;
  });
  room.onError(code=>faults.push("room error "+code));
  room.onLeave(()=>inputs.dispose());
  await until(()=>!!inputs.authority&&updates.length>0,nickname+" join");
  return {room,inputs,id,notices,events,updates,pose:()=>inputs.authority!.state,
    motion:()=>updates.at(-1)!,parkedMessages:()=>idleFleetMessages};
}
async function leave(room: Room) {
  await room.leave();
  clients.delete(room);
}
const slot=PARKING_SLOTS.find(s=>s.id==="photo-central-bay-10")!;
const throttle={x:0,z:1,yaw:0,jump:false,vehicle:true};
try {
  const a=await join("Fleet one"),b=await join("Fleet two");
  assert.equal(a.room.roomId,b.room.roomId);
  assert(!b.motion().fleet?.length,"untouched bays need no network data");
  const aBefore=a.inputs.authority!.inputEpoch, bBefore=b.inputs.authority!.inputEpoch;
  a.room.send("vehicle");
  await until(()=>a.pose().vehicle,"primary car entry");
  assert.equal(a.pose().vehicleState!.driverId,a.id);
  assert.equal(a.pose().vehicleState!.id,"campus-car");
  assert.ok(a.inputs.authority!.inputEpoch>aBefore);
  // A car ID supplied by the client cannot bypass the occupied nearest seat.
  b.room.send("vehicle",{id:slot.id});
  await until(()=>b.notices.some(s=>s.includes("jiný hráč")),"occupied car refusal");
  assert(!b.pose().vehicle);
  assert.equal(b.inputs.authority!.inputEpoch,bBefore);
  const walking=()=>{
    const p=b.pose().position;
    const dx=slot.x-p.x,dz=slot.z-p.z,len=Math.max(1,Math.hypot(dx,dz));
    return {x:dx/len,z:dz/len,yaw:0,jump:false,vehicle:false};
  };
  await b.inputs.holdUntil(walking,()=>Math.hypot(b.pose().position.x-slot.x,b.pose().position.z-slot.z)<3.8,
    "walk to public parking bay");
  await b.inputs.settle();
  b.room.send("vehicle");
  await until(()=>b.pose().vehicle,"second car entry");
  assert.equal(b.pose().vehicleState!.id,slot.id);
  assert.equal(b.pose().vehicleState!.driverId,b.id);
  assert.ok(b.inputs.authority!.inputEpoch>bBefore);
  const takeoverEpoch=b.inputs.authority!.inputEpoch;
  b.room.send("inputs",[{...throttle,inputEpoch:bBefore,seq:6}]);
  await until(()=>b.inputs.authority!.ack>6,"old controls expire");
  assert.equal(b.inputs.authority!.inputEpoch,takeoverEpoch);
  assert.ok(Math.abs(b.pose().speed)<.1,"previous epoch cannot accelerate the new car");
  const observer=await join("Fleet observer");
  const extra=(p:MotionPacket)=>p.fleet?.find(c=>c.id===slot.id);
  assert.equal(extra(observer.updates[0])?.driverId,b.id,"late join sees occupied bay");
  assert.equal(observer.motion().car?.driverId,a.id);
  const az=a.pose().position.z,bz=b.pose().position.z;
  await Promise.all([a.inputs.holdFor(throttle,950),b.inputs.holdFor(throttle,950)]);
  const da=a.pose().position.z-az,db=bz-b.pose().position.z;
  assert.ok(da>1 && db>1,JSON.stringify({da,db}));
  const moving=observer.updates.filter(p=>{
    const car=extra(p);
    return p.car?.driverId===a.id && car?.driverId===b.id &&
      p.car.position.z-az>0.5 && bz-car.position.z>0.5 &&
      p.rows.filter(r=>r[7]===1).length===2;
  });
  assert.ok(moving.length>=2,"observer sees two drivers moving at the same time");
  b.room.send("vehicle");
  await until(()=>b.notices.some(n=>n.includes("zastav")),"exit while moving rejected");
  b.room.send("respawn");
  await until(()=>b.events.some(e=>e.respawn&&e.state.vehicleState?.id===slot.id),"recover one slot");
  await until(()=>extra(observer.motion())?.parked===true,"observer sees the recovered car");
  assert.equal(observer.motion().car?.driverId,a.id);
  assert.equal(a.pose().vehicleState!.id,"campus-car");
  const z=observer.motion().car!.position.z;
  assert.ok(z-az>1,"other car was not teleported");
  await leave(a.room);
  await until(()=>observer.motion().car?.parked===true,"disconnect parks only the owned car");
  const late=await join("Fleet late");
  assert.equal(extra(late.updates[0])?.parked,true);
  assert.equal(late.updates[0].car?.parked,true);
  const count=observer.parkedMessages(),tick=observer.motion().tick;
  await until(()=>observer.motion().tick>=tick+12,"idle delivery");
  assert.equal(observer.parkedMessages(),count,"no repetitive parked deltas");
  assert.deepEqual(faults,[]);
  console.log("PASS concurrent fleet",JSON.stringify({protocol:PROTOCOL_VERSION,
    cars:["campus-car",slot.id],distanceZ:[da,db],matched:moving.length,duplicateParkedDeltas:0}));
} finally {
  await Promise.allSettled([...clients].map(room=>leave(room)));
}
