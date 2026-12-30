import test from "node:test";
import assert from "node:assert/strict";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { Ray } from "@babylonjs/core/Culling/ray";
import { DriverCockpit } from "../client/vehicle-cockpit";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { createVehicleFleet, coachwork } from "../client/vehicle-body";
import { VEHICLES, FLEET_MODELS } from "../shared/vehicle-models";

function geometry(mesh:AbstractMesh) {
  const pos=mesh.getVerticesData("position")!, indices=mesh.getIndices()!;
  const normals=mesh.getVerticesData("normal")!,colors=mesh.getVerticesData("color")!;
  assert.ok(pos.every(Number.isFinite) && normals.every(Number.isFinite));
  assert.equal(pos.length/3,colors.length/4);
  const pts=Array.from({length:pos.length/3},(_,i)=>Vector3.FromArray(pos,3*i));
  for(let i=0;i<indices.length;i+=3) {
    const a=pts[indices[i]],b=pts[indices[i+1]],c=pts[indices[i+2]];
    const area=Vector3.Cross(b.subtract(a),c.subtract(a)).length();
    assert.ok(area>1e-10,mesh.name+" degenerate triangle "+i/3);
  }
  return pts;
}

test("all body profiles share roof and screen ribs, retain full envelopes and stay compact", t=>{
  const engine=new NullEngine(),scene=new Scene(engine);
  const camera=new UniversalCamera("detail",Vector3.Zero(),scene);
  const fleet=createVehicleFleet(scene,()=>()=>{});
  t.after(()=>{fleet.dispose();scene.dispose();engine.dispose();});
  const shapes=new Set<string>();
  for(const m of Object.values(VEHICLES)) {
    const [id]=[...FLEET_MODELS].find(([,v])=>v===m)!;
    const root=fleet.parkingRoots.get(id)??fleet.parked;
    const [body,wheel]=root.getChildMeshes();
    assert.equal(root.getChildMeshes().length,5);
    for(const mesh of [body,wheel])mesh.computeWorldMatrix(true);
    camera.position.copyFrom(root.position);
    camera.getViewMatrix(true);
    const near=body.getLOD(camera)!;
    const tyre=wheel.getLOD(camera)!;
    geometry(tyre);
    camera.position.z+=100;
    camera.getViewMatrix(true);
    const far=body.getLOD(camera)!;
    // The circuit models may double the 4360 near allocation per model.
    // vehicle-exterior pins tighter per-model ceilings and distant buffers.
    assert.ok(far.getTotalIndices()/3<680 && near.getTotalIndices()/3<=6100);
    assert.ok(near.getTotalIndices()/3+4*tyre.getTotalIndices()/3<=13500);
    const k=coachwork(m);
    shapes.add([k.rear,k.roof,k.brow,k.screen,k.camber].join(","));
    for(const mesh of [near,far]) {
      // The master boundingInfo is inherited by a Babylon LOD. Inspect actual vertices.
      const vertices=geometry(mesh);
      for(const pt of vertices){
        assert.ok(Math.abs(pt.x)<=m.width/2+1e-6 && Math.abs(pt.z)<=m.length/2+1e-6);
        assert.ok(pt.y<=(m.height+1e-6) && pt.y>=(mesh===far?0:m.clearance)-1e-6);
      }
      for(const station of [k.roof,k.brow]) {
        const seam=vertices.filter(v=>Math.abs(v.z-station*m.length/2)<1e-6 && v.y>m.height-0.18);
        for(const s of [-1,1]){
          const x=s*m.width/2*k.roofWidth*0.945;
          const junction=seam.filter(v=>Math.abs(v.x-x)<1e-6);
          assert.ok(junction.length>=3,mesh.name+" must meet roof, glass and side at "+station);
          assert.ok(Math.max(...junction.map(v=>v.y))-Math.min(...junction.map(v=>v.y))<1e-6);
        }
      }
    }
  }
  assert.equal(shapes.size,8);
});

test("each cabin keeps the horizon and all speed digits clear throughout steering travel",t=>{
  const engine=new NullEngine(),scene=new Scene(engine);
  scene.useRightHandedSystem=true;
  const camera=new UniversalCamera("driver",Vector3.Zero(),scene);
  camera.minZ=0.08;
  const fleet=createVehicleFleet(scene,()=>()=>{});
  t.after(()=>{fleet.dispose();scene.dispose();engine.dispose();});
  const dashboards=new Set<string>();
  for (const m of Object.values(VEHICLES)) {
    const [id]=[...FLEET_MODELS].find(([,v])=>v===m)!;
    const root=fleet.parkingRoots.get(id)??fleet.parked;
    root.position.setAll(0);
    root.rotationQuaternion=Quaternion.Identity();
    const cockpit=new DriverCockpit(root,m);
    const meshes=cockpit.root.getChildMeshes();
    const dash=meshes.find(mesh=>mesh.name==="cockpit:dash")!;
    const wheel=meshes.find(mesh=>mesh.name==="cockpit:steering")!;
    const digits=meshes.filter(mesh=>mesh.name==="cockpit:display");
    const reverse=meshes.find(mesh=>mesh.name==="cockpit:reverse")!;
    assert.equal(digits.length,3);
    dashboards.add([dash.getTotalIndices(),digits[0].position.x,digits[0].position.z].join("/"));
    assert.ok(meshes.length<=9);
    const triangles=meshes.reduce((sum,mesh)=>sum+mesh.getTotalIndices()/3,0);
    // Doubling the driver's detail budget does not permit extra draws.
    assert.ok(triangles<=7200,m.name+" interior "+triangles);
    for(let i=-5;i<=5;i++) {
      cockpit.update(camera,{speed:-3,steering:i*m.maxSteering/5});
      assert.ok(reverse.isEnabled());
      cockpit.root.computeWorldMatrix(true);
      for(const mesh of [dash,wheel])mesh.computeWorldMatrix(true);
      const unobstructed=(point:Vector3,label:string)=>{
        const delta=point.subtract(camera.position);
        const ray=new Ray(camera.position,delta.normalizeToNew(),delta.length()-0.001);
        for(const mesh of [wheel,dash])assert.ok(!ray.intersectsMesh(mesh).hit,
          m.name+" "+label+" steering="+i+" blocked by "+mesh.name);
      };
      for(const shift of [-1,0,1]) {
        unobstructed(camera.position.add(new Vector3(shift,0,8)),"horizon");
        unobstructed(reverse.position.add(new Vector3(0,0.012*shift,0)),"reverse");
        for(const digit of digits)unobstructed(digit.position.add(new Vector3(0,0.018*shift,0)),"speed");
      }
    }
    cockpit.dispose(camera);
  }
  assert.equal(dashboards.size,8);
});
