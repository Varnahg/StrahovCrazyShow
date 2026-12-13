import earcut from "earcut";
import { drapeTriangles, TERRAIN, type GroundPoint, type TerrainMeshData } from "../shared/terrain";
import { terrainPatchIntersects } from "../shared/terrain-patches";
import { STATIC_CHUNK_METRES } from "./static-submesh-chunks";

type Surface = "terrain" | "pavement" | "landcover";
// The narrowest gap between mapped cover layers is 0.7 mm. Even if both
// surfaces move toward each other, their order must remain unambiguous.
const heightRiseLimit = { terrain: 0.000002, pavement: 0.000002, landcover: 0.0002 } as const;
const normalLimit = 0.025;
const dropLimit = { terrain: 0.03, pavement: 0.008, landcover: 0.0002 } as const;
const epsilon = 1e-8;
const maxRingSize = 10;
const maxPasses = { terrain: 5, pavement: 8, landcover: 1 } as const;

// Only the valence and pivot determine these local indices. The geometry
// checks below still decide whether the triangulation is valid for this ring.
const fans = Array.from({ length: maxRingSize + 1 }, (_, size) =>
  Array.from({ length: size }, (_, pivot) => {
    const fan: number[] = [];
    for (let i = 1; i < size - 1; i++)
      fan.push(pivot, (pivot + i) % size, (pivot + i + 1) % size);
    return fan;
  }));

/** Reassemble a full underlying DMR face only within a single source polygon. */
export function compactDrapedFaces(
  positions: number[], normals: number[], indices: number[],
): number[] {
  const { minX, minZ, columns, step } = TERRAIN.grid;
  // Bounds cover source clipping noise and a sub-degree normal difference.
  const tolerance = 1e-8;
  const maxNormalError = 0.01;
  type Face = {
    x: number; z: number; half: number;
    offsets: number[]; area: number;
  };
  const faces = new Map<number, Face>();
  const area = (a: number, b: number, c: number) =>
    ((positions[b] - positions[a]) * (positions[c + 2] - positions[a + 2]) -
     (positions[c] - positions[a]) * (positions[b + 2] - positions[a + 2])) / 2;

  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    const column = Math.floor(((positions[a] + positions[b] + positions[c]) / 3 - minX) / step);
    const row = Math.floor(((positions[a + 2] + positions[b + 2] + positions[c + 2]) / 3 - minZ) / step);
    const x = minX + column * step, z = minZ + row * step;
    const half = (positions[a] + positions[b] + positions[c] + positions[a + 2] +
      positions[b + 2] + positions[c + 2]) / 3 - x - z > step ? 1 : 0;
    const key = 2 * (row * columns + column) + half;
    let face = faces.get(key);
    if (!face) {
      if (terrainPatchIntersects(x, x + step, z, z + step)) continue;
      face = { x, z, half, offsets: [], area: 0 };
      faces.set(key, face);
    }
    face.offsets.push(i);
    face.area += area(a, b, c);
  }

  // Earcut supplies a partition of one polygon. The existing clipping keeps
  // the pieces inside one DMR face. Equal area and the three original corners
  // certify a full face without changing the boundary of the road.
  const replacements = new Map<number, number[] | null>();
  for (const { x, z, half, offsets, area } of faces.values()) {
    if (offsets.length <= 1 || Math.abs(area - step * step / 2) > tolerance) continue;
    const corners = half ? [[0, 1], [1, 0], [1, 1]] : [[0, 0], [1, 0], [0, 1]];
    const vertices = offsets.flatMap(i => indices.slice(i, i + 3));
    const ring = corners.map(([u, v]) => vertices.find(id =>
      Math.abs(positions[id * 3] - x - u * step) <= tolerance &&
      Math.abs(positions[id * 3 + 2] - z - v * step) <= tolerance));
    const [ia, ib, ic] = ring;
    if (ia === undefined || ib === undefined || ic === undefined) continue;
    const a = ia * 3, b = ib * 3, c = ic * 3;
    const matches = vertices.every(id => {
      const i = id * 3, u = (positions[i] - x) / step, v = (positions[i + 2] - z) / step;
      const wa = half ? 1 - u : 1 - u - v;
      const wb = half ? 1 - v : u, wc = half ? u + v - 1 : v;
      if (Math.min(wa, wb, wc) < -tolerance) return false;
      const height = positions[a + 1] * wa + positions[b + 1] * wb + positions[c + 1] * wc;
      return Math.abs(height - positions[i + 1]) <= tolerance &&
        Math.hypot(
          normals[a] * wa + normals[b] * wb + normals[c] * wc - normals[i],
          normals[a + 1] * wa + normals[b + 1] * wb + normals[c + 1] * wc - normals[i + 1],
          normals[a + 2] * wa + normals[b + 2] * wb + normals[c + 2] * wc - normals[i + 2],
        ) <= maxNormalError;
    });
    if (!matches) continue;
    replacements.set(offsets[0], [ia, ib, ic]);
    for (let j = 1; j < offsets.length; j++) replacements.set(offsets[j], null);
  }

  if (!replacements.size) return indices;
  const compact: number[] = [];
  for (let i = 0; i < indices.length; i += 3) {
    const replacement = replacements.get(i);
    if (replacement) compact.push(...replacement);
    else if (replacement === undefined) compact.push(indices[i], indices[i + 1], indices[i + 2]);
  }
  return compact;
}

// Clipping creates many distinct vertex records at the same corner. Use XZ
// only to find candidates. Equality still requires the complete GPU position
// and normal. UVs in one source polygon are affine in XZ.
function cornerAliases(points: Float32Array, directions: Float32Array) {
  const count = points.length / 3;
  const aliases = new Uint32Array(count);
  const words = new Uint32Array(points.buffer, points.byteOffset, points.length);
  const heads = new Uint32Array(2 ** Math.ceil(Math.log2(Math.max(1,count))));
  const next = new Uint32Array(count);
  for (let i = 0; i < count; i++) {
    const a = i * 3;
    // Drop the sign bits so that +0 and -0 share a bucket.
    const key = Math.imul(words[a] & 0x7fffffff, 0x9e3779b1) ^
      Math.imul(words[a + 2] & 0x7fffffff, 0x85ebca77);
    const slot = (key ^ (key >>> 16)) & (heads.length - 1);
    let node = heads[slot];
    while (node) {
      const b = (node - 1) * 3;
      if (points[a] === points[b] && points[a + 1] === points[b + 1] && points[a + 2] === points[b + 2] &&
          directions[a] === directions[b] && directions[a + 1] === directions[b + 1] &&
          directions[a + 2] === directions[b + 2]) break;
      node = next[node - 1];
    }
    if (!node) {
      next[i] = heads[slot];
      heads[slot] = node = i + 1;
    }
    aliases[i] = node - 1;
  }
  return aliases;
}

/** Reclaim an interior vertex only if its closed ring can be drawn with the
 * same boundary and a bounded vertical error. All GPU attribute records stay
 * shared with the original geometry. A vertex index on a boundary is retained. */
export function compactGroundIndices(
  positions: number[],
  normals: number[],
  indices: number[],
  surface: Surface,
): number[] {
  const points = Float32Array.from(positions);
  const directions = Float32Array.from(normals);
  const vertexCount = points.length / 3;
  const aliases = surface === "terrain" ? undefined : cornerAliases(points, directions);

  const x = (vertex: number) => points[vertex * 3], z = (vertex: number) => points[vertex * 3 + 2];
  const area = (a: number, b: number, c: number) =>
    (x(b) - x(a)) * (z(c) - z(a)) - (z(b) - z(a)) * (x(c) - x(a));
  const sourceArea = (a: number, b: number, c: number) =>
    (positions[b * 3] - positions[a * 3]) * (positions[c * 3 + 2] - positions[a * 3 + 2]) -
    (positions[c * 3] - positions[a * 3]) * (positions[b * 3 + 2] - positions[a * 3 + 2]);
  const chunk = (a: number, b: number, c: number, axis: number) => Math.floor(
    (positions[a * 3 + axis] + positions[b * 3 + axis] + positions[c * 3 + axis]) / (3 * STATIC_CHUNK_METRES));
  type ErrorBound = { rise: number; drop: number; normal: number };
  const exact: ErrorBound = { rise: 0, drop: 0, normal: 0 };
  const adjacent = new Uint8Array(vertexCount);
  let bounds: (ErrorBound | undefined)[] = [];
  const triangles = new Uint32Array(indices.length);
  const firstCorner = new Int32Array(vertexCount);
  const nextCorner = new Int32Array(indices.length);
  const corners: number[] = [], from: number[] = [], to: number[] = [], outline: number[] = [];
  const used = new Uint8Array(indices.length / 3);
  const replacements = new Map<number, { vertices: number[]; error: ErrorBound }>();

  function ringOf(input: number[], center: number, followUp: boolean) {
    from.length = to.length = 0;
    let column = 0, row = 0;
    let originalArea = 0;
    const previous = followUp ? { ...exact } : exact;
    for (const corner of corners) {
      const triangle = Math.floor(corner / 3);
      if (used[triangle]) return;
      const start = triangle * 3;
      const tx = chunk(input[start], input[start + 1], input[start + 2], 0);
      const tz = chunk(input[start], input[start + 1], input[start + 2], 2);
      if (from.length && (tx !== column || tz !== row)) return;
      column = tx;
      row = tz;
      if (followUp) {
        const bound = bounds[triangle];
        if (bound) {
          previous.rise = Math.max(previous.rise, bound.rise);
          previous.drop = Math.max(previous.drop, bound.drop);
          previous.normal = Math.max(previous.normal, bound.normal);
        }
      }
      const a = triangles[triangle * 3 + (corner + 1) % 3];
      const b = triangles[triangle * 3 + (corner + 2) % 3];
      const covered = area(center, a, b);
      if (covered <= epsilon || from.includes(a) || to.includes(b)) return;
      from.push(a);
      to.push(b);
      originalArea += covered;
    }
    const ring: number[] = [];
    let current = from[0];
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    outline.length = 0;
    do {
      const i = from.indexOf(current);
      if (i < 0 || ring.length >= from.length) return;
      const px = x(current), pz = z(current);
      minX = Math.min(minX, px); maxX = Math.max(maxX, px);
      minZ = Math.min(minZ, pz); maxZ = Math.max(maxZ, pz);
      outline.push(px, pz);
      ring.push(current);
      current = to[i];
    } while (current !== from[0]);
    if (ring.length !== from.length || terrainPatchIntersects(minX, maxX, minZ, maxZ)) return;
    return { ring, outline, originalArea, column, row, previous };
  }

  function delta(data: Float32Array, axis: number, a: number, b: number, c: number, u: number, v: number,
    previousA: number, previousB: number, t: number) {
    return (data[a * 3 + axis] * (1 - u - v) + data[b * 3 + axis] * u + data[c * 3 + axis] * v) -
      (data[previousA * 3 + axis] * (1 - t) + data[previousB * 3 + axis] * t);
  }

  function insideLimits(
    a: number, b: number, c: number, u: number, v: number,
    previousA: number, previousB: number, t: number,
    previous: ErrorBound, error: ErrorBound,
  ) {
    const height = delta(points, 1, a, b, c, u, v, previousA, previousB, t);
    error.rise = Math.max(error.rise, height);
    error.drop = Math.max(error.drop, -height);
    if (!(error.rise + previous.rise <= heightRiseLimit[surface] &&
          error.drop + previous.drop <= dropLimit[surface])) return false;
    error.normal = Math.max(error.normal, Math.hypot(
      delta(directions, 0, a, b, c, u, v, previousA, previousB, t),
      delta(directions, 1, a, b, c, u, v, previousA, previousB, t),
      delta(directions, 2, a, b, c, u, v, previousA, previousB, t)));
    return error.normal + previous.normal <= normalLimit;
  }

  function crossingMatches(center: number, outer: number, a: number, b: number, previous: ErrorBound, error: ErrorBound) {
    const rx = x(outer) - x(center), rz = z(outer) - z(center);
    const sx = x(b) - x(a), sz = z(b) - z(a);
    const ax = x(a) - x(center), az = z(a) - z(center);
    const determinant = rx * sz - rz * sx;
    if (determinant === 0) return true;
    const t = (ax * sz - az * sx) / determinant;
    const u = (ax * rz - az * rx) / determinant;
    // A crossing close to an endpoint can still straddle a high, thin ridge.
    // The projected area tolerance is not a tolerance on segment parameters.
    if (t < 0 || t > 1 || u < 0 || u > 1) return true;
    return insideLimits(a, b, b, u, 0, center, outer, t, previous, error);
  }

  function accepted(
    center: number, shape: NonNullable<ReturnType<typeof ringOf>>, candidate: number[],
  ) {
    const { ring, originalArea, column, row, previous } = shape;
    if (candidate.length !== (ring.length - 2) * 3) return;
    let candidateArea = 0;
    for (let i = 0; i < candidate.length; i += 3) {
      const a = ring[candidate[i]], b = ring[candidate[i + 1]], c = ring[candidate[i + 2]];
      const covered = area(a, b, c);
      // Some diagonal cut points are collinear in the source yet form a
      // sliver with a positive area after Float32 rounding. Reject either case.
      if (!(covered > epsilon && sourceArea(a, b, c) > epsilon) ||
          chunk(a, b, c, 0) !== column || chunk(a, b, c, 2) !== row) return;
      candidateArea += covered;
    }
    if (!(Math.abs(candidateArea - originalArea) <= originalArea * 1e-8)) return;

    // Two affine meshes over the same polygon differ maximally at a vertex of
    // their common refinement: the removed center or a radial/diagonal crossing.
    const error = { ...exact };
    let testedCenter = false;
    for (let i = 0; i < candidate.length; i += 3) {
      const a = ring[candidate[i]], b = ring[candidate[i + 1]], c = ring[candidate[i + 2]];
      const denominator = area(a, b, c);
      const u = area(a, center, c) / denominator;
      const v = area(a, b, center) / denominator;
      if (Math.min(u, v, 1 - u - v) >= -epsilon) {
        if (!insideLimits(a, b, c, u, v, center, center, 0, previous, error)) return;
        testedCenter = true;
      }
      for (let corner = 0; corner < 3; corner++) {
        const from = candidate[i + corner], to = candidate[i + (corner + 1) % 3];
        const distance = Math.abs(to - from);
        if (distance === 1 || distance === ring.length - 1) continue;
        for (const outer of ring)
          if (!crossingMatches(center, outer, ring[from], ring[to], previous, error)) return;
      }
    }
    if (!testedCenter) return;
    error.rise += previous.rise;
    error.drop += previous.drop;
    error.normal += previous.normal;
    return { vertices: candidate.map(index => ring[index]), error };
  }

  function simplify(center: number, shape: NonNullable<ReturnType<typeof ringOf>>) {
    const { ring } = shape;
    const candidate = earcut(shape.outline);
    let result = accepted(center, shape, candidate);
    // Alternate diagonals often follow the original terrain breakline better.
    // Only accept a fan that satisfies the same area, height and shading bounds.
    if (!result) {
      for (const fan of fans[ring.length]) {
        result = accepted(center, shape, fan);
        if (result) break;
      }
    }
    return result;
  }

  const passes = maxPasses[surface];
  function pass(input: number[], round: number) {
    if (round > 0) {
      replacements.clear();
      used.fill(0);
    }
    // Link incident corners in input order without allocating a list per
    // vertex. A single scratch list is sufficient for the current ring.
    firstCorner.fill(-1);
    for (let i = input.length - 1; i >= 0; i--) {
      const index = aliases ? aliases[input[i]] : input[i];
      triangles[i] = index;
      if (adjacent[index] === round) {
        nextCorner[i] = firstCorner[index];
        firstCorner[index] = i;
      }
    }
    for (let center = 0; center < vertexCount; center++) {
      if (firstCorner[center] < 0) continue;
      corners.length = 0;
      for (let i = firstCorner[center]; i >= 0 && corners.length <= maxRingSize; i = nextCorner[i])
        corners.push(i);
      if (corners.length < 3 || corners.length > maxRingSize) continue;
      const shape = ringOf(input, center, round > 0);
      if (!shape) continue;
      const result = simplify(center, shape);
      if (!result) continue;
      replacements.set(Math.floor(corners[0] / 3), result);
      for (const corner of corners) used[Math.floor(corner / 3)] = 1;
    }
    if (!replacements.size) return input;
    const next: (ErrorBound | undefined)[] = [];
    const compact: number[] = [];
    for (let i = 0; i < input.length; i += 3) {
      const triangle = i / 3, replacement = replacements.get(triangle);
      if (replacement) {
        if (round + 1 < passes) {
          for (const vertex of replacement.vertices) adjacent[vertex] = round + 1;
          for (let j = 0; j < replacement.vertices.length; j += 3)
            next[(compact.length + j) / 3] = replacement.error;
        }
        compact.push(...replacement.vertices);
      } else if (!used[triangle]) {
        if (bounds[triangle] && round + 1 < passes) next[compact.length / 3] = bounds[triangle];
        compact.push(input[i], input[i + 1], input[i + 2]);
      }
    }
    bounds = next;
    return compact;
  }
  // Only neighbours of a removed vertex can gain an opportunity. Every
  // replaced face carries a conservative bound relative to the source, so
  // adjacent edits share one tolerance even when their extrema coincide.
  let result = indices;
  for (let round = 0; round < passes; round++) {
    const reduced = pass(result, round);
    if (reduced === result) break;
    result = reduced;
  }
  return result;
}

/** Reuse identical clipped corners only inside one source footprint. The
 * repeated UVs on mapped cover are derived directly from world X and Z. */
function packCover(data: TerrainMeshData): TerrainMeshData {
  const packed: TerrainMeshData = { positions: [], normals: [], uvs: [], indices: [] };
  const corners = new Map<string, number>();
  const { positions, normals } = data;
  for (const index of data.indices) {
    const i = index * 3;
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    const u = x / 5, v = z / 5;
    const key = [x, y, z, normals[i], normals[i + 1], normals[i + 2]].join("/");
    let dest = corners.get(key);
    if (dest === undefined) {
      dest = packed.positions.length / 3;
      corners.set(key, dest);
      packed.positions.push(x, y, z);
      packed.normals.push(normals[i], normals[i + 1], normals[i + 2]);
      packed.uvs.push(u, v);
    }
    packed.indices.push(dest);
  }
  return packed;
}

function coverArea({ positions, indices }: TerrainMeshData) {
  let twiceArea = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    twiceArea += (positions[b] - positions[a]) * (positions[c + 2] - positions[a + 2]) -
      (positions[c] - positions[a]) * (positions[b + 2] - positions[a + 2]);
  }
  return twiceArea / 2;
}

export function compactLandcover(points: GroundPoint[], elevation: number, original: TerrainMeshData) {
  const reduce = (data: TerrainMeshData) => {
    const { positions, normals, indices } = data;
    const faces = compactDrapedFaces(positions, normals, indices);
    return { ...data, indices: compactGroundIndices(positions, normals, faces, "landcover") };
  };
  let best = reduce(original);
  // Small plots cut by a foundation sometimes have no removable internal
  // vertex. Try the same outline with a different first ear, keeping the
  // original DMR sampler and all CAD cuts. Reject changes to occupied area.
  if (best.indices.length && best.indices.length === original.indices.length && points.length <= 9) {
    const area = coverArea(original);
    const [x,z] = points[0], last = points[points.length - 1];
    const ring = last[0] === x && last[1] === z ? points.slice(0, -1) : points;
    for (let start = 1; start < ring.length; start++) {
      const rotated = ring.slice(start).concat(ring.slice(0, start));
      const candidate = reduce(drapeTriangles(rotated, earcut(rotated.flat(), undefined, 2), elevation));
      if (candidate.indices.length && candidate.indices.length < best.indices.length &&
          Math.abs(coverArea(candidate) - area) <= 1e-8) best = candidate;
    }
  }
  return packCover(best);
}
