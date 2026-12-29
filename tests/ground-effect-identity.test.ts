import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as turn } from "node:timers/promises";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { GroundCoverMaterialPlugin } from "../client/ground-cover-material";
import { CampusSurfaceArtPlugin, campusSurfaceArt } from "../client/cinematic-art";
import "../client/render-shaders";

/** Only the driver/texture IO is NullEngine. Keep Babylon's real PBR effect
 * preparation, plugin manager, GLSL processing, UBO layout and Effect cache. */
class WebGL2ProcessingEngine extends NullEngine {
  programs = 0;
  cached(key: string) { return this._compiledEffects[key]; }
  constructor() {
    super({ renderWidth: 128, renderHeight: 128, textureSize: 1, deterministicLockstep: false, lockstepMaxSteps: 4 });
    this._webGLVersion = 2;
    this._shaderPlatformName = "WEBGL2";
    this.getCaps().standardDerivatives = true;
  }
  override createShaderProgram(...args: Parameters<NullEngine["createShaderProgram"]>) {
    this.programs++;
    return super.createShaderProgram(...args);
  }
}

// These subclasses restore only the pre-fix public plugin identity. They do
// not replace shaders, manufacture Effect objects or alter engine cache keys.
class LegacyGroundPlugin extends GroundCoverMaterialPlugin {
  override getClassName() { return "MaterialPluginBase"; }
}
class LegacyPavingPlugin extends CampusSurfaceArtPlugin {
  override getClassName() { return "MaterialPluginBase"; }
}
type Kind = "ground" | "paving";
const groundSamplers = ["groundOtherAlbedo", "groundOtherNormal", "groundOtherRoughness"];

// Babylon 9.40 keys both the ordered plugin uniform layout and class markers.
// Compare them independently so neither can mask a regression in the other.
function identity(defines: string) {
  const lines = defines.split("\n");
  const layouts = lines.filter(line => line.startsWith("#define MATERIALPLUGIN_UNIFORMLAYOUT "));
  assert.equal(layouts.length, 1);
  const marker = /^#define MATERIALPLUGIN_\d+$/;
  const classes = lines.filter(line => marker.test(line));
  assert.ok(classes.length);
  const base = lines.filter(line => line !== layouts[0] && !marker.test(line));
  return { layout: layouts[0], classes, base };
}

function fixture() {
  const engine = new WebGL2ProcessingEngine(), scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  new FreeCamera("effect identity camera", new Vector3(0, 2, 3), scene);
  new HemisphericLight("shared hemispheric light", Vector3.Up(), scene);
  const texture = (name: string, gamma: boolean) => {
    // NullEngine's real URL-texture IO adapter supplies ready InternalTextures;
    // its RawTexture path does not. No readiness/cache method is overridden.
    const map = new Texture("/fixture-effect-identity/" + name + ".png", scene, false, false);
    map.gammaSpace = gamma;
    return map;
  };
  const color = texture("color", true), normal = texture("normal", false), roughness = texture("roughness", false);
  const other = { maps: { color, normal, roughness }, repeat: 1.3, tint: [1.15, 1.1, .96], normalStrength: .33, darken: .18, smooth: .23 };
  let sequence = 0;
  function owner(kind: Kind, legacy: boolean, soilBase = false) {
    const material = new PBRMaterial(kind + ++sequence, scene);
    // Match the material flags that can enter the real PBR Effect cache key.
    material.albedoTexture = color; material.bumpTexture = normal; material.metallicTexture = roughness;
    material.metallic = 0; material.roughness = 1;
    material.useRoughnessFromMetallicTextureAlpha = false;
    material.useRoughnessFromMetallicTextureGreen = true;
    material.useMetallnessFromMetallicTextureBlue = false;
    material.useAmbientOcclusionFromMetallicTextureRed = false;
    const plugin = kind === "ground"
      ? new (legacy ? LegacyGroundPlugin : GroundCoverMaterialPlugin)(material, soilBase, other)
      : new (legacy ? LegacyPavingPlugin : CampusSurfaceArtPlugin)(material, campusSurfaceArt("paving")!);
    // Keep this AFTER plugin construction: future production HEX_TILING must
    // not make an identity test pass merely by adding a repetition define.
    material.textureRepetitionMode = 0;
    const mesh = MeshBuilder.CreateGround(material.name, { width: 1, height: 1 }, scene);
    mesh.material = material; mesh.computeWorldMatrix(true);
    return { material, mesh, plugin };
  }
  return { engine, scene, owner, dispose() { scene.dispose(); engine.dispose(); } };
}

async function prepare(owner: ReturnType<ReturnType<typeof fixture>["owner"]>) {
  const subMesh = owner.mesh.subMeshes[0];
  for (let attempt = 0; attempt < 80; attempt++) {
    if (owner.material.isReadyForSubMesh(owner.mesh, subMesh, false)) {
      const effect = subMesh.effect;
      assert.ok(effect);
      assert.ok(effect.isReady());
      const defines = subMesh.materialDefines!.toString();
      assert.equal(owner.material.textureRepetitionMode, 0);
      assert.match(defines, /^#define TEXTURE_REPETITION_MODE 0$/m);
      assert.match(defines, /^#define BUMP$/m);
      assert.match(defines, /^#define ALBEDO$/m);
      const fragment = effect.fragmentSourceCode;
      // NullEngine.getUniforms() returns [], so normal WebGL reflection prunes
      // getSamplers() to [] for every material. Inspect the real Effect's
      // original uniform/sampler names and emitted sampler declarations instead;
      // do not manufacture driver locations to make the test succeed.
      const samplers = [...fragment.matchAll(/\buniform\s+(?:(?:lowp|mediump|highp)\s+)?sampler2D\s+(\w+)\s*;/g)]
        .map(match => match[1]);
      assert.equal(effect.defines, defines);
      assert.equal(effect.key, "pbr+pbr@" + defines);
      return { effect, defines, ...identity(defines), samplers, uniformNames: effect.getUniformNames(), fragment };
    }
    await turn();
  }
  assert.fail("Actual PBR effect did not become ready in the bounded CPU fixture: " + JSON.stringify({
    textures: owner.material.getActiveTextures().map(texture => ({ name: texture.name, ready: texture.isReady() })),
    effectError: subMesh.effect?.getCompilationError(),
  }));
}

for (const first of ["ground", "paving"] as const) {
  const second: Kind = first === "ground" ? "paving" : "ground";
  for (const legacy of [true, false]) {
    const label = legacy ? "uniform layout alone" : "production plugin identity";
    test(`${label} separates ground and paving while equal ground owners share a live effect (${first} first)`, async () => {
      const f = fixture();
      try {
        const aOwner = f.owner(first, legacy), a = await prepare(aOwner);
        const firstPrograms = f.engine.programs;
        const bOwner = f.owner(second, legacy), b = await prepare(bOwner);
        const ground = first === "ground" ? a : b, paving = first === "paving" ? a : b;
        const groundOwner = first === "ground" ? aOwner : bOwner;

        // Both owners supplied their own fresh defines. Texture flags, lights,
        // repetition and every other PBR feature must still be identical.
        assert.deepEqual(a.base, b.base);
        assert.equal(aOwner.plugin.getClassName() === bOwner.plugin.getClassName(), legacy);
        if (legacy) assert.equal(a.defines.replace(a.layout, ""), b.defines.replace(b.layout, ""));
        else assert.notDeepEqual(a.classes, b.classes);
        assert.match(ground.layout, /groundCoverConfig:vec4:4,groundOtherTint:vec3:3,groundOtherResponse:vec2:2,groundGrassMean:vec4:4,groundGrassDetail:vec4:4/);
        assert.doesNotMatch(ground.layout, /campusArtSettings/);
        assert.match(paving.layout, /campusArtSettings:vec4:4,campusArtDetail:vec4:4,campusArtResponse:vec2:2/);
        assert.doesNotMatch(paving.layout, /groundCoverConfig/);
        assert.notEqual(a.effect.key, b.effect.key);
        assert.ok(a.effect !== b.effect);
        assert.equal(f.engine.programs, firstPrograms + 1);
        assert.match(ground.fragment, /groundField\(/);
        assert.doesNotMatch(ground.fragment, /campusArtSettings/);
        assert.match(paving.fragment, /campusArtSettings/);
        assert.doesNotMatch(paving.fragment, /groundField\(|groundOtherAlbedo|groundOtherNormal|groundOtherRoughness/);
        for (const name of groundSamplers) {
          assert.ok(ground.samplers.includes(name) && ground.uniformNames.includes(name), name);
          assert.ok(!paving.samplers.includes(name) && !paving.uniformNames.includes(name), name);
        }

        if (!legacy) {
          // Hold layout and shader code fixed. Only the ground class changes.
          const alias = f.owner("ground", true), other = await prepare(alias);
          assert.equal(other.layout, ground.layout);
          assert.deepEqual(other.base, ground.base);
          assert.notDeepEqual(other.classes, ground.classes);
          assert.notEqual(other.effect.key, ground.effect.key);
          assert.ok(other.effect !== ground.effect && other.effect !== paving.effect);
          alias.material.dispose();
          assert.ok(other.effect.isDisposed);
        }

        const programs = f.engine.programs;
        const repeatedOwner = f.owner("ground", legacy, true), repeated = await prepare(repeatedOwner);
        assert.equal(repeated.defines, ground.defines);
        assert.ok(repeated.effect === ground.effect, "uniform-only soil choice must reuse the ground program");
        assert.ok(repeatedOwner.material._uniformBuffer && groundOwner.material._uniformBuffer);
        assert.ok(repeatedOwner.material._uniformBuffer !== groundOwner.material._uniformBuffer);
        assert.equal(f.engine.programs, programs);

        groundOwner.material.dispose();
        assert.ok(!ground.effect.isDisposed && f.engine.cached(ground.effect.key) === ground.effect);
        assert.ok((await prepare(repeatedOwner)).effect === ground.effect);
        assert.equal(f.engine.programs, programs);
        repeatedOwner.material.dispose();
        assert.ok(ground.effect.isDisposed && !f.engine.cached(ground.effect.key));
        assert.ok(!paving.effect.isDisposed && f.engine.cached(paving.effect.key) === paving.effect);
        const fresh = await prepare(f.owner("ground", legacy));
        assert.equal(fresh.effect.key, ground.effect.key);
        assert.ok(fresh.effect !== ground.effect && f.engine.cached(fresh.effect.key) === fresh.effect);
        assert.equal(f.engine.programs, programs + 1);
      } finally { f.dispose(); }
    });
  }
}
