import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { Vector3, Quaternion } from "@babylonjs/core/Maths/math.vector";
import { Ray } from "@babylonjs/core/Culling/ray";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { StandardMaterial, StandardMaterialDefines } from "@babylonjs/core/Materials/standardMaterial";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { PBRMaterialDefines } from "@babylonjs/core/Materials/PBR/pbrBaseMaterial";
import { GetSupportedSimultaneousLights, PrepareDefinesForLights } from "@babylonjs/core/Materials/materialHelper.functions";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { PointLight } from "@babylonjs/core/Lights/pointLight";
import { CarFleet } from "../client/car-fleet";
import { createVehicleFleet, lampPatches } from "../client/vehicle-body";
import { VehicleLenses } from "../client/vehicle-lenses";
import { DriverCockpit } from "../client/vehicle-cockpit";
import { CarTemplates, RaceCar } from "../client/race/car-visual";
import { FLEET_MODELS, VEHICLES } from "../shared/vehicle-models";
import type { VehicleState } from "../shared/vehicle";
import type { Actor, Simulation } from "../shared/simulation";
import type { RaceDriver } from "../shared/race/contract";
import { moonState, sunState } from "../shared/weather";

function fixture(t:TestContext) {
  const engine=new NullEngine(),scene=new Scene(engine);
  scene.useRightHandedSystem=true;
  const camera=new UniversalCamera("follow",new Vector3(0,2.9,-7.5),scene);
  const models=createVehicleFleet(scene,()=>()=>{});
  const fleet=new CarFleet();
  fleet.attach(models);
  models.car.setEnabled(true);
  models.car.position.setAll(0);
  models.car.rotationQuaternion=Quaternion.Identity();
  t.after(()=>{fleet.clear();models.dispose();scene.dispose();engine.dispose();});
  return {scene,camera,models,fleet};
}

// Inspect live vertex streams. A collapsed triangle must contribute nothing,
// regardless of its stored colour or a metadata flag.
function pixels(mesh:AbstractMesh) {
  const pos=mesh.getVerticesData("position")!,colors=mesh.getVerticesData("color")!;
  const live=new Map<number,Vector3[]>();
  for(let i=0;i<pos.length;i+=3) {
    if(!pos[i+2])continue;
    const c=i/3*4;
    const rgb=Math.round(colors[c]*255)*65536+Math.round(colors[c+1]*255)*256+Math.round(colors[c+2]*255);
    if(!live.has(rgb))live.set(rgb,[]);
    live.get(rgb)!.push(Vector3.FromArray(pos,i));
  }
  return live;
}

test("the eight shells expose both projector faces, running lights, red guides, stop, reverse and plate",t=>{
  const {models,scene}=fixture(t);
  models.updateLighting(1);
  const baseline=[scene.meshes.length,scene.materials.length,scene.lights.length];
  for(const model of Object.values(VEHICLES)) {
    const [id]=[...FLEET_MODELS].find(([,m])=>m===model)!;
    const root=models.parkingRoots.get(id)??models.car;
    root.position.setAll(0);
    root.rotationQuaternion=Quaternion.Identity();
    const body=root.getChildMeshes()[0];
    body.computeWorldMatrix(true);
    assert.equal((body.material as StandardMaterial).emissiveColor.toHexString(),"#000000");
    const lamps=new VehicleLenses(root,model),mesh=lamps.mesh;
    assert.equal(mesh.parent,root);
    assert.equal(mesh.subMeshes.length,1);
    assert.ok(mesh.getTotalIndices()/3<=430);
    assert.equal((mesh.material as StandardMaterial).disableLighting,true);
    assert.equal(mesh.metadata.shadowCaster,false);
    assert.equal(mesh.metadata.depthCaster,false);
    lamps.update(0,0,false);
    assert.deepEqual([...pixels(mesh).keys()],[0xe6f5ff]);
    lamps.update(1,8,false);
    const night=pixels(mesh);
    for(const color of [0xe6f5ff,0xfffdf4,0xc30915,0xb1b5b4,0x28323b])assert.ok(night.has(color));
    for(const color of [0xff2511,0xff1709,0xfffef7])assert.ok(!night.has(color));
    const upload=t.mock.method(mesh,"updateVerticesData");
    for(let i=0;i<20;i++)lamps.update(1,8+i,false);
    assert.equal(upload.mock.callCount(),0);
    lamps.update(1,-2,true);
    const lit=pixels(mesh);
    assert.equal(upload.mock.callCount(),1);
    assert.ok(lit.has(0xff1709));
    for(const color of [0xe6f5ff,0xfffdf4,0xc30915,0xff2511,0xfffef7]) {
      const points=lit.get(color)!;
      assert.ok(points.some(p=>p.x<0)&&points.some(p=>p.x>0));
    }
    // Trace from either end against the actual detailed shell. A decal that
    // sits behind a grille, guide or roof spoiler cannot satisfy this check.
    const visible=new Set<string>(),positions=mesh.getVerticesData("position")!;
    let index=0;
    for(const {points,role} of lampPatches(model)!) {
      const centre=Vector3.Zero();
      for(let j=0;j<points.length;j++,index+=3)centre.addInPlace(Vector3.FromArray(positions,index));
      centre.scaleInPlace(1/points.length);
      assert.ok(Math.abs(centre.z)<model.length/2+.012);
      const key=role+Math.sign(centre.x);
      if(visible.has(key))continue;
      const eye=new Vector3(0,2.9,Math.sign(centre.z)*7.5),delta=centre.subtract(eye);
      const ray=new Ray(eye,delta.normalizeToNew(),delta.length()-.0002);
      if(!ray.intersectsMesh(body).hit)visible.add(key);
    }
    for(const role of ["day","beam","tail","reverse","brake"])for(const s of [-1,1])
      assert.ok(visible.has(role+s),model.name+" "+role+s);
    for(const role of ["plate","stop"])assert.ok([...visible].some(key=>key.startsWith(role)),model.name+" "+role);
    lamps.update(0,-.2,true);
    const dayBrake=pixels(mesh);
    assert.ok(dayBrake.has(0xff2511)&&dayBrake.has(0xff1709)&&!dayBrake.has(0xfffef7));
    lamps.dispose();
    assert.deepEqual([scene.meshes.length,scene.materials.length,scene.lights.length],baseline);
  }
});

function vehicle(id="campus-car"):VehicleState {
  const zero={x:0,y:0,z:0},q={...zero,w:1};
  return {id,driverId:"driver",parked:false,position:zero,rotation:q,parking:{position:zero,rotation:q},
    linvel:zero,angvel:zero,torque:zero,force:zero,sleeping:false,steering:0,
    wheelSpin:[0,0,0,0],wheelSuspension:[0,0,0,0],wheelContact:[true,true,true,true]};
}

test("primary signed movement, brake input, distance, suspension, cockpit and exit are independent",t=>{
  const {scene,models,camera,fleet}=fixture(t);
  const baseline=scene.meshes.length,root=models.car;
  const state={...vehicle(),rotation:Quaternion.RotationYawPitchRoll(Math.PI/2,0,0),linvel:{x:-4,y:0,z:2}};
  fleet.presentPrimary(root,state,false,false);
  fleet.updateLights(1,camera.position,0,true);
  assert.equal(scene.meshes.length,baseline);
  fleet.presentPrimary(root,state,true,true);
  fleet.updateLights(1,camera.position,1,false);
  const mesh=scene.getMeshByName(root.name+":lamps")!;
  assert.ok(pixels(mesh).has(0xfffef7));
  fleet.updateLights(1,camera.position,2,true);
  assert.ok(pixels(mesh).has(0xff1709));
  models.setQuality("low");
  fleet.updateLights(1,new Vector3(0,0,28),3,false);
  assert.ok(!mesh.isVisible);
  models.setQuality("medium");
  fleet.updateLights(1,new Vector3(0,0,28),4,false);
  assert.ok(mesh.isVisible && !pixels(mesh).has(0xff1709));
  const cabin=new DriverCockpit(root,VEHICLES.octavia);
  cabin.update(camera,{speed:1,steering:0});
  fleet.updateLights(1,camera.position,5,true);
  assert.ok(!mesh.isVisible);
  cabin.dispose(camera);
  fleet.updateLights(1,camera.position,6,true);
  assert.ok(mesh.isVisible);
  const interrupted=new DriverCockpit(root,VEHICLES.octavia);
  interrupted.update(camera,{speed:1,steering:0});
  fleet.setSuspended(true);
  assert.ok(!mesh.isVisible);
  interrupted.dispose(camera);
  fleet.updateLights(1,camera.position,6.5,true);
  assert.ok(!mesh.isVisible,"opening the chase view cannot restore stale lights");
  fleet.setSuspended(false);
  fleet.updateLights(1,camera.position,7,false);
  assert.ok(mesh.isVisible);
  fleet.presentPrimary(root,state,false,false);
  assert.ok(mesh.isDisposed());
  assert.equal(scene.meshes.length,baseline);
});

test("a remote bay uses successive poses, expires old motion and returns dark to the parking buffer",t=>{
  const {scene,models,fleet,camera}=fixture(t);
  const id="photo-central-bay-1",root=models.parkingRoots.get(id)!,state=vehicle(id);
  const sim={car:{},cars:new Map([[id,{driverId:null}]]),restorePublicCar:()=>{}} as unknown as Simulation;
  const step=(ms:number,z?:number,parked=false)=>{
    if(z!==undefined)fleet.receive([{...state,position:{x:0,y:0,z},parked,driverId:parked?null:"other"}],ms,sim);
    fleet.render(sim,{vehicle:false} as Actor,ms,Vector3.Zero(),()=>{});
    fleet.updateLights(1,camera.position,ms,true);
  };
  step(0,0);
  const mesh=scene.getMeshByName(root.name+":lamps")!;
  assert.ok(!pixels(mesh).has(0xff1709));
  step(50,-.5);
  assert.ok(pixels(mesh).has(0xfffef7));
  step(100,-.8);
  assert.ok(pixels(mesh).has(0xff1709));
  step(351);
  assert.ok(!pixels(mesh).has(0xfffef7)&&!pixels(mesh).has(0xff1709));
  step(400,0,true);
  assert.ok(mesh.isDisposed());
  assert.equal(root.getChildMeshes().length,5);
});

test("eight independent race numbers and brake signals share one material and release with their heat",t=>{
  const {scene,camera}=fixture(t),templates=new CarTemplates(scene);
  const baseline=[scene.meshes.length,scene.materials.length,scene.lights.length];
  const cars=Array.from({length:8},(_,slot)=>new RaceCar(templates,slot));
  const numbers=new Set<string>();
  for(const car of cars) {
    const driver={speed:car.slot&1?-1:10,braking:car.slot<4} as RaceDriver;
    car.updateLights(1,driver);
    const mesh=scene.getMeshByName(car.root.name+":lamps")!,lit=pixels(mesh);
    assert.equal(lit.has(0xff1709),driver.braking);
    assert.equal(lit.has(0xfffef7),driver.speed<0);
    assert.ok(lit.has(0xfff6df)&&!lit.has(0xb1b5b4));
    numbers.add(JSON.stringify(lit.get(0xfff6df)));
  }
  assert.equal(numbers.size,8);
  assert.equal(scene.materials.length,baseline[1]+1);
  assert.equal(scene.lights.length,baseline[2]);
  const own=cars[0],cabin=new DriverCockpit(own.root,VEHICLES.octavia,true);
  cabin.update(camera,{speed:0,steering:0});
  own.updateLights(1,{speed:0} as RaceDriver);
  assert.ok(!scene.getMeshByName(own.root.name+":lamps")!.isVisible);
  cabin.dispose(camera);
  for(const car of cars)car.dispose();
  assert.deepEqual([scene.meshes.length,scene.materials.length,scene.lights.length],baseline);
  templates.dispose();
});

test("the WebGPU four-slot path selects the same car beam on mapped asphalt before and after PBR conversion",async t=>{
  const prior=Object.getOwnPropertyDescriptor(globalThis,"location");
  Object.defineProperty(globalThis,"location",{configurable:true,value:
    new URL("http://127.0.0.1/?speed60=1&longSight=1&lightLayout=1&sunHold=1")});
  t.after(()=>{
    if(prior)Object.defineProperty(globalThis,"location",prior);
    else Reflect.deleteProperty(globalThis,"location");
  });
  const {VehicleLighting}=await import("../client/vehicle-lighting");
  const {StableLightState}=await import("../client/stable-light-state");
  const {framePriority}=await import("../client/frame-priority");
  const {applyArtLighting}=await import("../client/art-lighting");
  const {buildMappedStreetSurface}=await import("../client/streets-renderer");
  const {STREET_SURFACES}=await import("../shared/streets");
  const {SurfacePack}=await import("../client/surface-pack");
  const engine=new NullEngine(),scene=new Scene(engine);
  scene.activeCamera=new UniversalCamera("follow",new Vector3(0,2,-6),scene);
  scene.useRightHandedSystem=true;
  const stable=new StableLightState(scene),beam=new VehicleLighting(scene);
  const models=createVehicleFleet(scene,()=>()=>{},false);
  const car=models.car;
  car.setEnabled(true);
  car.position.setAll(0);
  car.rotationQuaternion=Quaternion.Identity();
  const sun=new DirectionalLight("sun",Vector3.Down(),scene);
  const ambient=new HemisphericLight("sky",Vector3.Up(),scene);
  const interior=new PointLight("corridor",Vector3.Up(),scene);
  interior.metadata={inferredCorridorFill:true};
  const context={scene,sun,ambient,lamps:new StandardMaterial("fixtures",scene),lights:[],clouds:[],quality:"medium"};
  const asphalt=STREET_SURFACES.find(s=>s.material==="asphalt")!;
  const polygon=asphalt.polygons.find(p=>p.area>30 && p.area<500)!;
  const road=buildMappedStreetSurface(context,{material:"asphalt",polygons:[polygon]});
  assert.ok(road.getTotalIndices()>0);
  const pack=new SurfacePack(scene);
  t.after(()=>{
    Reflect.deleteProperty(engine,"isWebGPU");
    stable.dispose();beam.dispose();models.dispose();pack.dispose();scene.dispose();engine.dispose();
  });
  // NullEngine exercises the real slot selection, not GPU pixels or timing.
  Object.defineProperty(engine,"isWebGPU",{configurable:true,value:true});
  engine.getCaps().maxUniformBuffersPerShaderStage=8;
  assert.equal(GetSupportedSimultaneousLights(scene,8),4);
  assert.ok(framePriority(scene));
  const instant=Date.parse("2026-10-26T04:12:00Z");
  for(const pbr of [false,true]) {
    if(pbr)pack.update(1,"medium",0);
    const material=road.material;
    assert.ok(material instanceof PBRMaterial || material instanceof StandardMaterial);
    assert.equal(material instanceof PBRMaterial,pbr);
    for(const indoor of [false,true,false]) {
      interior.setEnabled(indoor);
      const sample=applyArtLighting(context,{instant,sun:sunState(instant),moon:moonState(instant),dt:.1,
        player:car.position,headlightRequested:true,extraPracticalLightSlots:Number(indoor),
        weather:{cloud:0,rain:0,wind:0}});
      beam.update(car,sample.night,true,"medium",!indoor);
      stable.update();
      const defines=pbr?new PBRMaterialDefines():new StandardMaterialDefines();
      PrepareDefinesForLights(scene,road,defines,true,material.maxSimultaneousLights);
      const slot=road.lightSources.indexOf(beam.light);
      assert.equal(road.lightSources.length,indoor?4:3);
      assert.ok(slot>=0 && slot<4);
      assert.match(defines.toString(),new RegExp("SPOTLIGHT"+slot));
      assert.match(defines.toString(),new RegExp("LIGHT_FALLOFF_STANDARD"+slot));
      assert.equal(beam.light.shadowEnabled,false);
    }
  }
  // Standard cone attenuation and incidence at 12 m ahead of the actual
  // bumper. This checks incoming light before the surface BRDF and grading.
  const light=beam.light,point=new Vector3(0,0,light.position.z+12);
  const path=point.subtract(light.position),dir=path.normalizeToNew();
  const cos=Vector3.Dot(light.direction,dir);
  assert.ok(cos>Math.cos(light.angle/2));
  const incident=light.getScaledIntensity()*light.diffuse.g*(1-path.length()/light.range)*cos**light.exponent*(-dir.y);
  assert.ok(incident>.2,String(incident));
  const original=light.diffuse.clone();
  assert.equal(beam.update(car,1,false,"medium",true),beam);
  assert.ok(beam.aimStandby(Vector3.Zero(),Vector3.Forward()));
  assert.equal(light.diffuse.toHexString(),"#FFF2D4");
  beam.update(car,1,true,"medium",true);
  assert.ok(light.diffuse.equals(original));
});
