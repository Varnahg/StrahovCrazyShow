import assert from "node:assert/strict";
import { test } from "node:test";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { SkyWeatherController } from "../client/sky-weather";

test("campus frustum retains the angular sun, daytime moon and night moon without forcing offscreen draws", t => {
  const engine = new NullEngine(), scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const camera = new UniversalCamera("follow", new Vector3(134,20,8), scene);
  camera.minZ = .08;
  scene.activeCamera = camera;
  const sky = new SkyWeatherController(scene, { cloudsEnabled: false });
  t.after(() => { sky.dispose(); scene.dispose(); engine.dispose(); });
  for (const [name, iso] of [
    ["sun", "2026-12-30T11:00:00Z"],
    ["moon", "2026-12-20T14:00:00Z"],
    ["moon", "2026-12-23T23:00:00Z"],
  ] as const) {
    const mesh = scene.getMeshByName("astronomical " + name)!;
    for (const reach of [1100,92,54,1100]) {
      camera.maxZ = reach;
      camera.position.x += 3;
      const result = sky.update({ instant: Date.parse(iso), player: Vector3.Zero(), dt: 1/60, quality: "high" });
      const body = result[name];
      assert(body.altitude > 0);
      if (iso.includes("T14")) assert(result.sun.altitude > 0);
      const direction = new Vector3(body.x,body.y,body.z);
      camera.setTarget(camera.position.add(direction));
      scene.updateTransformMatrix(true);
      mesh.computeWorldMatrix(true);
      assert(mesh.isEnabled());
      assert(mesh.isInFrustum(scene.frustumPlanes), name + " missing at " + reach);
      const offset = mesh.position.subtract(camera.position);
      const distance = offset.length();
      if (reach === 1100) assert(Math.abs(distance - 420) < .001);
      assert(Vector3.Distance(offset.normalize(),direction) < .00001);
      const diameter = 2 * Math.atan(mesh.scaling.x / (name === "sun" ? 6 : 1) / distance);
      assert(Math.abs(diameter - body.angularDiameter) < 1e-7);
      assert.equal(mesh.alwaysSelectAsActiveMesh, false);
      camera.setTarget(camera.position.subtract(direction));
      scene.updateTransformMatrix(true);
      assert(!mesh.isInFrustum(scene.frustumPlanes));
    }
  }
  const dark = sky.update({instant: Date.parse("2026-12-30T00:00:00Z"),player:camera.position,dt:0,quality:"high"});
  assert(dark.sun.altitude < 0);
  assert(!scene.getMeshByName("astronomical sun")!.isEnabled());
});
