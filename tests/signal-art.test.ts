import test from "node:test";
import assert from "node:assert/strict";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Viewport } from "@babylonjs/core/Maths/math.viewport";
import { Ray } from "@babylonjs/core/Culling/ray";
import type { SpotLight } from "@babylonjs/core/Lights/spotLight";
import { SignalRenderer } from "../client/signal/renderer";
import { movementFromKeys } from "../shared/controls";
import { SIGNAL_MAPS, signalToWorld } from "../shared/signal/maps";
import { SIGNAL_EYE, SIGNAL_TARGET_Y, signalFits, signalGround, signalWatching } from "../shared/signal/geometry";
import type { SignalFrame, SignalPlayer } from "../shared/signal/contract";

function player(slot:number,x:number,z:number):SignalPlayer {
  return {slot,x,z,name:"",yaw:0,pitch:0,alive:true,light:true,stamina:1,noise:0};
}

test("all three yards share authoritative page faces, eye direction, lamp and actor lifecycle",t=>{
  const engine=new NullEngine(), model=new SignalRenderer(engine);
  const local=player(0,0,0);
  const frame:SignalFrame={heat:1,phase:"running",players:[local],host:0,tick:60,
    collected:0,elapsedMs:0,mapIndex:0,collector:{x:1,z:0,yaw:Math.PI,frozen:false}};
  const draw=(yaw=0,pitch=0,light=true)=>model.render(frame,0,1/60,yaw,pitch,light);
  t.after(()=>{model.dispose();engine.dispose();});
  for(const map of SIGNAL_MAPS) {
    Object.assign(local,map.spawns[0]);
    Object.assign(frame,{mapIndex:map.id,collected:0,heat:map.id+1});
    Object.assign(frame.collector,map.collector);
    const prev=engine.scenes[0];
    draw();
    if(prev)assert.ok(prev.isDisposed);
    assert.equal(engine.scenes.length,1);
    const scene=engine.scenes[0],camera=scene.activeCamera!;
    const beam=scene.getLightByName("signal:torch") as SpotLight;
    assert.ok(beam.range>=45 && beam.intensity>0 && beam.getShadowGenerator());
    assert.equal(scene.lights.length,4);
    assert.ok(scene.useRightHandedSystem);
    assert.equal(camera.position.y,signalGround(map,local)+SIGNAL_EYE);
    assert.equal(camera.position.x,map.origin.x+local.x);
    assert.equal(camera.position.z,map.origin.z+local.z);
    assert.ok(map.buildings.length>=3);
    assert.equal(scene.getMeshByName("signal:outer industrial belt"),null);
    const notes=scene.meshes.filter(m=>m.name.startsWith("signal:note-"));
    assert.equal(notes.length,8);
    for(const n of map.notes){
      const mesh=scene.getMeshByName("signal:note-"+n.id)!;
      const axis=new Vector3(Math.sin(n.yaw),0,Math.cos(n.yaw));
      const location=signalToWorld(map,n);
      const centre=new Vector3(location.x,signalGround(map,n)+n.y,location.z);
      const ray=new Ray(centre.add(axis.scale(.9)),axis.negate(),.92);
      const hit=ray.intersectsMesh(mesh);
      assert.ok(hit.pickedPoint&&Vector3.Distance(hit.pickedPoint,centre)<.0001);
      const face=hit.getNormal(true);
      assert.ok(face&&Vector3.Dot(face,axis)>.99);
      const barrier=scene.pickWithRay(ray,m=>m!==mesh&&m.isEnabled()&&m.isVisible&&m.receiveShadows&&
        m.metadata?.shadowCaster!==false);
      assert.ok(!barrier?.hit||barrier.distance>hit.distance,
        "unobstructed paper "+map.id+"/"+n.id+" behind "+barrier?.pickedMesh?.name);
    }
    const active=()=>notes.filter(m=>m.isEnabled()).length;
    frame.collected=0b10110100;draw();
    assert.equal(active(),4);
    frame.collected=255;draw();
    assert.equal(active(),0);
    frame.collected=0;draw();
    assert.equal(active(),8);
    const count=scene.meshes.length;
    const eye=camera.position;
    for(let i=0;i<16;i++){
      const yaw=i*Math.PI/8,pitch=i%2?.33:-.26;
      draw(yaw,pitch);
      const view=camera.getTransformationMatrix();
      const direction=movementFromKeys(1,0,yaw);
      const forward=new Vector3(direction.x*Math.cos(pitch),Math.sin(pitch),direction.z*Math.cos(pitch));
      assert.ok(Vector3.Distance(beam.direction,forward)<1e-6);
      const point=eye.add(forward.scale(4));
      const project=(where:Vector3)=>Vector3.Project(where,Matrix.IdentityReadOnly,view,new Viewport(0,0,800,600));
      const centre=project(point);
      assert.ok(Math.abs(centre.x-400)<.01&&Math.abs(centre.y-300)<.01);
      for(const right of [-1,1]){
        const d=movementFromKeys(0,right,yaw);
        const x=project(point.add(new Vector3(d.x,0,d.z))).x;
        assert.ok((x-centre.x)*right>0,"A left and D right at "+yaw);
      }
    }
    draw(0,0,false);assert.equal(beam.intensity,0);
    draw();assert.ok(beam.intensity>0);
    assert.equal(scene.meshes.length,count);
    assert.ok(scene.meshes.every(m=>m.getVerticesData("position")!.every(Number.isFinite)));
    const visible=scene.getTransformNodeByName("signal:student1")!;
    frame.players.push(player(1,local.x+1,local.z+1),player(2,local.x-1,local.z+1));
    draw();
    assert.ok(visible.isEnabled());
    assert.ok(!scene.getTransformNodeByName("signal:student0")!.isEnabled());
    // A spectator can switch to a player much closer than the teleport
    // threshold. The new eye must not pass through the previous player.
    model.render(frame,1,1/60,0,0,true);
    assert.equal(camera.position.x,map.origin.x+frame.players[1].x);
    assert.equal(camera.position.z,map.origin.z+frame.players[1].z);
    assert.equal(camera.position.y,signalGround(map,frame.players[1])+SIGNAL_EYE);
    assert.ok(!visible.isEnabled());
    frame.players[1].alive=false;draw();
    assert.ok(!visible.isEnabled());
    frame.players.length=1;
  }
  const scene=engine.scenes[0],map=SIGNAL_MAPS[2];
  const collector=scene.getTransformNodeByName("signal:collector")!;
  const receiver=scene.getTransformNodeByName("signal:receiver")!;
  Object.assign(frame.collector,{x:local.x,z:local.z+4.4,frozen:false});
  assert.ok(signalWatching(map,local,frame.collector));
  draw();
  const pose=()=>collector.getDescendants().map(node=>Array.from((node as typeof collector).computeWorldMatrix(true).m));
  const resting=pose();
  assert.ok(Math.abs(receiver.getAbsolutePosition().y-signalGround(map,frame.collector)-SIGNAL_TARGET_Y)<.025);
  frame.collector.z-=.17;draw();
  assert.notDeepEqual(pose(),resting);
  frame.collector.frozen=true;draw();
  const frozen=pose();
  draw(.236);draw(.117);
  assert.deepEqual(pose(),frozen);
  const glow=scene.getLightByName("signal:collector lens")!;
  const intensity=glow.intensity;
  const torch=scene.getLightByName("signal:torch")!;
  const current=scene.activeCamera!.position.clone();
  const meshes=scene.meshes.length;
  frame.collector={...frame.collector,hidden:true,frozen:false};
  draw();
  assert.ok(!collector.isEnabled() && collector.getChildMeshes().every(m=>!m.isEnabled()));
  assert.equal(glow.intensity,0);
  assert.equal(torch.intensity,2.25);
  draw(0,0,false);
  assert.equal(torch.intensity,0);
  assert.equal(glow.intensity,0);
  frame.collector={...map.collector,yaw:1,frozen:false};
  draw(0,0,false);
  const returned=signalToWorld(map,map.collector);
  assert.ok(collector.isEnabled());
  assert.deepEqual(collector.position.asArray(),[returned.x,signalGround(map,map.collector),returned.z]);
  assert.equal(glow.intensity,intensity);
  assert.equal(torch.intensity,0);
  assert.equal(scene.meshes.length,meshes);
  assert.ok(scene.activeCamera!.position.equals(current));
  const tree=map.solids.find(o=>o.kind==="tree" &&
    signalFits(map,{x:o.x-o.w/2-.365,z:o.z}) && signalFits(map,{x:o.x+o.w/2+.365,z:o.z}));
  assert(tree);
  const r=tree.w/2+.365;
  const before={x:tree.x-r,z:tree.z},after={x:tree.x+r,z:tree.z};
  assert.ok(signalFits(map,before)&&signalFits(map,after));
  Object.assign(local,before);draw();Object.assign(local,after);draw();
  assert.ok(Math.abs(scene.activeCamera!.position.x-map.origin.x-after.x)<.001);
  model.dispose();model.dispose();draw();
  assert.equal(engine.scenes.length,0);
});
