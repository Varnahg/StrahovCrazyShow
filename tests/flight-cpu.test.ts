import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Plane } from "@babylonjs/core/Maths/math.plane";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh";
import { Scene } from "@babylonjs/core/scene";
import { createVehicleFleet } from "../client/vehicle-body";
import { VEHICLES } from "../shared/vehicle-models";

function fixture(t: TestContext, parking = true) {
  const engine = new NullEngine(), scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const camera = new FreeCamera("follow", Vector3.Zero(),scene);
  const fleet = createVehicleFleet(scene, () => () => {}, parking);
  t.after(() => { fleet.dispose(); scene.dispose(); engine.dispose(); });
  return {scene, camera, fleet};
}

test("the installed wheel selector shares a distance without sharing culling or shadow bounds", t => {
  const {camera, fleet} = fixture(t);
  assert.equal(fleet.parkingRoots.size, 24);
  const root = fleet.parkingRoots.get("photo-central-bay-9")!;
  const [body, ...wheels] = root.getChildMeshes();
  for (const mesh of [body,...wheels]) mesh.computeWorldMatrix(true);
  const center = body.getBoundingInfo().boundingSphere.centerWorld;
  const bounds = wheels.map(w => w.getBoundingInfo());
  assert.equal(new Set(bounds).size,4);
  const planes = Array.from({length:6}, () => new Plane(1,0,0,-center.x));
  const visible = wheels.map(w => w.isInFrustum(planes));
  assert(visible.some(Boolean) && !visible.every(Boolean));
  const sqrt = Math.sqrt;
  let count = 0;
  camera.globalPosition.copyFrom(center);
  camera.globalPosition.y += 14;
  try {
    Math.sqrt = n => { count++; return sqrt(n); };
    for (const w of wheels) assert(w.getLOD(camera));
  } finally { Math.sqrt = sqrt; }
  assert.equal(count,1);
  camera.globalPosition.y += 100;
  for (const [i,w] of wheels.entries()) {
    assert.equal(w.getLOD(camera),null);
    assert.equal(w.getBoundingInfo(),bounds[i]);
    assert.notEqual(w.getBoundingInfo().boundingSphere,body.getBoundingInfo().boundingSphere);
    assert.equal(w.isInFrustum(planes),visible[i]);
    assert(w.receiveShadows && w.isEnabled() && w.isVisible);
  }
});

test("changing car, camera, pose, elevation and quality in a single render id never reuses a stale decision", t => {
  const {scene, camera, fleet} = fixture(t);
  const other = new FreeCamera("rear",Vector3.Zero(),scene);
  const renderId = scene.getRenderId();
  const roots = [fleet.car, fleet.parked, ...fleet.parkingRoots.values()];
  for (const [quality, threshold] of [["low",22],["medium",38],["high",62],["medium",38]] as const) {
    fleet.setQuality(quality);
    for (const [i,root] of roots.entries()) {
      root.rotationQuaternion = Quaternion.RotationYawPitchRoll(.17*i,.32,-.13);
      root.position.set(i*4, i*3, -i*7);
      const [body,...wheels] = root.getChildMeshes();
      assert(body instanceof InstancedMesh);
      for (const mesh of [body,...wheels]) mesh.computeWorldMatrix(true);
      const center = body.getBoundingInfo().boundingSphere.centerWorld;
      camera.globalPosition.copyFrom(center);
      other.globalPosition.copyFrom(center);
      camera.globalPosition.z += threshold - .01;
      other.globalPosition.y -= threshold + .01;
      for (const view of [camera,other,camera]) {
        const w = wheels.reverse().map(m => !!m.getLOD(view));
        const near: boolean = body.getLOD(view) === body.sourceMesh;
        assert.equal(near,view === camera);
        assert.deepEqual(w,Array(4).fill(near));
      }
      root.position.y += threshold * 2;
      body.computeWorldMatrix(true);
      for (const w of wheels) assert.equal(w.getLOD(camera), null);
    }
  }
  assert.equal(scene.getRenderId(),renderId);
});

test("photogrammetry's two primary rigs do not share a stale choice or keep disposed templates", t => {
  const {scene, camera, fleet} = fixture(t,false);
  assert.equal(fleet.parkingRoots.size,0);
  const [a,ax] = fleet.car.getChildMeshes(), [b,bx] = fleet.parked.getChildMeshes();
  fleet.car.position.x += 150;
  for (const m of [a,ax,b,bx]) m.computeWorldMatrix(true);
  camera.globalPosition.copyFrom(b.getBoundingInfo().boundingSphere.centerWorld);
  assert(ax instanceof InstancedMesh && bx instanceof InstancedMesh && ax.sourceMesh === bx.sourceMesh);
  for (const wheel of [ax,bx,ax,bx]) assert.equal(!!wheel.getLOD(camera),wheel === bx);
  fleet.dispose();
  fleet.setQuality("low");
  assert.equal(scene.meshes.length,0);
  assert.equal(scene.transformNodes.length,0);
});

test("driver view, banked descent and return use normal render updates and same-frame quality changes", async t => {
  const { Game } = await import("../client/game");
  const { scene, fleet } = fixture(t);
  const camera = new UniversalCamera("follow",Vector3.Zero(),scene);
  camera.minZ = .08;
  camera.fov = .85;
  scene.activeCamera = camera;
  camera.maxZ = 1100;
  const id = "photo-central-bay-9", root = fleet.parkingRoots.get(id)!;
  const [body, ...wheels] = root.getChildMeshes();
  assert(body instanceof InstancedMesh && wheels.length === 4);
  // A controlled 30 m arm puts the vehicle between the low and medium
  // thresholds. Only invoke the actual camera methods, without a game loop.
  const game = Object.assign(Object.create(Game.prototype), {
    car:fleet.car, camera, carFleet:{rootFor:(key:string) => fleet.parkingRoots.get(key)},
    actor:{vehicle:true,yaw:.25,car:{id,model:VEHICLES.roadster,speed:25,steering:.2,jetCharge:.6}},
    distance:30, cameraArm:30, sim:{cameraDistance:Vector3.Distance},
  }) as InstanceType<typeof Game>;
  const frame = (height:number, yaw:number, pitch:number, roll:number, inside:boolean) => {
    root.position.set(13,height,-31);
    root.rotationQuaternion = Quaternion.RotationYawPitchRoll(yaw,pitch,roll);
    game.actor.yaw = yaw;
    game["updateCameraFollow"](root.position,1.63,1/60);
    scene.render();
    const renderId = scene.getRenderId();
    const center = body.getBoundingInfo().boundingSphere.centerWorld;
    assert(Math.abs(center.y - height) < 3);
    assert.equal(game["driverView"],inside);
    assert.equal(camera.fov,inside ? 1.13 : .85);
    assert.equal(body.isVisible,!inside);
    for (const w of wheels) assert.equal(w.isVisible,!inside);
    if (inside) {
      const eye = Vector3.TransformCoordinates(game["cockpit"]!.eye,root.worldMatrixFromCache);
      assert(Vector3.Distance(eye,camera.globalPosition) < 1e-4);
    }
    for (const quality of ["medium","low","high","low","medium"]) {
      fleet.setQuality(quality);
      const expected = inside || quality !== "low";
      assert.deepEqual(wheels.map(w => !!w.getLOD(camera)),Array(4).fill(expected));
      assert.equal(body.getLOD(camera) === body.sourceMesh,expected);
      assert.equal(scene.getRenderId(),renderId);
    }
  };
  try {
    game.alignVehicleCamera(false);
    frame(48,.25,.12,.08,false);
    game.toggleCarView();
    frame(46,.6,.07,.35,true);
    frame(19,1.8,-.4,-.23,true);
    game.toggleCarView();
    frame(4,2.1,-.12,.04,false);
    assert.equal(camera.rotationQuaternion,null);
    // TargetCamera may rotate its up vector with the chase pitch on exit.
    // The projected horizon, rather than the vector itself, must be level.
    const view = camera.getViewMatrix();
    const roll = Math.atan2(view.m[4],view.m[5]) * 180 / Math.PI;
    assert(Math.abs(roll) < .001, "unexpected chase roll " + roll);
  } finally { game["cockpit"]?.dispose(camera); }
});
