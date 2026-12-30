import test,{type TestContext} from "node:test";
import assert from "node:assert/strict";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { PointLight } from "@babylonjs/core/Lights/pointLight";
import { Light } from "@babylonjs/core/Lights/light";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { StandardMaterial, StandardMaterialDefines } from "@babylonjs/core/Materials/standardMaterial";
import { PrepareDefinesForLights } from "@babylonjs/core/Materials/materialHelper.functions";
import { InternalTexture, InternalTextureSource } from "@babylonjs/core/Materials/Textures/internalTexture";
import "@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent";
import { VEHICLES, type VehicleModel } from "../shared/vehicle-models";

// Exercise the production policy, not WebGPU timings. Import the profile
// readers only after installing the same loopback switches as the 4360 client.
class TestEngine extends NullEngine {
  override createRawCubeTexture(...args:Parameters<NullEngine["createRawCubeTexture"]>){
    const cube=new InternalTexture(this,InternalTextureSource.CubeRaw);
    cube.isReady=cube.isCube=true;
    cube.width=cube.height=cube.baseWidth=cube.baseHeight=args[1];
    return cube;
  }
}
async function fixture(t:TestContext){
  const prior=Object.getOwnPropertyDescriptor(globalThis,"location");
  Object.defineProperty(globalThis,"location",{configurable:true,value:
    new URL("http://127.0.0.1:4360/?speed60=1&longSight=1&lightLayout=1&sunHold=1")});
  t.after(()=>{
    if(prior)Object.defineProperty(globalThis,"location",prior);
    else Reflect.deleteProperty(globalThis,"location");
  });
  const {updateLightLayout,lightLayoutSnapshot}=await import("../client/light-layout");
  const {DriverCockpit}=await import("../client/vehicle-cockpit");
  const {VehicleLighting}=await import("../client/vehicle-lighting");
  const engine=new TestEngine(),scene=new Scene(engine);
  const camera=new UniversalCamera("follow",new Vector3(0,2,-6),scene);
  scene.activeCamera=camera;
  const sun=new DirectionalLight("sun",new Vector3(.3,-1,.1),scene);
  const ambient=new HemisphericLight("sky",Vector3.Up(),scene);
  const beam=new VehicleLighting(scene);
  const lamps=new StandardMaterial("surface",scene);
  const room={scene,sun,ambient,lamps,lights:[],clouds:[],quality:"medium"};
  const root=new TransformNode("vehicle",scene);
  root.rotationQuaternion=Quaternion.Identity();
  const surface=CreateBox("reference",{},scene);
  surface.material=lamps;
  surface.metadata={depthCaster:"opaque"};
  // Babylon creates the default material lazily, independently of cockpit lifetime.
  assert.ok(scene.defaultMaterial);
  const make=(model:VehicleModel)=>new DriverCockpit(root,model);
  const sample=()=>lightLayoutSnapshot(scene,sun,beam.light)!;
  const step=()=>{
    updateLightLayout(room);
    beam.update(root,0,false,"medium",true);
    return sample().reason;
  };
  t.after(()=>{
    Reflect.deleteProperty(engine,"isWebGPU");
    beam.dispose();scene.dispose();engine.dispose();
  });
  return {scene,engine,camera,sun,ambient,beam,root,lamps,surface,make,step,sample};
}

test("all eight cockpit materials preserve the fixed layout during boarding, V/V, exit and disposal",async t=>{
  const {scene,engine,camera,make,step,sample,lamps,beam,root}=await fixture(t);
  Object.defineProperty(engine,"isWebGPU",{configurable:true,value:true});
  assert.equal(step(),"fixed");
  const count=scene.materials.length,base=scene.meshes.length;
  for(const model of [VEHICLES.yaris,...Object.values(VEHICLES),VEHICLES.yaris]){
    const cockpit=make(model);
    const parts=cockpit.root.getChildMeshes();
    const trim=parts.find(m=>m.name==="cockpit:dash")!.material as StandardMaterial;
    const gauges=parts.find(m=>m.name==="cockpit:instruments")!.material as StandardMaterial;
    assert.equal(scene.materials.length,count+2);
    assert.equal(trim.disableLighting,false);
    assert.equal(gauges.disableLighting,true);
    assert.equal(step(),"fixed",model.name+" created");
    assert.equal(trim.maxSimultaneousLights,lamps.maxSimultaneousLights);
    let disposed=0;
    for(const material of [trim,gauges])material.onDisposeObservable.addOnce(()=>disposed++);
    for(let i=0;i<3;i++){
      cockpit.update(camera,{speed:i?24:0,steering:0.16});
      assert.equal(step(),"fixed");
      assert.ok(sample().active && sample().dayStandby);
      assert.equal(beam.light.intensity,0);
      beam.update(root,1,true,"medium",true);
      assert.equal(beam.light.intensity,1.6);
      assert.equal(beam.light.shadowEnabled,false);
      assert.ok(parts.filter(m=>m.name==="cockpit:display").every(m=>m.material===gauges && m.isEnabled()));
      cockpit.hide(camera);
      assert.equal(step(),"fixed");
      assert.equal(scene.materials.length,count+2);
      assert.equal(disposed,0);
    }
    cockpit.dispose(camera);
    assert.equal(disposed,2);
    assert.ok(!scene.materials.includes(trim) && !scene.materials.includes(gauges));
    assert.equal(scene.materials.length,count);
    assert.equal(scene.meshes.length,base);
    assert.equal(step(),"fixed");
  }
});

test("reproduces 4360's low cap and distinguishes a hidden cockpit from a disposed one",async t=>{
  const {scene,engine,camera,make,step,lamps}=await fixture(t);
  Object.defineProperty(engine,"isWebGPU",{configurable:true,value:true});
  assert.equal(step(),"fixed");
  const cockpit=make(VEHICLES.yaris);
  const trim=scene.getMaterialByName("cockpit:brushed-trim") as StandardMaterial;
  trim.maxSimultaneousLights=2;
  assert.equal(step(),"material-limit");
  cockpit.update(camera,{speed:12,steering:0});
  cockpit.hide(camera);
  assert.equal(step(),"material-limit");
  trim.maxSimultaneousLights=lamps.maxSimultaneousLights;
  assert.equal(step(),"fixed");
  trim.maxSimultaneousLights=2;
  assert.equal(step(),"material-limit");
  cockpit.dispose(camera);
  assert.equal(step(),"fixed");
  const other=new StandardMaterial("unrelated",scene);
  other.maxSimultaneousLights=3;
  const replacement=make(VEHICLES.roadster);
  assert.equal(step(),"material-limit");
  replacement.dispose(camera);
  assert.equal(step(),"material-limit");
  other.dispose();
  assert.equal(step(),"fixed");
});

test("actual solar receiver and unlit instruments survive cockpit changes in a held shadow layout",async t=>{
  const {scene,engine,camera,sun,make,step,sample,surface}=await fixture(t);
  const {CinematicAtmosphere}=await import("../client/cinematic");
  engine._features.supportShadowSamplers=true;
  const atmosphere=new CinematicAtmosphere(scene,camera,sun,{shadows:true,postProcesses:false});
  Object.defineProperty(engine,"isWebGPU",{configurable:true,value:true});
  try {
    const held=()=>{
      assert.equal(step(),"fixed");
      sun.intensity=0;
      atmosphere.update({dt:1/60,quality:"medium",player:{x:0,y:0,z:0},daylight:0,
        keySource:"none",cloud:0,rain:0,cloudOcclusionApplied:true});
      const defines=new StandardMaterialDefines();
      PrepareDefinesForLights(scene,surface,defines,true,4);
      assert.equal(sample().solar?.held,true);
      assert.match(defines.toString(),/SHADOWPCF/);
      return defines.toString();
    };
    const initial=held();
    for(const m of [VEHICLES.yaris,VEHICLES.roadster,VEHICLES.yaris]){
      const cockpit=make(m);
      cockpit.update(camera,{speed:14,steering:0.1});
      assert.equal(held(),initial);
      cockpit.hide(camera);
      assert.equal(held(),initial);
      cockpit.dispose(camera);
      assert.equal(held(),initial);
    }
  }finally{Reflect.deleteProperty(engine,"isWebGPU");atmosphere.dispose()}
});

test("the WebGL2 street-light carrier sees a fourth receiver slot with the cockpit, without bypassing other caps",async t=>{
  const {scene,camera,sun,ambient,beam,make}=await fixture(t);
  const {DriveStreetLightSlot,driveStreetLightName}=await import("../client/drive-street-light-slot");
  const lamp=new PointLight("lamp",Vector3.One(),scene);
  lamp.metadata={artLamp:true};
  lamp.falloffType=Light.FALLOFF_STANDARD;
  lamp.range=12;
  const slot=new DriveStreetLightSlot(scene);
  const cockpit=make(VEHICLES.yaris);
  cockpit.update(camera,{speed:1,steering:0});
  beam.light.setEnabled(true);
  assert.ok(slot.update([lamp],lamp,0.5,ambient,sun,true));
  lamp.setEnabled(false);
  const dashboard=cockpit.root.getChildMeshes().find(m=>m.name==="cockpit:dash")!;
  const carrier=scene.getLightByName(driveStreetLightName)!;
  assert.ok(dashboard.lightSources.includes(carrier));
  assert.equal(dashboard.lightSources.length,4);
  const other=new StandardMaterial("foreign trim",scene);
  other.maxSimultaneousLights=3;
  assert.equal(slot.update([lamp],lamp,0.5,ambient,sun,true),false);
  assert.ok(!carrier.isEnabled());
  other.dispose();
  assert.ok(slot.update([lamp],lamp,0.5,ambient,sun,true));
  cockpit.dispose(camera);
  slot.disable();
});
