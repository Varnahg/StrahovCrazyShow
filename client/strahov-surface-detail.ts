import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import type { Scene } from "@babylonjs/core/scene";
import type { CampusSurfaceArt } from "./cinematic-art";
import { CourtAsphaltPlugin } from "./strahov-surface";
import {
  streetWearPixels,
  WEAR_SIZE,
  WEAR_SITES,
} from "./strahov-surface-atlas";

export function createStreetWear(scene: Scene) {
  const texture = RawTexture.CreateRGBATexture(
    streetWearPixels(),
    2 * WEAR_SIZE,
    WEAR_SIZE,
    scene,
    true,
    false,
    Texture.TRILINEAR_SAMPLINGMODE,
  );
  texture.name = "Strahov:street-wear";
  texture.gammaSpace = false;
  texture.anisotropicFilteringLevel = 4;
  texture.wrapU = texture.wrapV = Texture.CLAMP_ADDRESSMODE;
  return texture;
}

// Evaluate derivatives in uniform flow. Explicit gradients keep anisotropic
// filtering valid at grazing angles even though the lookup is site-local.
function recipe(native: boolean) {
  const scalar = native ? "let" : "float",
    p = native ? "fragmentInputs.vPositionW" : "vPositionW";
  const u = native ? "uniforms." : "";
  const v = (n: number) => "vec" + n + (native ? "f" : "");
  const decl = (n: number) => (native ? "let" : v(n));
  const xz = (site: (typeof WEAR_SITES)[number]) =>
    v(2) + "(" + site.x + ".0," + site.z + ".0)";
  const [west, east] = WEAR_SITES;
  const sample = native
    ? "textureSampleGrad(streetWear,streetWearSampler,wearUV,wearDx,wearDy)"
    : "textureGrad(streetWear,wearUV,wearDx,wearDy)";
  return {
    declarations: native
      ? `
var streetWearSampler:sampler; var streetWear:texture_2d<f32>;
var<private> streetRoughness:f32=0.0;`
      : `
uniform sampler2D streetWear;
float streetRoughness=0.0;`,
    shade: `
    ${scalar} wearSite=step(0.0,${p}.x);
    ${decl(2)} wearScale=${v(2)}(0.5,1.0)/mix(${west.span}.0,${east.span}.0,wearSite);
    ${decl(2)} wearPoint=(${p}.xz-mix(${xz(west)},${xz(east)},wearSite))*wearScale;
    ${decl(2)} wearDx=${native ? "dpdx" : "dFdx"}(${p}.xz)*wearScale;
    ${decl(2)} wearDy=${native ? "dpdy" : "dFdy"}(${p}.xz)*wearScale;
    ${scalar} wearRange=dot(campusEyeOffset,campusEyeOffset);
    if(wearPoint.x>0.0 && wearPoint.x<0.5 && wearPoint.y>0.0 && wearPoint.y<1.0 && wearRange<3600.0){
      ${decl(2)} wearUV=wearPoint+${v(2)}(0.5*wearSite,0.0);
      ${scalar} wearWeight=1.0-smoothstep(784.0,3600.0,wearRange);
      ${decl(4)} wear= (${sample}-${v(4)}(128.0/255.0))*wearWeight;
      ${decl(3)} baseTone=${u}campusArtDetail.rgb*${u}vAlbedoColor.rgb;
      ${scalar} aggregate=min(0.9,abs(wear.r)*2.1+max(0.0,wear.g))*(1.0-campusDetailFade);
      surfaceAlbedo=max(surfaceAlbedo+(surfaceAlbedo-baseTone)*aggregate,baseTone*0.12);
      surfaceAlbedo*=1.0+1.85*wear.r;
      normalW=normalize(normalW+${v(3)}(wear.b,0.0,wear.a)*0.81);
      streetRoughness=wear.g;
    }
    `,
    finish: `
    metallicRoughness.g=clamp(metallicRoughness.g+streetRoughness,0.045,1.0);
    `,
  };
}
const glsl = recipe(false),
  wgsl = recipe(true);

export class StreetWearPlugin extends CourtAsphaltPlugin {
  constructor(
    material: PBRMaterial,
    art: CampusSurfaceArt,
    private readonly map: RawTexture,
  ) {
    super(material, art);
  }
  override getClassName() {
    return "StrahovStreetWear";
  }
  override getSamplers(names: string[]) {
    names.push("streetWear");
  }
  override getActiveTextures(textures: BaseTexture[]) {
    textures.push(this.map);
  }
  override hasTexture(texture: BaseTexture) {
    return texture === this.map;
  }
  override isReadyForSubMesh() {
    return this.map.isReadyOrNotBlocking();
  }
  override bindForSubMesh(buffer: UniformBuffer) {
    super.bindForSubMesh(buffer);
    buffer.setTexture("streetWear", this.map);
  }
  override getCustomCode(type: string, language = ShaderLanguage.GLSL) {
    const base = super.getCustomCode(type, language);
    if (!base) return null;
    const source: Record<string, string> = base;
    const extra = language === ShaderLanguage.WGSL ? wgsl : glsl;
    return {
      ...source,
      CUSTOM_FRAGMENT_DEFINITIONS:
        source.CUSTOM_FRAGMENT_DEFINITIONS + extra.declarations,
      CUSTOM_FRAGMENT_BEFORE_LIGHTS:
        source.CUSTOM_FRAGMENT_BEFORE_LIGHTS + extra.shade,
      CUSTOM_FRAGMENT_UPDATE_METALLICROUGHNESS:
        source.CUSTOM_FRAGMENT_UPDATE_METALLICROUGHNESS + extra.finish,
    };
  }
}
