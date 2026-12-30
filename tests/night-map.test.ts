import assert from "node:assert/strict";
import { test } from "node:test";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { applyArtLighting } from "../client/art-lighting";
import { applyCircuitFill } from "../client/race/night";
import { buildWorld, type WorldBuildContext } from "../client/world-renderer";

test("the original campus and race share the mapped lamps, then ordinary night lighting is restored",t=>{
  const engine=new NullEngine(),scene=new Scene(engine);
  t.after(()=>engine.dispose());
  scene.useRightHandedSystem=true;
  const position=new Vector3(134,1,8);
  scene.activeCamera=new FreeCamera("follow",position,scene);
  const ambient=new HemisphericLight("hemisphere",Vector3.Up(),scene);
  const materials=new Map<string, StandardMaterial>();
  function mat(name:string) {
    if(!materials.has(name)) materials.set(name,new StandardMaterial(name,scene));
    return materials.get(name)!;
  }
  const context={
    scene, ambient, mat, sun:new DirectionalLight("key",Vector3.Down(),scene),
    lights:[],clouds:[],lamps:mat("lamp"),staticMeshes:new Map(),huntMeshes:[],
    quality:"medium",label(){},
  };
  buildWorld(context as unknown as WorldBuildContext,{ compactGround:true });
  const lamp=scene.getMeshByName("mapped-lamp-pools");
  assert.ok(lamp?.metadata?.municipalGlow);
  assert.equal(lamp.metadata.lightSourceCount,313);
  const update=(day:boolean,driving:boolean)=>applyArtLighting(context,{
    sun:{x:.5,y:day ? .8:-.8,z:.3,altitude:day ? .7:-1,daylight:day?1:0},
    dt:.05,player:position,headlightRequested:driving,
    instant:Date.UTC(2026,11,30,day?11:23),
  });
  const restored=()=>[ambient.intensity,...ambient.groundColor.asArray()];
  update(false,false);
  const night=restored(), sources=scene.lights.length;
  assert.ok(lamp.material!.alpha>.5);
  const dark=update(false,true);
  applyCircuitFill(ambient,dark.night);
  assert.ok(ambient.intensity>night[0] && ambient.intensity<.45);
  assert.equal(scene.lights.length,sources);
  const strength=restored();
  applyCircuitFill(ambient,dark.night);
  assert.deepEqual(restored(),strength);
  update(false,false);
  assert.deepEqual(restored(),night);
  const day=update(true,true), sunlight=restored();
  applyCircuitFill(ambient,day.night);
  assert.deepEqual(restored(),sunlight);
  assert.equal(lamp.material!.alpha,0);
});
