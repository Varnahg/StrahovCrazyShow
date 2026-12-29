import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { Ray } from "@babylonjs/core/Culling/ray";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Viewport } from "@babylonjs/core/Maths/math.viewport";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { DriverCockpit } from "../client/vehicle-cockpit";
import { VEHICLES, type VehicleModel } from "../shared/vehicle-models";

const width=960,height=540;
function setup(t:TestContext) {
  const engine=new NullEngine({renderWidth:width,renderHeight:height,textureSize:512,deterministicLockstep:false,lockstepMaxSteps:4});
  const scene=new Scene(engine);
  scene.useRightHandedSystem=true;
  const camera=new UniversalCamera("seat",Vector3.Zero(),scene);
  camera.minZ=0.08;
  const vehicle=new TransformNode("local",scene);
  vehicle.rotationQuaternion=Quaternion.Identity();
  t.after(()=>{vehicle.dispose();scene.dispose();engine.dispose();});
  return {camera,vehicle,scene};
}

function validate(mesh:AbstractMesh) {
  const positions=mesh.getVerticesData("position")!,normals=mesh.getVerticesData("normal")!;
  const points=Array.from({length:positions.length/3},(_,i)=>Vector3.FromArray(positions,i*3));
  const indices=mesh.getIndices()!;
  assert.ok(positions.every(Number.isFinite) && normals.every(Number.isFinite));
  assert.equal(positions.length,normals.length);
  assert.equal(points.length*4,mesh.getVerticesData("color")!.length);
  for(let i=0;i<indices.length;i+=3) {
    const a=points[indices[i]],b=points[indices[i+1]],c=points[indices[i+2]];
    const area=Vector3.Cross(b.subtract(a),c.subtract(a)).length();
    assert.ok(area>1e-10,mesh.name+" degenerate triangle "+i/3);
  }
}

test("the eight sculpted interiors retain nine meshes, two materials, the original dynamic buffers and cleanup",t=>{
  const {scene,camera,vehicle}=setup(t);
  const sizes=()=>[scene.meshes.length,scene.transformNodes.length,scene.materials.length];
  const initial=sizes();
  const designs=new Set<string>();
  for(const model of Object.values(VEHICLES)) {
    const cockpit=new DriverCockpit(vehicle,model);
    const parts=cockpit.root.getChildMeshes();
    const byName=(name:string)=>parts.find(mesh=>mesh.name==="cockpit:"+name)!;
    assert.equal(parts.length,9);
    assert.equal(new Set(parts.map(m=>m.material)).size,2);
    assert.ok(parts.every(mesh=>!mesh.isPickable && !mesh.metadata.shadowCaster && !mesh.metadata.depthCaster));
    const triangles=parts.reduce((sum,m)=>sum+m.getTotalIndices()/3,0);
    assert.ok(triangles<=7200,model.name+" "+triangles);
    designs.add([byName("dash"),byName("steering"),byName("instruments")].map(m=>m.getTotalIndices()).join("/"));
    let bytes=0;
    for(const mesh of parts) {
      validate(mesh);
      if(mesh.getVertexBuffer("color")?.isUpdatable())bytes+=mesh.getVerticesData("color")!.length*4;
    }
    // Same buffers as 2c3c20ae. In particular no added trim on the recoloured Roadster panel.
    assert.equal(bytes,model===VEHICLES.roadster?17472:1344);
    cockpit.update(camera,{speed:12,steering:.06,jetCharge:.75,jetThrust:.5});
    const originalParts=cockpit.root.getChildMeshes();
    cockpit.hide(camera);
    assert.ok(!cockpit.root.isEnabled());
    cockpit.update(camera,{speed:-3,steering:-.12,jetCharge:.2,jetThrust:0});
    assert.ok(cockpit.root.getChildMeshes().every((part,i)=>part===originalParts[i]));
    cockpit.dispose(camera);
    assert.deepEqual(sizes(),initial);
  }
  assert.equal(designs.size,8);
});

function quadCentres(mesh:AbstractMesh,count:number) {
  const vertices=mesh.getVerticesData("position")!;
  const world=mesh.computeWorldMatrix(true);
  return Array.from({length:count},(_,i)=>{
    const centre=Vector3.Zero();
    for(let j=0;j<4;j++)centre.addInPlace(Vector3.FromArray(vertices,12*i+3*j));
    return Vector3.TransformCoordinates(centre.scaleInPlace(.25),world);
  });
}

function projection(camera:UniversalCamera,vehicle:TransformNode,model:VehicleModel) {
  const cockpit=new DriverCockpit(vehicle,model);
  const parts=cockpit.root.getChildMeshes();
  const panel=parts.find(m=>m.name==="cockpit:instruments")!;
  const trim=parts.filter(m=>m.name==="cockpit:steering"||m.name==="cockpit:dash");
  const digits=parts.filter(m=>m.name==="cockpit:display");
  const reverse=parts.find(m=>m.name==="cockpit:reverse")!;
  const viewport=new Viewport(0,0,width,height);
  const hidden=new Set<string>();
  const steering=Array.from({length:11},(_,i)=>(i-5)*model.maxSteering/5);
  // Include both quarter turns of the yoke as well as the reference seat pose.
  steering.push(-Math.PI/10.4,-.2,.06,.2,Math.PI/10.4);
  for(const steer of steering) {
    cockpit.update(camera,{speed:-3,steering:steer,jetCharge:.75,jetThrust:.5});
    cockpit.root.computeWorldMatrix(true);
    for(const mesh of parts)mesh.computeWorldMatrix(true);
    const projection=camera.getViewMatrix(true).multiply(camera.getProjectionMatrix(true));
    const visible=(point:Vector3,label:string)=>{
      const pos=Vector3.Project(point,Matrix.IdentityReadOnly,projection,viewport);
      const message=model.name+" steer "+steer+" "+label;
      assert.ok(pos.x>0&&pos.x<width&&pos.y>0&&pos.y<height&&pos.z>0&&pos.z<1,message);
      const delta=point.subtract(camera.position);
      const ray=new Ray(camera.position,delta.normalizeToNew(),delta.length()-.0005);
      for(const mesh of trim)if(ray.intersectsMesh(mesh).hit)
        hidden.add(message+" hidden by "+mesh.name+" at "+point.asArray().map(n=>n.toFixed(4)).join(", "));
      if(label!=="jet"&&ray.intersectsMesh(panel).hit)hidden.add(message+" hidden by cluster");
    };
    for(const digit of digits)for(const centre of quadCentres(digit,7))visible(centre,"digit");
    visible(reverse.position,"reverse");
    if(model===VEHICLES.roadster)for(const centre of quadCentres(panel,24))visible(centre,"jet");
    for(const dx of [-1,0,1])visible(camera.position.add(new Vector3(dx,0,8)),"horizon");
  }
  cockpit.dispose(camera);
  return [...hidden];
}

test("actual seat projection leaves digit segments, reverse, Roadster cells and horizon visible while steering",t=>{
  const {camera,vehicle}=setup(t);
  assert.deepEqual(Object.values(VEHICLES).flatMap(model=>projection(camera,vehicle,model)),[]);
});
