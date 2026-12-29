import assert from "node:assert/strict";
import test from "node:test";
import { MotionDecoder, MotionEncoder } from "../shared/motion-codec";
import { PARKING_SLOTS } from "../shared/terrain";
import { packFleet, readFleet, remoteObstacle, type PublicVehicle } from "../shared/vehicle-replication";
import { validVehicleState, VehicleEntity } from "../shared/vehicle";
import { FleetPublisher } from "../server/vehicle-replication";
import RAPIER from "@dimforge/rapier3d-compat";
import { initPhysics, Simulation } from "../shared/simulation";

function pose(i: number, driverId: string|null, x = i): PublicVehicle {
  return {id:PARKING_SLOTS[i].id,driverId,parked:driverId===null,
    ...(i===8 ? {jetCharge:1,jetThrust:0,jetDrive:0}:{}),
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
    const car={id:slot.id,parked:true,jetCharge:index===8?1:0,capture:()=>{calls++;return pose(index,null,index+42);}};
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

test("V19 jet charge and nozzle power survive late join, cutoff and rejected deltas",()=>{
  const send=new MotionEncoder(),receive=new MotionDecoder();
  const car:PublicVehicle={...pose(8,"pilot"),flying:true,jetCharge:0.75,jetThrust:1,jetDrive:0.5};
  const first=send.encode(frame(1,car,pose(6,"road")));
  assert.deepEqual(first.f?.map(row=>row.length),[23,19]);
  const initial=receive.decode(first)!;
  assert.deepEqual(initial.fleet?.[0],car);
  const remote=remoteObstacle(initial.fleet![0]);
  assert.ok(validVehicleState(remote) && remote.parked && !remote.flying);
  assert.equal(remote.jetCharge,0.75);
  assert.equal(remote.jetThrust,0);
  const coasting={...car,jetCharge:0.5,jetThrust:0,jetDrive:0};
  const delta=send.encode(frame(2,coasting,pose(6,"road")));
  assert.equal(delta.f?.length,1);
  for(const [index,value] of [[19,2],[20,-1],[20,5.5],[20,721],[21,NaN],[21,1.1],[22,-0.1],[1,null]] as const) {
    const bad=structuredClone(delta);
    bad.f![0][index]=value;
    assert.equal(receive.decode(bad),null);
  }
  assert.equal(receive.decode({...delta,f:[delta.f![0].slice(0,19)]}),null);
  const accepted=receive.decode(delta)!;
  assert.deepEqual(accepted.fleet![0],coasting);
  assert.equal(initial.fleet![0].jetThrust,1);
  assert.equal(accepted.fleet![1],initial.fleet![1]);
  assert.equal(new MotionDecoder().decode(send.keyframe(frame(2,coasting)))!.fleet![0].jetCharge,0.5);
  assert.throws(()=>packFleet([{...car,jetDrive:-2}]));
  assert.throws(()=>packFleet([{...car,id:pose(4,null).id}]));
  assert.throws(()=>packFleet([{...car,flying:false}]));
});

test("docked Roadster publishes charge-only deltas without recapturing a fixed Rapier body",()=>{
  const publisher=new FleetPublisher(),send=new MotionEncoder(),recv=new MotionDecoder();
  let calls=0;
  const bay={id:pose(8,null).id,parked:true,jetCharge:0,
    capture(){calls++;return {...pose(8,null),jetCharge:this.jetCharge}}};
  publisher.changed(bay as unknown as VehicleEntity);
  const packet=(tick:number)=>send.encode(frame(tick,...publisher.capture()!));
  const idle=recv.decode(packet(1))!;
  bay.jetCharge=0.25;
  const fresh=recv.decode(packet(2))!;
  assert.equal(idle.fleet![0].jetCharge,0);
  assert.equal(fresh.fleet![0].jetCharge,0.25);
  assert.equal(packet(3).f,undefined);
  assert.equal(calls,1);
});

test("copied primary updates skip only identical fixed writes and propagate unrelated changes",async t=>{
  await initPhysics();
  const world=new RAPIER.World({x:0,y:-18,z:0});
  t.after(()=>world.free());
  const car=new VehicleEntity(world,{x:0,y:0.03,z:0},{parked:true});
  const sim=Object.assign(Object.create(Simulation.prototype),{world,car,cars:new Map([[car.id,car]])}) as Simulation;
  const other=world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(15,1,1));
  const obstacle=world.createCollider(RAPIER.ColliderDesc.ball(0.5),other);
  world.step();
  const base=car.capture();
  const sender=new MotionEncoder(),decoder=new MotionDecoder();
  const translated=t.mock.method(car.body,"setTranslation");
  const propagate=t.mock.method(world,"propagateModifiedBodyPositionsToColliders");
  for(let i=0;i<21;i++){
    const wire=sender.encode({tick:i*3,time:1000+50*i,car:base,rows:[["walker",i/10,1,2,0.4,2,i,0,"outside",true]]});
    assert.equal(wire.c===undefined,i>0);
    const packet=decoder.decode(wire)!;
    if(i===1)other.setTranslation({x:19,y:1,z:1},false);
    sim.restorePublicCar(packet.car!);
    packet.car!.wheelSpin[0]=1;
    assert.deepEqual(car.capture(),base);
    assert.equal(obstacle.translation().x,i?19:15);
  }
  assert.equal(translated.mock.callCount(),1);
  assert.equal(propagate.mock.callCount(),21);
  const bad=structuredClone(base);
  bad.wheelSuspension[1]=Infinity;
  assert.throws(()=>sim.restorePublicCar(bad),TypeError);
  car.body.setTranslation({x:8,y:0,z:0},false);
  sim.restorePublicCar(base);
  assert.deepEqual(car.capture(),base);
  assert.equal(translated.mock.callCount(),3);
  assert.equal(propagate.mock.callCount(),22);
});
