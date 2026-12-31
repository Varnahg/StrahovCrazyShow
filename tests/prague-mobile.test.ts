import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { decodePragueAtlas } from "../client/prague-preview";
import { createPragueTexture } from "../client/join-panorama";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";

test("the published WebP and its attribution are both in the deployment tree",async()=>{
  const data=await readFile("public/prague/aerial/praha.webp");
  assert.equal(createHash("sha256").update(data).digest("hex"),"588ca63de4bed9f27386231201e554b979f7c9903cf787f7cd83f9ee458f9496");
  assert.equal(data.readUInt32LE(4)+8,data.length);
  const notes=await readFile("public/prague/credits.txt","utf8");
  for (const mark of ["IPR Praha","ČÚZK","creativecommons.org/licenses/by/4.0/"]) assert.ok(notes.includes(mark));
});

test("mobile uses a quarter-size RGBA buffer and keeps native map proportions",async()=>{
  const engine=new NullEngine(),scene=new Scene(engine);
  const bitmap=Object.getOwnPropertyDescriptor(globalThis,"createImageBitmap");
  const canvas=Object.getOwnPropertyDescriptor(globalThis,"OffscreenCanvas");
  let closed=false;
  try {
    Object.defineProperty(globalThis,"createImageBitmap",{configurable:true,value:async()=>({
      width:4096,height:2048,close(){closed=true;}
    })});
    Object.defineProperty(globalThis,"OffscreenCanvas",{configurable:true,value:class {
      constructor(w:number,h:number){assert.equal(w,2048);assert.equal(h,1024);}
      getContext(){return {
        drawImage(_:unknown,x:number,y:number,w:number,h:number){assert.deepEqual([x,y,w,h],[0,0,2048,1024]);},
        getImageData(){return {data:new Uint8ClampedArray(2048*1024*4)};}
      };}
    }});
    const buffer=await decodePragueAtlas(new Uint8Array(1),new AbortController().signal,true);
    assert.ok(closed);
    assert.equal(buffer.byteLength,8*1024**2);
    engine.getCaps().maxTextureSize=2048;
    const texture=createPragueTexture(scene,buffer,true);
    assert.equal(texture.getSize().width,2048);
    assert.equal(texture.getSize().height,1024);
    assert.throws(()=>createPragueTexture(scene,buffer,false));
    texture.dispose();
  } finally {
    if(bitmap)Object.defineProperty(globalThis,"createImageBitmap",bitmap);
    else Reflect.deleteProperty(globalThis,"createImageBitmap");
    if(canvas)Object.defineProperty(globalThis,"OffscreenCanvas",canvas);
    else Reflect.deleteProperty(globalThis,"OffscreenCanvas");
    scene.dispose();engine.dispose();
  }
});
