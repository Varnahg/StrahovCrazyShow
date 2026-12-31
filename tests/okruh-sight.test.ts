import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { Scene } from "@babylonjs/core/scene";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { WebGPUShaderProcessorWGSL } from "@babylonjs/core/Engines/WebGPU/webgpuShaderProcessorsWGSL";
import { WebGPUShaderProcessingContext } from "@babylonjs/core/Engines/WebGPU/webgpuShaderProcessingContext";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder";
import { CLEAR_BLEND, WORLD_EXTENT } from "../client/clear-horizon";
import { sightProfile, renderOption } from "../client/render-options.mjs";

const publicGame = "https://strahov.reomnik.com/";

function at(t: TestContext, address: string) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "location", {configurable: true, value: new URL(address)});
  t.after(() => saved ? Object.defineProperty(globalThis, "location", saved) : Reflect.deleteProperty(globalThis, "location"));
}

test("the regular view is confined to the public origin and loopback, independent of renderer preference", () => {
  for (const address of [publicGame, "http://localhost:5173/", "http://127.0.0.1/", "http://[::1]/"]) {
    assert.equal(sightProfile(new URL(address)), "campus");
    assert.equal(sightProfile(new URL(address + "?renderBackend=webgpu")), "campus");
    for (const option of ["speed60=0", "speed60=1", "speed60=1&speed60=1", "longSight=1", "horizonClip=0"]) {
      assert.notEqual(sightProfile(new URL(address + "?" + option)), "campus");
    }
    assert(!renderOption(new URL(address + "?speed60=0"), "speed60"));
  }
  for (const address of ["http://strahov.reomnik.com/", "https://strahov.reomnik.com:444/",
    "https://strahov.reomnik.com.example.org/", "http://localhost/?fastWorld=1"]) {
    assert.equal(sightProfile(new URL(address)), "standard");
  }
  assert.equal(sightProfile(undefined), "standard");
  assert(!renderOption(new URL("http://localhost/"), "pbrReuse"));
});

// Run Babylon's WebGPU preprocessor and material binding without a GPU or gameplay.
class ViewProbe extends NullEngine {
  constructor() {
    super();
    this._isWebGPU = true;
    this._shaderPlatformName = "WEBGPU";
  }
  override _getShaderProcessor() { return new WebGPUShaderProcessorWGSL(); }
  override _getShaderProcessingContext(language: ShaderLanguage) { return new WebGPUShaderProcessingContext(language); }
}

test("the public follow camera selects detail to 92 m, then a single clipped terrain layer with live weather", async t => {
  at(t, publicGame);
  const { SceneObjectBudget } = await import("../client/scene-object-budget");
  const { shadowCasterKind } = await import("../client/cinematic");
  const { sampleArtLighting } = await import("../client/art-lighting");
  const engine = new ViewProbe(), scene = new Scene(engine);
  t.after(() => { scene.dispose(); engine.dispose(); });
  scene.useRightHandedSystem = true;
  const camera = new FreeCamera("follow", Vector3.Zero(), scene);
  camera.setTarget(new Vector3(1, 0, 0));
  camera.minZ = .08;
  camera.maxZ = 1100;
  scene.fogMode = Scene.FOGMODE_EXP;
  new SceneObjectBudget(scene, camera, () => undefined);
  const layer = scene.getMeshByName("distant campus");
  assert(layer instanceof Mesh && layer.material instanceof ShaderMaterial);
  assert.deepEqual([camera.minZ, camera.maxZ, scene.fogMode], [.08, 92, Scene.FOGMODE_EXP]);
  assert.deepEqual([scene.fogStart, scene.fogEnd], [WORLD_EXTENT, WORLD_EXTENT + 1]);
  assert.deepEqual(CLEAR_BLEND, {start: 68, end: 87});
  assert(layer.metadata.horizonClip && layer.isVerticesDataPresent("shellBound"));
  assert(layer.metadata.clearHorizon.reliefTriangles > 0 && layer.metadata.clearHorizon.roads > 0);
  assert(layer.getBoundingInfo().boundingBox.maximumWorld.length() > 410);
  assert.equal(layer.subMeshes.length, 1);
  assert.equal(shadowCasterKind(layer), false);
  assert.equal(layer.metadata.depthCaster, false);
  assert(!layer.isPickable && layer.applyFog);
  const detail = [50, 70, 91, 100].map(x => {
    const box = CreateBox(String(x), {size: 2}, scene);
    box.position.x = x;
    box.metadata = {sourcePack: "outdoor-artifacts"};
    return box;
  });
  engine.currentRenderPassId = camera.renderPassId;
  scene.incrementRenderId();
  scene.setTransformMatrix(camera.getViewMatrix(), camera.getProjectionMatrix());
  scene.onBeforeActiveMeshesEvaluationObservable.notifyObservers(scene);
  const selected = scene.getActiveMeshCandidates();
  assert.deepEqual(selected.data.slice(0, selected.length).map(m => m.name), [layer.name, "50", "70", "91"]);
  scene.onAfterActiveMeshesEvaluationObservable.notifyObservers(scene);
  assert(detail.every(m => m.isEnabled()));
  const other = new FreeCamera("preview", Vector3.Zero(), scene);
  scene.onBeforeCameraRenderObservable.notifyObservers(other);
  assert(!layer.isVisible);
  scene.onBeforeCameraRenderObservable.notifyObservers(camera);
  assert(layer.isVisible);

  const material = layer.material, maps = material.getActiveTextures();
  assert.equal(maps.length, 2);
  assert.equal(layer.metadata.flightSurfaces, true);
  const [texture, surfaceMap] = maps;
  const atlas = texture.getInternalTexture()!;
  assert.equal(atlas.width * atlas.height, 2048 * 2048);
  atlas.isReady = true; // NullEngine has no upload completion.
  surfaceMap.getInternalTexture()!.isReady = true;
  if (!layer.isReady(true)) await setImmediate();
  assert(layer.isReady(true));
  const part = layer.subMeshes[0], effect = part.effect!;
  assert.match(effect.vertexSourceCode, /nearShell/);
  assert.match(effect.vertexSourceCode, /sitePoint/);
  assert.match(effect.fragmentSourceCode, /flightMap/);
  assert.match(effect.fragmentSourceCode, /exp\(-d \* uniforms\.vFogInfos\.w\)/);
  const densities: number[] = [];
  const write = effect.setFloat4.bind(effect);
  effect.setFloat4 = (key, x, y, z, w) => {
    if (key === "vFogInfos") densities.push(w);
    return write(key, x, y, z, w);
  };
  for (const visibility of [40000, 150]) {
    scene.fogDensity = sampleArtLighting(.7, 0, 0, -1, 0, 384400, visibility).fogDensity;
    scene.resetCachedMaterial();
    material.bindForSubMesh(layer.getWorldMatrix(), layer, part);
  }
  assert.equal(densities.length, 2);
  assert(Math.exp(-410 * densities[0]) > .96);
  assert(Math.abs(Math.exp(-150 * densities[1]) - .05) < 1e-9);
  layer.dispose();
  assert(!scene.textures.includes(texture));
  assert(!scene.textures.includes(surfaceMap));
});

test("loopback applies the same horizon only in WebGPU, keeping normal WebGL2 weather", async t => {
  at(t, "http://localhost:5173/");
  const { NearView, framePriority }: typeof import("../client/frame-priority") =
    await import(new URL("../client/frame-priority.ts?campus-loopback", import.meta.url).href);
  const { SceneObjectBudget } = await import("../client/scene-object-budget");
  const { sampleArtLighting } = await import("../client/art-lighting");
  const engine = new NullEngine(), scene = new Scene(engine);
  t.after(() => { Reflect.deleteProperty(engine,"isWebGPU"); scene.dispose(); engine.dispose(); });
  const camera = new FreeCamera("follow", Vector3.Zero(), scene);
  camera.maxZ = 1100;
  scene.fogMode = Scene.FOGMODE_EXP;
  scene.fogDensity = sampleArtLighting(.7, 0, 0).fogDensity;
  const fallback = new SceneObjectBudget(scene, camera, () => undefined);
  assert(!framePriority(scene));
  assert.deepEqual([camera.maxZ, scene.fogMode], [1100, Scene.FOGMODE_EXP]);
  assert(Math.exp(-50 * scene.fogDensity) > .98 && Math.exp(-410 * scene.fogDensity) > .88);
  assert.equal(scene.getMeshByName("distant campus"), null);
  fallback.dispose();
  Object.defineProperty(engine,"isWebGPU",{value:true,configurable:true});
  assert(framePriority(scene));
  const view = new NearView(scene, camera);
  assert(scene.getMeshByName("distant campus")?.metadata.horizonClip);
  assert.equal(camera.maxZ, 92);
  assert.equal(scene.fogMode, Scene.FOGMODE_EXP);
  view.release();
});
