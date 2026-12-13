import assert from "node:assert/strict";
import test from "node:test";
import { MotionDecoder, MotionEncoder } from "../shared/motion-codec";
import { PARKING_SLOTS } from "../shared/terrain";
import { packFleet, readFleet, remoteObstacle, type PublicVehicle } from "../shared/vehicle-replication";
import { validVehicleState, type VehicleEntity } from "../shared/vehicle";
import { FleetPublisher } from "../server/vehicle-replication";

function pose(i: number, driverId: string|null, x = i): PublicVehicle {
  return {id:PARKING_SLOTS[i].id,driverId,parked:driverId===null,
    position:{x,y:1,z:4},rotation:{x:0,y:0,z:0,w:1},steering:0.3,
    wheelSpin:[1,2,3,4],wheelSuspension:[0.2,0.3,0.4,0.5],wheelContact:[true,false,true,false]};
}
const frame=(tick:number,...fleet:PublicVehicle[])=>({tick,time:tick*50,rows:[],fleet});

test("only changed cars travel and a late observer reconstructs parked cars and two different drivers",()=>{
  const send=new MotionEncoder(),receive=new MotionDecoder();
  const a=pose(7,"A"), b=pose(9,"B"), parked=pose(12,null);
  const old=send.encode(frame(1,a,b,parked));
  assert.equal(old.f?.length,3);
  const baseline=receive.decode(old)!;
  assert.deepEqual(baseline.fleet,[a,b,parked]);
  assert.ok(Object.isFrozen(baseline.fleet![0].wheelSpin));
  old.f![0][2]=-8;
  const idle=send.encode(frame(2,a,b,parked));
  assert.equal(idle.f,undefined);
  assert.equal(receive.decode(idle)!.fleet,baseline.fleet);
  a.position.x=84;
  const update=send.encode(frame(3,a,b,parked));
  assert.equal(update.f?.length,1);
  assert.equal(update.f?.[0][0],7);
  const p=receive.decode(update)!;
  assert.equal(p.fleet![1],baseline.fleet![1]);
  assert.equal(p.fleet![0].position.x,84);
  assert.equal(baseline.fleet![0].position.x,7);
  const stopped=pose(7,null,84);
  const stop=send.encode(frame(4,stopped,b,parked));
  assert.equal(stop.f?.length,1);
  assert.equal(receive.decode(stop)!.fleet![0].driverId,null);
  const late=new MotionDecoder();
  assert.deepEqual(late.decode(send.keyframe(frame(4,stopped,b,parked)))!.fleet,[stopped,b,parked]);
  receive.reset();
  assert.equal(receive.decode(new MotionEncoder().encode(frame(1)))!.fleet,undefined);
});

test("invalid identity, repeated driver, malformed wheel or rotation never commits a partial motion",()=>{
  const send=new MotionEncoder(),receive=new MotionDecoder();
  const a=pose(0,"A"),b=pose(1,"B");
  receive.decode(send.encode(frame(1,a,b)));
  const update=send.encode(frame(2,pose(0,"A",15),pose(1,"B",26)));
  for(const [index,value] of [[0,0],[0,24],[0,-1],[0,0.2],[1,"A"],[1,2],[2,NaN],[8,0],[10,16],[18,Infinity]] as const) {
    const bad=structuredClone(update);
    bad.f![1][index]=value;
    assert.equal(receive.decode(bad),null);
  }
  assert.equal(receive.decode({...update,f:[[]]}),null);
  assert.equal(receive.decode({...update,f:[update.f![0],update.f![0]]}),null);
  assert.deepEqual(receive.decode(update)!.fleet,[pose(0,"A",15),pose(1,"B",26)]);
  assert.throws(()=>packFleet([a,a]));
  assert.throws(()=>packFleet([a],"A"));
  assert.throws(()=>packFleet([{...a,id:"campus-car"}]));
  assert.throws(()=>packFleet([{...b,parked:true}]));
  assert.throws(()=>packFleet([{...b,wheelContact:[]}]));
  assert.equal(readFleet([...packFleet([a]).values()],new Map(),false,"A"),null);
  const obstacle=remoteObstacle(a);
  assert.ok(validVehicleState(obstacle));
  assert.ok(obstacle.parked);
  assert.equal(obstacle.driverId,null);
  assert.deepEqual(obstacle.linvel,{x:0,y:0,z:0});
});

test("fixed vehicles do not require native captures per tick and a rejoin gets all 24 moved bays",()=>{
  const publish=new FleetPublisher(),send=new MotionEncoder(),receive=new MotionDecoder();
  let calls=0;
  assert.equal(publish.capture(),undefined);
  for(const [index,slot] of PARKING_SLOTS.entries()) {
    const car={id:slot.id,parked:true,capture:()=>{calls++;return pose(index,null,index+42);}};
    publish.changed(car as unknown as VehicleEntity);
  }
  const sent=send.encode({tick:1,time:50,rows:[],fleet:publish.capture()});
  const initial=receive.decode(sent)!.fleet!;
  assert.equal(initial.length,24);
  for(let i=2;i<=42;i++) {
    const wire=send.encode({tick:i,time:i*50,rows:[],fleet:publish.capture()});
    if(i===41)assert.equal(wire.f?.length,24);
    else assert.equal(wire.f,undefined);
    const snapshot=receive.decode(wire)!.fleet!;
    for(let k=0;k<24;k++)assert.equal(snapshot[k],initial[k]);
  }
  assert.equal(calls,24);
  const fresh=new MotionDecoder();
  const last=fresh.decode(send.keyframe({tick:43,time:2150,rows:[],fleet:publish.capture()}));
  assert.equal(last!.fleet!.at(-1)?.position.x,65);
  assert.equal(calls,24);
});
