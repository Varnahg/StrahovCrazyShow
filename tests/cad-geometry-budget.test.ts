import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Ray } from "@babylonjs/core/Culling/ray";
import { Scene } from "@babylonjs/core/scene";
import { loadCadBuildings } from "../client/cad-buildings";
import { cadFloorOf, createCadGeometryBudget } from "../client/cad-geometry-budget";
import { cadMeshRole } from "../client/cad-interior-visibility";
import { SceneFrameMetrics } from "../client/scene-frame-metrics";
import { CAD_BUILDINGS } from "../shared/cad-buildings";
import { cadLocalToWorld } from "../shared/cad-building-geometry";
import repairs from "../shared/data/assets/cad-surface-repair-20261114.json";

test("compact CAD selects indexed shells outside and restores the current floor on re-entry", async t => {
  const engine = new NullEngine(), scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  scene.skipFrustumClipping = true;
  const camera = new FreeCamera("all CAD", new Vector3(110, 2, 20), scene);
  scene.activeCamera = camera;
  const metrics = new SceneFrameMetrics(scene, camera, { current: 0 }, true);
  t.after(() => { metrics.dispose(); scene.dispose(); engine.dispose(); });
  const urls = new Set(Object.values(repairs).map(pin => pin.url + "?v=" + pin.sha256));
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.ok(urls.delete(url), url);
    return new Response(new Uint8Array(await readFile("public" + url.split("?")[0])));
  });
  const controller = await loadCadBuildings(scene, CAD_BUILDINGS, { compactCad: true });
  assert.equal(urls.size, 0);
  const originalIndexBuffers = scene.meshes.map(mesh => mesh.geometry?.getIndexBuffer());
  const exteriorCount = (id: string) => scene.meshes
    .filter(mesh => mesh.metadata?.cadBuilding === id && mesh.isEnabled())
    .reduce((n, mesh) => n + mesh.subMeshes.reduce((sum, sub) => sum + sub.indexCount / 3, 0), 0);
  const outside = camera.position.clone();
  const b1 = 71_253, b6 = 93_878 + 1_116;
  assert.equal(exteriorCount("b01"), b1);
  assert.equal(exteriorCount("b06"), b6);
  const b6Interior = scene.meshes.filter(mesh =>
    !mesh.metadata?.cadEntrySlice && cadMeshRole(mesh).startsWith("interior-"));
  const enabledFloors = () => [...new Set(b6Interior.filter(mesh => mesh.isEnabled()).map(cadFloorOf))].sort();
  const atFloor = (eye: Vector3) => {
    camera.position.copyFrom(eye);
    controller.updateVisibility(eye);
    return enabledFloors();
  };
  assert.deepEqual(enabledFloors(), []);
  // Captured stair and room positions in the archived B6 walk.
  const stair = new Vector3(1.03648, 4.29720, -73.29002);
  const room = new Vector3(6.63536, 5.33733, -70.74886);
  const top = new Vector3(6.53258, 17.33756, -34.10628);
  assert.deepEqual(atFloor(stair), ["n02"]);
  assert.deepEqual(atFloor(room), ["n02"]);
  const n02 = exteriorCount("b06");
  assert.ok(n02 > b6 && n02 < 230_000, String(n02));
  assert.deepEqual(atFloor(top), ["n06"]);
  assert.deepEqual(atFloor(room), ["n02"]);
  assert.equal(exteriorCount("b06"), n02);
  const checkDepth = (eye: Vector3, direction: Vector3, expected: number) => {
    atFloor(eye);
    const ray = new Ray(eye, direction.normalizeToNew());
    const hit = scene.pickWithRay(ray, mesh => mesh.isEnabled() && mesh.metadata?.cadBuilding === "b06");
    assert.ok(hit?.hit, "The landing cannot see through the original wall");
    assert.ok(Math.abs(hit.distance / direction.length() - expected) < 0.02,
      JSON.stringify({ expected, actual: hit.distance / direction.length(), mesh: hit.pickedMesh?.name }));
  };
  // The mezzanine sees the corridor above, the next landing sees the floor below.
  checkDepth(new Vector3(-1.889234, 3.837597, -71.449081), new Vector3(.854111, .028570, -.702193), 12.138);
  checkDepth(new Vector3(9.558110, 8.337558, -38.741653), new Vector3(1.176386, -.571209, .310421), 4.68);
  const placement = CAD_BUILDINGS[1].placement;
  const world = (point: Vector3) => {
    const { x, y, z } = cadLocalToWorld(point, placement);
    return new Vector3(x, y, z);
  };
  const entryRay = (eye: Vector3, direction: Vector3, depth: number) =>
    checkDepth(world(eye), world(eye.add(direction)).subtract(world(eye)), depth);
  controller.setDoorStates([{ id: "b06:n01-door-4D6C", open: true }]);
  entryRay(new Vector3(-7.959003,3.1075,-21.6913365), new Vector3(1,0,.4/1.06794369), 9.5135);
  entryRay(new Vector3(-9.159003,3.1075,-21.6913365), new Vector3(1,-.44444444/2.20953869,.26666667/1.06794369), 10.7135);
  controller.setDoorStates([{ id: "b06:n01-door-4D6C", open: false }]);
  assert.deepEqual(atFloor(outside), []);
  assert.equal(exteriorCount("b06"), b6);
  scene.meshes.forEach((mesh, i) => assert.equal(mesh.geometry?.getIndexBuffer(), originalIndexBuffers[i]));
  const slice = scene.meshes.find(mesh => mesh.metadata?.cadEntrySlice)!;
  const id = slice.metadata.cadEntryDoors[0];
  controller.setDoorStates([{ id, open: true }]);
  assert.ok(slice.isEnabled());
  controller.setDoorStates([{ id, open: false }]);
  assert.ok(!slice.isEnabled());
  await scene.whenReadyAsync();
  metrics.startColorFrame();
  scene.render();
  metrics.finishColorFrame(true);
  const result = metrics.snapshot(1,1).geometry.colorSubmission!;
  assert.ok(result.valid);
  assert.equal(result.triangles, b1+b6);
  controller.dispose();
  assert.equal(scene.meshes.length, 0);
});

test("surface masks are bound to their exact repaired asset and complete mesh set", () => {
  const floors = [{ id: "n01", elevation: 0 }];
  const site = CAD_BUILDINGS[0].site;
  assert.equal(createCadGeometryBudget(site, repairs.b06.sha256, [], floors), undefined);
  assert.throws(() => createCadGeometryBudget(site, repairs.b01.sha256, [], floors), /geometrie CAD/);
});
