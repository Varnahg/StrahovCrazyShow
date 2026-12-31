import { TERRAIN } from "../shared/terrain";

// Keep the original ground texel centres, including the 8px gutter. The
// additional texture has no window tiles, so it can stop after the DMR.
export const MAP_WIDTH = 2048;
export const FLIGHT_HEIGHT = 1344;
export const MAP_PAD = 8;
export const GROUND_END = 1360;
const { minX, minZ } = TERRAIN.grid;
export const mapX = (x: number) => MAP_PAD + (x - minX) * 2;
export const mapZ = (z: number) => MAP_PAD + (z - minZ) * 2;

export type FlightPoint = readonly [number, number];

/** In the building branch (surface.x >= 0), uv2=(0,0) means blank wall
 * and CAD glazing starts above 1360/2048. Roof metres fit between those
 * two, with one metre of bias so even the origin is unambiguous. */
export function appendRoofUV(out: number[], points: readonly FlightPoint[]) {
  if (!points.length) return;
  let dx = 1,
    dz = 0,
    longest = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i],
      b = points[(i + 1) % points.length];
    const x = b[0] - a[0],
      z = b[1] - a[1],
      length2 = x * x + z * z;
    if (length2 > longest) {
      longest = length2;
      dx = x;
      dz = z;
    }
  }
  // A consistent sign prevents mirroring strips on adjacent slab loops.
  const scale =
    (dx < 0 || (dx === 0 && dz < 0) ? -1 : 1) / Math.sqrt(longest || 1);
  dx *= scale;
  dz *= scale;
  let lowU = Infinity,
    lowV = Infinity;
  for (const [x, z] of points) {
    lowU = Math.min(lowU, dx * x + dz * z);
    lowV = Math.min(lowV, dx * z - dz * x);
  }
  for (const [x, z] of points) {
    out.push(
      (1 + dx * x + dz * z - lowU) / MAP_WIDTH,
      (1 + dx * z - dz * x - lowV) / MAP_WIDTH,
    );
  }
}

export const flightDeclarations = `
varying sitePoint: vec3f;
var flightMapSampler: sampler;
var flightMap: texture_2d<f32>;

// Area-normalised narrow seam. Ease out before its period goes subpixel.
fn roofJoint(s: f32, period: f32, footprint: f32) -> f32 {
  let distanceToJoint = abs(fract(s / period + .5) - .5) * period;
  let reach = .045 + footprint * .68;
  return (1. - smoothstep(0.,reach,distanceToJoint)) * (.045 / reach)
    * (1. - smoothstep(period * .24,period * .6,footprint));
}`;

// All implicit gradients must be evaluated before the first discard. Use a
// metre-space oblique section of the same scalar field for vertical surfaces.
export const flightLookup = `
  let site = fragmentInputs.sitePoint;
  let uv = fragmentInputs.mapUV;
  let roof = u >= 0. && uv.y > 0. && uv.y < .625;
  let vertical = (u >= 0. && !roof) || (u < -1.5 && u > -5.5);
  let fieldPoint = site.xz + select(vec2f(0.),vec2f(.47,.86) * site.y,vertical);
  let fieldUV = (fieldPoint * 2. + vec2f(${mapX(0)}.,${mapZ(0)}.)) / vec2f(${MAP_WIDTH}.,${FLIGHT_HEIGHT}.);
  let materialField = textureSample(flightMap,flightMapSampler,fieldUV);
  let roofMetres = uv * ${MAP_WIDTH}. - vec2f(1.);
  let roofFootprint = fwidth(roofMetres);`;

export const flightTint = `  let fibre = materialField.a - .5;
  if (u < -5.5) {
    // Outside the mapped terrain only the DMR relief is known.
    tint = vec3f(.36,.44,.32) * v;
  } else if (u < -1.5) {
    let hole = fract(34.918 * fract(dot(pixel,vec2f(.23341,.13423))));
    let bare = u < -4.5;
    let trunk = u > -2.5;
    let broad = u > -3.5 && u < -2.5;
    if (broad && hole > .85 * uv.y) { discard; }
    if (!trunk && !bare && !broad && hole > uv.y) { discard; }
    let foliage = select(vec3f(.202,.315,.216),vec3f(.285,.398,.175),broad);
    let crownAutumn = smoothstep(.08,.98,uv.x);
    let seasonal = mix(foliage,vec3f(.47,.245,.068),crownAutumn);
    let crown = mix(seasonal * vec3f(.68,.77,.83),seasonal * vec3f(1.37,1.26,1.07),
      smoothstep(.16,.84,materialField.a));
    tint = select(crown,vec3f(.29,.215,.16) * (1. + .43 * fibre),trunk || bare) * v;
  } else if (u < 0.) {
    // RGB integrates material boundaries and thin paint before filtering.
    // Retain the original R8 road response at mixed grass/asphalt texels.
    let shoulder = coverage * (1. - coverage);
    tint = materialField.rgb * (v * (1. - .18 * shoulder));
  } else if (roof) {
    let along = roofJoint(roofMetres.y,1.18,roofFootprint.y);
    let across = roofJoint(roofMetres.x,6.4,roofFootprint.x);
    let seam = .48 * along + .38 * across;
    let weathering = 1. + .56 * fibre;
    tint = vec3f(.57,.575,.535) * max(.38,weathering - seam);
  } else {
    let shade = (.61 + .55 * u) * mix(.65,1.,smoothstep(.02,.42,v));
    let wall = vec3f(1.05,.95,.82) * (shade * (1. + .26 * fibre));
    let glass = vec3f(.27,.34,.39) * (.93 + .14 * v + .12 * fibre);
    tint = mix(wall,glass,coverage);
  }
  // ArtLighting's horizon stays bright in twilight after direct light has
  // gone. Match the dimmer building surfaces before mixing in atmospheric
  // haze. The green channel reaches .592 at dusk and exceeds .74 in daylight.
  if (u >= 0. && sky.g < .74) {
    let ambient = mix(.09,select(.115,.155,roof),smoothstep(.10,.53,sky.g));
    tint *= mix(ambient,1.,smoothstep(.575,.74,sky.g));
  }`;
