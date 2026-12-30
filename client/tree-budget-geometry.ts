import type { DetailParts } from "./tree-detail-prepare";

type Part = DetailParts[number];
type Point = [number, number, number];
type Tube = {
  start: number;
  capStart: number;
  end: number;
  sides: number;
  centers: Point[];
  openBase: boolean;
  parent?: { tube: Tube; ring: number };
  keep: Set<number>;
};

/** Source tubes are exported as strips of indexed quads, then triangulated
 * end caps. The bare model shares seam vertices and caps the tip only.
 * The exported vertex order and the choice of quad diagonal may vary. */
function readTubes({ indices, positions, uvs }: Part) {
  const tubes: Tube[] = [];
  for (let start = 0; start < indices.length;) {
    let sides = 1;
    while (start + 6 * sides < indices.length &&
      indices[start + 6 * sides] === indices[start + 6 * sides - 5]) sides++;
    if (sides < 3 || sides > 24) return;
    const stride = 6 * sides;
    const openBase = indices[start] === indices[start + stride - 5];
    let sections = 1;
    while (start + stride * sections < indices.length &&
      uvs[indices[start + stride * sections] * 2 + 1] !== uvs[indices[start + stride * sections + 2] * 2 + 1] &&
      indices[start + stride * sections] === indices[start + stride * (sections - 1) + 5]) sections++;
    const capStart = start + stride * sections;
    const end = capStart + (openBase ? 3 : 6) * (sides - 2);
    if (end > indices.length) return;
    const centers: Point[] = [];
    for (let ring = 0; ring <= sections; ring++) {
      const offset = ring === sections ? start + stride * (ring - 1) + 5 : start + stride * ring;
      const center: Point = [0, 0, 0];
      for (let side = 0; side < sides; side++) {
        const vertex = indices[offset + 6 * side] * 3;
        for (let axis = 0; axis < 3; axis++) center[axis] += positions[vertex + axis] / sides;
      }
      centers.push(center);
    }
    const tube: Tube = { start, capStart, end, sides, centers, openBase, keep: new Set([0, sections]) };
    for (const candidate of tubes) {
      const ring = candidate.centers.findIndex(point =>
        Math.abs(point[0] - centers[0][0]) < 1e-5 && Math.abs(point[1] - centers[0][1]) < 1e-5 &&
        Math.abs(point[2] - centers[0][2]) < 1e-5);
      if (ring >= 0) {
        tube.parent = { tube: candidate, ring };
        break;
      }
    }
    tubes.push(tube);
    start = end;
  }
  return tubes;
}

function bounds(part: Part) {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  const extremes = new Uint32Array(6);
  for (let i = 0; i < part.indices.length; i++) {
    const vertex = part.indices[i] * 3;
    for (let axis = 0; axis < 3; axis++) {
      const value = part.positions[vertex + axis];
      if (value < low[axis]) { low[axis] = value; extremes[axis] = i; }
      if (value > high[axis]) { high[axis] = value; extremes[axis + 3] = i; }
    }
  }
  return { low, high, extremes };
}

function connectRings(part: Part, tube: Tube, rings: number[], output: number[]) {
  const stride = tube.sides * 6;
  for (let ring = 1; ring < rings.length; ring++) {
    const from = tube.start + rings[ring - 1] * stride;
    const to = tube.start + (rings[ring] - 1) * stride;
    for (let side = 0; side < stride; side += 6) {
      const a = part.indices[from + side], b = part.indices[from + side + 1];
      const c = part.indices[to + side + 4], d = part.indices[to + side + 5];
      output.push(a, b, c, a, c, d);
    }
  }
}

function collarRadius(part: Part, tube: Tube) {
  const offset = part.indices[tube.start] * 3, [x, y, z] = tube.centers[0];
  return Math.hypot(part.positions[offset] - x, part.positions[offset + 1] - y, part.positions[offset + 2] - z);
}

type Fork = { tube: Tube; parent: NonNullable<Tube["parent"]>; cost: number; weight: number };

// An extra attachment may require a new ring on the supporting limb. Match the
// old index count exactly so even a nearly full scene selects the same LODs.
function fitForks(forks: Fork[], budget: number): Fork[] {
  const best = new Float64Array(budget + 1).fill(-Infinity);
  best[0] = 0;
  const take = new Uint8Array(forks.length * best.length);
  for (let i = 0; i < forks.length; i++) {
    const { cost, weight } = forks[i];
    for (let j = budget; j >= cost; j--) {
      const value = best[j - cost] + weight;
      if (value > best[j]) {
        best[j] = value;
        take[i * best.length + j] = 1;
      }
    }
  }
  if (!Number.isFinite(best[budget])) return [];
  const selected: Fork[] = [];
  for (let i = forks.length - 1; i >= 0; i--) {
    if (!take[i * best.length + budget]) continue;
    selected.push(forks[i]);
    budget -= forks[i].cost;
  }
  return selected;
}

// The exporter reaches each measured extreme through several millimetre
// shoots. Only collapse unbranched tips, never a fork, the trunk or its limbs.
// All vertices, including the terminal extreme, remain original bark samples.
function restoreForks(part: Part, tubes: Tube[], retained: Set<Tube>, extremes: Uint32Array) {
  const tips = new Map<Tube, number>();
  if (tubes.some(tube => tube.openBase) || retained.size === tubes.length) return tips;
  const children = new Map<Tube, number>();
  for (const { parent } of retained) if (parent) {
    children.set(parent.tube, (children.get(parent.tube) ?? 0) + 1);
  }
  const ends = new Map<Tube, number>();
  for (const offset of extremes) {
    const tube = tubes.find(t => offset < t.end)!;
    ends.set(tube, ends.has(tube) ? -1 : part.indices[offset]);
  }

  const removed = new Set<Tube>();
  let credit = 0;
  for (const [end, vertex] of ends) {
    if (vertex < 0 || children.has(end)) continue;
    let base = end;
    const narrow = (t: Tube) => t.sides === 3 && t.parent && t.parent.tube !== tubes[0] && collarRadius(part, t) <= .003;
    if (!narrow(base)) continue;
    let triangles = 0;
    for (;;) {
      triangles += (base.keep.size - 1) * 6 + 2;
      const support = base.parent!.tube;
      if (ends.has(support) || children.get(support) !== 1 || !narrow(support)) break;
      removed.add(base);
      base = support;
    }
    if (base === end) continue;
    tips.set(base, vertex);
    credit += triangles - 4; // triangular collar and three taper faces
  }
  if (!credit) return tips;

  const forks: Fork[] = [];
  const sockets = new Set<number>();
  for (const tube of tubes) {
    const parent = tube.parent;
    if (!parent || retained.has(tube) || !retained.has(parent.tube) ||
        removed.has(parent.tube) || tips.has(parent.tube)) continue;
    const support = parent.tube;
    const socket = support.start + parent.ring * 6 * support.sides;
    // At most one upgrade per socket, so two choices never pay for the same ring.
    if (sockets.has(socket)) continue;
    sockets.add(socket);
    const [x, y, z] = tube.centers[0], [a, b, c] = tube.centers[tube.centers.length - 1];
    const weight = collarRadius(part, tube) * Math.hypot(a - x, b - y, c - z);
    const cost = tube.sides * 4 - 4 + (support.keep.has(parent.ring) ? 0 : support.sides * 2);
    forks.push({ tube, parent, cost, weight });
  }
  const chosen = fitForks(forks, credit);
  if (!chosen.length) {
    tips.clear();
    return tips;
  }
  for (const tube of removed) retained.delete(tube);
  for (const { tube, parent } of chosen) {
    parent.tube.keep.add(parent.ring);
    retained.add(tube);
  }
  return tips;
}

function distantWood(part: Part, tubes: Tube[], extremes: Uint32Array): Part {
  const trunk = tubes[0];
  const retained = new Set([trunk]);
  // Keep the exact trunk. Reduce only the longitudinal sampling of its limbs.
  for (const tube of tubes) if (tube.parent?.tube === trunk || tube.openBase) {
    retained.add(tube);
    tube.keep.add(Math.floor(tube.centers.length / 2));
    if (tube.openBase) {
      // These authored branches meet partway along the supporting segment.
      // Keep both end segments intact on this small, permanently bare model.
      tube.keep.add(1);
      tube.keep.add(tube.centers.length - 2);
    }
  }
  for (const index of extremes) {
    const tube = tubes.find(candidate => index < candidate.end)!;
    retained.add(tube);
    const section = Math.floor((index - tube.start) / (6 * tube.sides));
    if (section + 1 < tube.centers.length) {
      tube.keep.add(section);
      tube.keep.add(section + 1);
    }
  }
  // A retained twig also needs every parent and the original attachment ring.
  // Set iteration visits ancestors added during this traversal.
  for (const tube of retained) if (tube !== trunk && !tube.openBase) {
    if (!tube.parent) return part;
    retained.add(tube.parent.tube);
    tube.parent.tube.keep.add(tube.parent.ring);
  }
  const tips = restoreForks(part, tubes, retained, extremes);
  const input = part.indices, output = Array.from(input.subarray(0, trunk.end));
  for (const tube of tubes) if (tube !== trunk && retained.has(tube)) {
    const tip = tips.get(tube);
    if (tip !== undefined) {
      for (let side = 0; side < 3; side++) {
        const i = tube.start + side * 6;
        output.push(input[i], input[i + 1], tip);
      }
      output.push(input[tube.capStart], input[tube.capStart + 1], input[tube.capStart + 2]);
      continue;
    }
    const rings = [...tube.keep].sort((a, b) => a - b);
    connectRings(part, tube, rings, output);
    output.push(...input.subarray(tube.capStart, tube.end));
  }
  return { ...part, indices: part.indices instanceof Uint16Array ? new Uint16Array(output) : new Uint32Array(output) };
}

/** Some authored branches join between rings. For those two source models
 * use the nearest actual main limb, keeping the original terminal position. */
function supportingLimb(tubes: Tube[], owner: Tube) {
  const trunk = tubes[0];
  let limb = owner;
  while (limb.parent && limb.parent.tube !== trunk) limb = limb.parent.tube;
  if (limb.parent) return limb;
  const [x, y, z] = limb.centers[0];
  let nearest: Tube | undefined, distance = Infinity;
  for (const candidate of tubes) {
    const primary = candidate.parent?.tube === trunk ||
      (trunk.openBase && candidate !== trunk && candidate.sides > 3);
    if (!primary) continue;
    for (const center of candidate.centers) {
      const d = (x - center[0]) ** 2 + (y - center[1]) ** 2 + (z - center[2]) ** 2;
      if (d < distance) { nearest = candidate; distance = d; }
    }
  }
  return nearest;
}

/** A horizon branch retains its source collar and a middle cross-section,
 * then tapers to the actual extreme of the branch's original twig network. */
function horizonWood(part: Part, tubes: Tube[], extremes: Uint32Array): Part {
  const trunk = tubes[0], last = trunk.centers.length - 1;
  const rings = new Set([0, 1, last]);
  if (last > 12) rings.add(Math.floor(last / 2));
  const endpoints = new Map<Tube, Set<number>>();
  for (const offset of extremes) {
    const owner = tubes.find(tube => offset < tube.end)!;
    if (owner === trunk) {
      const ring = Math.floor(offset / (6 * trunk.sides));
      if (ring < last) { rings.add(ring); rings.add(ring + 1); }
      continue;
    }
    const limb = supportingLimb(tubes, owner);
    if (!limb || limb.centers.length < 3) return part;
    if (limb.parent) rings.add(limb.parent.ring);
    const tips = endpoints.get(limb) ?? new Set<number>();
    tips.add(part.indices[offset]);
    endpoints.set(limb, tips);
  }
  const output: number[] = [];
  connectRings(part, trunk, [...rings].sort((a, b) => a - b), output);
  output.push(...part.indices.subarray(trunk.capStart, trunk.end));
  for (const [limb, tips] of endpoints) {
    const middle = Math.floor(limb.centers.length / 2);
    connectRings(part, limb, [0, middle], output);
    const ring = limb.start + middle * limb.sides * 6;
    for (const tip of tips) for (let side = 0; side < limb.sides; side++) {
      const offset = ring + side * 6;
      output.push(part.indices[offset], part.indices[offset + 1], tip);
    }
  }
  // Avoid uploading a third copy of the complete bark buffer for these few
  // rings. Attribute bytes still belong to the exact source corner.
  const remap = new Map<number, number>();
  const indices = Uint16Array.from(output, vertex => {
    if (!remap.has(vertex)) remap.set(vertex, remap.size);
    return remap.get(vertex)!;
  });
  const compact = (source: Float32Array, width: number) => {
    const result = new Float32Array(remap.size * width);
    for (const [vertex, index] of remap) {
      for (let i = 0; i < width; i++) result[index * width + i] = source[vertex * width + i];
    }
    return result;
  };
  return { ...part, indices, positions: compact(part.positions, 3),
    normals: compact(part.normals, 3), uvs: compact(part.uvs, 2) };
}

// Interleaved coordinate bits order nearby cards together in all three axes.
// The remainder modulo the original count uniquely identifies the source card.
const spread = Uint16Array.from({ length: 32 }, (_, i) =>
  (i & 1) | ((i & 2) << 2) | ((i & 4) << 4) | ((i & 8) << 6) | ((i & 16) << 8));

function spatialCards(part: Part) {
  const count = part.indices.length / 6;
  if (!Number.isInteger(count) || !part.colors) throw Error("Tree budget expects photographic quads with ranks");
  const { low, high, extremes } = bounds(part);
  const protectedCards = new Set(Array.from(extremes, index => Math.floor(index / 6)));
  const order = new Float64Array(count - protectedCards.size);
  const scale = low.map((x, axis) => 31 / Math.max(high[axis] - x, 1e-6));
  let write = 0;
  for (let card = 0; card < count; card++) {
    if (part.indices[card * 6] !== part.indices[card * 6 + 3] ||
      part.indices[card * 6 + 2] !== part.indices[card * 6 + 4])
      throw Error("Unexpected FAR card topology");
    if (protectedCards.has(card)) continue;
    const first = part.indices[card * 6] * 3, opposite = part.indices[card * 6 + 2] * 3;
    let cell = 0;
    for (let axis = 0; axis < 3; axis++) {
      const center = (part.positions[first + axis] + part.positions[opposite + axis]) * .5;
      cell |= spread[Math.round((center - low[axis]) * scale[axis])] << axis;
    }
    order[write++] = cell * count + card;
  }
  order.sort();
  return { count, low, high, protectedCards, order };
}

// R6 has 32px cells. These 2x2 groups have the densest silhouettes with
// a clear outside rim. Reproduce from the opacity map with scripts/ink-leaves.mjs.
// Only this bank has the verified colour/opacity/normal/roughness layout.
const r6Bank = "/models/vegetation/seasonal-r6-far/bank.json:474603:" +
  "b6bd3a93c859b566b9fb18963441eee646389c9800242b4038e3c11a7f5339aa";
const sprays = [
  [966, 903, 51, 53], [326, 584, 52, 51], [71, 744, 51, 50], [710, 901, 51, 55],
  [742, 933, 51, 51], [39, 677, 52, 54], [326, 614, 52, 51], [519, 744, 52, 50],
  [582, 840, 52, 51], [966, 932, 52, 54], [869, 582, 52, 53], [263, 773, 51, 53],
  [551, 840, 51, 50], [326, 710, 51, 52], [582, 680, 51, 50], [6, 648, 52, 50],
] as const;
// Cropping these seven cells would reach opaque pixels at the R6 threshold.
const keepMargin = new Set([297, 626, 689, 723, 729, 868, 890]);

function squaredEdge(p: Float32Array, start: number, end: number) {
  const x = p[end] - p[start], y = p[end + 1] - p[start + 1], z = p[end + 2] - p[start + 2];
  return x * x + y * y + z * z;
}

function leafSprayUV(uv: Float32Array, start: number, rank: number, near: boolean) {
  // A fixed split per source rank. The middle tier uses a subset of the
  // near pattern, with less detail to limit aliasing on small projections.
  const key = Math.imul(Math.round(rank * 65535), 0x9e3779b1) >>> 0;
  if (key < (near ? .34 : .16) * 0x100000000) {
    const [x, y, w, h] = sprays[key & 15];
    uv[start] = uv[start + 6] = x / 1024;
    uv[start + 2] = uv[start + 4] = (x + w) / 1024;
    uv[start + 1] = uv[start + 3] = (y + h) / 1024;
    uv[start + 5] = uv[start + 7] = y / 1024;
  } else {
    const u = (uv[start] + uv[start + 4]) * .5;
    const v = (uv[start + 1] + uv[start + 5]) * .5;
    if (keepMargin.has(Math.floor(v * 32) * 32 + Math.floor(u * 32))) return;
    // Compensate for the gaps between sprays with the existing transparent
    // margin. No enlargement of the plane or change to its orientation.
    const factor = near ? .92 : .95;
    for (let j = start; j < start + 8; j += 2) {
      uv[j] = u + (uv[j] - u) * factor;
      uv[j + 1] = v + (uv[j + 1] - v) * factor;
    }
  }
}

/** One representative keeps the original card plane, normals and
 * seasonal rank. Its area approximates its local group's total projected mass.
 * The six boundary cards stay exact and interior groups stay inside the crown. */
function groupedFoliage(part: Part, spatial: ReturnType<typeof spatialCards>, target: number, lod: 0 | 1 | 2): Part {
  const { count, low, high, protectedCards, order } = spatial;
  if (count <= target) return part;
  const groups = Math.max(1, target - protectedCards.size);
  const cards = groups + protectedCards.size;
  const refine = lod !== 2 && part.materialKey === "LeafSet024" && part.clusterKey === r6Bank;
  const positions = new Float32Array(cards * 12), normals = new Float32Array(cards * 12);
  const uvs = new Float32Array(cards * 8), colors = new Float32Array(cards * 16);
  const indices = cards * 4 <= 65536 ? new Uint16Array(cards * 6) : new Uint32Array(cards * 6);
  let next = 0;
  const emit = (card: number, scale: number) => {
    const start = card * 6;
    const corners = [part.indices[start], part.indices[start + 1], part.indices[start + 2], part.indices[start + 5]];
    const base = next * 4;
    for (let axis = 0; axis < 3; axis++) {
      let minimum = Infinity, maximum = -Infinity;
      for (const vertex of corners) {
        const value = part.positions[vertex * 3 + axis];
        minimum = Math.min(minimum, value);
        maximum = Math.max(maximum, value);
      }
      const center = (minimum + maximum) * .5;
      const factor = Math.min(scale, (high[axis] - low[axis]) / Math.max(maximum - minimum, 1e-8));
      const half = (maximum - minimum) * .5 * factor;
      const moved = Math.max(low[axis] + half, Math.min(high[axis] - half, center));
      for (let i = 0; i < 4; i++) {
        const j = corners[i] * 3 + axis;
        positions[(base + i) * 3 + axis] = moved + (part.positions[j] - center) * factor;
        normals[(base + i) * 3 + axis] = part.normals[j];
      }
    }
    for (let i = 0; i < 4; i++) {
      const j = corners[i];
      uvs[(base + i) * 2] = part.uvs[j * 2];
      uvs[(base + i) * 2 + 1] = part.uvs[j * 2 + 1];
      const color = (base + i) * 4;
      colors[color] = colors[color + 1] = colors[color + 2] = 1;
      colors[color + 3] = part.colors![j * 4 + 3];
    }
    if (refine && scale > 1) {
      // Only oversized aggregates. Boundary cards were emitted at scale 1.
      // Compare the product of the edge lengths with 0.17 m² without roots.
      const offset = base * 3;
      if (squaredEdge(positions, offset, offset + 3) * squaredEdge(positions, offset, offset + 9) >= .17 ** 2)
        leafSprayUV(uvs, base * 2, colors[base * 4 + 3], lod === 0);
    }
    indices.set([base, base + 1, base + 2, base, base + 2, base + 3], next++ * 6);
  };
  for (const card of protectedCards) emit(card, 1);
  for (let i = 0; i < groups; i++) {
    const begin = Math.floor(i * order.length / groups);
    const end = Math.floor((i + 1) * order.length / groups);
    // Overlapping photographed leaves cover less than the sum of their areas.
    // The projected full-crown masks from the catalogue use a 0.9 linear fit.
    emit(order[Math.floor((begin + end) / 2)] % count, .9 * Math.sqrt(end - begin));
  }
  return { ...part, positions, normals, uvs, colors, indices };
}

/** The complete streamed catalogue gives every source its own root-local model.
 * The three levels are prepared once, before exposure to the scene and seasonal plan. */
export function budgetTreeGeometry(parts: DetailParts): DetailParts {
  const result: DetailParts = [];
  for (const part of parts) {
    if (part.lod !== 2) throw Error("Tree budget requires a complete FAR source");
    let horizon: Part, far: Part, near: Part;
    if (part.role === "wood") {
      // Detach small wood accessors from the GLB backing store. In particular
      // a conifer must not retain its original full foliage through a bark view.
      near = { ...part, positions: part.positions.slice(), normals: part.normals.slice(),
        uvs: part.uvs.slice(), indices: part.indices.slice() };
      const tubes = readTubes(near);
      if (tubes?.length) {
        const { extremes } = bounds(near);
        far = distantWood(near, tubes, extremes);
        horizon = horizonWood(near, tubes, extremes);
      } else {
        far = horizon = near;
      }
    } else {
      const cards = spatialCards(part);
      // A sublinear share accommodates the 4k–34k card range of these sources.
      // With the full programme of 110 crowns it leaves room for nearby upgrades.
      const target = Math.max(8, Math.ceil(Math.sqrt(cards.count) * .85));
      horizon = groupedFoliage(part, cards, Math.max(8, Math.ceil(target * 0.28)), 2);
      far = groupedFoliage(part, cards, target, 1);
      near = groupedFoliage(part, cards, target * 5, 0);
    }
    result.push(
      { ...horizon, lod: 2, name: part.name + ":budget-horizon" },
      { ...far, lod: 1, name: part.name + ":budget-far" },
      { ...near, lod: 0, name: part.name + ":budget-near" },
    );
  }
  return result;
}
