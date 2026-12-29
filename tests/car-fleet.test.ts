import test from "node:test";
import assert from "node:assert/strict";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { CarFleet } from "../client/car-fleet";
import { initPhysics, Simulation } from "../shared/simulation";
import { PARKING_SLOTS } from "../shared/terrain";


await initPhysics();

test("the moving local slot and an interpolated peer reuse different roots without disturbing the primary car", t=>{
  const engine=new NullEngine(),scene=new Scene(engine),sim=new Simulation(), fleet=new CarFleet();
  t.after(()=>{sim.dispose();scene.dispose();engine.dispose();});
  const local=sim.add("local"),offset=Vector3.Zero();
  const [a,b]=PARKING_SLOTS;
  const roots=new Map([a,b].map(s=>[s.id,new TransformNode(s.id,scene)]));
  const first=roots.get(a.id)!,second=roots.get(b.id)!;
  const update:string[]=[];
  fleet.attach({parkingRoots:roots,updateParkingWheels:(id)=>update.push(id)});
  const driving=sim.cars.get(a.id)!;
  const remote=sim.cars.get(b.id)!;
  const spawn={...sim.car.position};
  local.setVehicle(true,a.id);
  offset.set(1,0,0);
  let smooth=0;
  const render=(at:number)=>fleet.render(sim,local,at,offset,p=>{smooth++;p.z-=0.5;});
  const state={...remote.capture(),parked:false,driverId:"peer"};
  // Deliver one sample before startup and another when physics is available.
  fleet.receive([state],1000);
  const moved={...state,position:{...state.position,z:state.position.z+4}};
  fleet.receive([moved],1050,sim);
  render(1025);
  assert.equal(first.position.x,driving.position.x+1);
  assert.equal(first.position.z,driving.position.z-0.5);
  assert.equal(second.position.z,state.position.z+2);
  assert.equal(remote.position.z,Math.fround(state.position.z+4));
  assert.equal(remote.body.isFixed(),true);
  assert.equal(driving.driverId,"local");
  assert.equal(smooth,1);
  assert.deepEqual([...new Set(update)].sort(),[a.id,b.id].sort());
  assert.deepEqual({...sim.car.position},spawn);
  // A stale peer packet and a public copy of the owner's car cannot rewind it.
  fleet.receive([state],950,sim);
  fleet.receive([{...driving.capture(),position:{x:999,y:999,z:999}}],1060,sim);
  render(1065);
  assert.equal(second.position.z,state.position.z+4);
  assert.notEqual(driving.position.x,999);
  assert.equal(first.position.x,driving.position.x+1);
  const stop={...moved,driverId:null,parked:true};
  fleet.receive([stop],1070,sim);
  render(1080);
  const count=update.filter(id=>id===b.id).length;
  fleet.receive([stop],1080,sim);
  render(1090);
  assert.equal(update.filter(id=>id===b.id).length,count,"no work for unchanged parked transforms");
  fleet.receive([{...driving.capture(),driverId:null,parked:true}],1100,sim);
  local.setVehicle(false);
  render(1100);
  assert.equal(first.position.x,driving.position.x);
  assert.equal(first.position.z,driving.position.z);
  assert.equal(fleet.rootFor(a.id),first);
  assert.equal(roots.size,2);
  assert.equal(scene.transformNodes.length,2);
});

test("clearing a connection drops pending poses, including while models are still loading",t=>{
  const sim=new Simulation(), fleet=new CarFleet();
  t.after(()=>sim.dispose());
  const actor=sim.add("local"),slot=sim.cars.get(PARKING_SLOTS[0].id)!, original={...slot.position};
  const moved={...slot.capture(),position:{...original,x:original.x+20}};
  fleet.receive([moved],1000);
  fleet.clear();
  fleet.render(sim,actor,1100,Vector3.Zero(),()=>assert.fail());
  assert.equal(slot.position.x,original.x);
  fleet.receive([moved],1200);
  fleet.render(sim,actor,1300,Vector3.Zero(),()=>assert.fail());
  assert.equal(slot.position.x,Math.fround(moved.position.x));
  fleet.clear(sim);
  assert.equal(slot.position.x,original.x);
});

test("the procedural fallback renders 24 shared parking bodies and restores their transforms in a replacement room",t=>{
  const engine=new NullEngine(),scene=new Scene(engine),sim=new Simulation(), fleet=new CarFleet();
  t.after(()=>{sim.dispose();scene.dispose();engine.dispose();});
  const template=new TransformNode("fallback",scene);
  const mesh=MeshBuilder.CreateBox("body",{},scene);
  mesh.parent=template;
  mesh.position.y=1;
  fleet.attachFallback(template,sim);
  assert.equal(mesh.instances.length,24);
  for(const slot of PARKING_SLOTS) {
    const root=fleet.rootFor(slot.id)!;
    assert.ok(root);
    assert.equal(root.getChildMeshes()[0].position.y,1);
    assert.equal(root.position.x,Math.fround(slot.x));
    assert.equal(root.position.z,Math.fround(slot.z));
  }
  const owner=sim.add("client");
  const bay=sim.cars.get(PARKING_SLOTS[0].id)!,original={...bay.position};
  fleet.receive([{...bay.capture(),position:{...original,x:original.x+22}}],1000,sim);
  fleet.render(sim,owner,1200,Vector3.Zero(),()=>assert.fail());
  const node=fleet.rootFor(bay.id)!;
  assert.equal(node.position.x,original.x+22);
  fleet.clear(sim);
  assert.equal(node.position.x,original.x);
  assert.equal(bay.position.x,original.x);
});

test("validated V19 charge deltas never restore an unchanged parked Rapier obstacle",async t=>{
  const {packFleet,readFleet}=await import("../shared/vehicle-replication");
  const sim=new Simulation(), fleet=new CarFleet(), actor=sim.add("observer");
  const engine=new NullEngine(),scene=new Scene(engine),root=new TransformNode("roadster",scene);
  t.after(()=>{fleet.clear();sim.dispose();scene.dispose();engine.dispose()});
  const id="photo-central-bay-9",car=sim.cars.get(id)!;
  const source={...car.capture(),wheelContact:[true,true,true,true],jetCharge:0};
  const move=t.mock.fn();
  fleet.attach({parkingRoots:new Map([[id,root]]),updateParkingWheels:move});
  const restore=t.mock.method(sim,"restorePublicCar");
  let previous:ReadonlyMap<string,import("../shared/vehicle-replication").PublicVehicle>=new Map();
  const apply=(i:number,change=false)=>{
    const state={...source,jetCharge:i/720};
    if(change) state.position={...source.position,x:source.position.x+0.11};
    const packet=readFleet([...packFleet([state]).values()],previous,i===0)!;
    previous=packet;
    fleet.receive([...packet.values()],i*50,sim);
    fleet.render(sim,actor,i*50,Vector3.Zero(),()=>{});
  };
  apply(0);
  for(let i=3;i<=360;i+=3){
    apply(i);
    car.rechargeParked();
    assert.equal(car.jetCharge,i/720);
  }
  assert.equal(restore.mock.callCount(),1);
  assert.equal(move.mock.callCount(),1);
  apply(363,true);
  assert.equal(restore.mock.callCount(),2);
  assert.equal(move.mock.callCount(),2);
  assert.ok(Math.abs(car.position.x-source.position.x-0.11)<1e-5);
  assert.equal(car.jetCharge,363/720);
});
