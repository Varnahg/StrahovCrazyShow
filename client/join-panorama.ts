/** Registered orthophoto on the ČÚZK terrain outside the playable footprint. */
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import type { Scene } from "@babylonjs/core/scene";
import { TERRAIN } from "../shared/terrain";

const tile = 2048;
const local = 2048, regional = 10240;
export const pragueSize = [tile * 2, tile] as const;
export const mobileSize = [tile, tile / 2] as const;
export const pragueCredits = "datový podklad © IPR Praha (8. 6. 2024), © ČÚZK (Ortofoto ČR, DMR 5G). " +
  "CC BY 4.0 · https://creativecommons.org/licenses/by/4.0/ · výřez, převzorkování, projekce na reliéf a osvětlení.";

/** Both squares are north up. The geographic extent runs along pixel edges. */
export function pragueUV(x: number, z: number, outer: boolean) {
  const radius = outer ? regional : local;
  return [(outer ? .75 : .25) + x / (4 * radius), .5 + z / (2 * radius)] as const;
}

export function createPragueTexture(scene: Scene, rgba: Uint8Array, compact = false) {
  const [width,height] = compact ? mobileSize : pragueSize;
  if (rgba.byteLength !== width * height * 4 || scene.getEngine().getCaps().maxTextureSize < width)
    throw new RangeError("Invalid Prague atlas or texture limit");
  const texture = RawTexture.CreateRGBATexture(rgba,width,height,scene,true,false,Texture.TRILINEAR_SAMPLINGMODE);
  texture.name = "Prague:orthophoto";
  texture.gammaSpace = false;
  texture.wrapU = texture.wrapV = Texture.CLAMP_ADDRESSMODE;
  texture.anisotropicFilteringLevel = 4;
  return texture;
}

// Explicit gradients from the world-space surface, not screen coordinates or
// the camera. Compute before discard. Fetch only for the outer relief, with
// one sample except for the transition between the two map scales.
const {minX,minZ,maxX,maxZ} = TERRAIN.grid;
const declarations = `
var pragueMapSampler: sampler;
var pragueMap: texture_2d<f32>;
fn pragueSample(p: vec2f, dx: vec2f, dy: vec2f, centre: f32, radius: f32) -> vec3f {
  let scale = vec2f(.25,.5) / radius;
  let st = vec2f(centre,.5) + p*scale;
  return textureSampleGrad(pragueMap,pragueMapSampler,st,dx*scale,dy*scale).rgb;
}
fn pragueColour(p: vec2f, dx: vec2f, dy: vec2f) -> vec3f {
  let r = max(abs(p.x),abs(p.y));
  if (r <= 1600.) { return pragueSample(p,dx,dy,.25,${local}.); }
  let farTile = pragueSample(p,dx,dy,.75,${regional}.);
  if (r >= 1880.) { return farTile; }
  return mix(pragueSample(p,dx,dy,.25,${local}.),farTile,smoothstep(1600.,1880.,r));
}`;

const tint = `
    if (u > -6.5) {
      let beyond = max(vec2f(${minX}.,${minZ}.) - site.xz, site.xz - vec2f(${maxX}.,${maxZ}.));
      let weight = smoothstep(0.,18.,max(beyond.x,beyond.y));
      let aerial = pragueColour(site.xz,pragueDx,pragueDy);
      tint = mix(tint,aerial*v,weight);
    }`;

function append(source: string, marker: string, extra: string) {
  const at = source.indexOf(marker);
  if (at < 0 || source.lastIndexOf(marker) !== at) throw Error("Unexpected flight shader " + marker);
  return source.replace(marker,marker+extra);
}

/** No changes to the common source or its depth projection, fog and lighting. */
export function panoramaFragment(flight: string) {
  if (flight.includes("pragueMap")) throw Error("Prague atlas already installed");
  let body = append(flight,"var flightMap: texture_2d<f32>;",declarations);
  body = append(body,"let site = fragmentInputs.sitePoint;",`
  let pragueDx = dpdx(site.xz);
  let pragueDy = dpdy(site.xz);`);
  return append(body,"tint = vec3f(.36,.44,.32) * v;",tint);
}
