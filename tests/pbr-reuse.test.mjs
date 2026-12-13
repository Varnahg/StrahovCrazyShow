import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { requested, reusePbr } from "../client/pbr-reuse.mjs";
import { pbrBindings, pbrReusePlugin } from "../scripts/performance/pbr-reuse-plugin.mjs";

test("only explicit local PBR opt-in reaches the experiment",()=>{
  assert.equal(requested(new URL("http://127.0.0.1:4334/?pbrReuse=1")),true);
  for (const url of ["https://example.org/?pbrReuse=1","http://localhost/","http://127.0.0.1/?pbrReuse=1&pbrReuse=1"])
    assert.equal(requested(new URL(url)),false);
  assert.equal(requested(undefined),false);
});

test("only a matching camera and all valid light slots in the same pass can share PBR inputs",()=>{
  const makeLight=()=>{const b={};return {_renderId:4,_uniformBuffer:{getBuffer:()=>b}};};
  const a=makeLight(), b=makeLight(), state={};
  const scene={getRenderId:()=>4,activeCamera:{renderPassId:2},_isInIntermediateRendering:()=>false,lightsEnabled:true,fogEnabled:true};
  const material={_maxSimultaneousLights:4,alpha:1,_uniformBuffer:{useUbo:false}};
  const mesh={receiveShadows:true,applyFog:true,lightSources:[a,b]};
  const effect={},defines={SPECULARTERM:true};
  const buffers={Light0:a._uniformBuffer.getBuffer(),Light1:b._uniformBuffer.getBuffer()};
  const engine={isWebGPU:true,compatibilityMode:true,currentRenderPassId:2,_currentMaterialContext:{updateId:1},_currentDrawContext:{buffers}};
  const call=(rebind=false)=>reusePbr(state,material,mesh,effect,scene,engine,defines,rebind);
  assert(!call() && call());
  assert(!call(true));
  for (const [object,key,value] of [
    [engine,"isWebGPU",false],[engine,"snapshotRendering",true],[engine,"currentRenderPassId",3],
    [scene,"_isInIntermediateRendering",()=>true],[scene,"activeCamera",{renderPassId:2}],
    [engine._currentMaterialContext,"updateId",2],[a,"_renderId",5],[mesh,"skeleton",{}],
    [mesh,"receiveShadows",false],[mesh,"lightSources",[b,a]],[buffers,"Light1",{}],
    [defines,"SPECULARTERM",false],[defines,"NUM_MORPH_INFLUENCERS",2],[defines,"PREPASS",true],
    [material,"isFrozen",true],[material,"alpha",.4],[material,"_onBindObservable",{hasObservers:()=>true}],
  ]) {
    const saved=object[key];
    object[key]=value;
    assert.equal(call(),false,key);
    object[key]=saved;
    call();
    assert.equal(call(),true,key);
  }
  for (const size of [1,3,4]) {
    mesh.lightSources=Array.from({length:size},makeLight);
    for (const [i,light] of mesh.lightSources.entries())
      buffers["Light"+i]=light._uniformBuffer.getBuffer();
    assert(!call() && call());
    buffers["Light"+(size-1)]={};
    assert(!call());
  }
});

test("the optional build plugin checks Babylon identity and retains all non-target operations",async()=>{
  const id=import.meta.resolve("@babylonjs/core/Materials/PBR/pbrBaseMaterial.pure.js");
  const source=await readFile(new URL(id),"utf8");
  const plugin=pbrReusePlugin();
  assert.throws(()=>plugin.buildEnd(),/not found/);
  assert.equal(plugin.transform("untouched","some-other.js"),undefined);
  assert.throws(()=>pbrBindings(source+" "),/Unexpected/);
  const transformed=plugin.transform(source,id);
  plugin.buildEnd();
  assert.match(transformed,/else if .*scene\.lightsEnabled/);
  assert.match(transformed,/if \(!scsReuse\) BindFogParameters/);
  assert.doesNotMatch(transformed,/globalThis.pbrFrame/);
  assert.match(pbrBindings(source,true),/globalThis.arm==="B" \? localPbrState\(scene\) : null/);
  for (const method of ["this._afterBind(","this._imageProcessingConfiguration.bind(","BindBonesParameters(","mesh.transferToEffect(","ubo.update("])
    assert.equal(transformed.split(method).length,source.split(method).length,method);
});
