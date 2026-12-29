import test from "node:test";
import assert from "node:assert/strict";
import { Scene } from "@babylonjs/core/scene";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { framePriorityRequested, NearView, FAST_FAR_PLANE } from "../client/frame-priority";

test("the public and loopback games default to the speed preset, preserving explicit controls",()=>{
  assert.equal(framePriorityRequested(new URL("https://strahov.reomnik.com/")),true);
  for(const base of ["http://localhost:5173/","http://127.0.0.1/","http://[::1]/"]) {
    assert.equal(framePriorityRequested(new URL(base)),true);
    assert.equal(framePriorityRequested(new URL(base+"?renderBackend=webgpu")),true);
    assert.equal(framePriorityRequested(new URL(base+"?longSight=1")),false);
    assert.equal(framePriorityRequested(new URL(base+"?speed60=0")),false);
  }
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
  assert.deepEqual([scene.fogStart,scene.fogEnd,camera.maxZ],[28,50,54]);
  assert.ok(scene.fogStart<scene.fogEnd && scene.fogEnd<camera.maxZ);
  const box=(name:string,x:number)=>{
    const part=MeshBuilder.CreateBox(name,{size:4},scene);
    part.metadata={sourcePack:"outdoor-artifacts"};
    part.position.x=x;
    return part;
  };
  const border=box("edge",FAST_FAR_PLANE+1),far=box("far",200),sky=box("sky",500);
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
  root.position.x=FAST_FAR_PLANE;
  assert.deepEqual(visible(),["edge","sky","body","tyre"]);
  camera.maxZ=42;
  assert.deepEqual(visible(),["sky"]);
  camera.maxZ=FAST_FAR_PLANE;
  root.position.x=200;
  assert.deepEqual(visible(),["edge","sky"]);
  camera.position.x=200;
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

test("distant world parts skip synchronization but never reuse an old child or root transform",t=>{
  const engine=new NullEngine(),scene=new Scene(engine);
  scene.useRightHandedSystem=true;
  const camera=new FreeCamera("follow",new Vector3(0,0,0),scene);
  const near=new NearView(scene,camera);
  t.after(()=>{near.release();scene.dispose();engine.dispose();});
  const root=new TransformNode("editable",scene);
  root.metadata={worldAsset:true,key:"outdoor:test"};
  const part=MeshBuilder.CreateBox("piece",{size:4},scene);
  part.parent=root;
  part.metadata={sourcePack:"outdoor-artifacts",assetKey:root.metadata.key};
  const source={data:[part],length:1};
  let calls=0;
  const compute=part.computeWorldMatrix.bind(part);
  part.computeWorldMatrix=(...args)=>{calls++;return compute(...args);};
  function verify(early=false){
    scene.incrementRenderId();
    camera.getViewMatrix(true);
    calls=0;
    const result=near.select(source);
    assert.equal(calls===0,early);
    compute();
    const eye=camera.globalPosition,b=part.getBoundingInfo().boundingBox;
    const dx=Math.max(0,b.minimumWorld.x-eye.x,eye.x-b.maximumWorld.x);
    const dz=Math.max(0,b.minimumWorld.z-eye.z,eye.z-b.maximumWorld.z);
    assert.equal(result.length,Number(Math.hypot(dx,dz)<=camera.maxZ));
    near.release();
  }
  root.position.x=100;
  verify();
  verify(true);
  part.position.x=-90;verify();
  part.position.x=0;root.position.x=56;verify();
  root.position.x=56.001;verify();
  root.position.z=120;verify();verify(true);
  camera.position.z=120;verify();
  root.position.x=100;
  root.scaling.x=30;verify();
  root.scaling.x=1;root.rotation.y=Math.PI;part.position.x=100;verify();
  root.rotation.y=0;part.rotationQuaternion=Quaternion.RotationAxis(Vector3.Up(),.4);verify();
  part.rotationQuaternion=null;part.setPivotMatrix(Matrix.Translation(-20,0,0));verify();
  part.setPivotMatrix(Matrix.Identity());
  root.position.x=-100;
  part.freezeWorldMatrix(); root.position.x=500;verify();
  part.unfreezeWorldMatrix();verify();verify(true);
  part.alwaysSelectAsActiveMesh=true;
  assert.equal(near.select(source).length,1);
  part.alwaysSelectAsActiveMesh=false;
  const parent=new TransformNode("outer",scene);
  root.parent=parent;parent.position.x=-600;verify();
});

test("cached range follows the eye, the distance limit, replaced slots and rebuilt geometry",t=>{
  const engine=new NullEngine(),scene=new Scene(engine);
  const camera=new FreeCamera("follow",new Vector3(0,0,0),scene);
  const near=new NearView(scene,camera);
  t.after(()=>{near.release();scene.dispose();engine.dispose();});
  const root=new TransformNode("asset",scene);
  root.metadata={worldAsset:true,key:"foundation:test"};
  const first=MeshBuilder.CreateBox("far",{size:2},scene);
  const second=MeshBuilder.CreateBox("near",{size:2},scene);
  for(const part of [first,second]){
    part.parent=root;
    part.metadata={buildingFoundation:true,assetKey:root.metadata.key};
  }
  first.position.x=-61;
  const count=(mesh=first)=>{
    scene.incrementRenderId();
    camera.getViewMatrix(true);
    const n=near.select({data:[mesh],length:1}).length;
    near.release();return n;
  };
  assert.equal(count(),0);
  camera.position.x=-4;assert.equal(count(),0);
  camera.position.x=-6;assert.equal(count(),1);
  camera.position.x=0;assert.equal(count(),0);
  camera.maxZ=62;assert.equal(count(),1);
  camera.maxZ=54;assert.equal(count(),0);
  assert.equal(count(second),1);
  assert.equal(count(),0);
  first.bakeTransformIntoVertices(Matrix.Translation(61,0,0));
  assert.equal(count(),1);
});

for (const change of ["clean position", "clean scaling", "replacement bounds", "reconstructed bounds", "built bounds"]) {
  test("distant selection admits changed parts with the same revision: " + change, t => {
    const engine = new NullEngine(), scene = new Scene(engine);
    t.after(() => { scene.dispose(); engine.dispose(); });
    const camera = new FreeCamera("follow", Vector3.Zero(), scene);
    const near = new NearView(scene, camera);
    const root = new TransformNode("asset", scene);
    root.metadata = { worldAsset: true, key: "outdoor:test" };
    root.position.x = 100;
    const mesh = MeshBuilder.CreateBox("piece", { size: 2 }, scene);
    mesh.parent = root;
    mesh.metadata = { sourcePack: "outdoor-artifacts", assetKey: root.metadata.key };
    const input = { data: [mesh], length: 1 };
    const selected = () => {
      scene.incrementRenderId();
      camera.getViewMatrix(true);
      const current = near.select(input);
      const result = current.data.slice();
      near.release();
      return result;
    };
    assert.deepEqual(selected(), []);
    assert.deepEqual(selected(), []);
    const revision = mesh._childUpdateId;
    const previous = mesh.getBoundingInfo();
    const donor = new TransformNode("already synchronized", scene);
    donor.position.x = -100;
    donor.scaling.x = 150;
    donor.computeWorldMatrix(true);
    const low = new Vector3(-101, -1, -1), high = new Vector3(-99, 1, 1);
    const world = mesh.getWorldMatrix();
    if (change === "clean position") mesh.position = donor.position;
    if (change === "clean scaling") mesh.scaling = donor.scaling;
    if (change === "replacement bounds") mesh.setBoundingInfo(new BoundingInfo(low, high, world));
    if (change === "built bounds") mesh.buildBoundingInfo(low, high, world);
    if (change === "reconstructed bounds") {
      previous.reConstruct(low, high, world);
      assert.equal(mesh.getBoundingInfo(), previous);
    }
    assert.equal(mesh._childUpdateId, revision);
    assert.equal(mesh.isSynchronized(), true);
    for (let i = 0; i < 2; i++) {
      const current = selected();
      assert.equal(current.length, 1);
      assert.equal(current[0], mesh);
    }
  });
}

test("local long sight keeps the former fog boundary clear and selects newly visible objects",async t=>{
  const saved=Object.getOwnPropertyDescriptor(globalThis,"location");
  t.after(()=>{
    if(saved)Object.defineProperty(globalThis,"location",saved);
    else Reflect.deleteProperty(globalThis,"location");
  });
  for(const [address,extended] of [
    ["http://127.0.0.1/?speed60=1&longSight=1",true],
    ["http://localhost/?speed60=1&longSight=1&longSight=1",false],
    ["http://localhost/?longSight=1",false],
    ["https://strahov.reomnik.com/?longSight=1",false],
  ] as const){
    Object.defineProperty(globalThis,"location",{configurable:true,value:new URL(address)});
    const {NearView:View}=await import(new URL(`../client/frame-priority.ts?sight=${encodeURIComponent(address)}`,import.meta.url).href);
    const engine=new NullEngine(),scene=new Scene(engine);
    const camera=new FreeCamera("follow",Vector3.Zero(),scene);
    Object.defineProperty(engine,"isWebGPU",{value:true,configurable:true});
    t.after(()=>{Reflect.deleteProperty(engine,"isWebGPU");scene.dispose();engine.dispose();});
    const view=new View(scene,camera);
    assert.deepEqual([scene.fogStart,scene.fogEnd,camera.maxZ],extended?[52,88,92]:[28,50,54]);
    if(extended){
      assert.ok(scene.getMeshByName("distant campus"));
      assert.equal((70-scene.fogStart)/(scene.fogEnd-scene.fogStart),.5);
      const data=[50,70,91,100].map(x=>{
        const mesh=MeshBuilder.CreateBox(String(x),{size:2},scene);
        mesh.metadata={sourcePack:"outdoor-artifacts"};
        mesh.position.x=x;
        return mesh;
      });
      const visible=()=>{
        scene.incrementRenderId();
        camera.getViewMatrix(true);
        return view.select({data,length:data.length}).data.map((m:typeof data[number])=>m.name);
      };
      assert.deepEqual(visible(),["50","70","91"]);
      camera.position.x=12;
      assert.deepEqual(visible(),["50","70","91","100"]);
    }
    view.release();
  }
});

test("speed requested on follow changes fog only on WebGPU",async t=>{
  const saved=Object.getOwnPropertyDescriptor(globalThis,"location");
  Object.defineProperty(globalThis,"location",{configurable:true,value:new URL("http://localhost/?speed60=1")});
  t.after(()=>{
    if(saved)Object.defineProperty(globalThis,"location",saved);
    else Reflect.deleteProperty(globalThis,"location");
  });
  const {framePriority}:typeof import("../client/frame-priority") =
    await import(new URL("../client/frame-priority.ts?speed-test",import.meta.url).href);
  const engine=new NullEngine(),scene=new Scene(engine);
  t.after(()=>{scene.dispose();engine.dispose();});
  const camera=new FreeCamera("follow",Vector3.Zero(),scene);
  camera.maxZ=1100;
  scene.fogMode=Scene.FOGMODE_EXP;
  assert.equal(framePriority(scene),false);
  if(framePriority(scene))new NearView(scene,camera);
  assert.deepEqual([camera.maxZ,scene.fogMode],[1100,Scene.FOGMODE_EXP]);
  assert.equal(scene.getMeshByName("distant campus"),null);
  Object.defineProperty(engine,"isWebGPU",{value:true,configurable:true});
  assert.equal(framePriority(scene),true);
  camera.name="menu";
  assert.equal(framePriority(scene),false);
  const {NearView:SpeedView} = await import(new URL("../client/frame-priority.ts?speed-test",import.meta.url).href);
  camera.name="follow";
  const view = new SpeedView(scene,camera);
  const mesh = scene.getMeshByName("distant campus");
  assert.ok(mesh);
  view.release();
  assert.equal(mesh.isDisposed(),false);
  assert.deepEqual([scene.fogStart,scene.fogEnd,camera.maxZ],[28,50,54]);
  Reflect.deleteProperty(engine,"isWebGPU");
});
