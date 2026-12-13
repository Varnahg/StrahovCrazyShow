import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Scene } from "@babylonjs/core/scene";
import { createSkyFirstMaterialComparator } from "../client/opaque-sort";
import { createOutdoorArtifacts } from "../client/outdoor-artifacts";
import { outdoorPaletteRequested } from "../client/outdoor-palette";
import { buildOutdoorWorldPlan } from "../shared/outdoor-world";
import { partitionStaticPalette } from "../client/static-opaque-ranges";

class PaletteEngine extends NullEngine {
  compatible = false;
  override get isWebGPU() { return this.compatible; }
  override createRawTexture(...args: Parameters<NullEngine["createRawTexture"]>) {
    const texture = super.createRawTexture(...args);
    texture.isReady = true;
    texture._bufferView = args[0];
    return texture;
  }
}

function setup(t: TestContext) {
  const engine = new PaletteEngine();
  engine.getCaps().textureFloat = true;
  const scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  t.after(() => {
    engine.compatible = false;
    scene.dispose();
    engine.dispose();
  });
  return { scene, engine };
}

const plan = buildOutdoorWorldPlan();
const bench = plan.artifacts.find(a => a.kind === "bench")!;
const small = { ...plan, artifacts: [bench], parts: plan.parts.filter(p => p.artifactId === bench.id) };

test("only explicit local WebGPU compatibility with both texture channels uses the palette", t => {
  const { scene, engine } = setup(t);
  const local = "http://127.0.0.1/?outdoorPalette=1";
  assert(outdoorPaletteRequested(new URL(local)));
  for (const url of ["https://example.org/?outdoorPalette=1", local + "&outdoorPalette=1", local + "0", "http://localhost/"])
    assert(!outdoorPaletteRequested(new URL(url)));
  function legacy(compact: boolean, enabled?: boolean) {
    const world = createOutdoorArtifacts(scene, small, compact, enabled);
    assert(!world.meshes.some(mesh => mesh.metadata.paletteSurfaces));
    assert(!scene.textures.some(tex => tex.name.startsWith("outdoor-palette:")));
    world.dispose();
  }
  legacy(true, true);
  engine.compatible = true;
  legacy(false, true);
  legacy(true);
  scene.texturesEnabled = false;
  legacy(true, true);
  scene.texturesEnabled = true;
  engine.getCaps().textureFloat = false;
  legacy(true, true);
});

test("each surface retains its exact indexed streams, PBR response, bounds, owner, LOD and colliders", t => {
  const { scene, engine } = setup(t);
  const before = JSON.stringify(plan.colliders);
  engine.compatible = true;
  const original = createOutdoorArtifacts(scene, plan, true, false);
  const candidate = createOutdoorArtifacts(scene, plan, true, true);
  const palette = candidate.meshes.filter(m => m.metadata.paletteSurfaces);
  assert(palette.length > 100);
  assert.equal(new Set(palette.map(m => m.material)).size, 1);
  assert.deepEqual(candidate.assetRoots.map(r => [r.name,r.position.asArray()]),
    original.assetRoots.map(r => [r.name,r.position.asArray()]));
  const material = palette[0].material;
  assert(material instanceof PBRMaterial);
  assert.equal(material.environmentIntensity, 0.75);
  assert(material.enableSpecularAntiAliasing);
  assert(material.useMetallnessFromMetallicTextureBlue && material.useRoughnessFromMetallicTextureGreen);
  assert(!material.useRoughnessFromMetallicTextureAlpha && !material.useAmbientOcclusionFromMetallicTextureRed);
  assert(!material.needAlphaTesting() && !material.needAlphaBlending());
  const textures = [material.albedoTexture!,material.metallicTexture!];
  const [rgb, mr] = textures.map(tex => {
    const raw = tex.getInternalTexture()!;
    assert.equal(raw.generateMipMaps, false);
    assert.equal(raw.samplingMode, Texture.NEAREST_SAMPLINGMODE);
    assert.equal(tex.coordinatesIndex, 1);
    assert(!tex.gammaSpace);
    assert(raw._bufferView instanceof Float32Array);
    return raw._bufferView;
  });
  const old = new Map(original.meshes.map(m => [m.name, m]));
  let bytes = 0;
  for (const mesh of candidate.meshes) {
    const names: string[] | undefined = mesh.metadata.paletteSurfaces;
    if (!names) {
      assert(old.delete(mesh.name));
      continue;
    }
    const uv2 = mesh.getVerticesData("uv2")!;
    bytes += uv2.length * 4;
    assert.equal(mesh.subMeshes.length, names.length);
    assert(mesh.metadata.exactStaticSubmeshes && mesh.receiveShadows && mesh.metadata.depthCaster === "opaque");
    assert.equal(mesh.metadata.provenance, plan.artifacts.find(a => a.id === mesh.metadata.artifactId));
    let offset = 0;
    for (const [i, kind] of names.entries()) {
      const prev = old.get(mesh.name.replace(":palette:", ":" + kind + ":"))!;
      assert(old.delete(prev.name));
      const sub = mesh.subMeshes[i], mat = prev.material as PBRMaterial;
      assert.deepEqual(sub.getBoundingInfo().minimum.asArray(), prev.getBoundingInfo().minimum.asArray());
      assert.deepEqual(sub.getBoundingInfo().maximum.asArray(), prev.getBoundingInfo().maximum.asArray());
      assert.equal(sub.indexCount, prev.getTotalIndices());
      assert.deepEqual(Array.from(mesh.getIndices()!.slice(sub.indexStart, sub.indexStart + sub.indexCount)),
        Array.from(prev.getIndices()!, index => index + offset));
      for (const [attr, stride] of [["position", 3], ["normal", 3], ["uv", 2]] as const) {
        const data = prev.getVerticesData(attr)!;
        assert.deepEqual(mesh.getVerticesData(attr)!.slice(offset*stride, offset*stride + data.length), data);
      }
      const texel = uv2[2 * offset] * (rgb.length / 4) - 0.5;
      assert(Number.isInteger(texel));
      for (let j = offset; j < offset + prev.getTotalVertices(); j++) {
        assert.equal(uv2[2*j], uv2[2*offset]);
        assert.equal(uv2[2*j+1], 0.5);
      }
      assert.deepEqual(rgb.slice(texel*4, texel*4+4), new Float32Array([...mat.albedoColor.asArray(),1]));
      assert.deepEqual(mr.slice(texel*4, texel*4+4), new Float32Array([1,mat.roughness!,mat.metallic!,1]));
      offset += prev.getTotalVertices();
    }
    assert.equal(offset, mesh.getTotalVertices());
  }
  assert.equal(old.size, 0);
  for (const distance of [500, 119, 3, 123, 140]) {
    for (const world of [original, candidate]) world.update(bench.x + distance, bench.z, "medium");
    assert.equal(original.stats.enabledTriangles, candidate.stats.enabledTriangles);
    assert.equal(original.stats.detailArtifacts, candidate.stats.detailArtifacts);
  }
  assert.equal(JSON.stringify(plan.colliders), before);
  t.diagnostic(JSON.stringify({ original:original.meshes.length, candidate:candidate.meshes.length,
    owners:candidate.assetRoots.length, palettes:palette.length, uvBytes:bytes, texelBytes:rgb.byteLength+mr.byteLength }));
  candidate.dispose();
  candidate.dispose();
  assert(textures.every(tex => !scene.textures.includes(tex) && !tex.getInternalTexture()));
  assert(!scene.materials.includes(material));
  assert(original.meshes.every(m => !m.isDisposed()));
  original.dispose();
  assert.equal(scene.meshes.length, 0);
});

test("after Babylon culling only consecutive ready palette ranges become a single draw", async t => {
  const { scene, engine } = setup(t);
  engine.compatible = true;
  const world = createOutdoorArtifacts(scene, small, true, true);
  const mesh = world.meshes.find(m => m.metadata.lod === "both")!;
  assert.throws(() => partitionStaticPalette(mesh, [3,0]));
  const camera = new FreeCamera("camera", world.assetRoots[0].getAbsolutePosition().add(new Vector3(0,1,-5)), scene);
  camera.setTarget(mesh.getBoundingInfo().boundingBox.centerWorld);
  scene.activeCamera = camera;
  new HemisphericLight("day", Vector3.Up(), scene);
  world.update(bench.x, bench.z, "medium");
  scene.setRenderingOrder(0, createSkyFirstMaterialComparator(scene, mesh));
  engine.compatible = false;
  const draws: number[] = [];
  const draw = engine.drawElementsType.bind(engine);
  t.mock.method(engine, "drawElementsType", (...args: Parameters<NullEngine["drawElementsType"]>) => {
    draws.push(args[2]);
    draw(...args);
  });
  for (let i=0; i<5; i++) {
    scene.render();
    await new Promise(resolve => setImmediate(resolve));
  }
  const record = () => { draws.length = 0; scene.render(); return [...draws]; };
  const full = record();
  assert.deepEqual(full.slice(0,mesh.subMeshes.length), mesh.subMeshes.map(s => s.indexCount));
  engine.compatible = true;
  const combined = record();
  assert.equal(combined[0], mesh.getTotalIndices());
  assert.equal(combined.length, full.length - mesh.subMeshes.length + 1);
  t.mock.method(mesh.subMeshes[0], "isInFrustum", () => false);
  assert.equal(record()[0], mesh.subMeshes[1].indexCount);
  engine.compatible = false;
  world.dispose();
});
