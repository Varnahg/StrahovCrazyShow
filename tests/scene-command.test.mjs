import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { beginRun,rememberDraw,tryDraw } from "../client/static-command.mjs";
import { sceneCommandPlugin } from "../scripts/performance/scene-command-plugin.mjs";

function setup() {
  const end=[],dispose=[],events=[];
  const camera={renderPassId:3};
  const scene={getRenderId:()=>9,_isInIntermediateRendering:()=>false,isCachedMaterialInvalid:()=>false,
    onAfterDrawPhaseObservable:{add:f=>end.push(f)},onDisposeObservable:{addOnce:f=>dispose.push(f)},
    _activeIndices:{addCount:n=>events.push(["count",n])}};
  const effect={shaderLanguage:1,isReady:()=>true,
    _pipelineContext:{shaderProcessingContext:{attributeNamesFromEffect:["position","normal"]}}};
  const material={_storeEffectOnSubMeshes:true,fillMode:0,alpha:1,getClassName:()=>"PBRMaterial"};
  const context={updateId:2},draw={};
  const pass={setIndexBuffer:(...args)=>events.push(["index",...args]),setVertexBuffer:(...args)=>events.push(["vertex",...args])};
  const engine={isWebGPU:true,compatibilityMode:true,getColorWrite:()=>true,currentRenderPassId:3,
    _currentDrawContext:draw,_currentEffect:effect,_currentMaterialContext:context,_currentRenderPass:pass};
  const light={};
  const vb=name=>({effectiveBuffer:{underlyingResource:name},_validOffsetRange:true,hashCode:13,
    getIsInstanced:()=>false,effectiveByteOffset:0,effectiveByteStride:12});
  class Part {
    constructor(name) {
      this.metadata={cadBuilding:"b06"};
      this.material=material;
      this._internalMeshDataInfo={}; this._internalAbstractMeshDataInfo={}; this._instanceDataStorage={};
      this.lightSources=[light]; this.visibility=1; this.isVisible=true;
      this.worldMatrixFromCache={m:new Float32Array(16),updateFlag:1};
      const data={position:vb(name+"-p"),normal:vb(name+"-n")};
      this.geometry={getVertexBuffers:()=>data,getIndexBuffer:()=>({underlyingResource:name+"-i",is32Bits:true})};
      this.sub={getMesh:()=>this,getRenderingMesh:()=>this,indexCount:9,
        _drawWrapper:{effect,drawContext:draw,materialContext:context,defines:{isDirty:false},_wasPreviouslyReady:true}};
    }
    getMaterialForRenderPass(){return null;}
    isDisposed(){return false;}
    isEnabled(){return true;}
    _draw(sub,mode,n,range) {
      assert.equal(engine._scsPass,pass);
      events.push(["draw",range??sub.indexCount]);
    }
  }
  const head=new Part("a"),part=new Part("b");
  engine._cacheRenderPipeline={vertexBuffers:Object.values(head.geometry.getVertexBuffers())};
  const run=beginRun(scene,engine,camera);
  const bind=()=>rememberDraw(run,scene,engine,head,head.sub,material,head.sub._drawWrapper);
  const submit=range=>tryDraw(run,scene,engine,part,part.sub,range);
  bind();
  return {scene,engine,camera,part,head,run,bind,submit,events,end,dispose};
}

test("an adjacent matching world uses its own vertex/index resources and exact range",()=>{
  const {events,engine,submit,part}=setup();
  assert.equal(submit(18),true);
  assert.deepEqual(events,[["index","b-i","uint32",0],["vertex",0,"b-p",0],["vertex",1,"b-n",0],["draw",18],["count",18]]);
  assert.equal(engine._scsPass,null);
  assert.equal(part._internalMeshDataInfo._effectiveMaterial,part.material);
});

test("incompatible inputs interrupt the run before recording any commands",()=>{
  for (const change of [
    ({part})=>part.worldMatrixFromCache.m[12]=2, ({head})=>head.worldMatrixFromCache.updateFlag++,
    ({part})=>part.material={}, ({part})=>part.lightSources[0]={}, ({part})=>part.hasInstances=true,
    ({part})=>part.geometry.getVertexBuffers().position.effectiveByteStride=16,
    ({part})=>part.sub._drawWrapper.defines.isDirty=true, ({part})=>part.metadata.cadEntrySlice=true,
    ({part})=>part._internalMeshDataInfo._onBeforeBindObservable={hasObservers:()=>true},
    ({engine})=>engine._currentMaterialContext.updateId++, ({engine})=>engine._currentRenderPass={},
    ({engine})=>engine._currentEffect={}, ({scene})=>scene.getRenderId=()=>10
  ]) {
    const f=setup(); change(f);
    assert.equal(f.submit(),false);
    assert.equal(f.run.head,null);
    assert.deepEqual(f.events,[]);
  }
});

test("depth, end of pass, errors and disposal cannot carry state into a later draw",()=>{
  const f=setup();
  f.engine.getColorWrite=()=>false;
  assert.equal(beginRun(f.scene,f.engine,f.camera),null);
  f.engine.getColorWrite=()=>true;
  assert(!f.submit());
  f.bind();
  f.end[0]();
  assert(!f.submit());
  f.bind();
  f.engine._currentRenderPass.setVertexBuffer=()=>{throw Error("cancel");};
  assert.throws(f.submit,/cancel/);
  assert.equal(f.run.head,null);
  f.dispose[0]();
  assert.notEqual(beginRun(f.scene,f.engine,f.camera),f.run);
});

function outdoor() {
  const f=setup(), {part,head,engine,scene,run,events}=f;
  for(const item of [part,head]) {
    item.metadata={sourcePack:"outdoor-artifacts"};
    item.material.metadata={sourcePack:"outdoor-artifacts"};
    const world=item.worldMatrixFromCache.m;
    world[0]=world[5]=world[10]=world[15]=1;
  }
  const binding=(name)=>({buffers:{Mesh:name},setBuffer(k,v){this.buffers[k]=v;}});
  const shader=head.sub._drawWrapper.effect;
  shader._pipelineContext.shaderProcessingContext.bufferNames=["Scene","Mesh","Light0","LeftOver"];
  const initial=binding("original");
  Object.assign(initial.buffers,{Scene:"scene1",Light0:"light1",LeftOver:"ubo1"});
  head.sub._drawWrapper.drawContext=engine._currentDrawContext=initial;
  const wrapper=part.sub._drawWrapper;
  wrapper.drawContext=binding("old");
  part.worldMatrixFromCache.m[12]=4;
  const meshUbo={useUbo:true,getBuffer:()=>"mesh2",bindToEffect(effect,name){
    assert.equal(effect,shader);assert.equal(name,"Mesh");
  }};
  part.getMeshUniformBuffer=()=>meshUbo;
  part.transferToEffect=m=>events.push(["transfer",m.m[12]]);
  engine.enableEffect=w=>engine._currentDrawContext=w.drawContext;
  engine._cacheBindGroups={getBindGroups:(pipeline,draw)=>[draw.buffers.Mesh,draw.buffers.LeftOver]};
  engine._currentRenderPass.setBindGroup=(i,group)=>events.push(["group",i,group]);
  f.bind();
  return {...f,wrapper,meshUbo,initial,draw:()=>tryDraw(run,scene,engine,part,part.sub,undefined,true)};
}

test("translated outdoor geometry uses its own live matrix and shares only non-mesh inputs",()=>{
  const f=outdoor();
  assert.equal(f.draw(),true);
  assert.deepEqual(f.events.slice(0,3),[["transfer",4],["group",0,"mesh2"],["group",1,"ubo1"]]);
  assert.deepEqual(f.wrapper.drawContext.buffers,{Scene:"scene1",Light0:"light1",LeftOver:"ubo1",Mesh:"mesh2"});
  assert.equal(f.initial.buffers.Mesh,"original");
  assert.equal(f.run.head,f.part);
  assert.equal(f.run.draw,f.wrapper.drawContext);
  f.part.worldMatrixFromCache.m[12]=7;
  f.part.worldMatrixFromCache.updateFlag++;
  f.initial.buffers.Light0="changed";
  f.engine._currentDrawContext=f.initial;
  f.bind();
  assert.equal(f.draw(),true);
  assert.equal(f.wrapper.drawContext.buffers.Light0,"changed");
  assert.deepEqual(f.events.filter(a=>a[0]==="transfer"),[["transfer",4],["transfer",7]]);
});

test("only translations of supported outdoor draws may reuse material state",()=>{
  for (const change of [
    f=>f.part.worldMatrixFromCache.m[0]=-1, f=>f.part.worldMatrixFromCache.m[4]=1,
    f=>f.part.metadata.sourcePack="elsewhere", f=>f.part.lightSources=[],
    f=>f.scene.needsPreviousWorldMatrices=true,f=>f.wrapper.defines.PREPASS=true,
    f=>f.meshUbo.useUbo=false,f=>f.wrapper.drawContext.useInstancing=true,
    f=>f.wrapper.effect._pipelineContext.shaderProcessingContext.bufferNames=["Scene"],
    f=>f.wrapper.effect.onBind=()=>{throw Error("unexpected bind");},
  ]) {
    const f=outdoor();
    change(f);
    assert.equal(f.draw(),false);
    assert.deepEqual(f.events,[]);
    assert.equal(f.run.head,null);
  }
  const f=outdoor();
  assert.equal(f.submit(),false,"translation requires a separate opt-in");
});

test("the optional adapter checks both pinned engine sources and gates the feature locally",async()=>{
  const plugin=sceneCommandPlugin();
  assert.throws(()=>plugin.buildEnd(),/Incomplete/);
  for(const name of ["Meshes/mesh.pure.js","Engines/webgpuEngine.pure.js"]) {
    const id=import.meta.resolve("@babylonjs/core/"+name);
    const original=await readFile(new URL(id),"utf8");
    assert.throws(()=>plugin.transform(original+" ",id),/Unexpected/);
    const code=plugin.transform(original,id);
    if(name.startsWith("Meshes")) assert.match(code,/getAll\("fastDraw"\)/);
    assert.doesNotMatch(code,/globalThis.command/);
    assert.match(code,/_scsPass|tryDraw/);
  }
  plugin.buildEnd();
  const mesh=import.meta.resolve("@babylonjs/core/Meshes/mesh.pure.js");
  const text=await readFile(new URL(mesh),"utf8");
  assert.match(sceneCommandPlugin(false,true).transform(text,mesh),/getAll\("fastWorld"\)/);
  assert.doesNotMatch(sceneCommandPlugin().transform(text,mesh),/fastWorld/);
});
