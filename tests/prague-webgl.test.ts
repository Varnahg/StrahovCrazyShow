import test from "node:test";
import assert from "node:assert/strict";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { pragueFragment, pragueRelief, createPragueWebGL } from "../client/prague-webgl";
import { TERRAIN_COVERAGE } from "../shared/world";

test("the outer ridge at sunset remains in front of the sky on a 24-bit WebGL depth buffer",()=>{
  assert.ok(pragueFragment.includes("float span = farPlane * .18;"));
  assert.ok(pragueFragment.includes("clip.z / clip.w,0.,.999999)"));
  const max=(1<<24)-1, sky=Math.round(.9999995*max), near=.08, far=1100;
  const depth=(z:number,span:number)=>{
    const excess=Math.max(z-.8*far,0);
    const d=Math.min(z,.8*far)+span*excess/(span+excess);
    return Math.round(Math.fround(far/(far-near)*(1-near/d))*max);
  };
  assert.ok(depth(9989.23,220)>sky);
  let last=0;
  for(const z of [1,68,87,880,881,1040,1820,5320,9989.23,15000]){
    const value=depth(z,198);
    if(z<=880)assert.equal(value,depth(z,220));
    assert.ok(value>=last && value<sky);
    last=value;
  }
});

test("the WebGL2 shell includes only the real external terrain without any duplicate campus",()=>{
  const shell=pragueRelief();
  const p=shell.positions!, uv=shell.uvs!, faces=shell.indices!, c=TERRAIN_COVERAGE;
  assert.ok(faces.length / 3 <= 14000);
  assert.deepEqual(new Set(uv.filter((_,i)=>!(i%2))),new Set([-6,-7]));
  for(let i=0;i<faces.length;i+=3) {
    const xyz=[faces[i],faces[i+1],faces[i+2]];
    const sameSide = xyz.every(j=>p[j*3]<=c.minX) || xyz.every(j=>p[j*3]>=c.maxX) ||
      xyz.every(j=>p[j*3+2]<=c.minZ) || xyz.every(j=>p[j*3+2]>=c.maxZ);
    assert.ok(sameSide,"triangle cannot straddle original terrain");
  }
});

test("photo failure preserves native full-range WebGL camera, budget and original scene",async t=>{
  const engine=new NullEngine(), scene=new Scene(engine);
  const camera=new FreeCamera("follow",new Vector3(1,2,3),scene);
  const previous=Object.getOwnPropertyDescriptor(globalThis,"location");
  t.after(()=>{
    scene.dispose();engine.dispose();
    if(previous)Object.defineProperty(globalThis,"location",previous);else Reflect.deleteProperty(globalThis,"location");
  });
  const url=new URL("https://strahov.reomnik.com/?panorama=0");
  Object.defineProperty(globalThis,"location",{value:url,configurable:true});
  Object.defineProperty(engine,"webGLVersion",{value:2});
  Object.assign(engine.getCaps(),{maxTextureSize:2048,highPrecisionShaderSupported:true});
  scene.useRightHandedSystem=true;
  scene.fogMode=Scene.FOGMODE_EXP;
  scene.activeCamera=camera;
  camera.maxZ=1100;
  const request=t.mock.method(globalThis,"fetch",async()=>new Response(null,{status:404}));
  assert.equal(createPragueWebGL(scene,camera),undefined);
  url.search="";
  const mesh=createPragueWebGL(scene,camera)!;
  assert.ok(mesh);
  assert.equal(mesh.metadata.praguePreview.width,2048);
  assert.equal(scene.getWaitingItemsCount(),1);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(request.mock.callCount(),1);
  assert.equal(scene.getWaitingItemsCount(),0);
  assert.ok(mesh.isDisposed());
  assert.equal(scene.meshes.length,0);
  assert.equal(camera.maxZ,1100);
  assert.equal(scene.fogMode,Scene.FOGMODE_EXP);
});
