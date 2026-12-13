import { readFileSync } from "node:fs";
import ts from "typescript";
import { runInNewContext } from "node:vm";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Scene } from "@babylonjs/core/scene";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { installStaticDrawBatches } from "../client/static-draw-batches";
import { logicalPackedSource, packedRangeSelectors } from "../client/static-packed-ranges.mjs";

class Driver extends NullEngine {
  override get isWebGPU() { return true; }
}
function setup(t: TestContext, compatibility=true, snapshot=false) {
  const engine=new Driver();
  Object.defineProperties(engine,{compatibilityMode:{value:compatibility},snapshotRendering:{value:snapshot}});
  const scene=new Scene(engine);
  const camera = new FreeCamera("camera",new Vector3(0,0,-5),scene);
  scene.activeCamera=camera;
  engine.currentRenderPassId=camera.renderPassId;
  const material=new StandardMaterial("plaster",scene);
  const sources=[0,1,2,3,4,5].map(i=>{
    const mesh=new Mesh("facade-"+i,scene);
    const x=i*20+.123456789;
    mesh.setVerticesData("position",[x,0,0,x+1,0,0,x,1,0]);
    mesh.setVerticesData("normal",[0,0,1,0,0,1,0,0,1]);
    mesh.setVerticesData("uv",[0,0,1,0,0,1]);
    mesh.setIndices([0,2,1]);
    mesh.metadata=i===3 ? {sourcePack:"architecture-reality",lod:"near"} : i>3 ?
      {buildingFoundation:true} : {sourcePack:"architecture-reality",lod:"far"};
    mesh.material=material;
    mesh.isPickable=false;
    mesh.parent=new TransformNode("house-"+i,scene);
    mesh.computeWorldMatrix(true);
    return mesh;
  });
  t.after(()=>{scene.dispose();engine.dispose();});
  return {scene,material,engine,sources,camera};
}

test("sharing preserves local streams, double precision bounds and per-owner culling and edits",t=>{
  const {scene,sources}=setup(t);
  const originals=sources.map(m=>({geometry:m.geometry!,bounds:m.getBoundingInfo().boundingBox.minimum.asArray(),
    world:m.getWorldMatrix().asArray().slice(),positions:Float32Array.from(m.getVerticesData("position")!)}));
  const reg=installStaticDrawBatches(scene)!;
  assert.equal(reg.sources.size,5);
  assert.equal(installStaticDrawBatches(scene),null);
  for (const [i,m] of sources.entries()) {
    const view=logicalPackedSource(m), old=originals[i];
    if (i===3) { assert.equal(view,null); assert.equal(m.geometry,old.geometry); continue; }
    assert.ok(view);
    assert.ok(old.geometry.isDisposed());
    assert.deepEqual(view.vertexData("position"),old.positions);
    assert.deepEqual([...view.groupIndices].map(n=>n-view.baseVertex),[0,2,1]);
    assert.deepEqual(m.getBoundingInfo().minimum.asArray(),old.bounds);
    assert.deepEqual(m.getWorldMatrix().asArray(),old.world);
    assert.equal(m.subMeshes.length,1);
    assert.equal(m.subMeshes[0].indexCount,3);
  }
  sources[1].makeGeometryUnique();
  assert.equal(logicalPackedSource(sources[1]),null);
  assert.deepEqual([...sources[1].getIndices()!],[0,2,1]);
  assert.equal(reg.sources.size,4);
  sources[2].dispose();
  assert.equal(reg.sources.size,3);
  assert.ok(logicalPackedSource(sources[0]));
  scene.dispose();
  assert.equal(reg.sources.size,0);
  assert.equal(reg.packed.size,0);
});

test("only consecutive, ready, unchanged owners can share a color draw",t=>{
  const {scene,sources,engine,camera,material}=setup(t);
  const select=packedRangeSelectors(scene,Object.assign(()=>0,{getIndexedRangeEnd:(_s:unknown,i:number)=>i})).select;
  const reg=installStaticDrawBatches(scene)!;
  const list=sources.slice(0,3).map(m=>reg.sources.get(m)!.sub);
  assert.equal(select(list,0),0);
  const effect={shaderLanguage:ShaderLanguage.WGSL,isReady:()=>true};
  let dirty=false;
  for(const [i,sub] of list.entries())
    t.mock.method(sub,"_getDrawWrapper",()=>({_wasPreviouslyReady:true,effect,defines:{isDirty:dirty&&i===1},setEffect(){}}));
  assert.equal(select(list,0),2);
  assert.equal(select([list[0],list[2]],0),0);
  dirty=true; assert.equal(select(list,0),0); dirty=false;
  const middle=sources[1],root=middle.parent as TransformNode;
  middle.setEnabled(false);assert.equal(select(list,0),0);middle.setEnabled(true);
  root.position.x=2;middle.computeWorldMatrix(true);assert.equal(select(list,0),0);
  root.position.x=0;middle.computeWorldMatrix(true);assert.equal(select(list,0),2);
  middle.receiveShadows=true;assert.equal(select(list,0),0);middle.receiveShadows=false;
  const replacement=new StandardMaterial("different",scene);
  for (const m of sources)m.material=replacement;
  assert.equal(select(list,0),0);
  for (const m of sources)m.material=material;
  const observer=middle.onBeforeDrawObservable.add(()=>{});
  assert.equal(select(list,0),0);
  middle.onBeforeDrawObservable.remove(observer);
  const pbr=new PBRMaterial("converted",scene);
  for (const m of sources)m.material=pbr;
  assert.equal(select(list,0),2);
  engine.currentRenderPassId=camera.renderPassId+1;
  assert.equal(select(list,0),0);
});

test("native bundles, snapshots, unrelated and mutable geometry stay independent",t=>{
  for (const [cm,snapshot] of [[false,false],[true,true]]) {
    const {scene}=setup(t,cm,snapshot);
    assert.equal(installStaticDrawBatches(scene),null);
  }
  const {scene,sources}=setup(t);
  sources[0].markVerticesDataAsUpdatable("position",true);
  sources[1].isPickable=true;
  sources[2].metadata={sourcePack:"other",lod:"far"};
  sources[4].setIndices([0,1,8]);
  assert.equal(installStaticDrawBatches(scene),null);
  assert.ok(sources.every(m=>!logicalPackedSource(m)));
});

test("the actual Game opt-in leaves detailed per-mesh profiles on individual owners",()=>{
  const text=readFileSync(new URL("../client/game.ts", import.meta.url),"utf8");
  const source=ts.createSourceFile("game.ts",text,ts.ScriptTarget.Latest,true);
  const game=source.statements.find((s):s is ts.ClassDeclaration=>ts.isClassDeclaration(s)&&s.name?.text==="Game")!;
  const ctor=game.members.find(ts.isConstructorDeclaration)!;
  const guard=ctor.body!.statements.find(n=>ts.isIfStatement(n)&&n.expression.getText(source).includes('"drawBatches"'))!;
  const code=ts.transpileModule("function check(){"+guard.getText(source)+"} check.call(current);",
    {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const run=(loopback:boolean,query:string,current:object={})=>{
    const report:{enabled:boolean;perMesh:boolean}[]=[];
    let installs=0;
    runInNewContext(code,{current,loopback,meshDrawParams:new URLSearchParams(query),
      installStaticDrawBatches:()=>{installs++;return {stats:{groups:2}};},
      sessionDiagnostics:{event:(type:string,data:typeof report[number])=>{
        assert.equal(type,"building-draw-batches");report.push(data);
      }}});
    return [installs,report[0]?.enabled,report[0]?.perMesh];
  };
  assert.deepEqual(run(true,"drawBatches=1"),[1,true,false]);
  assert.deepEqual(run(true,"drawBatches=1&profileSceneTriangles=1"),[0,false,true]);
  assert.deepEqual(run(true,"drawBatches=1",{meshDrawMode:"moving"}),[0,false,true]);
  assert.deepEqual(run(true,"drawBatches=1",{productionMeshTrace:{}}),[0,false,true]);
  assert.deepEqual(run(true,"drawBatches=1&drawBatches=1"),[0,undefined,undefined]);
  assert.deepEqual(run(false,"drawBatches=1"),[0,undefined,undefined]);
  assert.deepEqual(run(true,""),[0,undefined,undefined]);
});
