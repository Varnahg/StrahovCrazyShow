import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { WebGPUShaderProcessorWGSL } from "@babylonjs/core/Engines/WebGPU/webgpuShaderProcessorsWGSL";
import { WebGPUShaderProcessingContext } from "@babylonjs/core/Engines/WebGPU/webgpuShaderProcessingContext";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Scene } from "@babylonjs/core/scene";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import type { PointLight } from "@babylonjs/core/Lights/pointLight";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { LAMP_PLACEMENTS, STREET_COLLISIONS, STREET_FEATURES, STREETS, STREET_SURFACE_Y,
  compileStreetFootprintMask, streetSurfaceAt } from "../shared/streets";
import { groundHeight, type GroundPoint } from "../shared/terrain";
import rawMap from "../shared/data/map.json";
import { streetGlowPixels, streetGlowSources } from "../client/street-glow";

const inside = compileStreetFootprintMask(rawMap.buildings.map(b => b.points as GroundPoint[]));
const sources = streetGlowSources(inside);

test("MHMP points extend mapped fixtures without duplicates, displaced lamps, indoor sources or new collision boxes", () => {
  assert.equal(sources.length, 38 + 275);
  assert.equal(new Set(sources.map(p => p.id)).size, sources.length);
  assert.equal(STREET_COLLISIONS.length, 2 * LAMP_PLACEMENTS.length);
  for (const [i, lamp] of LAMP_PLACEMENTS.entries()) {
    const p = sources[i];
    assert.equal(p.id, lamp.id);
    assert.equal(p.lampX, lamp.x + 0.8 * Math.sin(lamp.yaw));
    assert.equal(p.lampZ, lamp.z + 0.8 * Math.cos(lamp.yaw));
    assert.equal(p.lampY, lamp.groundY + lamp.height - 0.175);
  }
  const { minX, maxX, minZ, maxZ } = STREETS.bounds;
  for (const [index, p] of sources.entries()) {
    assert.ok(p.x >= minX && p.x <= maxX && p.z >= minZ && p.z <= maxZ);
    assert.ok(!inside(p.x, p.z) && !inside(p.lampX, p.lampZ) && !inside(p.centerX, p.centerZ));
    assert.ok(Math.abs(Math.hypot(p.dx, p.dz) - 1) < 1e-8);
    if (p.id.startsWith("mhmp:")) {
      for (let i = 0; i < index; i++) assert.ok(Math.hypot(p.x - sources[i].x, p.z - sources[i].z) > 4);
    }
  }
  assert.ok(!sources.some(p => p.id === "mhmp:601688" || p.id === "mhmp:601655"));
  const pole = sources.find(p => p.id === "mhmp:601846")!;
  assert.deepEqual([pole.x, pole.z], [-456.33, -141.09]);
});

test("warm lens and transparent falloff reach the asphalt along the mapped road network", t => {
  const pixels = streetGlowPixels();
  const rgba = (x: number, y: number) => Array.from(pixels.subarray((y*256+x)*4, (y*256+x)*4+4));
  assert.deepEqual(rgba(64, 64), [255, 216, 158, 127]);
  assert.deepEqual(rgba(192, 64).slice(0, 3), [255, 237, 191]);
  assert.ok(rgba(192, 64)[3] > 250);
  for (const x of [0, 127, 128, 255]) assert.equal(rgba(x, 64)[3], 0);
  for (let x = 65; x <= 127; x++) assert.ok(rgba(x, 64)[3] <= rgba(x-1, 64)[3]);
  // Sample the atlas exactly once per metre or less, limiting probes to
  // named OSM roads, asphalt and the playable rectangle. This is coverage
  // of the estimated light profile, not a luminance or pixel measurement.
  const tally = new Map<string, number[]>();
  const { minX, maxX, minZ, maxZ } = STREETS.bounds;
  for (const f of STREET_FEATURES) {
    if (f.kind !== "road" || !f.tags.name || f.sourceOsmWayId) continue;
    for (let i = 1; i < f.points.length; i++) {
      const [x0, z0] = f.points[i-1], [x1, z1] = f.points[i];
      const steps = Math.ceil(Math.hypot(x1-x0, z1-z0));
      for (let j = 0; j < steps; j++) {
        const x = x0 + (x1-x0)*j/steps, z = z0 + (z1-z0)*j/steps;
        if (x < minX || x > maxX || z < minZ || z > maxZ || streetSurfaceAt(x,z) !== "asphalt") continue;
        const row = tally.get(f.tags.name) ?? [0, 0, 0];
        tally.set(f.tags.name, row);
        row[0]++;
        if (sources.slice(0, 38).some(p => Math.hypot(x-p.lampX, z-p.lampZ) < 5.5)) row[1]++;
        if (sources.some(p => {
          const a = x-p.centerX, b = z-p.centerZ;
          const u = Math.floor(64 + 64*(a*p.dx+b*p.dz)/p.along);
          const v = Math.floor(64 + 64*(b*p.dx-a*p.dz)/p.across);
          return u >= 0 && u < 128 && v >= 0 && v < 128 && pixels[(v*256+u)*4+3]/255*0.72 > 0.025;
        })) row[2]++;
      }
    }
  }
  t.diagnostic(JSON.stringify(Object.fromEntries(tally)));
  assert.ok(tally.size >= 10);
  for (const [name, [, before, after]] of tally) assert.ok(after > before, name);
  for (const name of ["Jezdecká", "Olympijská", "Vaníčkova", "Chaloupeckého"]) {
    const [total, , covered] = tally.get(name)!;
    assert.ok(covered > total * 0.5, name);
  }
});

// Use Babylon's WGSL processor and the game's own material. NullEngine does
// not upload the RawTexture or validate a driver-specific GPU pipeline.
class NativeEngine extends NullEngine {
  constructor() {
    super();
    this._isWebGPU = true;
    this._webGLVersion = 2;
    this._shaderPlatformName = "WEBGPU";
  }
  override _getShaderProcessor() { return new WebGPUShaderProcessorWGSL(); }
  override _getShaderProcessingContext(language: ShaderLanguage) { return new WebGPUShaderProcessingContext(language); }
}

test("WebGPU speed60 renders one terrain batch through day, night and dawn with no additional light slots", async t => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "location", { configurable: true, value: new URL("http://127.0.0.1/?speed60=1") });
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, "location", prior);
    else Reflect.deleteProperty(globalThis, "location");
  });
  const { buildStreets } = await import("../client/streets-renderer");
  const { applyArtLighting } = await import("../client/art-lighting");
  const { framePriority } = await import("../client/frame-priority");
  const engine = new NativeEngine(), scene = new Scene(engine);
  t.after(() => { scene.dispose(); engine.dispose(); });
  scene.useRightHandedSystem = true;
  scene.activeCamera = new FreeCamera("follow", new Vector3(0, 3, 0), scene);
  assert.equal(framePriority(scene), true);
  const lights: PointLight[] = [];
  const result = buildStreets({ scene, lights, compactGround: true, municipalGlow: true });
  const batches = result.meshes.filter(m => m.name === "mapped-lamp-pools");
  assert.equal(batches.length, 1);
  const [mesh] = batches;
  const owner = result.meshes.find(m => m.name === "mapped-lamp-fixtures")!;
  const original = result.meshes.find(m => m.name === "mapped-lamp-lenses")!;
  const posts = result.meshes.find(m => m.name === "municipal-lamp-fixtures")!;
  const lenses = result.meshes.find(m => m.name === "municipal-lamp-lenses")!;
  for (const part of [original, mesh, posts, lenses]) {
    assert.equal(part.parent,owner);
    assert.ok(part.getWorldMatrix().isIdentity());
  }
  for (const part of [posts,lenses]) {
    assert.equal(part.subMeshes.length,22);
    assert.equal(part.metadata.municipalFixtures,275);
    assert.ok(!part.metadata.shadowCaster && !part.metadata.depthCaster && !part.isPickable);
    assert.ok(part.isWorldMatrixFrozen);
  }
  const glow = scene.getMaterialByName("street:glow") as StandardMaterial;
  assert.equal(lenses.material,glow);
  assert.equal(owner.getTotalIndices()/3,38*42);
  assert.equal(original.getTotalIndices()/3,38*10);
  assert.equal(mesh.metadata.lightSourceCount, sources.length);
  assert.ok(!mesh.metadata.depthCaster && !mesh.metadata.shadowCaster && !mesh.isPickable);
  assert.ok(mesh.subMeshes.length > 1);
  assert.equal(lights.length, LAMP_PLACEMENTS.length);
  const pool = scene.getMaterialByName("art:lamp-pool") as StandardMaterial;
  assert.equal(mesh.material, pool);
  assert.equal(pool.shaderLanguage, ShaderLanguage.WGSL);
  assert.ok(pool.disableLighting && pool.disableDepthWrite && pool.needAlphaBlending() && !pool.needAlphaTesting());
  pool.diffuseTexture!.getInternalTexture()!.isReady = true;
  const pos = mesh.getVerticesData("position")!, uv = mesh.getVerticesData("uv")!;
  const indices = mesh.getIndices()!;
  let aerial = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i+1], c = indices[i+2];
    const center = (axis: number) => (pos[a*3+axis] + pos[b*3+axis] + pos[c*3+axis])/3;
    const x = center(0), z = center(2);
    if ((uv[a*2]+uv[b*2]+uv[c*2])/3 > 0.5) {
      aerial++;
      assert.ok(center(1) > groundHeight(x, z) + 4);
    } else {
      assert.ok(!inside(x, z));
      assert.ok(Math.abs(center(1) - groundHeight(x,z) - STREET_SURFACE_Y - 0.014) < 0.00005);
    }
  }
  assert.equal(aerial, 4 * sources.length);
  t.diagnostic(`${mesh.getTotalVertices()} vertices, ${indices.length/3} triangles, ${mesh.subMeshes.length} cells`);
  const context = {
    lamps: scene.getMaterialByName("street:glow") as StandardMaterial,
    scene, lights, clouds: [], quality: "low",
    sun: new DirectionalLight("sun", Vector3.Down(), scene),
    ambient: new HemisphericLight("ambient", Vector3.Up(), scene),
  };
  const step = (altitude: number, headlightRequested: boolean) => {
    const sample = applyArtLighting(context, {
      sun: { x: 0, y: Math.sin(altitude), z: Math.cos(altitude), altitude, daylight: Number(altitude > 0) },
      player: lights[0].position, headlightRequested, instant: Date.UTC(2026, 11, 30, 0), dt: 0.1,
    });
    scene.onBeforeRenderObservable.notifyObservers(scene);
    assert.ok(posts.isVisible && posts.isEnabled() && lenses.isVisible && lenses.isEnabled());
    assert.equal(glow.emissiveColor.r,0.94*sample.night);
    assert.ok(lights.every(l => !l.isEnabled() && l.intensity === 0));
    assert.equal(mesh.isVisible, sample.night > 0);
    return pool.alpha;
  };
  assert.equal(step(0.9, false), 0);
  assert.ok(step(0.03, false) > 0 && pool.alpha < 0.72);
  assert.equal(step(-0.7, true), 0.72);
  const sub = mesh.subMeshes[0];
  for (let i = 0; i < 16 && !pool.isReadyForSubMesh(mesh, sub); i++) await setImmediate();
  assert.ok(pool.isReadyForSubMesh(mesh, sub));
  const effect = sub.effect!;
  assert.match(effect.defines, /#define ALPHAFROMDIFFUSE/);
  assert.doesNotMatch(effect.defines, /#define (LIGHT0|ALPHATEST)\b/);
  assert.match(effect.fragmentSourceCode, /alpha\s*\*=\s*baseColor\.a/);
  assert.equal(step(-0.7, false), 0.72);
  assert.equal(step(0.9, false), 0);
  assert.equal(step(-0.7, true), 0.72);
  assert.ok(pool.isReadyForSubMesh(mesh, sub));
  assert.equal(sub.effect, effect);
  // Under exceptional pressure the scene may drop a complete owner.
  // Even if the poles alone exceed the ceiling, it must never leave the
  // pools, lenses or old fixtures in the selected list by themselves.
  const { SceneObjectBudget } = await import("../client/scene-object-budget");
  const budget=new SceneObjectBudget(scene,scene.activeCamera,()=>undefined);
  const parts=[mesh,lenses,original,owner,posts];
  const candidates={data:parts,length:parts.length};
  scene.skipFrustumClipping=true;
  const select=()=>budget["applyLimit"](candidates);
  assert.equal(select().length,5);
  const first=posts.subMeshes[0], saved=first.indexCount;
  try {
    first.indexCount=1_500_000;
    assert.equal(select().length,0);
    assert.equal(budget.stats.distanceLimitedObjects,1);
  } finally {
    first.indexCount=saved;
    scene.skipFrustumClipping=false;
    budget.dispose();
  }
  step(0.9, false);
  mesh.dispose();
  pool.alpha = 0.72;
  scene.onBeforeRenderObservable.notifyObservers(scene);
  assert.equal(mesh.isVisible, false);
});
