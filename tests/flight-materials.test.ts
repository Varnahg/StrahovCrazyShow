import test from "node:test";
import assert from "node:assert/strict";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import { SurfacePack } from "../client/surface-pack";
import { campusSurfaceArt } from "../client/cinematic-art";
import { localAsphaltArt } from "../client/strahov-surface";

// Near, former far, current far, linear mean (channel audit 2026-10-12).
const profiles = {
  asphalt: [0.9, 0.64, 0.81, [0.092028, 0.082484, 0.06154]],
  concrete: [0.94, 0.82, 0.9, [0.490326, 0.490326, 0.490326]],
  plaster: [0.68, 0.52, 0.63, [0.687218, 0.661026, 0.638101]],
  grass: [0.8, 0.55, 0.72, [0.057231, 0.10811, 0.018593]],
  paving: [0.88, 0.76, 0.84, [0.216666, 0.219948, 0.200163]],
  sett: [0.88, 0.76, 0.84, [0.299795, 0.31009, 0.247003]],
  gravel: [0.82, 0.64, 0.76, [0.262178, 0.240306, 0.19394]],
} as const;

test("both material paths retain the near field and progressively recover filtered source contrast", () => {
  for (const [kind, [near, former, far, mean]] of Object.entries(profiles)) {
    const art = campusSurfaceArt(kind)!;
    assert.deepEqual(art.sourceMean, mean);
    assert.deepEqual([art.nearDetail, art.farDetail], [near, far]);
    assert.ok(former < far && far < near && near <= 1);
    const start = art.fineMetres ** 2, end = 16 * art.coarseMetres ** 2;
    let previous: number = near;
    for (let d = 0; d <= 1100; d += 0.5) {
      const t = Math.max(0, Math.min(1, (d*d-start)/(end-start)));
      const fade = t*t*(3-2*t);
      const detail = near + (far-near)*fade;
      assert.ok(detail <= previous && previous-detail < 0.01, kind);
      if (d*d <= start) assert.equal(detail, near);
      if (d*d >= end) assert.ok(Math.abs(detail-far) < 1e-10);
      assert.ok(detail >= near + (former-near)*fade);
      previous = detail;
    }
  }
  assert.equal(localAsphaltArt({ hostname: "127.0.0.1", search: "?strahovAsphalt=ulice" })?.farDetail, 0.2);
});

for (const native of [false, true]) {
  test(`SurfacePack supplies the same calibrated values and retains both authored joint families (${native ? "WGSL" : "GLSL"})`, t => {
    const engine = new NullEngine();
    (engine as unknown as { _isWebGPU: boolean })._isWebGPU = native;
    const scene = new Scene(engine);
    scene.useDelayedTextureLoading = true;
    const language = native ? ShaderLanguage.WGSL : ShaderLanguage.GLSL;
    const list = [...Object.keys(profiles), "soil", "paving", "sett"].map((kind, index) => {
      const authored = index >= Object.keys(profiles).length + 1;
      const mesh = MeshBuilder.CreateGround(kind, {}, scene);
      const source = new StandardMaterial(kind, scene);
      source.metadata = { surfaceKind: kind, uvMetresPerRepeat: 4, preserveAuthoredPavingJoints: authored };
      mesh.material = source;
      return { mesh, source, kind, authored };
    });
    const pack = new SurfacePack(scene);
    t.after(() => { pack.dispose(); scene.dispose(); engine.dispose(); });
    pack.update(1, "medium", 0);
    const original = list.map(({ mesh }) => mesh.material);
    const textures = scene.textures.slice();
    for (const rain of [0, 2, 0]) {
      pack.update(0.6, "medium", rain);
      for (const [index, { mesh, kind, authored }] of list.entries()) {
        const material = mesh.material;
        assert.ok(material instanceof PBRMaterial);
        assert.equal(material, original[index]);
        assert.equal(material.shaderLanguage, language);
        const ground = kind === "grass" || kind === "soil";
        const plugin = material.pluginManager?.getPlugin(ground ? "SourceGroundCover" : "CampusSurfaceArt");
        assert.ok(plugin);
        const values = new Map<string, number[]>();
        const write = (key: string, ...args: number[]) => values.set(key, args);
        plugin.bindForSubMesh({
          updateFloat2: write, updateFloat3: write, updateFloat4: write, setTexture() {},
        } as unknown as UniformBuffer, scene, engine, mesh.subMeshes[0]);
        const art = campusSurfaceArt(ground ? "grass" : kind)!;
        if (ground) {
          assert.deepEqual(values.get("groundGrassDetail"), [0.8, 0.72, 3.7**2, 64**2]);
          assert.equal(values.get("groundCoverConfig")![3], rain/2);
        } else {
          assert.deepEqual(values.get("campusArtDetail"), [...art.sourceMean, authored ? 1 : art.nearDetail]);
          assert.deepEqual(values.get("campusArtResponse"), [authored ? 1 : art.farDetail, art.roughnessVariation]);
        }
      }
      assert.equal(scene.textures.length, textures.length);
      assert.ok(textures.every((texture, i) => texture === scene.textures[i]));
    }
    pack.dispose();
    for (const { mesh, source } of list) assert.equal(mesh.material, source);
  });
}
