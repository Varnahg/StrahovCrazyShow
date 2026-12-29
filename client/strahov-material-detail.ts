import { MaterialPluginBase } from "@babylonjs/core/Materials/materialPluginBase";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import type { MaterialDefines } from "@babylonjs/core/Materials/materialDefines";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import type { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture";
import type { UniformBuffer } from "@babylonjs/core/Materials/uniformBuffer";
import type { TextureQuality } from "./strahov-material-map";

export const DETAIL_KINDS = [
  "plaster",
  "concrete",
  "paving",
  "lawn",
  "bark",
  "foliage",
  "blade",
  "frame",
  "leafVeins",
] as const;
export type DetailKind = (typeof DETAIL_KINDS)[number];
export const DETAIL_PLUGIN = "StrahovMaterialDetail";
export const LEAF_BANK = "/models/vegetation/seasonal-r6-far/bank.json";

// Jediný předpis pro WGSL i GLSL. Původní maska, přenos přes listy,
// stíny a animace zůstávají na straně původního PBR materiálu.
function shader(kind: DetailKind, quality: TextureQuality, native: boolean) {
  const ultra = quality === "ultra";
  const v = (n: number) => "vec" + n + (native ? "f" : "");
  const decl = (n: number) => (native ? "let" : n === 1 ? "float" : v(n));
  const f = native ? "fragmentInputs." : "",
    eye = native ? "scene.vEyePosition" : "vEyePosition";
  const tex = (coord: string) =>
    native
      ? `textureSample(campusGrain,campusGrainSampler,${coord})`
      : `texture2D(campusGrain,${coord})`;
  const mapped =
    kind !== "blade" &&
    kind !== "foliage" &&
    kind !== "frame" &&
    kind !== "leafVeins";
  const surface = kind === "lawn" || kind === "paving";
  const bark = kind === "bark";
  const wall = kind === "plaster";
  const declarations =
    (native ? "var<private> finishRough:f32=0.0;" : "float finishRough=0.0;") +
    (mapped || kind === "leafVeins"
      ? native
        ? "\nvar campusGrainSampler:sampler; var campusGrain:texture_2d<f32>;"
        : "\nuniform sampler2D campusGrain;"
      : "");
  const body: string[] = [];
  body.push(`
    ${decl(3)} finishView=${eye}.xyz-${f}vPositionW;
    ${decl(1)} finishD2=dot(finishView,finishView);
    ${decl(1)} finishNear=1.0-smoothstep(${ultra ? "16.0,484.0" : "9.0,196.0"},finishD2);
    ${decl(1)} finishFade=1.0-smoothstep(484.0,3136.0,finishD2);
  `);
  if (mapped) {
    const uv = bark
      ? `${f}vAlbedoUV`
      : surface
        ? `${f}vPositionW.xz`
        : `${v(2)}(${f}vPositionW.x+${f}vPositionW.z,${f}vPositionW.y)`;
    const period =
      kind === "lawn"
        ? "2.85"
        : bark
          ? "0.83"
          : kind === "paving"
            ? "2.14"
            : "2.36";
    const scale = surface ? "6.73" : bark ? "3.21" : "4.79";
    // Vzdálenost tlumí sklon dříve než lokální barvu. UV kůry patří
    // skutečnému kmenu, omítka a dlažba používají světové metry.
    body.push(`
    ${bark ? "#if defined(ALBEDO) && defined(BUMP)" : ""}
    ${decl(2)} finishUV=${uv}/${period};
    ${decl(4)} finishFine=${tex("finishUV")}-${v(4)}(128.0/255.0);
    ${decl(2)} finishBroad=${ultra ? tex("finishUV/" + scale + "+" + v(2) + "(0.37,0.19)") + ".rg-" + v(2) + "(128.0/255.0)" : "finishFine.rg"};
    ${decl(1)} finishTone=finishFine.r*finishNear;
    ${decl(1)} finishPatch=finishBroad.r*finishFade;
    ${decl(2)} finishSlope=finishFine.ba*finishNear;
    `);
    if (surface) {
      body.push(`
        normalW=normalize(normalW+${v(3)}(finishSlope.x,0.0,finishSlope.y)*${kind === "lawn" ? "(0.34*(1.0-groundValue.y))" : "0.21"});
      `);
    } else if (bark) {
      // Na šikmých větvích držet bázi kmene. Původní OpenGL normála
      // má zelenou osu obráceně vůči rostoucímu V naší výškové mapy.
      body.push(`
        normalW=normalize(normalW+(TBN[0]*finishSlope.x-TBN[1]*finishSlope.y)*0.65);
      `);
    } else {
      // Promítnout gradient (x+z, y) na povrch i na opačné straně budovy.
      body.push(`
        ${decl(3)} finishGradient=${v(3)}(finishSlope.x,finishSlope.y,finishSlope.x);
        ${decl(3)} finishPlane=finishGradient-geometricNormalW*dot(geometricNormalW,finishGradient);
        normalW=normalize(normalW+finishPlane*${wall ? "0.25" : "0.37"});
      `);
    }
    if (kind === "lawn") {
      // Vysychání je jen lokální variace trávníku. Původní místa
      // sešlapané hlíny si zachovají vlastní barevnou i normálovou odezvu.
      body.push(`
        ${decl(1)} grassAmount=1.0-groundValue.y;
        ${decl(1)} straw=smoothstep(-0.02,0.35,-finishBroad.g-finishFine.g*0.37);
        ${decl(3)} turfTone=mix(${v(3)}(0.84,1.035,0.87),${v(3)}(1.47,1.06,0.72),straw);
        surfaceAlbedo*=mix(${v(3)}(1.0),turfTone,grassAmount*finishFade);
        surfaceAlbedo*=1.0+(0.76*finishTone+0.58*finishPatch)*grassAmount;
        finishRough=(finishFine.g*0.18+0.04*straw)*finishNear*grassAmount;
      `);
    } else if (bark) {
      body.push(`
        ${decl(1)} ridge=smoothstep(0.07,0.45,finishFine.g);
        ${decl(1)} valley=max(-finishFine.r,0.0);
        surfaceAlbedo*=1.0+1.16*finishTone+0.43*finishPatch;
        surfaceAlbedo+=${v(3)}(0.026,0.029,0.020)*ridge*finishNear;
        finishRough=(0.35*valley-0.09*ridge)*finishNear;
        #endif
      `);
    } else if (kind === "paving") {
      body.push(`
        surfaceAlbedo*=1.0+0.52*finishTone+0.47*finishPatch;
        finishRough=finishFine.g*0.28*finishNear;
      `);
    } else {
      body.push(`
        ${decl(1)} runOff=max(finishFine.g*finishNear+finishBroad.g*finishFade,0.0);
        surfaceAlbedo*=1.0+${wall ? "0.41" : "0.65"}*finishTone+0.40*finishPatch;
        surfaceAlbedo*=mix(${v(3)}(1.0),${v(3)}(0.68,0.66,0.62),runOff);
        finishRough=(finishFine.g*0.21-finishFine.r*0.11)*finishNear;
      `);
    }
  } else if (kind === "foliage" || kind === "leafVeins") {
    // Přirozená světlost a původní pořadí listů rozliší jednotlivé
    // shluky bez druhého odběru atlasu. Na podzim má přednost fenologie.
    const season = native ? "uniforms.treeSeason" : "treeSeason";
    body.push(`
      ${decl(1)} finishLuma=dot(surfaceAlbedo,${v(3)}(0.2126,0.7152,0.0722));
      ${decl(1)} finishTip=smoothstep(0.035,0.28,finishLuma);
      ${decl(1)} finishRank=clamp(${f}vTreeSeasonRank,0.0,1.0);
      ${decl(3)} leafTone=mix(${v(3)}(0.81,0.96,0.88),${v(3)}(1.23,1.14,0.83),finishTip);
      ${decl(1)} greenSeason=1.0-${season}.y*${season}.z;
      surfaceAlbedo*=mix(${v(3)}(1.0),leafTone,finishFade*greenSeason);
      surfaceAlbedo*=1.0+(finishRank-0.5)*0.27*finishFade;
      normalW=normalize(normalW+(normalW-geometricNormalW)*finishNear*${ultra ? "0.29" : "0.14"});
      finishRough=(0.048-0.125*finishTip)*finishNear;
    `);
    if (kind === "leafVeins") {
      // Jen atlas R6 (32 × 32 buněk). Jas žilnatiny z vnitřku jednoho
      // z devíti listů LeafSet024. Žádné čtení jiné masky ani posun UV.
      body.push(`
      #ifdef ALBEDO
        ${decl(2)} leafCell=${f}vAlbedoUV*32.0;
        ${decl(1)} slotId=floor(min(0.999,finishRank)*9.0);
        ${decl(1)} leafRow=floor(slotId/3.0);
        ${decl(2)} detailUV=(${v(2)}(slotId-3.0*leafRow,leafRow)+${v(2)}(0.5)+(fract(leafCell)-${v(2)}(0.5))*0.89)/3.0;
        ${decl(1)} veinLight=${tex("detailUV")}.g;
        ${decl(1)} veinWeight=1.0-smoothstep(4.0,100.0,finishD2);
        ${decl(1)} vein=clamp((veinLight-0.56)*4.5,-0.23,0.62)*veinWeight;
        surfaceAlbedo*=1.0+vein;
        finishRough-=vein*0.12;
      #endif
      `);
    }
  } else if (kind === "blade") {
    body.push(`
      ${decl(1)} bladeValue=dot(surfaceAlbedo,${v(3)}(0.2126,0.7152,0.0722));
      ${decl(1)} bladeTip=smoothstep(0.012,0.15,bladeValue);
      surfaceAlbedo*=mix(${v(3)}(1.0),mix(${v(3)}(0.89,1.07,0.85),${v(3)}(1.39,1.31,0.89),bladeTip),finishNear);
      normalW=normalize(normalW+(normalW-geometricNormalW)*finishNear*${ultra ? "0.27" : "0.12"});
      finishRough=(0.045-0.11*bladeTip)*finishNear;
    `);
  } else {
    body.push(`
      ${decl(1)} frameGrazing=1.0-abs(dot(normalW,viewDirectionW));
      surfaceAlbedo*=1.0-0.075*finishFade;
      finishRough=-(0.06+0.045*frameGrazing)*finishNear;
    `);
  }
  return {
    CUSTOM_FRAGMENT_DEFINITIONS: declarations,
    CUSTOM_FRAGMENT_BEFORE_LIGHTS: body.join(""),
    CUSTOM_FRAGMENT_UPDATE_METALLICROUGHNESS:
      "metallicRoughness.g=clamp(metallicRoughness.g+finishRough,0.045,1.0);",
  };
}

const recipes = new Map<number, ReturnType<typeof shader>>();
function code(
  index: number,
  kind: DetailKind,
  quality: TextureQuality,
  native: boolean,
) {
  const key = index * 2 + Number(native);
  let result = recipes.get(key);
  if (!result) {
    result = shader(kind, quality, native);
    recipes.set(key, result);
  }
  return result;
}

type Finish = {
  index: number;
  kind: DetailKind;
  quality: TextureQuality;
  map?: BaseTexture;
};

// Původní PBR vlastní producent CAD či vegetace. Při ukončení balíčku
// odpojit jen naše kanály a přepnout definici na nulu. Samotný plugin
// zůstává u svého materiálu a při dalším sestavení se dá znovu použít.
export class StrahovDetail extends MaterialPluginBase {
  private finish?: Finish;
  constructor(material: PBRMaterial) {
    super(material, DETAIL_PLUGIN, 245, { STRAHOV_FINISH: 0 }, true, true);
    this.doNotSerialize = true;
  }
  override getClassName() {
    return "StrahovDetail";
  }
  override isCompatible(language: ShaderLanguage) {
    return language === ShaderLanguage.GLSL || language === ShaderLanguage.WGSL;
  }
  get kind() {
    return this.finish?.kind;
  }
  get quality() {
    return this.finish?.quality;
  }
  setFinish(kind: DetailKind, quality: TextureQuality, map?: BaseTexture) {
    const index =
      1 +
      DETAIL_KINDS.indexOf(kind) +
      (quality === "ultra" ? DETAIL_KINDS.length : 0);
    this.finish = { index, kind, quality, map };
    this.markAllDefinesAsDirty();
  }
  detach() {
    this.finish = undefined;
    this.markAllDefinesAsDirty();
  }
  override prepareDefines(defines: MaterialDefines) {
    (defines as MaterialDefines & { STRAHOV_FINISH: number }).STRAHOV_FINISH =
      this.finish?.index ?? 0;
  }
  override getSamplers(samplers: string[]) {
    // Babylon sestavuje tento seznam jen při vytvoření uniformního bufferu.
    // R6 může být nejdřív v High nebo ještě bez vypůjčené mapy. Při dalším
    // převzetí již připraveného materiálu musí Ultra najít stejný název.
    // Bez aktivní mapy ho shader nedeklaruje a bind nic neváže.
    if (
      this.finish?.map ||
      this._material.metadata?.treeClusterBank === LEAF_BANK
    )
      samplers.push("campusGrain");
  }
  override getActiveTextures(textures: BaseTexture[]) {
    if (this.finish?.map) textures.push(this.finish.map);
  }
  override hasTexture(texture: BaseTexture) {
    return texture === this.finish?.map;
  }
  override isReadyForSubMesh() {
    return this.finish?.map?.isReadyOrNotBlocking() ?? true;
  }
  override bindForSubMesh(buffer: UniformBuffer) {
    if (this.finish?.map) buffer.setTexture("campusGrain", this.finish.map);
  }
  override getCustomCode(type: string, language = ShaderLanguage.GLSL) {
    if (type !== "fragment" || !this.isCompatible(language)) return null;
    // Babylon zjišťuje názvy bodů při volání super() ještě před výběrem profilu.
    const f = this.finish;
    if (!f)
      return {
        CUSTOM_FRAGMENT_DEFINITIONS: "",
        CUSTOM_FRAGMENT_BEFORE_LIGHTS: "",
        CUSTOM_FRAGMENT_UPDATE_METALLICROUGHNESS: "",
      };
    return code(f.index, f.kind, f.quality, language === ShaderLanguage.WGSL);
  }
}
