import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { PointLight } from "@babylonjs/core/Lights/pointLight";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Ray } from "@babylonjs/core/Culling/ray";
import { Collector, companion } from "../client/signal/collector";
import { Parts, palette } from "../client/signal/materials";
import { SignalHunt } from "../server/signal/hunt";
import type { SignalPlayer } from "../shared/signal/contract";
import {
  SIGNAL_COLLECTOR_RADIUS, SIGNAL_EYE, SIGNAL_TARGET_Y, signalGround, signalPlacement, signalWatching,
} from "../shared/signal/geometry";
import { SIGNAL_MAPS, signalToWorld } from "../shared/signal/maps";

function fixture(t:TestContext) {
  const engine=new NullEngine(),scene=new Scene(engine);
  t.after(()=>{scene.dispose();engine.dispose();});
  scene.useRightHandedSystem=true;
  const p=palette(scene),light=new PointLight("eyes",Vector3.Zero(),scene);
  const materials=scene.materials.length;
  const actor=new Collector(scene,p,light);
  assert.equal(scene.materials.length,materials);
  return {scene,p,actor,light};
}

function near(value:number,expected:number) {
  assert.ok(Math.abs(value-expected)<.00003,`${value} should equal ${expected}`);
}

function student(slot:number):SignalPlayer {
  return {slot,name:"student"+slot,x:0,z:0,yaw:0,pitch:0,alive:true,light:true,stamina:1,noise:0};
}

test("actual eye geometry, feet and light stay grounded through turns, a step and a frozen height correction",t=>{
  const {scene,actor,light,p}=fixture(t);
  const eyes=scene.getMeshByName("signal:porter eyes")!;
  const boots=scene.meshes.filter(m=>m.name==="signal:porter boot");
  const keys=scene.getMeshByName("signal:room keys")!;
  const coat=scene.getMeshByName("signal:ragged coat")!;
  assert.equal(boots.length,2);
  assert.equal(eyes.material,p.lamp);
  assert.equal(keys.material,p.iron);
  assert.equal(coat.material,p.iron);
  assert.equal(p.halo.disableDepthWrite,true);
  assert.ok(scene.meshes.every(m=>!m.isPickable && m.getVerticesData("position")!.every(Number.isFinite)));
  const check=(y:number)=>{
    for(const m of scene.meshes)m.computeWorldMatrix(true);
    const centre=eyes.getBoundingInfo().boundingBox.centerWorld;
    near(centre.y,y+1.65);
    near(light.position.y,centre.y);
    near(Math.min(...boots.map(m=>m.getBoundingInfo().boundingBox.minimumWorld.y)),y);
    const hem=coat.getBoundingInfo().boundingBox;
    assert.ok(hem.minimumWorld.y>y && hem.maximumWorld.y>centre.y+.2);
    const bundle=keys.getBoundingInfo().boundingBox;
    assert.ok(bundle.minimumWorld.y>y && bundle.maximumWorld.y<centre.y);
    const forward=centre.subtract(actor.root.position);
    forward.y=0;
    const delta=light.position.subtract(centre);
    assert.ok(delta.length()>.05 && Vector3.Dot(delta.normalize(),forward.normalize())>.999);
  };
  actor.update({x:0,z:0,yaw:0,frozen:true});
  check(0);
  for(const [i,map] of SIGNAL_MAPS.entries()){
    const origin=signalToWorld(map,map.spawns[0]);
    const y=signalGround(map,map.spawns[0]);
    const target={...origin,y,yaw:i*Math.PI/2,frozen:false};
    actor.update(target);check(y);
    target.z+=.24;actor.update(target);check(y);
    actor.update({...target,y:y-1.25,frozen:true});check(y-1.25);
  }
  actor.update({x:0,z:0,yaw:-Math.PI/2,frozen:true});
  check(0);
  assert.ok(light.position.x<0);

  // Sample a full stride. The transparent contact decal alone may extend
  // beyond the disc swept by the server, even when the keys swing out.
  const parts=scene.meshes.filter(m=>m.material!==p.contact);
  const local=new Vector3(),world=new Vector3();
  for(let i=0;i<24;i++){
    const z=i*.06;
    actor.update({x:0,z,yaw:0,frozen:false});
    let radiusSquared=0;
    for(const mesh of parts){
      const points=mesh.getVerticesData("position")!,matrix=mesh.computeWorldMatrix(true);
      for(let j=0;j<points.length;j+=3){
        local.set(points[j],points[j+1],points[j+2]);
        Vector3.TransformCoordinatesToRef(local,matrix,world);
        radiusSquared=Math.max(radiusSquared,world.x**2+(world.z-z)**2);
      }
    }
    assert.ok(radiusSquared<=SIGNAL_COLLECTOR_RADIUS**2,`stride ${i} protrudes through cover`);
  }
});

test("disappearance hides the full silhouette and extinguishes its separate lamp, return resets stride",t=>{
  const {scene,actor,light}=fixture(t);
  const state={x:22,z:31,y:2,yaw:1,frozen:false};
  const intensity=light.intensity;
  const meshes=actor.root.getChildMeshes();
  const stride=scene.getTransformNodeByName("signal:left stride")!;
  actor.update(state);
  const rest=stride.position.clone();
  actor.update({...state,z:31.2});
  assert.ok(!stride.position.equals(rest));
  const old=actor.root.position.clone();
  for(let i=0;i<3;i++){
    actor.update({...state,hidden:true,frozen:i===2});
    assert.ok(!actor.root.isEnabled() && meshes.every(m=>!m.isEnabled()));
    assert.equal(light.intensity,0);
    assert.ok(actor.root.position.equals(old));
  }
  // Even a short discontinuity must not inherit the previous pose.
  actor.update({...state,y:3,yaw:-1});
  assert.ok(meshes.every(m=>m.isEnabled()));
  assert.ok(stride.position.equals(rest));
  assert.deepEqual(actor.root.position.asArray(),[22,3,31]);
  assert.equal(light.intensity,intensity);
  near(light.position.y,3+SIGNAL_TARGET_Y);
  actor.update({...state,x:22.3});
  assert.ok(!stride.position.equals(rest));
  actor.update({...state,x:22.3},true);
  assert.ok(stride.position.equals(rest));
  assert.equal(scene.meshes.length,meshes.length);
});

test("direct gaze freezes every joint, the keyring and light until gaze breaks, while a crate hides both eyes",t=>{
  const {scene,actor,light,p}=fixture(t);
  const map=SIGNAL_MAPS[2];
  const player=Object.assign(student(0),map.spawns[0]);
  const hunt=new SignalHunt(map),team=[{player,lastInput:0,exhausted:false}];
  const target=hunt.collector;
  Object.assign(target,{x:player.x,z:player.z+4.4,yaw:Math.PI});
  const apply=()=>actor.update({...target,...signalToWorld(map,target),y:signalGround(map,target)});
  const pose=()=>[...scene.transformNodes,...scene.meshes].map(n=>Array.from(n.computeWorldMatrix(true).m));
  player.yaw=Math.PI;
  apply();
  const keys=scene.getTransformNodeByName("signal:keyring")!;
  const initial=keys.rotation.clone();
  hunt.step(team,1,1);apply();
  assert.ok(!target.frozen && !keys.rotation.equals(initial));
  const stop=pose(),stoppedLight=light.position.clone();
  let tick=1;
  for(const yaw of [0,.16,-.23,0]){
    player.yaw=yaw;
    hunt.step(team,++tick,tick);apply();
    assert.ok(target.frozen);
    assert.deepEqual(pose(),stop);
    assert.ok(stoppedLight.equals(light.position));
  }

  const from=signalToWorld(map,player);
  const camera=new Vector3(from.x,signalGround(map,player)+SIGNAL_EYE,from.z);
  const eyes=scene.getMeshByName("signal:porter eyes")!;
  const mask=scene.getMeshByName("signal:broken mask")!;
  // Put the same crate between the same two eyes for both geometry and AI.
  const crate={...map.obstacles.find(o=>o.kind==="crate")!,x:player.x,z:player.z+2};
  const blocked={...map,obstacles:[crate],solids:[],buildings:[],collector:target};
  const cover=new Parts().at(...signalPlacement(blocked,crate));
  cover.box(0,crate.h/2,0,crate.w,crate.h,crate.d,crate.color);
  const wall=cover.mesh(scene,"test crate",p.iron);
  for(const s of [-1,1]){
    const pupil=Vector3.TransformCoordinates(new Vector3(s*.077,0,.23),eyes.getWorldMatrix());
    near(pupil.y,signalGround(map,target)+SIGNAL_TARGET_Y);
    const ray=new Ray(camera,pupil.subtract(camera).normalize(),6);
    const hit=ray.intersectsMesh(eyes),behind=ray.intersectsMesh(mask),front=ray.intersectsMesh(wall);
    assert.ok(hit.hit && behind.hit && behind.distance>hit.distance,"both sockets expose the luminous eyes");
    assert.ok(front.hit && front.distance<hit.distance,"solid geometry is nearer than the eye");
  }
  assert.ok(signalWatching(map,player,target));
  assert.equal(signalWatching(blocked,player,target),false);
  const hidden=new SignalHunt(blocked);
  hidden.step(team,tick,tick);
  assert.equal(hidden.collector.frozen,false);
  assert.notEqual(hidden.collector.z,target.z);
  player.yaw=Math.PI;
  hunt.step(team,++tick,tick);apply();
  assert.ok(!target.frozen);
  assert.notDeepEqual(pose(),stop);
  assert.ok(!light.position.equals(stoppedLight));
});

test("student slots keep their jackets, lamps, visibility and independent absolute ground heights",t=>{
  const {scene,p}=fixture(t);
  const colors=new Set<string>();
  for(let i=0;i<3;i++){
    const update=companion(scene,p,i),player=student(i);
    const root=scene.getTransformNodeByName("signal:student"+i)!;
    const children=root.getChildMeshes();
    const lamp=children.find(m=>m.name==="signal:student lamp")!;
    const jacket=children.find(m=>m.name==="signal:student coat")!;
    colors.add(jacket.getVerticesData("color")!.slice(0,3).join(","));
    assert.ok(!root.isEnabled());
    update({...player,y:i-1});
    assert.ok(root.isEnabled() && lamp.isVisible);
    near(root.position.y,i-1);
    update({...player,light:false});
    near(root.position.y,0);
    assert.ok(!lamp.isVisible);
    update({...player,alive:false});
    assert.ok(!root.isEnabled());
    update(player);update();
    assert.ok(!root.isEnabled());
  }
  assert.equal(colors.size,3);
  scene.dispose();
  assert.equal(scene.getEngine().scenes.length,0);
});
