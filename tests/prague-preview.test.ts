import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { Scene } from "@babylonjs/core/scene";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { flightFragment } from "../client/clear-horizon";
import { createDistantBuildings } from "../client/distant-buildings";
import { setHorizonTreeSeason } from "../client/horizon-tree-season";
import { getTreeSeasonState } from "../shared/tree-season";
import { decodePragueAtlas, pragueRequested, preparePraguePreview } from "../client/prague-preview";

function deferred<T>() {
  let resolve!: (value:T)=>void;
  const promise=new Promise<T>(done=>{ resolve=done; });
  return {resolve,promise};
}

function globalValue(t:TestContext, key:string, value:unknown) {
  const saved=Object.getOwnPropertyDescriptor(globalThis,key);
  Object.defineProperty(globalThis,key,{configurable:true,value});
  t.after(() => {
    if (saved) Object.defineProperty(globalThis,key,saved);
    else Reflect.deleteProperty(globalThis,key);
  });
}

function setup(t:TestContext) {
  const engine=new NullEngine(),scene=new Scene(engine);
  engine.getCaps().maxTextureSize=4096;
  const camera=new FreeCamera("follow",new Vector3(1,2,3),scene);
  camera.maxZ=54;scene.fogEnd=50;scene.activeCamera=camera;
  const mesh=new Mesh("fixture",scene);
  const path={vertexSource:"",fragmentSource:flightFragment(false)};
  const material=new ShaderMaterial("fixture",scene,path,{
    shaderLanguage:ShaderLanguage.WGSL,samplers:["campusMap","flightMap"],
  });
  mesh.material=material;mesh.metadata={};
  t.after(()=>{scene.dispose();engine.dispose();});
  return {mesh,material,scene,engine,camera,path};
}

test("the public game enables Prague by default, local tests only on request",()=>{
  assert.equal(pragueRequested(),false);
  const publicGame = new URL("https://strahov.reomnik.com/");
  assert.ok(pragueRequested(publicGame));
  assert.ok(pragueRequested(new URL("?panorama=1",publicGame)));
  assert.equal(pragueRequested(new URL("?panorama=0",publicGame)),false);
  assert.equal(pragueRequested(new URL("?panorama=1&panorama=1",publicGame)),false);
  assert.equal(pragueRequested(new URL("http://strahov.reomnik.com/?panorama=1")),false);
  for(const name of ["127.0.0.1","localhost","[::1]"]) {
    const url=new URL("http://"+name+":4371/?panorama=1");
    assert.ok(pragueRequested(url));
    for (const search of ["","?skyline=1","?panorama=yes","?panorama=1&panorama=1","?panorama=0&panorama=1"])
      assert.equal(pragueRequested({hostname:name,search}),false);
  }
  for (const hostname of ["localhost.example","127.0.0.2","::1","strahov.reomnik.com"])
    assert.equal(pragueRequested({hostname,search:"?panorama=1"}),false);
});

test("the WebGPU camera path skips other backends, secondary views and disabled public mode", t=>{
  const {scene,engine,camera}=setup(t);
  const http=t.mock.method(globalThis,"fetch",async()=>new Response(null,{status:404}));
  globalValue(t,"location",new URL("http://localhost/?panorama=1"));
  function unchanged() {
    camera.maxZ=54;scene.fogEnd=50;
    const layer=createDistantBuildings(scene,camera);
    const material=layer.material as ShaderMaterial;
    assert.ok(!layer.metadata.praguePreview);
    assert.ok(!JSON.stringify(material.shaderPath).includes("pragueMap"));
    assert.ok(!material.options.samplers.includes("pragueMap"));
    layer.dispose();
  }
  unchanged();
  Object.defineProperty(engine,"isWebGPU",{value:true});
  camera.name="other";unchanged();
  camera.name="follow";
  globalValue(t,"location",new URL("https://strahov.reomnik.com/?panorama=0"));
  unchanged();
  assert.equal(http.mock.callCount(),0);
});

test("one opted-in layer holds readiness until the final shader and disposes its own atlas", async t=>{
  const {scene,mesh,material}=setup(t);
  const ready=material.isReady, initial=scene.textures.length;
  const task=preparePraguePreview(mesh,material,async()=>new Uint8Array(4096*2048*4));
  assert.ok(task);
  assert.equal(preparePraguePreview(mesh,material),undefined);
  assert.equal(scene.getWaitingItemsCount(),1);
  assert.equal(material.isReady(),false);
  await task;
  assert.equal(material.isReady,ready);
  assert.equal(scene.getWaitingItemsCount(),0);
  assert.equal(mesh.metadata.praguePreview.state,"photo");
  assert.deepEqual(material.options.samplers,["campusMap","flightMap","pragueMap"]);
  const source=(material.shaderPath as {fragmentSource:string}).fragmentSource;
  assert.equal(source.match(/var pragueMap:/g)?.length,1);
  assert.ok(source.includes("crownAutumn")&&source.includes("pragueColour"));
  const [photo]=material.getActiveTextures();
  assert.equal(photo.name,"Prague:orthophoto");
  assert.equal(photo.gammaSpace,false);
  assert.equal(photo.wrapU,Texture.CLAMP_ADDRESSMODE);
  assert.equal(photo.wrapV,Texture.CLAMP_ADDRESSMODE);
  assert.equal(photo.anisotropicFilteringLevel,4);
  assert.equal(photo.getInternalTexture()?.generateMipMaps,true);
  assert.equal(photo.getInternalTexture()?.samplingMode,Texture.TRILINEAR_SAMPLINGMODE);
  let disposed=0;
  photo.onDisposeObservable.add(()=>disposed++);
  mesh.dispose();material.dispose();
  assert.equal(disposed,1);
  assert.equal(scene.textures.length,initial);
});

test("a missing, truncated, oversized or unverified file never registers another sampler",async t=>{
  for(const response of [
    new Response(null,{status:404}),new Response("bad file"),
    new Response(new Uint8Array(3_663_839)),new Response(new Uint8Array(3_663_838)),
  ]) {
    const {mesh,material,path,scene}=setup(t);
    const ready=material.isReady;
    const http=t.mock.method(globalThis,"fetch",async()=>response);
    await preparePraguePreview(mesh,material);
    assert.equal(http.mock.callCount(),1);
    const [url,options]=http.mock.calls[0].arguments;
    assert.equal(url,"/prague/aerial/praha.webp");
    assert.equal(options?.redirect,"error");
    assert.equal(options?.mode,"same-origin");
    assert.equal(mesh.metadata.praguePreview.state,"fallback");
    assert.equal(material.shaderPath,path);
    assert.equal(material.isReady,ready);
    assert.equal(scene.getWaitingItemsCount(),0);
    assert.deepEqual(material.options.samplers,["campusMap","flightMap"]);
    http.mock.restore();
  }
});

test("an aborted decoder closes a late bitmap and cannot activate a disposed scene",async t=>{
  const {scene,mesh,material,path}=setup(t);
  const pending=deferred<unknown>();
  let closed=0, signal:AbortSignal|undefined;
  globalValue(t,"createImageBitmap",()=>pending.promise);
  const task=preparePraguePreview(mesh,material,s=>{
    signal=s;
    return decodePragueAtlas(new Uint8Array(2),s);
  });
  const status=mesh.metadata.praguePreview;
  scene.dispose();
  await task;
  assert.ok(signal?.aborted);
  pending.resolve({width:4096,height:2048,close:()=>closed++});
  await Promise.resolve();
  assert.equal(closed,1);
  assert.equal(material.shaderPath,path);
  assert.equal(status.state,"disposed");
});

test("timeout while a decoder is pending restores ordinary readiness before its eventual response",async t=>{
  const {scene,mesh,material,path}=setup(t);
  t.mock.timers.enable({apis:["setTimeout"]});
  const ready=material.isReady;
  const pending=deferred<Uint8Array<ArrayBuffer>>();
  const task=preparePraguePreview(mesh,material,()=>pending.promise);
  t.mock.timers.tick(8_000);
  await task;
  assert.equal(material.isReady,ready);
  assert.equal(scene.getWaitingItemsCount(),0);
  assert.equal(mesh.metadata.praguePreview.state,"fallback");
  pending.resolve(new Uint8Array(0));
  await Promise.resolve();
  assert.equal(material.shaderPath,path);
});

test("a partial material binding releases the image and restores the original material",async t=>{
  const {scene,mesh,material,path}=setup(t);
  const before=scene.textures.length;
  const set=material.setTexture.bind(material);
  t.mock.method(material,"setTexture",(name:string,photo:Texture)=>{
    set(name,photo);
    throw Error("interrupted");
  });
  await preparePraguePreview(mesh,material,async()=>new Uint8Array(4096*2048*4));
  assert.equal(mesh.metadata.praguePreview.state,"fallback");
  assert.equal(material.shaderPath,path);
  assert.deepEqual(material.options.samplers,["campusMap","flightMap"]);
  assert.equal(scene.getWaitingItemsCount(),0);
  assert.equal(scene.textures.length,before);
});

test("the real layer preserves relief and a concurrent winter update when the atlas is unavailable",async t=>{
  const {scene,engine,camera}=setup(t);
  Object.defineProperty(engine,"isWebGPU",{value:true});
  globalValue(t,"location",new URL("http://127.0.0.1/?panorama=1&skyline=1"));
  const response=deferred<Response>();
  const http=t.mock.method(globalThis,"fetch",()=>response.promise);
  const layer=createDistantBuildings(scene,camera);
  const material=layer.material as ShaderMaterial;
  const original=material.shaderPath;
  assert.equal(layer.metadata.praguePreview.state,"loading");
  const winter=getTreeSeasonState(Date.UTC(2026,11,31));
  setHorizonTreeSeason(scene,winter);
  const positions=layer.getVerticesData("position")!.slice();
  const done=new Promise<void>(resolve=>scene.onDataLoadedObservable.addOnce(()=>resolve()));
  response.resolve(new Response(null,{status:404}));
  await done;
  assert.equal(http.mock.callCount(),1);
  assert.equal(layer.metadata.praguePreview.state,"fallback");
  assert.equal(layer.metadata.horizonTreeSeason.revision,winter.revision);
  assert.deepEqual(layer.getVerticesData("position"),positions);
  assert.equal(material.shaderPath,original);
  assert.equal(material.getActiveTextures().length,2);
});

// Exercise the real packaged bytes when the atlas is supplied to the test.
const atlas=process.env.STRAHOV_PRAGUE_ATLAS_TEST;
if (atlas) test("the pinned local WebP passes the complete opt-in, digest and sampler path", async t=>{
  const {scene,engine,camera}=setup(t);
  const bytes=await readFile(atlas);
  Object.defineProperty(engine,"isWebGPU",{value:true});
  globalValue(t,"location",new URL("http://127.0.0.1/?panorama=1&skyline=1"));
  const http=t.mock.method(globalThis,"fetch",async()=>new Response(bytes));
  let closed=0;
  globalValue(t,"createImageBitmap",async(blob:Blob,options:ImageBitmapOptions)=>{
    assert.equal(blob.type,"image/webp");
    assert.deepEqual(new Uint8Array(await blob.arrayBuffer()),new Uint8Array(bytes));
    assert.equal(options.colorSpaceConversion,"none");
    return {width:4096,height:2048,close(){closed++;}};
  });
  globalValue(t,"OffscreenCanvas",class {
    getContext(){return {drawImage(){},getImageData(){return {data:new Uint8ClampedArray(4096*2048*4)};}};}
  });
  const layer=createDistantBuildings(scene,camera);
  const done=new Promise<void>(resolve=>scene.onDataLoadedObservable.addOnce(()=>resolve()));
  setHorizonTreeSeason(scene,getTreeSeasonState(Date.UTC(2026,11,31)));
  const winter=layer.getVerticesData("position")!.slice();
  await done;
  assert.equal(layer.metadata.praguePreview.state,"photo");
  assert.equal(closed,1);
  assert.equal(http.mock.callCount(),1);
  assert.equal(layer.material!.getActiveTextures().length,3);
  assert.deepEqual(layer.getVerticesData("position"),winter);
});
