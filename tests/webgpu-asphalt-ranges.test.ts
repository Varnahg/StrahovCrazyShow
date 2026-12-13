import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import groundSources from "./fixtures/static-ground-source.json";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { Scene } from "@babylonjs/core/scene";
import { createSkyFirstMaterialComparator } from "../client/opaque-sort";
import "../client/render-shaders";
import { enableStaticOpaqueRanges, staticOpaqueRangeEnd } from "../client/static-opaque-ranges";
import { chunkStaticMesh } from "../client/static-submesh-chunks";
import { buildStreets } from "../client/streets-renderer";
import { buildTerrain } from "../client/terrain-renderer";
import { buildLandcover } from "../client/vegetation";
import { CAMPUS_COURTS } from "../shared/campus-exterior";
import { GROUND_RECTS, TERRAIN_COVERAGE } from "../shared/world";

/** NullEngine still runs native Babylon culling, sorting, Mesh.render and indexed
 * dispatch. The capability switch exercises the compatibility policy after warmup. */
class DispatchEngine extends NullEngine {
  compatibilityDispatch = false;
  override get isWebGPU() { return this.compatibilityDispatch; }
  override createRawTexture(...args: Parameters<NullEngine["createRawTexture"]>) {
    const texture = super.createRawTexture(...args);
    // NullEngine retains the supplied pixels without a GPU upload completion.
    if (args[0]) texture.isReady = true;
    return texture;
  }
}

function sceneFixture(t: TestContext) {
  const engine = new DispatchEngine();
  const scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const camera = new FreeCamera("fixed camera", new Vector3(10, 1, -32), scene);
  camera.setTarget(new Vector3(10, 1, 6));
  scene.activeCamera = camera;
  const sky = new Mesh("sky sort identity", scene);
  const setBackend = (compatible: boolean) => {
    engine.compatibilityDispatch = compatible;
    scene.setRenderingOrder(0, createSkyFirstMaterialComparator(scene, sky));
  };
  setBackend(false);
  t.after(() => {
    engine.compatibilityDispatch = false;
    scene.dispose();
    engine.dispose();
  });
  return { engine, scene, camera, sky, setBackend };
}

function fixture(t: TestContext) {
  const context = sceneFixture(t);
  const { scene } = context;
  const mesh = new Mesh("mapped-surfaces:asphalt", scene);
  const data = new VertexData();
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  // The middle cell is far above the frustum. The two visible pairs have
  // disjoint index ranges, even though they are adjacent in the render queue.
  for (const [cell, height] of [0, 0, 200, 0, 0].entries()) {
    const x = 1 + 4 * cell;
    positions.push(x, height, 5, x + 1, height, 5, x, height, 6);
    normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
    indices.push(3 * cell, 3 * cell + 2, 3 * cell + 1);
  }
  Object.assign(data, { positions, indices, normals });
  data.applyToMesh(mesh);
  const material = new StandardMaterial("street:asphalt", scene);
  material.disableLighting = true;
  mesh.material = material;
  mesh.isPickable = false;
  mesh.freezeWorldMatrix();
  chunkStaticMesh(mesh, 4);
  assert.equal(mesh.subMeshes.length, 5);
  enableStaticOpaqueRanges(mesh);
  return { ...context, mesh };
}

async function warm(scene: Scene) {
  for (let i = 0; i < 3; i++) {
    scene.render();
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

type Draw = { start: number; count: number };
function recordDispatch(t: TestContext, { engine, scene, mesh }: ReturnType<typeof fixture>) {
  const render = Mesh.prototype.render;
  const draw = engine.drawElementsType.bind(engine);
  const attempts: number[] = [];
  const commands: Draw[] = [];
  let inside = false;
  t.mock.method(Mesh.prototype, "render", function (this: Mesh, ...args: Parameters<Mesh["render"]>) {
    const previous = inside;
    inside = this === mesh;
    if (inside) attempts.push(args[0].indexStart);
    try { return render.call(this, ...args); }
    finally { inside = previous; }
  });
  t.mock.method(engine, "drawElementsType", (...args: Parameters<NullEngine["drawElementsType"]>) => {
    draw(...args);
    if (inside) commands.push({ start: args[1], count: args[2] });
  });
  return () => {
    attempts.length = commands.length = 0;
    scene.render();
    const indices = mesh.getIndices()!;
    const emitted = commands.flatMap(({ start, count }) => Array.from(indices.slice(start, start + count)));
    return { attempts: [...attempts], commands: [...commands], emitted };
  };
}

test("native opaque sorting combines only visible consecutive asphalt ranges and preserves each dispatched index", async t => {
  const f = fixture(t);
  const originalRanges = () => f.mesh.subMeshes.map(sub => [sub.indexStart, sub.indexCount]);
  const original = originalRanges();
  const buffer = f.mesh.geometry!.getIndexBuffer();
  await warm(f.scene);
  const frame = recordDispatch(t, f);
  const baseline = frame();
  assert.deepEqual(baseline.attempts, [0, 3, 9, 12]);
  assert.deepEqual(baseline.commands, baseline.attempts.map(start => ({ start, count: 3 })));
  assert.equal(f.scene.getActiveIndices(), baseline.emitted.length);
  f.setBackend(true);
  const grouped = frame();
  assert.deepEqual(grouped.attempts, [0, 9]);
  assert.deepEqual(grouped.commands, [{ start: 0, count: 6 }, { start: 9, count: 6 }]);
  assert.deepEqual(grouped.emitted, baseline.emitted);
  assert.equal(f.scene.getActiveIndices(), grouped.emitted.length);
  assert.deepEqual(originalRanges(), original);
  assert.equal(f.mesh.geometry!.getIndexBuffer(), buffer);
  const compare = createSkyFirstMaterialComparator(f.scene, new Mesh("transparent sort identity", f.scene));
  f.scene.setRenderingOrder(0, compare, compare, compare);
  f.mesh.material!.alpha = 0.5;
  await warm(f.scene);
  assert.deepEqual(frame(), baseline, "transparent draws cannot consume the opaque range hook");
  f.camera.setTarget(new Vector3(10, 1, -80));
  assert.deepEqual(frame(), { attempts: [], commands: [], emitted: [] });
});

test("all static terrain, joined street and mapped landcover sources submit only their contiguous visible ranges", async t => {
  const context = sceneFixture(t);
  const { scene, camera, sky, setBackend } = context;
  const streets = buildStreets({ scene, lights: [] });
  const terrain = buildTerrain({ scene, rects: GROUND_RECTS, bounds: TERRAIN_COVERAGE });
  const excludedCourts = new Set(CAMPUS_COURTS.map(court => court.osmId));
  buildLandcover(scene, excludedCourts);
  const landcover = scene.meshes.filter((mesh): mesh is Mesh =>
    mesh instanceof Mesh && mesh.metadata?.vegetation === "mapped-surface");
  for (const mesh of landcover) {
    const footprints: { id: string }[] = mesh.metadata.sourceFootprints;
    assert.ok(footprints.length > 0 && footprints.every(f => !excludedCourts.has(f.id)));
    assert.equal(mesh.metadata.shadowCaster, false);
    assert.equal(mesh.material?.metadata.surfaceKind === "grass", mesh.name === "mapped surface #788268");
    if (mesh.name === "mapped surface #6f7561") {
      assert.ok(mesh.material instanceof StandardMaterial);
      assert.equal(mesh.material.diffuseTexture?.name, "authored quiet ground #6f7561");
    }
  }
  const meshes = [terrain.mesh, ...landcover, ...streets.meshes.filter(mesh => mesh.metadata?.kind === "joined-pavement")];
  const expectedNames = [...groundSources.sources.map(s => s.name), ...groundSources.terrain20261025.addedMeshNames];
  assert.deepEqual(meshes.map(m => m.name).sort(), expectedNames.sort(), "all canonical ground sources are exercised");
  const sand = landcover.find(mesh => mesh.name === "mapped surface #bcb08b");
  assert.equal(sand?.subMeshes.length, 1, "the real sand patch is a singleton control");
  camera.position.set(0, 600, -1);
  camera.setTarget(Vector3.Zero());
  camera.mode = FreeCamera.ORTHOGRAPHIC_CAMERA;
  for (const [view, extent] of [["campus", 1000], ["clipped", 240]] as const) {
    camera.orthoLeft = camera.orthoBottom = -extent;
    camera.orthoRight = camera.orthoTop = extent;
    await warm(scene);
    setBackend(true);
    const compare = createSkyFirstMaterialComparator(scene, sky);
    for (const mesh of meshes) {
      const label = view + " " + mesh.name;
      const frame = recordDispatch(t, { ...context, mesh });
      // Keep the same native ordering and backend policy, but omit the range hook.
      scene.setRenderingOrder(0, (a, b) => compare(a, b));
      const baseline = frame();
      if (view === "campus") assert.equal(baseline.commands.length, mesh.subMeshes.length, label);
      else assert.ok(baseline.commands.length < mesh.subMeshes.length, label + " excludes distant cells");

      scene.setRenderingOrder(0, compare);
      const grouped = frame();
      assert.deepEqual(grouped.emitted, baseline.emitted, label + " index sequence");
      const expected: Draw[] = [];
      for (const command of baseline.commands) {
        const last = expected.at(-1);
        if (last && last.start + last.count === command.start) last.count += command.count;
        else expected.push({ ...command });
      }
      assert.deepEqual(grouped.commands, expected, label + " submits exactly the contiguous ranges");
      assert.deepEqual(grouped.attempts, expected.map(range => range.start), label + " mesh calls");
      if (view === "campus") assert.equal(expected.length, 1, label + " covers the whole buffer");
      if (view === "clipped" && mesh.name === "mapped surface #6f7561") {
        assert.equal(baseline.commands.length, 3, "three woodland cells are visible");
        assert.deepEqual(grouped.commands, baseline.commands, "disjoint woodland cells retain the original draws");
      }
      if (mesh === sand) assert.deepEqual(grouped, baseline, "the original singleton draw path is preserved");
      t.diagnostic(`${label}: ${baseline.commands.length} -> ${grouped.commands.length} indexed draws, ${grouped.emitted.length} indices`);
      t.mock.restoreAll();
    }
  }
});

test("cold, dirty, unequal-effect, other-mesh and auxiliary-pass entries bound a range at its first ineligible neighbour", async t => {
  const { engine, scene, mesh, camera, setBackend } = fixture(t);
  const [first, second, , fourth] = mesh.subMeshes;
  const pair = [first, second];
  engine.currentRenderPassId = camera.renderPassId;
  setBackend(true);
  assert.equal(staticOpaqueRangeEnd(scene, pair, 0), 0, "cold wrappers");
  setBackend(false);
  const other = mesh.clone("another source owner")!;
  const pointMaterial = new StandardMaterial("alternate effect", scene);
  pointMaterial.disableLighting = true;
  pointMaterial.pointsCloud = true;
  other.material = pointMaterial;
  await warm(scene);
  engine.currentRenderPassId = camera.renderPassId;
  setBackend(true);
  assert.equal(staticOpaqueRangeEnd(scene, pair, 0), 1, "same ready effect");
  t.mock.getter(engine, "snapshotRendering", () => true);
  assert.equal(staticOpaqueRangeEnd(scene, pair, 0), 0, "snapshot recording/replay");
  t.mock.restoreAll();
  assert.equal(staticOpaqueRangeEnd(scene, [first, fourth], 0), 0, "index gap");
  assert.equal(staticOpaqueRangeEnd(scene, [first, other.subMeshes[1], second], 0), 0, "other mesh interrupts sorted queue");
  const wrapper = second._getDrawWrapper(camera.renderPassId, false)!;
  const previousEffect = wrapper.effect!;
  const alternateEffect = other.subMeshes[0].effect!;
  assert.ok(alternateEffect.isReady());
  assert.notEqual(alternateEffect, previousEffect);
  const previousDefines = second.materialDefines!;
  previousDefines.markAsTexturesDirty();
  assert.equal(staticOpaqueRangeEnd(scene, pair, 0), 0, "dirty defines");
  previousDefines.markAsProcessed();
  try {
    wrapper.effect = alternateEffect;
    assert.equal(staticOpaqueRangeEnd(scene, pair, 0), 0, "different ready effect identity");
  } finally {
    wrapper.effect = previousEffect;
  }
  const auxiliary = engine.createRenderPassId("auxiliary pass");
  try {
    engine.currentRenderPassId = auxiliary;
    assert.equal(staticOpaqueRangeEnd(scene, pair, 0), 0, "auxiliary pass");
  } finally {
    engine.currentRenderPassId = camera.renderPassId;
    engine.releaseRenderPassId(auxiliary);
  }
  assert.equal(staticOpaqueRangeEnd(scene, pair, 0), 1);
});

test("an exception in the grouped draw restores original ranges for the next native draw", async t => {
  const f = fixture(t);
  await warm(f.scene);
  f.setBackend(true);
  const { mesh, engine } = f;
  let groupedSize = 0;
  const original = engine.drawElementsType.bind(engine);
  const failure = t.mock.method(engine, "drawElementsType", (...args: Parameters<NullEngine["drawElementsType"]>) => {
    if (args[2] > 3) {
      groupedSize = args[2];
      throw Error("fixture draw failure");
    }
    original(...args);
  });
  assert.throws(() => f.scene.render(), /fixture draw failure/);
  failure.mock.restore();
  assert.equal(groupedSize, 6);
  assert.deepEqual(mesh.subMeshes.map(sub => sub.indexCount), [3, 3, 3, 3, 3]);
  f.setBackend(false);
  const next = recordDispatch(t, f)();
  assert.deepEqual(next.commands, [0, 3, 9, 12].map(start => ({ start, count: 3 })));
});

test("a wrapper forwarding the old render signature or a rejected first cell cannot swallow the following cells", async t => {
  const f = fixture(t);
  await warm(f.scene);
  const frame = recordDispatch(t, f);
  const baseline = frame();
  f.setBackend(true);
  const nativeRender = f.mesh.render;
  // A pre-existing wrapper forwards only the original three arguments.
  const legacy = t.mock.method(f.mesh, "render", function (this: Mesh, sub, alpha, replacement) {
    return nativeRender.call(this, sub, alpha, replacement);
  } as Mesh["render"]);
  assert.deepEqual(frame(), baseline);
  legacy.mock.restore();
  const material = f.mesh.material as StandardMaterial;
  const ready = material.isReadyForSubMesh.bind(material);
  t.mock.method(material, "isReadyForSubMesh", (...args: Parameters<typeof ready>) =>
    args[1] !== f.mesh.subMeshes[0] && ready(...args));
  const partlyReady = frame();
  assert.deepEqual(partlyReady.attempts, baseline.attempts, "custom readiness requires the individual path");
  assert.deepEqual(partlyReady.commands, baseline.commands.slice(1));
  assert.deepEqual(partlyReady.emitted, baseline.emitted.slice(3));
});
