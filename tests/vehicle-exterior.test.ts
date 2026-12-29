import test from "node:test";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Scene } from "@babylonjs/core/scene";
import { createVehicleFleet } from "../client/vehicle-body";
import { FLEET_MODELS, VEHICLES } from "../shared/vehicle-models";

// Actual indexed buffers before the circuit update (ea4d33be): close shell, one tyre, distant shell
// (all four distant tyres are already part of that last number).
const reference = {
  octavia:[3014,722,502],m5:[3056,792,530],ranger:[3434,820,580],yaris:[2958,660,518],
  golf:[2952,712,538],felicia:[2724,648,528],scenic:[3316,918,508],roadster:[3070,904,492],
} as const;

// Original 2c3c20ae buffers in position, normal, color, index order.
// Hash the GPU precision arrays, independent of how Babylon stores a copy.
const farHashes={
  "octavia": "ac72c66a593d2f1a68170206810f1ba3c23d867f8aa0975e6f6c9635d243cb22",
  "m5": "31b782aa6bb2a800a35faa544d80af082f1c0994a0b7c455f9a1bffd45133a08",
  "ranger": "9751a43317471e6b976e51c4d6ef57bac2272e56b39002c0b56708233eba99a3",
  "yaris": "f28e12265be0ac37a8fc8f9c6acf67108280ec3559b2ad8bfccf978bbead2b52",
  "golf": "bef2c96951dade9ac2fe1469829f1884826bf894d380e9eb0b7a859e738ed4c3",
  "felicia": "7b797850e0f9b0dedab699b55eecfe69742c750afa8acdb332a82c2da2bb6ad4",
  "scenic": "4083116116baf656617a8a330422884c8a5c3e2b43e70ebc834304c23a10f88f",
  "roadster": "b145deda7e97204e4e0f8c1d5592364f908681cac84f4aef9f361c064add2816"
} as const;

test("circuit cars allocate detail to actual near surfaces only, in the same five mesh slots",t=>{
  const engine=new NullEngine(),scene=new Scene(engine);
  const camera=new UniversalCamera("detail",Vector3.Zero(),scene);
  const fleet=createVehicleFleet(scene,()=>()=>{});
  t.after(()=>{fleet.dispose();scene.dispose();engine.dispose()});
  const materials=new Set(),distantMaterials=new Set();
  for(const key of Object.keys(reference) as (keyof typeof reference)[]){
    const model=VEHICLES[key];
    const [id]=[...FLEET_MODELS].find(([,m])=>m===model)!;
    const root=fleet.parkingRoots.get(id)??fleet.parked;
    const [chassis,...wheels]=root.getChildMeshes();
    assert.equal(wheels.length,4);
    for(const mesh of [chassis,...wheels])mesh.computeWorldMatrix(true);
    camera.position.copyFrom(root.position);
    camera.getViewMatrix(true);
    const near=chassis.getLOD(camera)!, wheel=wheels[0].getLOD(camera)!;
    assert.ok(wheels.every(w=>w.getLOD(camera)===wheel));
    camera.position.z+=100;
    camera.getViewMatrix(true);
    const far=chassis.getLOD(camera)!;
    assert.ok(wheels.every(w=>w.getLOD(camera)===null));
    for(const mesh of [near,far,wheel]){
      (mesh===far?distantMaterials:materials).add(mesh.material);
      assert.equal(mesh.subMeshes!.length,1);
      assert.equal(mesh.material!.alpha,1);
      assert.ok(mesh.receiveShadows);
    }
    const [oldBody,oldWheel,distant]=reference[key];
    const before=oldBody+4*oldWheel;
    const after=(near.getTotalIndices()+4*wheel.getTotalIndices())/3;
    assert.equal(far.getTotalIndices()/3,distant,key);
    const signature=createHash("sha256");
    for(const field of ["position","normal","color"])
      signature.update(Float32Array.from(far.getVerticesData(field)!));
    signature.update(Uint32Array.from(far.getIndices()!));
    assert.equal(signature.digest("hex"),farHashes[key],key+" distant buffers");
    assert.ok(after>before && after<=before*2,key+" "+after);
    assert.ok(!far.isVerticesDataPresent("uv"));
    assert.equal(far.material!.getActiveTextures().length,0);
    assert.equal(near.material!.getActiveTextures().length,2);
    assert.ok(near.getTotalIndices()/3>oldBody && wheel.getTotalIndices()/3>oldWheel);
    // Check an actual rounded shoulder and recessed hub, not just subdivisions.
    const vertices=wheel.getVerticesData("position")!;
    const sections=new Set<number>();
    let maxRadius=0;
    for(let i=0;i<vertices.length;i+=3){
      const axial=Math.abs(vertices[i]), radius=Math.hypot(vertices[i+1],vertices[i+2]);
      assert.ok(axial<=0.13);
      maxRadius=Math.max(maxRadius,radius);
      if(radius>0.90*model.wheelRadius)sections.add(Math.round(axial*1000));
    }
    assert.ok(Math.abs(maxRadius-model.wheelRadius)<1e-6);
    assert.ok(sections.size>=3);
    t.diagnostic(key+" "+before+" -> "+after+", distant "+distant);
  }
  assert.equal(materials.size,2);
  assert.equal(distantMaterials.size,2);
});
