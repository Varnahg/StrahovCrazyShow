import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Camera } from "@babylonjs/core/Cameras/camera";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { BoundingSphere } from "@babylonjs/core/Culling/boundingSphere";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder";
import "@babylonjs/core/Meshes/instancedMesh";
import { Scene } from "@babylonjs/core/scene";
import { createWheelLod } from "../client/pocket-cpu";

function fixture(t: TestContext) {
  const engine = new NullEngine(), scene = new Scene(engine);
  t.after(() => { scene.dispose(); engine.dispose(); });
  const camera = new FreeCamera("follow", Vector3.Zero(), scene);
  const body = CreateBox("body", { size: 2 }, scene);
  const source = CreateBox("wheel", { size: .5 }, scene);
  const instances = [0,1,2,3].map(i => source.createInstance("wheel-" + i));
  const owners = new WeakMap(instances.map(i => [i.getBoundingInfo().boundingSphere, body] as const));
  const choose = createWheelLod(source, owners);
  source.getLOD = choose;
  const native = (sphere = body.getBoundingInfo().boundingSphere) => Mesh.prototype.getLOD.call(source, camera, sphere);
  return { scene, camera, body, source, owners, choose, native, instances };
}

test("wheel decisions match Babylon at the exact boundary, in any order and after quality changes", t => {
  const { camera, body, source, instances, native } = fixture(t);
  for (const limit of [22,38,62,38]) {
    source.removeLODLevel(null);
    source.addLODLevel(limit, null);
    for (const d of [limit, limit - 1e-12, limit + 1e-12, -limit, limit + 4, 0]) {
      camera.globalPosition.set(0,0,d);
      for (const w of instances.reverse()) assert.equal(w.getLOD(camera), native());
    }
    // Both changes occur inside the same render id and with the same sphere.
    body.position.x = limit + 1;
    body.computeWorldMatrix(true);
    assert.equal(instances[1].getLOD(camera), null);
    body.position.x = 0;
    body.computeWorldMatrix(true);
    assert.equal(instances[3].getLOD(camera), source);
  }
});

test("orthographic cameras, callbacks, screen coverage and non-null levels still invoke Babylon", t => {
  const { scene, camera, source, instances, native } = fixture(t);
  const wheel = instances[0];
  source.addLODLevel(38, null);
  camera.globalPosition.z = 100;
  camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
  camera.minZ = 2;
  assert.equal(wheel.getLOD(camera), source);
  camera.mode = Camera.PERSPECTIVE_CAMERA;
  source.useLODScreenCoverage = true;
  assert.equal(wheel.getLOD(camera), native());
  source.useLODScreenCoverage = false;
  const hits: number[] = [];
  source.onLODLevelSelection = d => hits.push(d);
  assert.equal(wheel.getLOD(camera), null);
  assert.equal(wheel.getLOD(camera), null);
  assert.deepEqual(hits, [100,100]);
  Reflect.deleteProperty(source, "onLODLevelSelection");
  source.removeLODLevel(null);
  assert.equal(wheel.getLOD(camera), source);
  const far = CreateBox("far", {size: 1}, scene);
  source.addLODLevel(38, far);
  assert.equal(wheel.getLOD(camera), far);
});

test("unknown wheels use their own bounds and a custom selector observes the live chassis sphere", t => {
  const { camera, source, owners, body, choose, instances } = fixture(t);
  source.addLODLevel(38, null);
  const unknown = new BoundingSphere(new Vector3(80,0,0), new Vector3(82,0,0));
  assert.equal(choose(camera, unknown), null);
  let calls = 0;
  const custom = createWheelLod(source, owners, function (this: Mesh, c, sphere) {
    assert.equal(this, source);
    assert.equal(c, camera);
    assert.equal(sphere, body.getBoundingInfo().boundingSphere);
    calls++;
    return null;
  });
  for (const instance of instances) assert.equal(custom(camera, instance.getBoundingInfo().boundingSphere), null);
  assert.equal(calls, 4);
});
