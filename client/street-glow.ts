import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture";
import type { Scene } from "@babylonjs/core/scene";
import { createTerrainTiles, drapeTriangles, groundHeight, terrainMeshData, type GroundPoint } from "../shared/terrain";
import { compileTerrainCutouts, subtractTerrainTriangle, type TerrainCutoutVertex } from "../shared/terrain-cutouts";
import { LAMP_PLACEMENTS, nearestStreet, STREET_FEATURES, STREET_SURFACE_Y } from "../shared/streets";
import map from "../shared/data/map.json";
import { compactStreetQuad } from "./compact-street-details";

// Veřejné osvětlení MHMP, Magistrát hl. m. Prahy / THMP, 2026-06-30.
// https://opendata-storage.praha.eu/enoproxio/Verejne_osvetleni_MHMP.zip
// CISLO_SLOUP, X and Z in game metres. Electric lighting poles only.
// See docs/agents/handoffs/night-streets-20261230.md for conversion and rights.
const poles: readonly [id: number, x: number, z: number][] = [
  [100368, 438.2, -126.21], [100369, 424.04, -152.81], [100534, 404.24, -181.08],
  [100535, 386.49, -205.16], [100536, 374.2, -233.81], [100537, 359.16, -258.1],
  [100563, 336.96, -167.56], [100566, 348.64, -210.44], [100568, 324.69, -225.14],
  [100571, 91.08, -257.54], [100572, 120.47, -236.38], [100576, 142.05, -219.62],
  [100577, 169.24, -206.67], [100578, 190.59, -197.46], [100579, 218.16, -185.62],
  [100580, 243.59, -174.23], [100581, 273.1, -161.13], [106020, 224.39, -251.94],
  [106021, 216.75, -216.74], [107172, 321.25, -157.4], [107173, 338.78, -135.29],
  [107174, 319.31, -113.72], [107175, 306.05, -137.67], [107176, 359.93, -132.19],
  [107177, 352.88, -113.58], [107178, 386.95, -89.95], [107179, 418.57, -68.07],
  [107184, 425.05, 62.59], [504002, -409.67, 336.83], [504003, -401.91, 319.04],
  [504004, -439.58, 330.47], [504005, -438.18, 310.98], [504006, -465.08, 329.65],
  [504007, -487.49, 313.13], [504008, -499.85, 328.41], [504011, -484.5, 285.97],
  [504012, -479.44, 263.8], [504013, -463.33, 288.52], [504014, -459.87, 269.49],
  [504015, -441.64, 292.38], [504016, -437.6, 272.59], [504017, -419.46, 295.38],
  [504018, -396.29, 300.78], [504019, -376.71, 298.23], [504020, -353.54, 300.21],
  [504021, -314.57, 304.27], [504022, -287.21, 304.73], [504023, -344.45, 308.53],
  [504024, -333.4, 309.57], [504025, -340.49, 301.01], [504026, -336, 301.39],
  [504027, -338.91, 284.98], [504028, -334.59, 285.54], [504029, -338.06, 269.66],
  [504030, -331.93, 270.39], [504031, -351.08, 278.51], [504032, -347.63, 248.85],
  [504033, -387.69, 242.69], [504034, -415.61, 238.51], [504035, -442.93, 231.14],
  [504036, -476.45, 221.61], [504085, -212, 324.07], [519265, -295.46, 267.03],
  [519266, -325.49, 268.59], [519268, -374.79, 274.61], [520525, -341.13, 335.85],
  [521239, -337.64, 291.44], [521240, -337.97, 296.83], [521609, -262.19, 336.97],
  [521610, -260.85, 321.88], [521611, -284.72, 328.76], [522148, 430.86, 284.24],
  [522149, 437.84, 268.28], [522151, 432.13, 248.49], [522152, 410.86, 246.6],
  [522153, 397.44, 238.43], [522154, 382.87, 223.09], [522155, 368.12, 217.48],
  [522156, 355.92, 184.29], [522157, 388.69, 179.77], [522158, 419.23, 177.06],
  [522159, 396.37, 158.26], [522160, 364.04, 163.46], [522161, 368.12, 148.85],
  [522162, 354.99, 125.8], [522243, 422.84, 325.61], [522244, 435.48, 309.86],
  [522268, 430.68, 295.32], [522893, 434.21, 322.05], [522901, 358.41, 200.1],
  [522902, 384.85, 201.51], [522903, 406.68, 198.95], [522904, 423.56, 206.12],
  [522907, 426.48, 195.18], [523406, 145.71, 335.64], [523407, 165.9, 320.01],
  [523408, 184.89, 304.33], [523409, 206.66, 289.32], [523410, 227.45, 278.36],
  [523411, 248.55, 268.75], [523412, 268.07, 257.55], [523413, 288.95, 246.59],
  [523414, 310.27, 233.28], [523415, 335.34, 215.08], [523416, 383.91, 131.67],
  [523417, 412.41, 127.65], [523418, 435.69, 126.42], [601647, -266.81, -242.96],
  [601648, -237.17, -236.47], [601649, -202.86, -237.18], [601650, -169.94, -237.81],
  [601651, -139.13, -231.83], [601652, -123.12, -201.77], [601653, -122.31, -165.16],
  [601654, -121.53, -131.42], [601655, -120.7, -90.43], [601656, -119.94, -51.57],
  [601657, -119, -15.35], [601658, -117.68, 42.61], [601659, -116.93, 78.91],
  [601660, -115.86, 117.77], [601661, -115.95, 160.57], [601662, -115.23, 191.42],
  [601663, -121.74, 221.56], [601664, -135.13, 250.18], [601665, -177.43, 251.06],
  [601666, -219.74, 251.95], [601667, -261.03, 252.81], [601668, -281.89, 276.9],
  [601669, -259.69, 295.89], [601670, -218.88, 294.52], [601671, -176.45, 293.5],
  [601672, -133.84, 292.31], [601673, -255.8, 308.54], [601674, -229.27, 308.73],
  [601675, -212.11, 309.56], [601676, -195.21, 310.29], [601677, -178.19, 311.04],
  [601678, -161.27, 310.75], [601679, -144.36, 310.14], [601680, -130.12, 309.45],
  [601681, -117.35, 296.8], [601682, -102.92, 304.99], [601683, -80.16, 304.38],
  [601684, -112.92, 282.07], [601685, -99.61, 278.08], [601686, -84.81, 277.31],
  [601687, -85.27, 255.6], [601688, -96.07, 255.84], [601689, -74.38, 272.61],
  [601690, -75.52, 238.76], [601691, -104.38, 205.43], [601692, -77.75, 205.77],
  [601693, -42.33, 210.34], [601694, -10.21, 209.53], [601695, 23.02, 208.77],
  [601696, 45.91, 208.28], [601697, 67.49, 200.76], [601698, 99.6, 200.27],
  [601699, 131.19, 199.53], [601700, 163.62, 197.7], [601701, 195.65, 190.68],
  [601702, 227.49, 182.27], [601703, 255.97, 166.19], [601704, 282.57, 148.93],
  [601705, 310.08, 131.18], [601706, 338.22, 112.91], [601707, 369.52, 99.03],
  [601708, 394.02, 82.03], [601709, -109.95, 134.4], [601710, -86.28, 134.06],
  [601711, -62.65, 133.48], [601712, -37.73, 132.95], [601713, -11.66, 132.35],
  [601714, 15.6, 132.17], [601715, 43.01, 131.19], [601716, 70.93, 130.67],
  [601717, 99.4, 130.03], [601718, 133.6, 139.43], [601719, 166.29, 138.42],
  [601720, 218.58, 137.32], [601721, 269.97, 136.18], [601722, 27.17, 142.02],
  [601723, 28.19, 164.71], [601724, 28.77, 187.86], [601725, 186.18, 155.5],
  [601726, 200.96, 175.75], [601727, -94.68, 36.66], [601728, -68.72, 36.07],
  [601729, -43.13, 35.47], [601730, -17.11, 34.87], [601731, 8.69, 34.4],
  [601732, 34.63, 33.79], [601733, 60.67, 33.21], [601734, 87.33, 32.92],
  [601735, 131, 31.76], [601736, -67.96, 71.13], [601737, -42.48, 58.22],
  [601738, -41.73, 92.52], [601739, -41.27, 115.54], [601740, 9.17, 56.98],
  [601741, 9.93, 91.39], [601742, 10.41, 114.43], [601743, 61.11, 55.71],
  [601744, 61.67, 90.15], [601745, 62.04, 113.29], [601746, 131.67, 58.36],
  [601747, 132.26, 84.6], [601748, 132.83, 111.66], [601749, 152.99, 47.71],
  [601750, 178.85, 46.97], [601751, 204.8, 46.39], [601752, 231.13, 45.84],
  [601753, 256.89, 45.3], [601754, 190.83, 69.71], [601755, 191.46, 90.57],
  [601756, 191.97, 121.97], [601757, 242.95, 68.64], [601758, 243.47, 91.94],
  [601759, 243.98, 120.97], [601760, 292.15, 119.74], [601762, 315.8, 81.26],
  [601763, 298.79, 64.45], [601764, 278.96, 44.73], [601765, 263.05, 28.96],
  [601766, 243.78, 9.68], [601767, 243, -17.59], [601768, 258.83, -32.93],
  [601769, 267.39, -41.9], [601770, 207.39, -16.89], [601771, 156.17, -25.55],
  [601772, 171.97, -16.07], [601773, 148.64, -47.13], [601774, 163.76, -39.83],
  [601775, 141.54, -68.45], [601776, 155.4, -63.3], [601777, 130.65, -89.27],
  [601778, 146.3, -86.97], [601779, 110.1, -101.76], [601780, 130.52, -107.85],
  [601781, 86.8, -101.18], [601782, 100.86, -112.88], [601783, 57.61, -100.39],
  [601784, 75.72, -112.18], [601785, 31.95, -99.68], [601786, 43.03, -111.25],
  [601787, 5.75, -99.04], [601788, 18.56, -114.85], [601789, -21.54, -98.34],
  [601790, -6.14, -114.38], [601791, -45.8, -97.7], [601792, -32.37, -113.79],
  [601793, -71.78, -96.98], [601794, -58.09, -112.84], [601795, -94.56, -96.38],
  [601796, -107.07, -141.77], [601797, -99.93, -116.14], [601798, -87.63, -71.34],
  [601799, -80.59, -45.63], [601800, -73.69, -20.69], [601801, -19.53, -74.55],
  [601802, -18.9, -50.06], [601803, -18.22, -22.17], [601804, 32.35, -75.69],
  [601805, 32.8, -52.12], [601806, 33.33, -24.14], [601807, 84.82, -77.01],
  [601808, 85.28, -54.72], [601809, 85.97, -24.39], [601810, 105.65, -77.27],
  [601811, 105.54, -50.69], [601812, 126.91, -122.52], [601829, -305.86, -253.75],
  [601830, -338.77, -239.05], [601831, -379.9, -238.21], [601832, -418.35, -237.44],
  [601833, -457.78, -236.63], [601834, -492.39, -236.02], [601844, -405.46, -167.12],
  [601845, -420.42, -151.42], [601846, -456.33, -141.09], [601847, -490.35, -140.67],
  [601848, -455.47, -105.23], [601849, -489.35, -104.63], [601850, -454.62, -69.33],
  [601851, -488.39, -68.88], [601853, -487.43, -32.92], [601855, -486.61, 3.23],
  [601857, -485.82, 42.26], [601859, -484.82, 78.37], [601860, -449.93, 113.67],
  [601861, -484.27, 113.78], [601862, -449.05, 149.74], [601863, -483.44, 149.94],
  [602032, -481.47, 215.07], [602033, -449.15, 221.03], [602034, -416.77, 227.11],
  [602035, -384.36, 233.03], [602036, -352.42, 238.92], [602037, -319.36, 242.84],
  [602038, -284.87, 250.7], [617781, -62.33, 303.17], [617782, -40.11, 294.84],
  [617783, -17.18, 290.67], [617784, 5.45, 287.43], [617785, 27.4, 280.57],
  [617786, 42.59, 269.93],
];

type ContainsBuilding = (x: number, z: number) => boolean;
const streetOffset = STREET_SURFACE_Y + 0.014;

// Map points are real. Mounting height, optical axis and spread are estimates.
// Aim at the carriageway where it is close, including beside parallel footways.
function source(id: string, x: number, z: number, fixture?: typeof LAMP_PLACEMENTS[number]) {
  const road = nearestStreet(x, z, true);
  const path = nearestStreet(x, z)!;
  // Some lit roads (e.g. Zátopkova) run between widely spaced rows
  // of poles. Keep their spill on the road unless a nearer path intervenes.
  const carriageway = road && (road.distance <= road.feature.width / 2 + 7 ||
    (road.feature.tags.lit === "yes" && road.distance <= 22 && path.feature === road.feature));
  const target = carriageway ? road : path;
  const dx = target.dx, dz = target.dz;
  const arm = Math.min(0.8, target.distance) / (target.distance || 1);
  const lampX = x + (fixture ? 0.8 * Math.sin(fixture.yaw) : arm * (target.x - x));
  const lampZ = z + (fixture ? 0.8 * Math.cos(fixture.yaw) : arm * (target.z - z));
  const groundY = fixture?.groundY ?? groundHeight(x, z);
  const lampY = fixture ? groundY + fixture.height - 0.175 : groundY + 5.825;
  const setback = carriageway ? Math.max(0, target.distance - 9) : 0;
  const throwDistance = Math.min(carriageway ? 3.5 + setback * 0.4 : 1.4, target.distance * 0.65);
  const weight = throwDistance / (target.distance || 1);
  return {
    id, x, z, groundY, lampX, lampY, lampZ, dx, dz,
    centerX: x + weight * (target.x - x),
    centerZ: z + weight * (target.z - z),
    along: carriageway ? 16 : 11,
    across: carriageway ? 10.5 + setback * 0.55 : 7.5,
  };
}

export function streetGlowSources(insideBuilding: ContainsBuilding) {
  const sources = LAMP_PLACEMENTS.map(lamp => source(lamp.id, lamp.x, lamp.z, lamp));
  for (const [id, x, z] of poles) {
    // Preserve the actual lens and pole of each existing OSM / IPR fixture.
    if (LAMP_PLACEMENTS.some(lamp => (lamp.x-x)**2 + (lamp.z-z)**2 <= 16) || insideBuilding(x, z)) continue;
    sources.push(source("mhmp:" + id, x, z));
  }
  return sources;
}

// Left half is the warm pool, right half a small, brighter optical halo.
// Both use the same unlit, alpha-blended material. No shader/slot change as
// the sun sets, and even low quality needs neither bloom nor a canvas.
const size = 128;
export function streetGlowPixels() {
  const pixels = new Uint8Array(size * size * 2 * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size * 2; x++) {
    const halo = x >= size;
    const u = (x % size + 0.5) * 2 / size - 1;
    const v = (y + 0.5) * 2 / size - 1;
    const r2 = u*u + v*v;
    const fade = Math.max(0, 1 - r2) ** 2;
    const alpha = halo
      ? fade * (0.18 + 0.82 * Math.exp(-r2 * 21))
      : 0.5 * fade / (1 + 1.25 * r2);
    const offset = (y * 2 * size + x) * 4;
    pixels[offset] = 255;
    pixels[offset + 1] = halo ? 237 : 216;
    pixels[offset + 2] = halo ? 191 : 158;
    pixels[offset + 3] = Math.round(alpha * 255);
  }
  return pixels;
}

export function streetGlowTexture(scene: Scene) {
  const texture = RawTexture.CreateRGBATexture(
    streetGlowPixels(), size * 2, size, scene, true, false, Texture.TRILINEAR_SAMPLINGMODE,
  );
  texture.name = "mapped-lamp-falloff";
  texture.wrapU = texture.wrapV = Texture.CLAMP_ADDRESSMODE;
  texture.hasAlpha = true;
  return texture;
}

// Indirect light is an estimate on the walking surface, not another set of
// fixtures. One value per ground vertex avoids stacking at path crossings.
export type GlowSource = ReturnType<typeof source>;
type WalkSegment = { x: number; z: number; dx: number; dz: number; length2: number; halfWidth: number };
const clamp = (x: number) => Math.min(1, Math.max(0, x));
const bucket = (x: number, z: number) => Math.floor(x / 16) + 65536 * Math.floor(z / 16);

function walkingSegments() {
  const cells = new Map<number, WalkSegment[]>();
  for (const way of STREET_FEATURES) {
    if (way.isArea || way.kind === "road") continue;
    for (let i = 1; i < way.points.length; i++) {
      const [x, z] = way.points[i - 1], [endX, endZ] = way.points[i];
      const dx = endX - x, dz = endZ - z, length2 = dx * dx + dz * dz;
      if (!length2) continue;
      const segment = { x, z, dx, dz, length2, halfWidth: way.width / 2 };
      const margin = 8 + segment.halfWidth;
      for (let a = Math.floor((Math.min(x, endX) - margin) / 16); a <= Math.floor((Math.max(x, endX) + margin) / 16); a++)
        for (let b = Math.floor((Math.min(z, endZ) - margin) / 16); b <= Math.floor((Math.max(z, endZ) + margin) / 16); b++) {
          const key = bucket(16 * a, 16 * b);
          let list = cells.get(key);
          if (!list) cells.set(key, list = []);
          list.push(segment);
        }
    }
  }
  return cells;
}

function footprint(building: typeof map.buildings[number]) {
  const points = building.points as GroundPoint[];
  const xs = points.map(p => p[0]), zs = points.map(p => p[1]);
  return { points, minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
}

// Reject rays crossing a mapped wall. This is a conservative plan view:
// door states, moving cars and the player's camera do not alter the bake.
function blocked(x: number, z: number, lamp: GlowSource, buildings: ReturnType<typeof footprint>[]) {
  const dx = lamp.lampX - x, dz = lamp.lampZ - z;
  for (const b of buildings) {
    if (Math.max(x, lamp.lampX) < b.minX || Math.min(x, lamp.lampX) > b.maxX ||
        Math.max(z, lamp.lampZ) < b.minZ || Math.min(z, lamp.lampZ) > b.maxZ) continue;
    for (let i = 0, j = b.points.length - 1; i < b.points.length; j = i++) {
      const [ax, az] = b.points[j], [bx, bz] = b.points[i];
      const ex = bx - ax, ez = bz - az, det = dx * ez - dz * ex;
      if (!det) continue;
      const t = ((ax - x) * ez - (az - z) * ex) / det;
      const u = ((ax - x) * dz - (az - z) * dx) / det;
      if (t > 0 && t < 1 && u >= 0 && u <= 1) return true;
    }
  }
  return false;
}

function addWalkLight(sources: readonly GlowSource[], inside: ContainsBuilding, positions: number[], normals: number[],
  uvs: number[], indices: number[]) {
  const dorms = map.buildings.filter(b => /^Koleje Strahov blok \d+$/.test(b.name ?? "")).map(footprint);
  if (!dorms.length || !sources.length) return;
  const minX = Math.min(...dorms.map(b => b.minX)) - 36, maxX = Math.max(...dorms.map(b => b.maxX)) + 36;
  const minZ = Math.min(...dorms.map(b => b.minZ)) - 36, maxZ = Math.max(...dorms.map(b => b.maxZ)) + 36;
  const lamps = sources.filter(s => s.lampX >= minX - 32 && s.lampX <= maxX + 32 &&
    s.lampZ >= minZ - 32 && s.lampZ <= maxZ + 32);
  const buildings = map.buildings.map(footprint).filter(b => b.maxX >= minX - 32 && b.minX <= maxX + 32 &&
    b.maxZ >= minZ - 32 && b.minZ <= maxZ + 32);
  const cutouts = compileTerrainCutouts(buildings.map(b => ({ loops: [b.points] })));
  const paths = walkingSegments();
  function spill(x: number, z: number) {
    if (inside(x, z)) return 0;
    let first = Infinity, second = Infinity;
    for (const b of dorms) {
      const dx = Math.max(0, b.minX - x, x - b.maxX), dz = Math.max(0, b.minZ - z, z - b.maxZ);
      const distance2 = dx * dx + dz * dz;
      if (distance2 < first) { second = first; first = distance2; }
      else if (distance2 < second) second = distance2;
    }
    if (first >= 32 * 32) return 0;
    // Include open passages between facing blocks even without a footway
    // centreline. Let the light fade into the verge instead of hard strips.
    let weight = 0.8 * clamp((26 - Math.sqrt(second)) / 9);
    for (const path of paths.get(bucket(x, z)) ?? []) {
      const a = x - path.x, b = z - path.z, t = clamp((a * path.dx + b * path.dz) / path.length2);
      const distance = Math.sqrt((a - t * path.dx) ** 2 + (b - t * path.dz) ** 2);
      weight = Math.max(weight, clamp((8 + path.halfWidth - distance) / 5));
    }
    if (weight <= 0) return 0;
    let nearest = 32 * 32;
    for (const lamp of lamps) {
      const d2 = (x - lamp.lampX) ** 2 + (z - lamp.lampZ) ** 2;
      if (d2 < nearest && !blocked(x, z, lamp, buildings)) nearest = d2;
    }
    // Preserve the bright core of the original direct pool.
    return weight * clamp((32 - Math.sqrt(first)) / 10) *
      (1 - nearest / (32 * 32)) * (0.45 + 0.55 * clamp(nearest / 49));
  }

  const ground = terrainMeshData(createTerrainTiles([{
    x: (minX + maxX) / 2, z: (minZ + maxZ) / 2, w: maxX - minX, d: maxZ - minZ,
  }], { minX, maxX, minZ, maxZ }));
  const rows = new Map<number, Map<number, { light: number; index: number }>>();
  function sample(x: number, z: number) {
    let row = rows.get(z);
    if (!row) rows.set(z, row = new Map());
    let value = row.get(x);
    if (!value) row.set(x, value = { light: spill(x, z), index: -1 });
    return value;
  }
  const point = (index: number): TerrainCutoutVertex =>
    [ground.positions[index * 3], ground.positions[index * 3 + 1], ground.positions[index * 3 + 2]];
  for (let i = 0; i < ground.indices.length; i += 3) {
    const tri = [point(ground.indices[i]), point(ground.indices[i + 1]), point(ground.indices[i + 2])];
    if (!tri.some(([x, , z]) => sample(x, z).light > 0)) continue;
    // The terrain has already subtracted CAD. Also subtract complete OSM
    // footprints, not just triangle centres, to avoid lighting through walls.
    for (const piece of subtractTerrainTriangle(tri, cutouts)) {
      if (!piece.some(([x, , z]) => sample(x, z).light > 0)) continue;
      for (const [x, y, z] of piece) {
        const value = sample(x, z);
        if (value.index < 0) {
          value.index = positions.length / 3;
          positions.push(x, y + streetOffset, z);
          normals.push(0, 1, 0);
          // Sample the original warm ramp, one texel clear of the halo.
          uvs.push(127 / 256 - 0.105 * value.light, 0.5);
        }
        indices.push(value.index);
      }
    }
  }
}

/** One world-space batch, partitioned by the caller like the old pools.
 * All geometry and light profiles are immutable across frames. */
export function streetGlowMesh(scene: Scene, insideBuilding: ContainsBuilding,
  sources: readonly GlowSource[] = streetGlowSources(insideBuilding)) {
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = [];
  for (const { centerX, centerZ, dx, dz, along, across } of sources) {
    const point = (a: number, b: number): GroundPoint =>
      [centerX + dx * a - dz * b, centerZ + dz * a + dx * b];
    const data = drapeTriangles([
      point(-along, -across), point(along, -across),
      point(along, across), point(-along, across),
    ], [0, 1, 3, 3, 1, 2], streetOffset);
    const local = data.positions;
    // Drape returns triangle soup. Weld only exact positions within this
    // pool: different lamps can share ground but have different UVs.
    const vertexMap = new Map<number, Map<number, number>>();
    const vertex = (index: number) => {
      const i = index * 3;
      let column = vertexMap.get(local[i]);
      if (!column) vertexMap.set(local[i], column = new Map());
      const previous = column.get(local[i + 2]);
      if (previous !== undefined) return previous;
      const current = positions.length / 3;
      column.set(local[i + 2], current);
      positions.push(local[i], local[i + 1], local[i + 2]);
      normals.push(data.normals[i], data.normals[i + 1], data.normals[i + 2]);
      const x = local[i] - centerX, z = local[i + 2] - centerZ;
      uvs.push(0.25 + (x * dx + z * dz) / (4 * along), 0.5 + (z * dx - x * dz) / (2 * across));
      return current;
    };
    const faces = compactStreetQuad(data);
    for (let i = 0; i < faces.length; i += 3) {
      const a = faces[i], b = faces[i+1], c = faces[i+2];
      if (!insideBuilding(
        (local[3*a] + local[3*b] + local[3*c]) / 3,
        (local[3*a+2] + local[3*b+2] + local[3*c+2]) / 3,
      )) indices.push(vertex(a), vertex(b), vertex(c));
    }
  }
  // The lens scatter is not a solid object. Fixed crossed planes are visible
  // from either travel direction without a per-lamp billboard update.
  for (const { lampX, lampY, lampZ } of sources) {
    for (let plane = 0; plane < 2; plane++) {
      const start = positions.length / 3;
      for (let corner = 0; corner < 4; corner++) {
        const u = corner % 2, v = corner >> 1;
        const span = (u - 0.5) * 1.65;
        positions.push(lampX + (plane ? span : 0), lampY + (v - 0.5) * 1.05, lampZ + (plane ? 0 : span));
        normals.push(1 - plane, 0, plane);
        uvs.push(0.5 + u / 2, v);
      }
      indices.push(start, start+1, start+2, start+2, start+1, start+3);
    }
  }
  const directVertices = positions.length / 3;
  addWalkLight(sources, insideBuilding, positions, normals, uvs, indices);
  const mesh = new Mesh("mapped-lamp-pools", scene);
  const data = new VertexData();
  Object.assign(data, { positions, normals, uvs, indices });
  data.applyToMesh(mesh);
  mesh.metadata = {
    lightSourceCount: sources.length,
    directVertices,
    municipalGlow: true,
    source: "Magistrát hl. m. Prahy / THMP 2026-06-30, © OpenStreetMap contributors, datový podklad © IPR Praha",
    lightingProvenance: "simulated-distribution-not-measured-photometry",
  };
  return mesh;
}
