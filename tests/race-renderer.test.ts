import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { Scene } from "@babylonjs/core/scene";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Viewport } from "@babylonjs/core/Maths/math.viewport";
import { RaceRenderer } from "../client/race/renderer";
import { RACE_COLORS, type RaceDriver, type RaceFrame } from "../shared/race/contract";
import { TRACK, TRACK_LENGTH, GATES, sampleTrack } from "../shared/race/track";

const viewport=new Viewport(0,0,1280,720);
function fixture(t:TestContext) {
  const engine=new NullEngine({renderWidth:1280,renderHeight:720,textureSize:512,deterministicLockstep:false,lockstepMaxSteps:4});
  const main=new Scene(engine);
  main.useRightHandedSystem=true;
  const camera=new UniversalCamera("follow",new Vector3(134,2,8),main);
  camera.minZ=.08; // Same follow near plane as Game and the production camera.
  main.activeCamera=camera;
  const renderer=new RaceRenderer({ camera,canLook:()=>true,isolate:()=>{},prepare:()=>{},draw:()=>main.render() });
  const scene=renderer.camera.getScene();
  t.after(()=>{renderer.dispose();main.dispose();engine.dispose();});
  const project=(point:Vector3)=>Vector3.Project(point,Matrix.IdentityReadOnly,
    renderer.camera.getViewMatrix(true).multiply(renderer.camera.getProjectionMatrix(true)),viewport);
  const mesh=(name:string)=>scene.getMeshByName("race:"+name)!;
  return {engine,main,renderer,scene,project,mesh};
}

function driver(slot:number,s=-5-8*Math.floor(slot/2),right=slot%2?2.25:-2.25):RaceDriver {
  const p=sampleTrack(s);
  return {slot,name:"test",color:slot,style:slot%3===0?"sport":slot%3===1?"stripe":"club",ready:true,
    x:p.x-right*Math.cos(p.yaw),z:p.z+right*Math.sin(p.yaw),yaw:p.yaw,vx:0,vz:0,speed:0,steer:0,
    drifting:false,charge:0,boosting:false,progress:p.s,lap:1,nextGate:0,wrongWay:false,rank:slot+1,bestMs:null,finishMs:null};
}
const heat=(drivers:RaceDriver[]):RaceFrame=>({
  tick:0,heat:1,phase:"running",host:0,laps:3,countdown:0,elapsedMs:0,remainingMs:3000,drivers,
});

test("the grid holds eight separate Octavias, retains individual liveries and releases only its own objects",t=>{
  const {engine,main,renderer,scene,project,mesh}=fixture(t);
  const frame=heat(Array.from({length:8},(_,i)=>driver(i)));
  frame.phase="lobby";
  renderer.render(frame,1,1/60,false);
  assert.equal(scene,main);
  assert.equal(scene.getMeshByName("race:car-1"),null);
  assert.deepEqual(renderer.camera.position.asArray(),[134,2,8]);
  frame.phase="countdown";frame.countdown=3;
  renderer.render(frame,1,1/60,false);
  const colours=new Set<string>(),styles=new Set<number>();
  for(const d of frame.drivers){
    const body=mesh("car-"+d.slot),livery=mesh("livery-"+d.slot);
    const paint=parseInt(RACE_COLORS[d.color].slice(1),16);
    const c=body.getVerticesData("color")!;
    let matches=0;
    for(let i=0;i<c.length;i+=4)if(Math.round(c[i]*255)===(paint>>16)&&
      Math.round(c[i+1]*255)===((paint>>8)&255)&&Math.round(c[i+2]*255)===(paint&255))matches++;
    assert.ok(matches>25,"actual enamel "+d.color);
    colours.add(JSON.stringify(c.slice(0,150)));
    if(d.slot<3)styles.add(livery.getTotalIndices());
    const root=scene.getTransformNodeByName("race:driver-"+d.slot)!;
    assert.ok(Math.hypot(root.position.x-d.x,root.position.z-d.z)<1e-6);
  }
  assert.equal(styles.size,3);
  assert.equal(colours.size,8);
  const car=frame.drivers[1];
  const centre=project(new Vector3(car.x,sampleTrack(car.progress).y+.78,car.z));
  assert.ok(Math.abs(centre.x-640)<5&&centre.y>250&&centre.y<620);
  const old=mesh("livery-1"),count=scene.meshes.length;
  car.style="club";car.color=2;
  renderer.render(frame,1,1/60,false);
  assert.ok(old.isDisposed());
  assert.equal(scene.meshes.length,count);
  frame.phase="countdown";frame.countdown=2;
  renderer.render(frame,1,1/60,false);
  assert.ok(renderer.camera.position.x<car.x);
  assert.ok(!mesh("next-gate").isEnabled());
  frame.drivers=[car];
  renderer.render(frame,1,1/60,false);
  assert.equal(scene.getMeshByName("race:car-2"),null);
  renderer.dispose();renderer.dispose();
  assert.deepEqual(engine.scenes,[main]);
  assert.ok(!main.isDisposed);
  assert.deepEqual(renderer.camera.position.asArray(),[134,2,8]);
  assert.equal(main.meshes.filter(m=>m.name.startsWith("race:")).length,0);
});

test("the circuit only adds rails and gates to the original road and respects camera projection",t=>{
  const {renderer,scene,mesh,project}=fixture(t);
  const road = new Mesh("native pavement",scene);
  const original = road.getWorldMatrix().clone();
  const originalCamera = scene.activeCamera;
  const fog = [scene.fogMode,scene.fogStart,scene.fogEnd];
  for(let i=0;i<GATES.length;i+=3) {
    const d=driver(0,GATES[i].s,0);
    d.nextGate=(i+1)%GATES.length;
    renderer.render(heat([d]),0,1/60,false);
    assert.equal(mesh("next-gate").isEnabled(),d.nextGate!==0);
    const gate=GATES[d.nextGate];
    if(d.nextGate!==0)assert.ok(Vector3.Distance(mesh("next-gate").position,new Vector3(gate.x,gate.y,gate.z))<.001);
    const right=project(new Vector3(d.x-Math.cos(d.yaw),GATES[i].y,d.z+Math.sin(d.yaw)));
    const left=project(new Vector3(d.x+Math.cos(d.yaw),GATES[i].y,d.z-Math.sin(d.yaw)));
    assert.ok(right.x>left.x+100);
  }
  assert.equal(mesh("road"),null);
  assert.equal(scene.getMeshByName("native pavement"),road);
  assert.ok(original.equals(road.getWorldMatrix()));
  assert.equal(originalCamera,scene.activeCamera);
  assert.deepEqual([scene.fogMode,scene.fogStart,scene.fogEnd],fog);
  renderer.dispose();
  assert.deepEqual(scene.meshes.map(m=>m.name),[road.name]);
});

test("lowest orbit over the following grid slot stays clear of its roof",t=>{
  const {renderer,scene}=fixture(t);
  const frame=heat([driver(0),driver(1),driver(2)]);
  frame.phase="countdown";
  renderer.look.pitch=-.25;
  renderer.look.distance=8;
  renderer.render(frame,0,1/60,false);
  const rear=scene.getTransformNodeByName("race:driver-2")!;
  const eye=Vector3.TransformCoordinates(renderer.camera.position,rear.computeWorldMatrix(true).clone().invert());
  assert.ok(Math.hypot(eye.x,eye.z)<.25);
  assert.ok(eye.y>1.457+renderer.camera.minZ);
});

test("high chase views pass under the truss and the headlight starts ahead of the bonnet",t=>{
  const {renderer,scene}=fixture(t);
  renderer.look.pitch=.55;
  for(const side of [-2.25,0,2.25]){
    const car=driver(0,4.889,side);
    const frame=heat([car]);
    frame.heat=10+Math.sign(side);
    renderer.render(frame,0,1/60,false);
    assert.ok(renderer.camera.position.y<TRACK[0].y+4.52-renderer.camera.minZ);
    const body=scene.getTransformNodeByName("race:driver-0")!;
    assert.ok(body.metadata.beamOrigin.z>4.702/2);
  }
});

test("network interpolation, cockpit visibility, smoke, turbo, teleport and new heat remain independent",t=>{
  const {renderer,mesh,scene}=fixture(t);
  const d=driver(0,TRACK_LENGTH-.6,0),frame=heat([d]);
  renderer.render(frame,0,1/60,false);
  const root=scene.getTransformNodeByName("race:driver-0")!;
  const start=root.position.clone();
  Object.assign(d,driver(0,.6,0),{speed:24,boosting:true,drifting:true,nextGate:1});
  frame.tick=3;
  renderer.render(frame,0,1/60,false);
  assert.ok(mesh("turbo-0").isEnabled()&&mesh("drift").isEnabled());
  assert.ok(Math.abs(Vector3.Distance(root.position,start)-.4)<.02);
  assert.ok(Math.abs(root.position.y-TRACK[0].y)<.11);
  renderer.render(frame,0,1/60,false);
  renderer.render(frame,0,1/60,true);
  assert.ok(!mesh("car-0").isVisible&&!mesh("turbo-0").isEnabled());
  assert.equal(renderer.camera.fov,1.13);
  assert.ok(scene.getMeshByName("cockpit:dash")?.isEnabled());
  assert.ok(scene.getMeshByName("cockpit:steering")!.computeWorldMatrix(true).asArray().every(Number.isFinite));
  d.drifting=d.boosting=false;
  for(let i=0;i<8;i++)renderer.render(frame,0,.1,false);
  assert.ok(mesh("car-0").isVisible&&!mesh("drift").isEnabled());
  assert.ok(!scene.getMeshByName("cockpit:dash")?.isEnabled());
  Object.assign(d,driver(0,528,0));
  frame.tick+=3;
  renderer.render(frame,0,1/60,false);
  assert.ok(Math.hypot(root.position.x-d.x,root.position.z-d.z)<.001);
  frame.heat++;
  renderer.render(frame,0,1/60,false);
  assert.ok(root.isDisposed());
  assert.equal(scene.getMeshByName("cockpit:dash"),null);
});
