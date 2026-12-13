import test from "node:test";
import assert from "node:assert/strict";
import { Scene } from "@babylonjs/core/scene";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { framePriorityRequested, NearView, FAST_FAR_PLANE } from "../client/frame-priority";

test("the speed preset defaults on only on the public game and remains optional locally",()=>{
  assert.equal(framePriorityRequested(new URL("https://strahov.reomnik.com/")),true);
  assert.equal(framePriorityRequested(new URL("https://strahov.reomnik.com/?speed60=0")),false);
  assert.equal(framePriorityRequested(new URL("https://strahov.reomnik.com/?speed60=1&speed60=1")),false);
  assert.equal(framePriorityRequested(new URL("http://strahov.reomnik.com/?speed60=1")),false);
  assert.equal(framePriorityRequested(undefined),false);
  for(const [hostname,search,expected] of [
    ["localhost","?speed60=1",true],["127.0.0.1","?a=1&speed60=1",true],["[::1]","?speed60=1",true],
    ["example.org","?speed60=1",false],["localhost","?speed60=0",false],
    ["localhost","?speed60=1&speed60=1",false],["localhost","?fastWorld=1",false],
  ] as const)assert.equal(framePriorityRequested({hostname,search}),expected);
});

test("distance uses live bounds, never disables physics owners and follows the camera and wheel",t=>{
  const engine=new NullEngine(),scene=new Scene(engine);
  const camera=new FreeCamera("follow",Vector3.Zero(),scene);
  const near=new NearView(scene,camera);
  t.after(()=>{near.release();scene.dispose();engine.dispose();});
  assert.equal(scene.fogMode,Scene.FOGMODE_LINEAR);
  assert.ok(scene.fogStart<scene.fogEnd && scene.fogEnd<camera.maxZ);
  const box=(name:string,x:number)=>{
    const part=MeshBuilder.CreateBox(name,{size:4},scene);
    part.metadata={sourcePack:"outdoor-artifacts"};
    part.position.x=x;
    return part;
  };
  const border=box("edge",FAST_FAR_PLANE+1),far=box("far",100),sky=box("sky",500);
  sky.infiniteDistance=true;
  const root=new TransformNode("car",scene),pivot=new TransformNode("wheel",scene);
  pivot.parent=root;
  root.metadata={representation:"parking-bay"};
  const body=box("body",0),tyre=box("tyre",0);
  body.parent=root;
  tyre.parent=pivot;
  body.metadata={assetId:"campus-hatchback",kind:"vehicle-part"};
  tyre.metadata={...body.metadata,wheelIndex:1};
  const source={data:[border,far,sky,body,tyre],length:5};
  const visible=()=>{
    scene.incrementRenderId();
    camera.getViewMatrix(true);
    const selection=near.select(source);
    assert.equal(selection.length,selection.data.length);
    assert.ok(source.data.every(m=>m.isEnabled()));
    return selection.data.map(m=>m.name);
  };
  assert.deepEqual(visible(),["edge","sky","body","tyre"]);
  root.position.x=100;
  assert.deepEqual(visible(),["edge","sky"]);
  camera.position.x=100;
  assert.deepEqual(visible(),["far","sky","body","tyre"]);
  far.position.x=0;
  assert.deepEqual(visible(),["sky","body","tyre"]);
  camera.position.x=0;
  assert.deepEqual(visible(),["edge","far","sky"]);
  const live=near.select(source);
  near.release();
  assert.equal(live.length,0);
  assert.equal(live.data.length,0);
  assert.equal(source.data.length,5);
});
