import test from "node:test";
import assert from "node:assert/strict";
import RAPIER from "@dimforge/rapier3d-compat";
import { VehicleEntity, rotateVehicleVector, validVehicleState, vehicleExitAllowed, type VehicleInput } from "../shared/vehicle";
import { canonicalInput, FIXED_DT } from "../shared/netcode";
import { FLIGHT_CEILING } from "../shared/vehicle-flight";
import { initPhysics, Simulation } from "../shared/simulation";
import { FleetPublisher } from "../server/vehicle-replication";
import { packFleet, readFleet, remoteObstacle } from "../shared/vehicle-replication";
import { BOUNDS } from "../shared/world";
import { canonicalTimelineInput, timelineStep } from "../shared/input-timeline";

await initPhysics();
const id="photo-central-bay-9";
const stepInput={seq:1,x:0,z:0,yaw:0,jump:false,vehicle:true,inputEpoch:4,run:true,roll:1};

test("only explicit roll keys go through canonical timeline, no repeating thrust on a missing tick",()=>{
  assert.equal(canonicalTimelineInput(stepInput)?.roll,1);
  assert.equal(canonicalInput({...stepInput,roll:99})?.roll,undefined);
  assert.equal(canonicalInput({...stepInput,vehicle:false})?.roll,undefined);
  const missing=timelineStep(undefined,2,4,{vehicle:true,yaw:0});
  assert.equal(missing.input.run,false);
  assert.equal(missing.input.roll,undefined);
});

test("a bounded flight turns, rolls both ways, self-levels and lands with gravity", t=>{
  const world=new RAPIER.World({x:0,y:-18,z:0});
  world.timestep=FIXED_DT;
  world.createCollider(RAPIER.ColliderDesc.cuboid(2000,1,2000).setTranslation(0,-1,0));
  world.step();
  t.after(()=>world.free());
  const car=new VehicleEntity(world,{x:0,y:0.01,z:0},{id});
  car.unpark("driver");
  const tick=(steps:number,input:Partial<VehicleInput>={})=>{
    for(let i=0;i<steps;i++){
      car.step({throttle:0,steer:0,...input});
      world.step();
    }
  };
  tick(60);
  tick(100,{lift:true});
  tick(42);
  assert.ok(car.position.y>15 && !car.grounded && car.flying);
  assert.ok(!vehicleExitAllowed(car.exitSpeed));
  const saved=car.capture();
  assert.ok(!validVehicleState({...saved,id:"campus-car"}));
  tick(60);
  assert.ok(car.body.linvel().y < saved.linvel.y - 7);
  assert.equal(car.jetCharge,saved.jetCharge);
  assert.equal(car.jetThrust,0);
  for(const roll of [-1,1] as const) {
    car.restore(saved);
    tick(40,{roll,lift:true});
    assert.ok(rotateVehicleVector(car.rotation,{x:0,y:1,z:0}).y < -0.8);
    assert.ok(car.body.angvel().z*roll>3);
    tick(51,{roll,lift:true});
    tick(115);
    assert.ok(rotateVehicleVector(car.rotation,{x:0,y:1,z:0}).y > 0.99);
  }
  car.restore(saved);
  tick(75,{steer:0.6,throttle:1,lift:true});
  assert.ok(car.position.x>3 && car.position.z>5 && car.yaw>0.5);
  const target=car.capture();
  car.restore(saved);
  tick(75,{steer:0.6,throttle:1,lift:true});
  assert.ok(Math.abs(car.position.x-target.position.x)<0.001 && car.flying);
  tick(450,{handbrake:true});
  assert.ok(!car.flying && car.grounded && vehicleExitAllowed(car.exitSpeed));
  car.restore({...saved,position:{...saved.position,z:BOUNDS.maxZ-32,y:FLIGHT_CEILING-13}});
  let closest=-Infinity, highest=0;
  for(let i=0;i<320;i++) {
    tick(1,{lift:true,throttle:1});
    highest=Math.max(highest,car.position.y);
    closest=Math.max(closest,car.position.z);
  }
  assert.ok(highest<=FLIGHT_CEILING && highest>FLIGHT_CEILING-5,String(highest));
  assert.ok(closest<BOUNDS.maxZ-2 && closest>BOUNDS.maxZ-8,String(closest));
  car.restore(saved);
  world.createCollider(RAPIER.ColliderDesc.cuboid(8,60,0.04).setTranslation(0,60,55));
  tick(180,{throttle:1,lift:true});
  assert.ok(car.position.z<54 && car.position.z>48);
});

test("actual bay, shared Actor, exit lock, remote recovery and disconnection",t=>{
  const sim=new Simulation();
  t.after(()=>sim.dispose());
  const actor=sim.add("pilot"), other=sim.add("car");
  actor.setVehicle(true,id);
  other.setVehicle(true);
  const car=actor.car, start=car.position.y;
  for(let i=0;i<140;i++){
    const input=canonicalTimelineInput({...stepInput,seq:i+1,roll:undefined})!;
    actor.step(input);
    other.step(input);
    sim.tick(0);
  }
  assert.ok(actor.car.flying && car.position.y>start+12);
  assert.equal(sim.exitPosition(actor),null);
  assert.ok(!other.car.flying && other.car.grounded);
  sim.remove("pilot");
  assert.ok(car.parked && !car.flying && car.driverId===null);
  assert.ok(Math.abs(car.position.y-start)<0.05);
});

test("parked recharge changes no pose and boarding restores the server's actual remaining charge",t=>{
  const sim=new Simulation();
  t.after(()=>sim.dispose());
  const actor=sim.add("pilot"),car=sim.cars.get(id)!;
  car.restore({...car.capture(),wheelContact:[true,true,true,true],jetCharge:0.5});
  const home=car.capture();
  for(let i=0;i<60;i++)sim.tick(i*1000/60);
  assert.deepEqual(car.capture(),{...home,jetCharge:420/720});
  actor.setVehicle(true,id);
  const state=actor.capture();
  assert.equal(state.vehicleState!.jetCharge,420/720);
  const input=canonicalTimelineInput({...stepInput,roll:undefined})!;
  for(let i=0;i<54;i++){actor.step(input);sim.tick((60+i)*1000/60)}
  const airborne=actor.capture();
  assert.ok(airborne.vehicleState!.flying && airborne.vehicleState!.jetThrust===1);
  for(let i=0;i<10;i++){actor.step(input);sim.tick((114+i)*1000/60)}
  const expected=actor.capture();
  actor.restore(airborne);
  for(let i=0;i<10;i++){actor.step(input);sim.tick((114+i)*1000/60)}
  assert.equal(actor.car.jetCharge,expected.vehicleState!.jetCharge);
  assert.ok(Math.abs(actor.position.y-expected.position.y)<0.001);
  assert.ok(sim.recoverOwnedCar(actor));
  assert.ok(car.parked && !car.flying && !car.jetDrive && !car.jetThrust);
});

for(const direct of [true,false]){
  test("blocked airborne disconnect "+(direct?"via remove":"via server release")+" withdraws until a verified free bay",t=>{
    const sim=new Simulation();
    t.after(()=>sim.dispose());
    const actor=sim.add("pilot"), other=sim.add("other");
    actor.setVehicle(true,id);
    const car=actor.car, home=car.getHomePose(),publisher=new FleetPublisher();
    car.restore({...car.capture(),position:{x:45,y:40,z:0},flying:true,jetThrust:0.5});
    const blocker=sim.solid(135,0,10,160,40,60);
    sim.tick(0);
    const before=car.capture();
    assert.equal(sim.respawnActor(actor.id),false);
    assert.deepEqual(car.capture(),before);
    assert.equal(sim.recoverOwnedCar(actor),false);
    assert.deepEqual(car.capture(),before);
    if(!direct) {
      assert.equal(sim.disconnectVehicle(actor),car);
      assert.equal(sim.disconnectVehicle(actor),undefined);
      assert.ok(!actor.vehicle);
    }
    sim.remove(actor.id);
    publisher.changed(car);
    assert.ok(!car.body.isEnabled() && car.unavailable && !car.flying && car.parked);
    assert.equal(car.driverId,null);
    assert.equal(car.jetThrust,0);
    assert.equal(sim.nearestCar(car.position),undefined);
    assert.ok(!sim.doorObstacles().some(o=>o.id===id));
    assert.throws(()=>other.setVehicle(true,id));
    assert.equal(other.vehicle,false);
    const packet=()=>[...packFleet(publisher.capture()!).values()];
    const off=readFleet(packet(),new Map(),true)!;
    assert.ok(off.get(id)!.unavailable);
    assert.ok(validVehicleState(remoteObstacle(off.get(id)!)));
    for(let i=1;i<=61;i++)sim.tick(i*1000/60);
    assert.ok(car.unavailable && !car.body.isEnabled());
    sim.world.removeCollider(blocker,true);
    // An unstepped foot capsule still owns the preferred location.
    other.setPosition({...home.position,y:home.position.y+0.9});
    const occupied={...other.position};
    for(let i=62;i<=125;i++)sim.tick(i*1000/60);
    assert.ok(car.body.isEnabled() && car.parked && !car.unavailable && !car.flying);
    assert.equal(car.driverId,null);
    assert.ok(car.position.y<10 && Math.hypot(car.position.x-home.position.x,car.position.z-home.position.z)>2);
    assert.deepEqual({...other.position},occupied);
    assert.equal(car.collider.contactCollider(other.collider,0),null);
    for(const peer of sim.cars.values())if(peer!==car)assert.equal(car.collider.contactCollider(peer.collider,0),null);
    const on=readFleet(packet(),off,false)!;
    assert.ok(!on.get(id)!.unavailable && !on.get(id)!.driverId);
    assert.deepEqual(on.get(id)!.position,{...car.position});
    assert.ok(off.get(id)!.unavailable);
    other.setVehicle(true,id);
    assert.equal(car.driverId,other.id);
  });
}

test("late replica does not activate a withdrawn body, execute recovery or park jets in the sky",t=>{
  const sim=new Simulation();
  t.after(()=>sim.dispose());
  const car=sim.cars.get(id)!;
  const home=car.capture();
  const off={...home,unavailable:true,position:{x:45,y:34,z:0},jetCharge:0};
  sim.restorePublicCar(remoteObstacle(off));
  assert.ok(car.unavailable && !car.body.isEnabled());
  for(let i=0;i<122;i++)sim.tick(i*1000/60);
  assert.ok(car.unavailable && !car.body.isEnabled() && !car.flying);
  assert.ok(!sim.nearestCar(off.position));
  sim.restorePublicCar(remoteObstacle(home));
  assert.ok(car.body.isEnabled() && !car.unavailable && car.parked);
  assert.equal(sim.nearestCar(home.position),car);
  const hits:number[]=[];
  sim.tick(2100);
  sim.world.intersectionsWithPoint(car.collider.translation(),c=>{hits.push(c.handle);return true});
  assert.deepEqual(hits,[car.collider.handle]);
});
