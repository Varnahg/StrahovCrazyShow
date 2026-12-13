import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { WebGPUShaderProcessorWGSL } from "@babylonjs/core/Engines/WebGPU/webgpuShaderProcessorsWGSL";
import { WebGPUShaderProcessingContext } from "@babylonjs/core/Engines/WebGPU/webgpuShaderProcessingContext";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import "@babylonjs/core/Meshes/Builders/boxBuilder";
import { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { Scene } from "@babylonjs/core/scene";
import { SceneFrameMetrics } from "../client/scene-frame-metrics";
import { SceneObjectBudget } from "../client/scene-object-budget";
import { treeSeasonSeed } from "../client/tree-instance-plan";
import { TreePrototypeMesh } from "../client/tree-prototype-instances";
import { TreeRenderer } from "../client/tree-renderer";
import { TreeWindPlugin } from "../client/tree-wind";
import { loadVegetation } from "../client/vegetation";
import treeCatalog from "../shared/data/assets/tree-quarter-rollout-20261113.json";
import { groundHeight } from "../shared/terrain";
import { getTreeSeasonState, phenologyForTree } from "../shared/tree-season";
import { treeTrunkCollision } from "../shared/vegetation";
import { TREES } from "../shared/world";

async function localAsset(url: string) {
  assert.match(url, /^\/(models\/vegetation|textures)\//);
  assert.doesNotMatch(url, /\/runtime\//);
  return new Response(Uint8Array.from(await readFile("public" + url)));
}

// Keep native culling, PBR, dispatch and buffer packing. Record the matrices
// Babylon actually binds to each indexed draw before the CPU driver stops.
class TreeEngine extends NullEngine {
  private readonly uploads = new WeakMap<object, Float32Array>();
  private matrices?: Float32Array;
  readonly drawn: string[] = [];
  override createDynamicVertexBuffer(...args: Parameters<NullEngine["createDynamicVertexBuffer"]>) {
    const buffer = super.createDynamicVertexBuffer(...args);
    this.uploads.set(buffer, args[0] as Float32Array);
    return buffer;
  }
  override updateDynamicVertexBuffer(...args: Parameters<NullEngine["updateDynamicVertexBuffer"]>) {
    this.uploads.set(args[0], args[1] as Float32Array);
    super.updateDynamicVertexBuffer(...args);
  }
  override bindBuffers(...args: [...Parameters<NullEngine["bindBuffers"]>, overrides?: Record<string, VertexBuffer>]) {
    const buffer = args[3]?.world0?.getBuffer();
    this.matrices = buffer ? this.uploads.get(buffer) : undefined;
    super.bindBuffers(args[0], args[1], args[2]);
  }
  override unbindInstanceAttributes() {}
  override drawElementsType(...args: Parameters<NullEngine["drawElementsType"]>) {
    if (!args[3]) return;
    assert.ok(this.matrices);
    for (let i = 0; i < args[3]; i++)
      this.drawn.push(args[2] + ":" + this.matrices.subarray(i * 16, (i + 1) * 16).join(","));
  }
}

test("the 30-prototype budget dispatches 110 independent trees through Babylon with the original camera", async t => {
  const requests: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url);
    return localAsset(url);
  });
  const run = async (instanced: boolean) => {
    requests.length = 0;
    const engine = new TreeEngine({ renderWidth: 1020, renderHeight: 493, textureSize: 1,
      deterministicLockstep: false, lockstepMaxSteps: 4 });
    engine.getCaps().instancedArrays = true;
    const scene = new Scene(engine);
    scene.useRightHandedSystem = true;
    // Recorded frame 15664, same internal projection as tree-budget-geometry.
    const camera = new FreeCamera("east", new Vector3(351.5143737792969, -1.8612498044967651, 91.62267303466797), scene);
    camera.setTarget(camera.position.add(new Vector3(-.9249925288918239, -.24620213337341992, -.289436229620075)));
    camera.fov = .85; camera.minZ = .08; camera.maxZ = 1100;
    const metrics = new SceneFrameMetrics(scene, camera, { current: 0 }, true);
    const vegetation = await loadVegetation(scene, {
      ...(instanced ? { treePrototypeLimit: 30 } : { treeCatalog, treeTriangleLimit: 95_000 }),
      visualFeatures: { trees: "normal", groundVegetation: false },
    });
    const budget = new SceneObjectBudget(scene, camera, () => vegetation);
    const stats = vegetation.stats, minimum = vegetation.minimumTreeTriangles;
    let time = 0;
    const update = (month: number, quality = "low", player = { x: 336.854736328125, y: -6.442307186126709, z: 87.02550506591797 }) => {
      const season = getTreeSeasonState(Date.UTC(2026, month, 17));
      vegetation.update({ time: ++time, dt: 1 / 60, quality, player, season, daylight: 1, wind: { x: 1, z: 0, speed: 6 } });
      return season;
    };
    const render = async (sceneBudget = true) => {
      for (let frame = 0; frame < 16; frame++) {
        engine.drawn.length = 0;
        metrics.startColorFrame();
        scene.render();
        metrics.finishColorFrame(true);
        const color = metrics.snapshot(frame, 0).geometry.colorSubmission!;
        assert.ok(color.valid);
        const active = scene.getActiveMeshes();
        const visible = active.data.slice(0, active.length);
        const draws = new Set(visible.map(m => m instanceof InstancedMesh ? m.sourceMesh : m)).size;
        if (color.draws !== draws) { await setImmediate(); continue; }
        assert.ok(draws > 0);
        const triangles = visible.reduce((n, m) => n + m.subMeshes[0].indexCount / 3, 0);
        assert.equal(color.triangles, triangles);
        assert.equal(color.budgetTreeTriangles, triangles);
        if (sceneBudget) assert.equal(budget.stats.estimatedTriangles, triangles);
        assert.ok(triangles <= stats.treeTriangleLimit!);
        if (instanced) {
          const expected = visible.map(m => m.subMeshes[0].indexCount + ":" + m.getWorldMatrix().m.join(","));
          assert.deepEqual(engine.drawn.sort(), expected.sort());
        }
        return { draws, triangles, parts: visible.length };
      }
      assert.fail("Tree draw submission did not settle");
    };
    try {
      assert.equal(stats.loadError, undefined);
      assert.equal(stats.treeInstances, 110);
      assert.equal(stats.rankEnabledTreeInstances, 110);
      assert.equal(stats.legacyTreeInstances, 0);
      assert.equal(stats.uniqueTreeModels, instanced ? 30 : 110);
      assert.equal(stats.treeFetchRequests, requests.length);
      assert.equal(requests.filter(url => url.endsWith(".glb")).length, stats.uniqueTreeModels);
      assert.equal(requests.filter(url => url.endsWith(".bin")).length, instanced ? 27 : 107);
      const initialRequests = requests.length;
      assert.equal(stats.loadedTreeMeshes, scene.geometries.length);
      assert.equal(scene.transformNodes.length, TREES.length);
      const enabled = () => scene.meshes.filter(mesh => mesh.isEnabled() && mesh.isVisible);
      const measure = () => {
        const active = enabled();
        const wood = active.filter(m => m.metadata.treeRole === "wood");
        assert.equal(wood.length, 110);
        assert.equal(new Set(wood.map(m => m.metadata.osmId)).size, 110);
        const cost = active.reduce((n, m) => n + m.subMeshes[0].indexCount / 3, 0);
        assert.equal(cost, stats.activeTreeTriangles);
        assert.ok(cost <= stats.treeTriangleLimit!);
        return cost;
      };
      update(6);
      assert.deepEqual(stats.treeDetailCounts, [0, 3, 107]);
      const east = await render();
      assert.ok(east.triangles < 30_000);
      scene.skipFrustumClipping = true;
      await vegetation.setVisualFeatures({ trees: "far-only", groundVegetation: false });
      const horizon = await render();
      assert.equal(horizon.triangles, minimum);
      assert.ok(minimum < 30_000);
      const result = { instanced, east, horizon, requests: initialRequests, fetched: stats.treeFetchedBytes!,
        geometry: stats.treePilotGeometryBytes!, owners: stats.loadedTreeMeshes };
      t.diagnostic(JSON.stringify(result));
      if (!instanced) return result;

      const placements = scene.meshes.filter(m => m instanceof InstancedMesh);
      assert.equal(new Set(placements.map(m => m.metadata.sourceTreeModel)).size, 30);
      const trees = new Map(TREES.map(tree => [tree.osmId, tree]));
      let radiusError = 0;
      for (const mesh of placements) {
        const tree = trees.get(mesh.metadata.osmId)!;
        assert.ok(mesh.sourceMesh instanceof TreePrototypeMesh);
        assert.equal(mesh.geometry, mesh.sourceMesh.geometry);
        assert.equal(mesh.parent!.metadata.sourceTreeId, tree.osmId);
        assert.equal(mesh.metadata.provenance, tree.provenance);
        assert.equal(mesh.metadata.shadowCaster, true);
        assert.equal(mesh.metadata.treeBudgetVariant, true);
        const root = new Vector3(tree.x, groundHeight(tree.x, tree.z), tree.z);
        assert.ok(Vector3.Distance(mesh.getWorldMatrix().getTranslation(), root) < 1e-4);
        assert.ok(mesh.getWorldMatrix().determinant() > 0);
        if (mesh.metadata.treeRole === "wood") {
          // Project the actual first ring of the tapered, slightly tilted
          // stem onto the horizontal plane, independent of manifest metadata.
          const positions = mesh.getVerticesData("position")!, indices = mesh.getIndices()!;
          let radius = 0;
          for (let i = 0; i < indices.length && (i === 0 || indices[i] === indices[i - 5]); i += 6) {
            const v = Vector3.FromArray(positions, indices[i] * 3);
            const point = Vector3.TransformCoordinates(v, mesh.getWorldMatrix());
            radius = Math.max(radius, Math.hypot(point.x - tree.x, point.z - tree.z));
          }
          radiusError = Math.max(radiusError, Math.abs(treeTrunkCollision(tree).radius - radius));
        }
      }
      t.diagnostic("max projected ring radius error (m)=" + radiusError);
      assert.ok(radiusError < .004);
      await vegetation.setVisualFeatures({ trees: "normal", groundVegetation: false });
      // Check the minimum without SceneObjectBudget restoring spare capacity.
      budget.dispose();
      for (const month of [6, 9, 0, 3]) {
        let peak = 0;
        for (const tree of TREES) {
          camera.position.set(tree.x, groundHeight(tree.x, tree.z) + 2, tree.z);
          update(month, "high", camera.position);
          assert.ok(stats.treeDetailCounts![0] > 0);
          peak = Math.max(peak, measure());
        }
        const season = update(month, "high", camera.position);
        for (const mesh of placements) if (mesh.metadata.treeRole === "foliage") {
          const { family, phenology } = mesh.metadata.treeSeason;
          assert.equal(phenology, phenologyForTree(season, family, treeSeasonSeed(mesh.metadata.osmId)));
          assert.equal(mesh.subMeshes[0].indexCount, mesh.sourceMesh.subMeshes[0].indexCount);
          if (month === 0) assert.equal(mesh.subMeshes[0].indexCount > 0, family === "evergreen-conifer");
        }
        const regular = measure();
        if (month === 6) assert.ok(peak < 80_000);
        assert.equal((await render(false)).triangles, regular);
        vegetation.setTreeTriangleLimit(minimum);
        assert.deepEqual(stats.treeDetailCounts, [0, 0, 110]);
        assert.ok(measure() <= minimum);
        assert.equal((await render(false)).triangles, measure());
        assert.throws(() => vegetation.setTreeTriangleLimit(minimum - 1), RangeError);
        vegetation.setTreeTriangleLimit(minimum + 1500);
        measure();
        vegetation.setTreeTriangleLimit(95_000);
        assert.equal(measure(), regular);
        t.diagnostic("month=" + (month + 1) + " peak=" + peak);
      }
      const moved = placements.find(m => m.metadata.sourceTreeModel !== m.metadata.osmId)!;
      const sibling = moved.sourceMesh.instances.find(m => m !== moved)!;
      const before = sibling.getWorldMatrix().clone();
      assert.ok(vegetation.setTreeTransform(moved.metadata.osmId, { x: 7, y: 3, z: 11 }, Math.PI / 2));
      assert.ok(before.equals(sibling.getWorldMatrix()));
      assert.deepEqual(moved.getWorldMatrix().getTranslation().asArray(), [7, 3, 11]);
      assert.equal((await render(false)).triangles, measure());
      assert.equal(requests.length, initialRequests);
      assert.equal(stats.pendingTreeLoads, 0);
      return result;
    } finally {
      budget.dispose(); metrics.dispose(); vegetation.dispose(); vegetation.dispose();
      assert.equal(vegetation.minimumTreeTriangles, 0);
      assert.equal(stats.uniqueTreeModels, 0);
      assert.equal(scene.meshes.length + scene.transformNodes.length + scene.geometries.length, 0);
      assert.ok(!scene.textures.some(texture => texture.name.startsWith("data:/")));
      scene.dispose(); engine.dispose();
    }
  };
  const previous = await run(false), shared = await run(true);
  assert.ok(shared.geometry < previous.geometry && shared.fetched < previous.fetched);
  assert.ok(shared.east.draws < previous.east.draws);
  assert.ok(shared.horizon.draws < previous.horizon.draws);
  assert.ok(shared.horizon.triangles <= previous.horizon.triangles);
  assert.equal(shared.horizon.parts, previous.horizon.parts);
});

class NativeTreeEngine extends TreeEngine {
  constructor() {
    super();
    this._isWebGPU = true;
    this._webGLVersion = 2;
    this._shaderPlatformName = "WEBGPU";
  }
  override _getShaderProcessor() { return new WebGPUShaderProcessorWGSL(); }
  override _getShaderProcessingContext(language: ShaderLanguage) { return new WebGPUShaderProcessingContext(language); }
}

test("regular tree instances bind their own root and scale in native WGSL and GLSL PBR", async () => {
  for (const native of [false, true]) {
    const engine = native ? new NativeTreeEngine() : new TreeEngine();
    engine.getCaps().instancedArrays = true;
    const scene = new Scene(engine);
    try {
      new FreeCamera("camera", new Vector3(0, 0, -10), scene);
      const owner = new TreePrototypeMesh("test foliage", scene);
      VertexData.CreateBox({}).applyToMesh(owner);
      owner.setEnabled(false);
      const material = new PBRMaterial("tree", scene);
      owner.material = material;
      new TreeWindPlugin(material, { time: 1, x: 2, z: 3 });
      const instance = owner.createInstance("site");
      instance.position.set(1, 0, 3);
      instance.scaling.set(.5, 1.8, .5);
      instance.rotation.y = Math.PI / 3;
      for (let i = 0; i < 16 && !engine.drawn.length; i++) {
        scene.render();
        await setImmediate();
      }
      assert.equal(engine.drawn.length, 1);
      const effect = owner.subMeshes[0].effect!;
      assert.equal(material.shaderLanguage, native ? ShaderLanguage.WGSL : ShaderLanguage.GLSL);
      assert.match(effect.defines, /^#define INSTANCES$/m);
      assert.match(effect.defines, /^#define NONUNIFORMSCALING$/m);
      assert.doesNotMatch(effect.defines, /^#define THIN_INSTANCES$/m);
      const shader = effect.vertexSourceCode;
      assert.match(shader, native ? /treeRoot = vertexInputs\.world3\.xz/ : /treeRoot=world3\.xz/);
      assert.match(shader, native ? /length\(vertexInputs\.world1\.xyz\)/ : /length\(world1\.xyz\)/);
      if (native) assert.doesNotMatch(shader, /treeRoot = (mesh|uniforms)\.world/);
    } finally { scene.dispose(); engine.dispose(); }
  }
});

test("a failed shared prototype cannot partially populate the campus or activate legacy IO", async t => {
  const engine = new NullEngine(), scene = new Scene(engine);
  const renderer = new TreeRenderer(scene, { treeCatalog, treeTriangleLimit: 95_000, treePrototypeLimit: 30 });
  t.after(() => { renderer.dispose(); scene.dispose(); engine.dispose(); });
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.endsWith(".glb")) return new Response(null, { status: 404 });
    return localAsset(url);
  });
  await renderer.load();
  assert.match(renderer.stats.loadError!, /404/);
  assert.equal(renderer.stats.treeInstances, 0);
  assert.equal(scene.meshes.length + scene.geometries.length + scene.transformNodes.length, 0);
});

test("a failure during instance creation releases every staged owner and placement", async t => {
  const engine = new NullEngine(), scene = new Scene(engine);
  const renderer = new TreeRenderer(scene, { treePrototypeLimit: 30 });
  t.after(() => { renderer.dispose(); scene.dispose(); engine.dispose(); });
  t.mock.method(globalThis, "fetch", localAsset);
  const create = TreePrototypeMesh.prototype.createInstance;
  let created = 0;
  t.mock.method(TreePrototypeMesh.prototype, "createInstance", function (this: TreePrototypeMesh, name: string) {
    if (++created === 50) throw new Error("placement failure");
    return create.call(this, name);
  });
  await renderer.load();
  assert.match(renderer.stats.loadError!, /placement failure/);
  assert.equal(renderer.stats.treeInstances, 0);
  assert.equal(renderer.stats.activeTreeTriangles, 0);
  assert.equal(renderer.stats.treePilotGeometryBytes, 0);
  assert.equal(scene.meshes.length + scene.geometries.length + scene.transformNodes.length + scene.materials.length, 0);
  assert.ok(!scene.textures.some(texture => texture.name.startsWith("data:/")));
});
