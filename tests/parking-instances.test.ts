import "./fixtures/scene-fast/install.mjs";
import test from "node:test";
import assert from "node:assert/strict";

test("parked instances preserve membership, wheel and ancestor changes, mirroring and native fallback", async t=>{
  // Static ESM graphs are fetched before install.mjs can register the hook.
  const { Scene }=await import("@babylonjs/core/scene");
  const { NullEngine }=await import("@babylonjs/core/Engines/nullEngine");
  const { MeshBuilder }=await import("@babylonjs/core/Meshes/meshBuilder");
  const { TransformNode }=await import("@babylonjs/core/Meshes/transformNode");
  await import("@babylonjs/core/Meshes/instancedMesh");
  const { Vector3 }=await import("@babylonjs/core/Maths/math.vector");
  const { StandardMaterial }=await import("@babylonjs/core/Materials/standardMaterial");
  const { FreeCamera }=await import("@babylonjs/core/Cameras/freeCamera");
  const { SceneObjectBudget }=await import("../client/scene-object-budget");
  await import("../client/render-shaders");
  const engine=new NullEngine(),scene=new Scene(engine);
  const camera=new FreeCamera("follow",Vector3.Zero(),scene);
  scene.activeCamera=camera;
  const source=MeshBuilder.CreateBox("source",{},scene);
  const material=new StandardMaterial("solid",scene);
  material.disableLighting=true;
  source.material=material;
  source.isVisible=false;
  source.metadata={assetId:"campus-hatchback",lod:"budget"};
  const root=new TransformNode("car",scene), pivot=new TransformNode("wheel",scene);
  root.position.z=10;
  pivot.parent=root;
  pivot.position.x=.5;
  const parts=[root,pivot,pivot].map((node,i)=>{
    const part=source.createInstance("p"+i);
    part.metadata={kind:"vehicle-part"};
    part.isVisible=true;
    part.parent=node;
    return part;
  });
  const budget=new SceneObjectBudget(scene,camera,()=>undefined);
  const state=globalThis as typeof globalThis & {carArm?:boolean;carHits?:number;selectionTrial?:boolean};
  const original=state.carArm;
  t.after(()=>{state.carArm=original;budget.dispose();scene.dispose();engine.dispose();});
  await scene.whenReadyAsync();
  scene.render(); // first visit creates Babylon's LOD records
  function sample(trial:boolean) {
    state.carArm=trial;
    state.carHits=0;
    scene.render();
    const active=scene.getActiveMeshes();
    return {hits:state.carHits,frame:{
      active:active.data.slice(0,active.length).map(x=>x.name),
      vertices:scene.getTotalVertices(),cost:budget.stats.estimatedTriangles,
      worlds:parts.map(p=>Array.from(p.worldMatrixFromCache.m)),
      regular:parts.map(p=>p._internalAbstractMeshDataInfo._actAsRegularMesh),
      bounds:parts.map(p=>p.getBoundingInfo().boundingSphere.centerWorld.asArray())
    }};
  }
  function check(visible:number,expectedHits=3) {
    const fast=sample(true), normal=sample(false);
    assert.deepEqual(fast.frame,normal.frame);
    assert.equal(fast.frame.active.length,visible);
    assert.equal(fast.frame.cost,visible*12);
    assert.equal(state.selectionTrial,true);
    assert.equal(fast.hits,expectedHits);
    return fast.frame;
  }
  const start=check(3);
  pivot.rotation.x=1.3;
  root.position.x=1;
  assert.notDeepEqual(check(3).worlds,start.worlds);
  parts[1].scaling.x=-1;
  check(3);
  parts[1].isVisible=false;
  check(2);
  root.position.x=50;
  check(0);
  root.position.x=0;
  parts[1].isVisible=true;
  parts[1].scaling.x=1;
  check(3);
  camera.position.z=20;
  check(0);
  camera.position.z=0;
  source.addLODLevel(100,null);
  check(3,0);
  scene.customLODSelector=m=>m.getLOD(camera);
  check(3,0);
});
