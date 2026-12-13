import { Constants } from "@babylonjs/core/Engines/constants";
import { MaterialFlags } from "@babylonjs/core/Materials/materialFlags";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import type { Scene } from "@babylonjs/core/scene";
import type { OutdoorArtifactMaterial } from "../shared/outdoor-artifacts";

type Swatches = Record<OutdoorArtifactMaterial, readonly [string, number, number]>;

export function outdoorPaletteRequested(url: Pick<Location, "hostname" | "search"> = globalThis.location) {
  if (!url || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return false;
  const values = new URLSearchParams(url.search).getAll("outdoorPalette");
  return values.length === 1 && values[0] === "1";
}

export function supportsOutdoorPalette(scene: Scene) {
  const engine = scene.getEngine();
  return engine.isWebGPU && engine.compatibilityMode && !engine.snapshotRendering &&
    engine.getCaps().textureFloat && scene.texturesEnabled &&
    MaterialFlags.DiffuseTextureEnabled && MaterialFlags.SpecularTextureEnabled;
}

export function outdoorMaterial(scene: Scene, name: string) {
  const material = new PBRMaterial("outdoor-artifacts:" + name, scene);
  material.enableSpecularAntiAliasing = true;
  material.environmentIntensity = 0.75;
  material.metadata = {
    sourcePack: "outdoor-artifacts",
    surfaceInterpretation: true,
    sourceMeasured: false,
  };
  return material;
}

// The original PBR constants are floats in linear space. A lookup at the
// centre of each texel avoids quantisation, interpolation and mip bleeding.
export function createOutdoorPalette(scene: Scene, surfaces: Swatches) {
  const kinds = Object.keys(surfaces) as OutdoorArtifactMaterial[];
  const width = 2 ** Math.ceil(Math.log2(kinds.length));
  const albedo = new Float32Array(4 * width), response = new Float32Array(4 * width);
  const u = new Map<OutdoorArtifactMaterial, number>();
  for (const [i, kind] of kinds.entries()) {
    const [hex, metallic, roughness] = surfaces[kind];
    const color = Color3.FromHexString(hex).toLinearSpace();
    albedo.set([color.r, color.g, color.b, 1], 4 * i);
    response.set([1, roughness, metallic, 1], 4 * i);
    u.set(kind, (i + 0.5) / width);
  }
  const texture = (name: string, data: Float32Array) => {
    const map = RawTexture.CreateRGBATexture(data, width, 1, scene, false, false,
      Texture.NEAREST_SAMPLINGMODE, Constants.TEXTURETYPE_FLOAT);
    map.name = "outdoor-palette:" + name;
    map.gammaSpace = false;
    map.coordinatesIndex = 1;
    map.anisotropicFilteringLevel = 1;
    return map;
  };
  const material = outdoorMaterial(scene, "palette");
  material.albedoColor.setAll(1);
  material.metallic = material.roughness = 1;
  material.useAmbientOcclusionFromMetallicTextureRed = false;
  material.useRoughnessFromMetallicTextureAlpha = false;
  material.useRoughnessFromMetallicTextureGreen = true;
  material.useMetallnessFromMetallicTextureBlue = true;
  try {
    material.albedoTexture = texture("albedo", albedo);
    material.metallicTexture = texture("roughness-metallic", response);
  } catch (error) {
    material.dispose(false, true);
    throw error;
  }
  const color = material.albedoTexture;
  const mr = material.metallicTexture;
  return {
    material, u,
    dispose() {
      material.dispose(false, false);
      color.dispose();
      mr.dispose();
    },
  };
}
