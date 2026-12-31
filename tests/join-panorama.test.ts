import test from "node:test";
import assert from "node:assert/strict";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { HorizonAtlas,clearFragment,flightFragment } from "../client/clear-horizon";
import { createPragueTexture,panoramaFragment,pragueCredits,pragueUV } from "../client/join-panorama";
import { distantGeometry } from "../client/distant-buildings";
import relief from "../shared/data/clearview-relief.json";
import coverage from "../shared/data/campus-coverage.json";

test("the two atlas halves are north up, registered at texel edges in the DMR frame",()=>{
  assert.deepEqual(relief.origin,coverage.origin);
  assert.deepEqual(pragueUV(0,0,false),[.25,.5]);
  assert.deepEqual(pragueUV(0,0,true),[.75,.5]);
  assert.deepEqual(pragueUV(-2048,-2048,false),[0,0]);
  assert.deepEqual(pragueUV(10240,10240,true),[1,1]);
  const {lon,lat}=coverage.origin;
  for(const [north,east,outer] of [
    [50.09088583,14.40047861,false],[50.0864092,14.4119353,false],[50.0833914,14.3261983,true],
  ] as const){
    const x=(east-lon)*111320*Math.cos(lat*Math.PI/180),z=(lat-north)*111320;
    const [u,v]=pragueUV(x,z,outer);
    assert(v>0 && v<.5 && (outer ? u>.5 && u<.75 : u>.25 && u<.5));
  }
  assert.match(pragueCredits,/datový podklad © IPR Praha.*ČÚZK.*creativecommons\.org/);
});

test("all 16 actual relief loops fit the outer map with a gutter",()=>{
  const data=distantGeometry(new HorizonAtlas());
  const p=data.positions!,uv=data.uvs!;
  let samples=0;
  for(let i=0;i<p.length/3;i++){
    if (uv[i*2]!==-6)continue;
    const [u,v]=pragueUV(p[3*i],p[3*i+2],true);
    assert(u>.505 && u<.995 && v>.01 && v<.99);
    samples++;
  }
  assert.equal(samples,16*408);
});

test("only external relief is tinted, with gradients before discard, preserving both depth and haze",()=>{
  for (const haze of [false,true]){
    const base=flightFragment(haze),code=panoramaFragment(base);
    assert(code.includes("u > -6.5") && code.includes("u < -5.5"));
    assert(code.indexOf("dpdx(site.xz)")<code.indexOf("discard;"));
    assert(code.includes("textureSampleGrad(pragueMap"));
    assert.equal(code.slice(code.indexOf("#ifdef FOG",code.indexOf("tint = mix(tint,aerial"))),
      base.slice(base.lastIndexOf("#ifdef FOG")));
    const depth=(s:string)=>s.slice(s.indexOf("let r = max(0., d - handoff)"),s.indexOf("let sky = uniforms.horizon;"));
    assert(depth(base).includes("fragDepth"));
    assert.equal(depth(code),depth(base));
    assert.throws(()=>panoramaFragment(code));
  }
  assert.throws(()=>panoramaFragment(clearFragment));
});

test("wrong atlas sizes and limited devices fail before any texture allocation",t=>{
  const engine=new NullEngine(),scene=new Scene(engine);
  t.after(()=>{scene.dispose();engine.dispose();});
  const before=scene.textures.length;
  assert.throws(()=>createPragueTexture(scene,new Uint8Array(0)));
  assert.throws(()=>createPragueTexture(scene,new Uint8Array(4096*2048*4)));
  assert.equal(scene.textures.length,before);
});
