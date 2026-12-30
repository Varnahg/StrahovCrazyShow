import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Scene } from "@babylonjs/core/scene";
import { Ray } from "@babylonjs/core/Culling/ray";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { VEHICLES } from "../shared/vehicle-models";
import { CarTemplates } from "../client/race/car-visual";
import { coachwork, createVehicleFleet, headlampHeight, paintMaterial, Panels, shell, tyre } from "../client/vehicle-body";
import { DriverCockpit } from "../client/vehicle-cockpit";
import { Finish, finishPixels } from "../client/vehicle-finish";
import { TOP, BOOST_TOP } from "../shared/race/dynamics";

function fixture(t:TestContext){
  const engine=new NullEngine(),scene=new Scene(engine);
  scene.useRightHandedSystem=true;
  t.after(()=>{scene.dispose();engine.dispose()});
  return scene;
}

const tile=(u:number,v:number)=>Math.floor(u*4)+Math.floor(v*2)*4;
function surfaces(mesh:AbstractMesh) {
  const uv=mesh.getVerticesData("uv")!,ii=mesh.getIndices()!;
  assert.equal(uv.length,mesh.getTotalVertices()*2);
  assert.ok(uv.every(v=>v>0&&v<1));
  const found=new Set<number>();
  const at=(i:number)=>tile(uv[ii[i]*2],uv[ii[i]*2+1]);
  for(let i=0;i<ii.length;i+=3){
    assert.equal(at(i),at(i+1));
    assert.equal(at(i),at(i+2));
    found.add(at(i));
  }
  return found;
}

test("first surface hit on both lights and the windscreen stays optical on every close shell",t=>{
  const scene=fixture(t),material=paintMaterial(scene,"test");
  for(const [id,m] of Object.entries(VEHICLES)){
    const body=shell(m,false).mesh(scene,"body",material);
    body.computeWorldMatrix(true);
    const k=coachwork(m),cowl=m.height*k.belt+k.slope*k.screen;
    const lamps:Record<string,number[]>={roadster:[.691,.902],scenic:[.652,.728],yaris:[.581,.794],m5:[.482,.788]};
    const [x,y]=lamps[id]??[.654,.794];
    const hit=(u:number,h:number,d=1)=>{
      const ray=new Ray(new Vector3(u*m.width/2,h,d*4),new Vector3(0,0,-d));
      const uv=ray.intersectsMesh(body).getTextureCoordinates();
      assert.ok(uv,id);
      return tile(uv.x,uv.y);
    };
    const front=(u:number,v:number)=>hit(u,m.clearance+(cowl-k.nose-m.clearance)*v);
    for(const sign of [-1,1])assert.equal(front(sign*x,y),Finish.Lens,id);
    assert.equal(hit(0,(cowl+m.height)/2),Finish.Glass,id);
    if(id==="octavia"){
      assert.equal(front(.114,.8),Finish.Trim);
      const rear=m.height*k.belt+k.slope*k.rear-k.tail;
      for(const sign of [-1,1]){
        assert.equal(hit(sign*.692,m.clearance+(rear-m.clearance)*.861,-1),Finish.Lens);
      }
    }
    assert.ok(surfaces(body).has(Finish.Enamel));
    const rim=new Panels();
    tyre(rim,m);
    const wheel=surfaces(rim.mesh(scene,"wheel",material));
    for(const tile of [Finish.Tread,Finish.Rubber,Finish.Alloy])assert.ok(wheel.has(tile),id);
  }
});

test("circuit paints stay off light guides, glass and grille details, with independent body buffers",t=>{
  const scene=fixture(t),templates=new CarTemplates(scene);
  const a=templates.chassis(0),b=templates.chassis(1);
  const before=Float32Array.from(a.getVerticesData("color")!);
  const uv=a.getVerticesData("uv")!;
  templates.paint(a,1);
  const after=a.getVerticesData("color")!;
  assert.deepEqual(Float32Array.from(b.getVerticesData("color")!),before);
  let repainted=0;
  const fixed=new Set<number>();
  for(let i=0;i<a.getTotalVertices();i++){
    const finish=tile(uv[2*i],uv[2*i+1]);
    const k=4*i;
    const changed=after[k]!==before[k]||after[k+1]!==before[k+1]||after[k+2]!==before[k+2];
    if(changed)repainted++;
    if(finish!==Finish.Enamel){
      assert.ok(!changed,"changed non-paint vertex "+i);
      fixed.add(finish);
    }
  }
  assert.ok(repainted>1000);
  for(const f of [Finish.Glass,Finish.Lens,Finish.Trim,Finish.Alloy])assert.ok(fixed.has(f));
});

test("neutral decal texel, patterned tread, polished glass and shared atlas lifetime across cockpit and race",t=>{
  const scene=fixture(t),base=scene.textures.length;
  const original=paintMaterial(scene,"fleet"),templates=new CarTemplates(scene);
  const cockpit=new DriverCockpit(new TransformNode("car",scene),VEHICLES.octavia);
  const camera=new UniversalCamera("driver",Vector3.Zero(),scene);
  for(const name of ["cockpit:dash","cockpit:steering"]){
    const mesh=scene.getMeshByName(name)!;
    assert.ok(surfaces(mesh).has(Finish.Leather));
    assert.ok(mesh.material!.hasTexture(original.diffuseTexture!));
  }
  assert.equal(scene.textures.length,base+2);
  assert.equal(templates.enamel.diffuseTexture,original.diffuseTexture);
  assert.equal(templates.enamel.specularTexture,original.specularTexture);
  assert.ok(original.useGlossinessFromSpecularMapAlpha);
  const map=original.diffuseTexture!;
  assert.equal(map.wrapU,Texture.CLAMP_ADDRESSMODE);
  assert.equal(map.wrapV,Texture.CLAMP_ADDRESSMODE);
  const {diffuse,specular}=finishPixels();
  assert.deepEqual([...diffuse.slice(0,4)],[255,255,255,255]);
  const {width,height}=map.getSize();
  assert.equal(diffuse.length,width*height*4);
  const offset=(tile:Finish)=>4*((tile%4+.5)*width/4+((tile>>2)+.5)*height/2*width);
  const tread=offset(Finish.Tread);
  assert.ok(new Set(Array.from({length:60},(_,i)=>diffuse[tread+4*i])).size>12);
  assert.ok(specular[offset(Finish.Glass)]>specular[offset(Finish.Rubber)]*5);
  original.dispose();
  cockpit.dispose(camera);
  assert.equal(scene.textures.length,base+2);
  templates.dispose();
  assert.equal(scene.textures.length,base);
});

test("the circuit RS has a 320 km/h dial and seven simulated ratios, with the road RS unchanged",t=>{
  const scene=fixture(t),camera=new UniversalCamera("driver",Vector3.Zero(),scene);
  const fleet=createVehicleFleet(scene,()=>()=>{},false);
  t.after(()=>fleet.dispose());
  const m=VEHICLES.octavia;
  assert.equal(fleet.car.metadata.beamOrigin.y,headlampHeight(m));
  const car=new TransformNode("test",scene);
  car.rotationQuaternion=Quaternion.Identity();
  const fraction=(mesh:AbstractMesh)=>mesh.rotation.z/(Math.PI*1.48)+.5;
  function dials(cockpit:DriverCockpit){
    const parts=cockpit.root.getChildMeshes();
    const find=(name:string)=>parts.find(part=>part.name==="cockpit:"+name)!;
    const speed=find("kmh"),rpm=find("rpm");
    return {
      dial:find("instruments"),
      read(v:number){
        cockpit.update(camera,{speed:v,steering:0});
        return {speed:fraction(speed),rpm:fraction(rpm)};
      },
    };
  }
  const road=new DriverCockpit(car,m),base=dials(road);
  const atLimit=base.read(33);
  assert.ok(Math.abs(atLimit.speed-119/160)<1e-6);
  assert.ok(Math.abs(atLimit.rpm-.89)<1e-6);
  const original=base.dial.getTotalIndices();
  road.dispose(camera);
  const race=new DriverCockpit(car,m,true),circuit=dials(race);
  assert.notEqual(circuit.dial.getTotalIndices(),original,"printed dial changed");
  for(const [kmh,ceiling] of [[40,49],[70,83],[119,124],[140,164],[185,206],[225,241],[250,300],[300,300]]){
    const reading=circuit.read(kmh/3.6);
    assert.ok(Math.abs(reading.speed-kmh/320)<1e-6,"speed "+kmh);
    assert.ok(Math.abs(reading.rpm*8000-(810+(6550-810)*kmh/ceiling))<.01,"rpm "+kmh);
  }
  const regular=circuit.read(TOP),boost=circuit.read(BOOST_TOP);
  assert.ok(boost.speed>regular.speed&&boost.speed<1);
  assert.ok(boost.rpm>regular.rpm);
  race.dispose(camera);
});
