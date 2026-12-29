import test from "node:test";
import assert from "node:assert/strict";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { Game } from "../client/game";
import { Viewport } from "@babylonjs/core/Maths/math.viewport";
import { movementFromKeys } from "../shared/controls";
import { Matrix, Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { loadCar } from "../client/assets";
import { FLEET_MODELS, VEHICLES } from "../shared/vehicle-models";
import { VehicleLighting } from "../client/vehicle-lighting";

test("live bodies, wheel pivots, shadows, beam and distance LOD agree with every physical model", async t=>{
  const engine=new NullEngine(),scene=new Scene(engine);
  scene.useRightHandedSystem=true;
  const camera=new UniversalCamera("check",Vector3.Zero(),scene);
  const beam=new VehicleLighting(scene,"vehicle",false);
  t.after(()=>{beam.dispose(); scene.dispose();engine.dispose();});
  const baseline=[scene.meshes.length,scene.transformNodes.length];
  const fleet=await loadCar(scene,{fleet:true});
  assert.equal(fleet.parkingRoots.size,24);
  fleet.setQuality("low");
  fleet.setQuality("high");
  fleet.setQuality("medium");
  const names=new Set<string>();
  for(const [id,m] of FLEET_MODELS) {
    const root=fleet.parkingRoots.get(id)??fleet.parked;
    assert.equal(root.metadata.entityId,id);
    assert.equal(root.metadata.assetId,m.name);
    names.add(root.metadata.assetId);
    root.computeWorldMatrix(true);
    const [body,...wheels]=root.getChildMeshes();
    assert.equal(wheels.length,4);
    body.computeWorldMatrix(true);
    camera.position.copyFrom(root.position);
    camera.getViewMatrix(true);
    const near=body.getLOD(camera)!;
    camera.position.z+=100;
    camera.getViewMatrix(true);
    const far=body.getLOD(camera)!;
    assert.ok(near && far && near!==far);
    assert.ok(near.receiveShadows && far.receiveShadows && body.receiveShadows);
    assert.ok(far.getTotalIndices()<near.getTotalIndices()+4*wheels[0].getTotalIndices());
    for(const mesh of [near,far]) {
      const {minimum:min,maximum:max}=mesh.getBoundingInfo().boundingBox;
      assert.ok(Math.abs(max.y-m.height)<1e-5 && Math.abs(min.z+m.length/2)<1e-5 && Math.abs(max.z-m.length/2)<1e-5,m.name);
      assert.ok(Math.max(max.x,-min.x)<=m.width/2+1e-5,m.name+" width");
      assert.ok(min.y>=(mesh===near?m.clearance:0)-1e-5,m.name+" underside "+min.y);
      assert.ok(mesh.getVerticesData("normal")!.every(Number.isFinite));
    }
    const state={parked:false,steering:0.31,wheelSpin:[1,1,1,1],wheelSuspension:[0.3,0.3,0.3,0.3],wheelContact:[true,true,true,true]};
    if(root===fleet.parked) fleet.updateWheels(state);
    else fleet.updateParkingWheels!(id,state);
    for(const [i,w] of wheels.entries()){
      w.computeWorldMatrix(true);
      assert.ok(w.receiveShadows);
      assert.equal(w.getLOD(camera),null);
      assert.ok(Math.abs(w.position.y-m.wheels[i].y+0.3)<1e-6);
      assert.equal(w.position.z,m.wheels[i].z);
      assert.equal(w.position.x,m.wheels[i].x);
      assert.equal(!!w.rotationQuaternion!.y,i<2);
    }
    beam.update(root,1,true);
    const local=Vector3.TransformCoordinates(beam.light.position,root.getWorldMatrix().clone().invert());
    assert.ok(local.z>m.length/2 && local.z<m.length/2+0.04);
  }
  assert.equal(names.size,Object.keys(VEHICLES).length);
  fleet.dispose();
  fleet.dispose();
  assert.deepEqual([scene.meshes.length,scene.transformNodes.length],baseline);
});

test("Game cockpit uses the actual local interpolated root, signed A/D projection and instruments",async t=>{
  const engine=new NullEngine(),scene=new Scene(engine);
  scene.useRightHandedSystem=true;
  const camera=new UniversalCamera("eyes",Vector3.Zero(),scene);
  camera.minZ=0.08;
  const fleet=await loadCar(scene,{fleet:true});
  t.after(()=>{fleet.dispose();scene.dispose();engine.dispose();});
  const baseline=scene.meshes.length;
  const game=Object.assign(Object.create(Game.prototype),{
    car:fleet.car,camera,actor:{vehicle:true,yaw:0},
    carFleet:{rootFor:(id:string)=>fleet.parkingRoots.get(id)},
    distance:8,cameraArm:8,sim:{cameraDistance:Vector3.Distance},
  }) as Game;
  const view=new Viewport(0,0,800,600);
  for(const m of Object.values(VEHICLES)) {
    const [id]=[...FLEET_MODELS].find(([,v])=>v===m)!;
    const root=fleet.parkingRoots.get(id)??fleet.car;
    root.setEnabled(true);
    const car=Object.assign(game.actor,{vehicle:true,car:{model:m,id,speed:12,steering:0.11}}).car;
    game.toggleCarView();
    for(let i=0;i<8;i++) {
      const yaw=i*Math.PI/4;
      root.rotationQuaternion=Quaternion.RotationYawPitchRoll(yaw,0.08,0.06);
      root.position.set(13,1.35,-31);
      game["updateCameraFollow"](Vector3.Zero(),1.63,1/60);
      const cockpit=game["cockpit"]!;
      assert.equal(cockpit.vehicle,root);
      const world=root.getWorldMatrix();
      assert.ok(Vector3.Distance(camera.position,Vector3.TransformCoordinates(cockpit.eye,world))<1e-5);
      assert.ok(cockpit.eye.x>0 && cockpit.eye.y<m.height && cockpit.eye.y>m.height-0.3);
      const matrix=camera.getViewMatrix(true).multiply(camera.getProjectionMatrix(true));
      const project=(point:Vector3)=>Vector3.Project(point,Matrix.Identity(),matrix,view);
      const ahead=camera.position.add(Vector3.TransformNormal(new Vector3(0,0,5),world));
      const center=project(ahead);
      assert.ok(Math.abs(center.x-400)<1 && center.z>0 && center.z<1, String(center.x));
      for(const sign of [-1,1]) {
        const input=movementFromKeys(1,sign,yaw,true);
        const point=project(ahead.add(Vector3.TransformNormal(new Vector3(input.x,0,0),world)));
        assert.ok((point.x-center.x)*sign>20);
      }
      assert.equal(root.getChildMeshes(true).filter(mesh=>mesh.isVisible).length,0);
      assert.ok(scene.meshes.length<=baseline+9);
    }
    const parts=game["cockpit"]!.root.getChildMeshes();
    const wheel=parts.find(p=>p.name==="cockpit:steering")!;
    const speed=parts.find(p=>p.name==="cockpit:kmh")!;
    const reverse=parts.find(p=>p.name==="cockpit:reverse")!;
    const heading=wheel.rotation.z,angle=speed.rotation.z;
    assert.ok(!reverse.isEnabled());
    car.speed=-3; car.steering=-0.08;
    game["updateCameraFollow"](Vector3.Zero(),1.63,1/60);
    assert.ok(heading*wheel.rotation.z<0 && speed.rotation.z<angle && reverse.isEnabled());
    game.toggleCarView();
    game["updateCameraFollow"](root.position,1.63,1/60);
    assert.equal(camera.fov,0.85);
    assert.ok(root.getChildMeshes(true).every(m=>m.isVisible));
    game.toggleCarView();
    game["updateCameraFollow"](Vector3.Zero(),1.63,1/60);
    game.actor.vehicle=false;
    game["updateCameraFollow"](new Vector3(1,2,3),1.63,1/60);
    assert.equal(game["driverView"],false);
    assert.ok(!game["cockpit"]!.root.isEnabled() && game.footFirstPerson);
    assert.ok(Math.abs(camera.position.y-2.83)<1e-6);
  }
  game["cockpit"]!.dispose(camera);
  assert.equal(scene.meshes.length,baseline);
});

test("wheels switch together with the body on both sides of each LOD boundary", async t=>{
  const engine=new NullEngine(),scene=new Scene(engine);
  scene.useRightHandedSystem=true;
  const camera=new UniversalCamera("LOD",Vector3.Zero(),scene);
  const fleet=await loadCar(scene,{fleet:true});
  t.after(()=>{fleet.dispose();scene.dispose();engine.dispose();});
  for(const [quality,limit] of [["low",22],["medium",38],["high",62],["medium",38]] as const) {
    fleet.setQuality(quality);
    for(const [id,root] of fleet.parkingRoots) {
      const [body,...wheels]=root.getChildMeshes();
      root.rotationQuaternion=Quaternion.RotationYawPitchRoll(0.55,0.07,-0.05);
      for(const mesh of [body,...wheels]) mesh.computeWorldMatrix(true);
      const center=body.getBoundingInfo().boundingSphere.centerWorld;
      for(const axis of [Vector3.Forward(),Vector3.Right()]) for(const sign of [-1,1]) {
        const direction=Vector3.TransformNormal(axis,root.getWorldMatrix()).normalize().scale(sign);
        for(const offset of [-0.5,0.5,0.01,-0.01,0.5,-0.5]) {
          camera.position.copyFrom(center.add(direction.scale(limit+offset)));
          camera.getViewMatrix(true);
          // Both traversal orders must work, even if the body isn't drawn yet.
          const selected=wheels.map(mesh=>!!mesh.getLOD(camera));
          const far=body.getLOD(camera)!.name.endsWith(" · distant");
          assert.equal(far,offset>0,id+" "+quality);
          assert.deepEqual(selected,[!far,!far,!far,!far]);
          assert.deepEqual(wheels.map(mesh=>!!mesh.getLOD(camera)),selected);
        }
      }
    }
  }
});
