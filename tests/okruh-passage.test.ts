import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { WebGPUDrawContext } from "@babylonjs/core/Engines/WebGPU/webgpuDrawContext";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { Scene } from "@babylonjs/core/scene";
import { createDistantBuildings, hideRacePassage } from "../client/distant-buildings";
import { buildingRoofGeometry } from "../shared/building-roofs";
import { landmarkEdges } from "../shared/landmark-reality";
import { buildingBaseHeight } from "../shared/terrain";
import { BUILDINGS } from "../shared/world";

function fixture(t: TestContext, compatibility: boolean) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "location");
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera("follow", new Vector3(-465, 2, 81), scene);
  const draws: number[][] = [];
  // Exercise Babylon's mesh submission and real WebGPU draw-context cache
  // with no device, command encoder, GPU allocation or application loop.
  const manager = {} as ConstructorParameters<typeof WebGPUDrawContext>[0];
  Object.assign(engine, {
    _isWebGPU: true, _compatibilityMode: compatibility, _bufferManager: manager,
    createDrawContext: () => new WebGPUDrawContext(manager, null!),
  });
  engine.drawElementsType = (_, start, count) => { draws.push([start, count]); };
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, "location", saved);
    else Reflect.deleteProperty(globalThis, "location");
    scene.dispose();
    engine.dispose();
  });
  function layer(search = "") {
    Object.defineProperty(globalThis, "location", {configurable: true, value: new URL("http://localhost/" + search)});
    camera.maxZ = 54;
    scene.fogEnd = 50;
    return createDistantBuildings(scene, camera);
  }
  function draw(mesh: Mesh, start: number) {
    draws.length = 0;
    assert.equal(mesh.subMeshes.length, 1);
    const sub = mesh.subMeshes[0];
    assert.equal(sub.getBoundingInfo(), mesh.getBoundingInfo());
    mesh._draw(sub, 0, 1);
    assert.deepEqual(draws, [[start, mesh.getTotalIndices() - start]]);
  }
  return {scene, layer, draw};
}

// Check the identity, winding and extent of every omitted triangle against
// the source outline, independently of the size and detail of the atlas.
function passageSize(mesh: Mesh) {
  const building = BUILDINGS.find(b => b.id === "49379059")!;
  const roof = buildingRoofGeometry(building, buildingBaseHeight(building.points))!;
  const indices = Array.from(mesh.getIndices()!);
  const points = mesh.getVerticesData("position")!;
  const first = indices[0] - roof.indices[0];
  const expected = roof.indices.map(i => i + first);
  const point = (index: number, x: number, z: number) => {
    assert.equal(Math.fround(points[3 * index]), Math.fround(x));
    assert.equal(Math.fround(points[3 * index + 2]), Math.fround(z));
  };
  let end = first;
  for (const [x, z] of roof.points) {
    point(end, x, z);
    assert.equal(Math.fround(points[3 * end + 1]), Math.fround(roof.y));
    end++;
  }
  for (const {a, b} of landmarkEdges(roof.points)) {
    point(end, ...a);
    point(end + 1, ...b);
    point(end + 2, ...b);
    point(end + 3, ...a);
    expected.push(end, end + 1, end + 2, end, end + 2, end + 3);
    end += 4;
  }
  assert.deepEqual(indices.slice(0, expected.length), expected);
  assert(indices.slice(expected.length).every(i => i < first || i >= end));
  return expected.length;
}

for (const compatibility of [true, false]) {
  test(`race skips only the covered road in a single draw and restores it, compatibilityMode=${compatibility}`, t => {
    const {scene, layer, draw} = fixture(t, compatibility);
    const mesh = layer(compatibility ? "" : "?speed60=1");
    assert.equal(!!mesh.metadata.horizonClip, compatibility);
    const count = passageSize(mesh);
    const buffer = mesh.geometry!.getIndexBuffer();
    const indices = Array.from(mesh.getIndices()!);
    const sub = mesh.subMeshes[0], material = mesh.material;
    const context = sub._getDrawWrapper(1, true)!.drawContext as WebGPUDrawContext;
    assert(context instanceof WebGPUDrawContext);
    const bundle = {} as NonNullable<WebGPUDrawContext["fastBundle"]>;
    const populate = () => { if (!compatibility) context.fastBundle = bundle; };
    draw(mesh, 0);
    for (let i = 0; i < 2; i++) {
      populate();
      const restore = hideRacePassage(scene);
      assert.equal(context.fastBundle, undefined);
      draw(mesh, count);
      populate();
      restore();
      restore();
      assert.equal(context.fastBundle, undefined);
      draw(mesh, 0);
      assert.equal(mesh.geometry!.getIndexBuffer(), buffer);
      assert.equal(mesh.material, material);
      assert.equal(mesh.subMeshes[0], sub);
      assert.deepEqual(Array.from(mesh.getIndices()!), indices);
    }
    t.diagnostic(`omitted ${count / 3} of ${indices.length / 3} triangles`);
  });
}

test("no layer, overlapping visits and a disposed or replaced layer leave no stale range", t => {
  const {scene, layer, draw} = fixture(t, true);
  const noop = hideRacePassage(scene);
  const first = layer("?speed60=1");
  const restore = hideRacePassage(scene);
  const last = hideRacePassage(scene);
  noop();
  restore();
  restore();
  draw(first, passageSize(first));
  first.dispose();
  const second = layer("?speed60=1");
  draw(second, passageSize(second));
  last();
  draw(second, 0);
  const leave = hideRacePassage(scene);
  scene.dispose();
  assert.doesNotThrow(leave);
});
