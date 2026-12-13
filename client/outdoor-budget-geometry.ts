import type { OutdoorArtifactPart, OutdoorArtifactPlan } from "../shared/outdoor-artifacts";

export const OUTDOOR_PROXY_DISTANCE_METRES = 120;
type Point = readonly [number, number, number];
type Ring = Point[];
type Sweep = { start: number; end: number; a: Ring; b: Ring; stride: number };
type Beam = Sweep & { from: Point; to: Point };

const same = (a: Point, b: Point) =>
  a.every((value, i) => Math.abs(value - b[i]) < 1e-6);
const measure = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Point, b: Point): Point =>
  [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const value = (data: number[], offset: number): Point => [data[offset], data[offset + 1], data[offset + 2]];
const point = (part: OutdoorArtifactPart, offset: number) => value(part.positions, part.indices[offset] * 3);

/** Match only the triangle order emitted by the existing landmarks' quad builder. */
function quad(part: OutdoorArtifactPart, offset: number) {
  if (offset + 6 > part.indices.length) return;
  const a = point(part, offset);
  if (!same(a, point(part, offset + 3))) return;
  const first = [point(part, offset + 1), point(part, offset + 2)];
  const second = [point(part, offset + 4), point(part, offset + 5)];
  const shared = first.findIndex(p => second.some(q => same(p, q)));
  if (shared < 0 || second.some(p => same(p, first[1 - shared]))) return;
  const c = first[shared], b = first[1 - shared], d = second.find(p => !same(p, c));
  if (d) return { a, b, c, d };
}

function cappedAt(part: OutdoorArtifactPart, offset: number, a: Point, b: Point) {
  if (offset + 3 > part.indices.length) return;
  const c = point(part, offset + 1), d = point(part, offset + 2);
  if ((same(a, c) && same(b, d)) || (same(a, d) && same(b, c))) return point(part, offset);
}

function beam(part: OutdoorArtifactPart, start: number): Beam | undefined {
  const a: Ring = [], b: Ring = [];
  let from: Point | undefined, to: Point | undefined;
  let previous: ReturnType<typeof quad>;
  for (let offset = start; offset < part.indices.length && a.length < 24; offset += 12) {
    const side = quad(part, offset);
    if (!side || (previous && (!same(side.a, previous.b) || !same(side.d, previous.c)))) return;
    const capA = cappedAt(part, offset + 6, side.a, side.b);
    const capB = cappedAt(part, offset + 9, side.c, side.d);
    if (!capA || !capB || (from && !same(from, capA)) || (to && !same(to, capB))) return;
    from = capA;
    to = capB;
    a.push(side.a);
    b.push(side.d);
    if (a.length >= 3 && same(side.b, a[0]) && same(side.c, b[0]))
      return { start, end: offset + 12, from, to, a, b, stride: 12 };
    previous = side;
  }
}

function ringStrip(part: OutdoorArtifactPart, start: number): Sweep | undefined {
  const a: Ring = [], b: Ring = [];
  let previous: ReturnType<typeof quad>;
  for (let side = 0; side < 6; side++) {
    const current = quad(part, start + side * 6);
    if (!current || (previous && (!same(current.a, previous.d) || !same(current.b, previous.c)))) return;
    a.push(current.a);
    b.push(current.b);
    previous = current;
  }
  if (previous && same(previous.d, a[0]) && same(previous.c, b[0]))
    return { start, end: start + 36, a, b, stride: 6 };
}

const sameRing = (a: Ring, b: Ring) => a.length === b.length && a.every((p, i) => same(p, b[i]));

/** All four tyres use one of the source's 24- or 32-step six-sided annuli. */
function tyre(part: OutdoorArtifactPart, start: number) {
  const first = ringStrip(part, start);
  if (!first) return;
  const strips = [first];
  while (strips.length <= 32) {
    const last = strips.at(-1)!;
    if (sameRing(last.b, first.a)) {
      if (strips.length === 24 || strips.length === 32) return strips;
      return;
    }
    const next = ringStrip(part, last.end);
    if (!next || !sameRing(next.a, last.b)) return;
    strips.push(next);
  }
}

function writer(source: OutdoorArtifactPart) {
  const result: OutdoorArtifactPart = { ...source, positions: [], normals: [], uvs: [], indices: [] };
  const copied = new Map<number, number>();
  const copy = (start: number, count: number) => {
    for (let i = start; i < start + count; i++) {
      const sourceIndex = source.indices[i];
      let output = copied.get(sourceIndex);
      if (output === undefined) {
        output = result.positions.length / 3;
        copied.set(sourceIndex, output);
        result.positions.push(...value(source.positions, sourceIndex * 3));
        result.normals.push(...value(source.normals, sourceIndex * 3));
        result.uvs.push(source.uvs[sourceIndex * 2], source.uvs[sourceIndex * 2 + 1]);
      }
      result.indices.push(output);
    }
  };
  const triangle = (a: Point, b: Point, c: Point, outward: Point) => {
    let normal = cross(sub(b, a), sub(c, a));
    if (dot(normal, outward) < 0) {
      [b, c] = [c, b];
      normal = cross(sub(b, a), sub(c, a));
    }
    const length = Math.hypot(...normal);
    if (length <= 1e-10) return;
    const start = result.positions.length / 3;
    result.positions.push(...a, ...b, ...c);
    for (let i = 0; i < 3; i++)
      result.normals.push(normal[0] / length, normal[1] / length, normal[2] / length);
    result.uvs.push(0, 0, measure(a, b), 0, 0, measure(a, c));
    result.indices.push(start, start + 1, start + 2);
  };
  const span = (start: Sweep, end: Sweep) => {
    for (let i = 0; i < start.a.length; i++) {
      const j = (i + 1) % start.a.length;
      const normal = value(source.normals, source.indices[start.start + i * start.stride] * 3);
      triangle(start.a[i], start.a[j], end.b[j], normal);
      triangle(start.a[i], end.b[j], end.b[i], normal);
    }
  };
  const caps = (tube: Beam) => {
    const dir = sub(tube.to, tube.from), reverse = sub(tube.from, tube.to);
    for (let i = 1; i < tube.a.length - 1; i++) {
      triangle(tube.a[0], tube.a[i], tube.a[i + 1], reverse);
      triangle(tube.b[0], tube.b[i], tube.b[i + 1], dir);
    }
  };
  return { result, copy, span, caps };
}

type BoxSpan = {
  source: OutdoorArtifactPart;
  start: number;
  origin: Point;
  axes: { direction: Point; length: number }[];
};

const enclosedFloors = new Set(["recycling", "dumpster", "picnic-table", "bench", "bicycle-rack"]);

function boxSpans(source: OutdoorArtifactPart): BoxSpan[] | undefined {
  if (source.indices.length % 36 || source.positions.length / 3 !== source.indices.length / 36 * 24)
    return;
  const pattern = [0, 1, 2, 0, 2, 3];
  if (!source.indices.every((n, i) => n === 4 * Math.floor(i / 6) + pattern[i % 6])) return;
  const boxes: BoxSpan[] = [];
  for (let start = 0; start < source.indices.length; start += 36) {
    const origin = point(source, start);
    const axes = [
      sub(point(source, start + 1), origin),
      sub(point(source, start + 5), origin),
      sub(point(source, start + 13), point(source, start + 12)),
    ].map(edge => {
      const length = Math.hypot(...edge);
      const direction: Point = [edge[0] / length, edge[1] / length, edge[2] / length];
      return { direction, length };
    });
    if (axes.some(axis => axis.length <= 1e-8)) return;
    boxes.push({ source, start, origin, axes });
  }
  return boxes;
}

function coveredFace(source: OutdoorArtifactPart, start: number, box: BoxSpan, neighbors: BoxSpan[]) {
  const normal = value(source.normals, source.indices[start] * 3);
  const face = [0, 1, 2, 5].map(i => point(source, start + i));
  const beyond: Point[] = face.map(p =>
    [p[0] + normal[0] * 1e-5, p[1] + normal[1] * 1e-5, p[2] + normal[2] * 1e-5]);
  return neighbors.some(other => other !== box && other.source.material !== "outdoor-glass" &&
    [...face, ...beyond].every(p => other.axes.every(({ direction, length }) => {
      const coordinate = dot(sub(p, other.origin), direction);
      return coordinate >= -1e-6 && coordinate <= length + 1e-6;
    })));
}

function boxBatch(
  source: OutdoorArtifactPart, boxes: BoxSpan[], neighbors: BoxSpan[], preserveHorizontal: boolean, preserveEnds: boolean,
) {
  const out = writer(source);
  for (const box of boxes) {
    const ranked = box.axes.map(({ length }, axis) => ({ axis, length })).sort((a, b) => b.length - a.length);
    const cap = [2, 4, 0][ranked[0].axis];
    const long = ranked[0].length > ranked[1].length * 2.5;
    for (let face = 0; face < 6; face++) {
      // Narrow axial ends carry little coverage at distance; preserve all
      // long sides. Short blocks keep their top and all four sides.
      const start = box.start + face * 6;
      const narrowEnd = long && (face === cap || face === cap + 1);
      const exteriorOmission = preserveHorizontal ? narrowEnd && face < 4 && !preserveEnds : long ? narrowEnd : face === 5;
      if (!exteriorOmission && !(preserveHorizontal && coveredFace(source, start, box, neighbors))) out.copy(start, 6);
    }
  }
  return out.result;
}

function landmarkBatch(source: OutdoorArtifactPart, kind: string): OutdoorArtifactPart {
  const out = writer(source);
  let offset = 0;
  while (offset < source.indices.length) {
    const strips = kind === "tractor" ? tyre(source, offset) : undefined;
    if (strips) {
      for (let i = 0; i < strips.length; i += 2) out.span(strips[i], strips[i + 1]);
      offset = strips.at(-1)!.end;
      continue;
    }
    const tube = beam(source, offset);
    if (!tube) {
      out.copy(offset, 3);
      offset += 3;
      continue;
    }
    const thinTower = kind === "tower" && measure(tube.from, tube.a[0]) < 0.25;
    if (thinTower && source.material === "outdoor-dark-metal") {
      const next = beam(source, tube.end);
      if (next && same(tube.to, next.from) && tube.a.length === next.b.length &&
          measure(tube.from, next.to) < 1.3) {
        out.span(tube, next);
        offset = next.end;
        continue;
      }
    }
    for (let side = 0; side < tube.a.length; side++) out.copy(tube.start + side * 12, 6);
    if (!thinTower) out.caps(tube);
    offset = tube.end;
  }
  return out.result;
}

export function outdoorBudgetParts(plan: OutdoorArtifactPlan): OutdoorArtifactPart[] {
  const kinds = new Map(plan.artifacts.map(artifact => [artifact.id, artifact.kind]));
  const base = new Set(plan.parts.filter(part => part.lod !== "near" && part.indices.length)
    .map(part => part.artifactId));
  const parts = plan.parts.filter(part => part.lod !== "near" || !base.has(part.artifactId));
  const spans = new Map<OutdoorArtifactPart, BoxSpan[]>();
  const byArtifact = new Map<string, BoxSpan[]>();
  for (const part of parts) {
    const kind = kinds.get(part.artifactId);
    if (kind === "tower" || kind === "tractor") continue;
    const boxes = boxSpans(part);
    if (!boxes) continue;
    spans.set(part, boxes);
    if (!byArtifact.has(part.artifactId)) byArtifact.set(part.artifactId, []);
    byArtifact.get(part.artifactId)!.push(...boxes);
  }
  return parts.map(part => {
    const kind = kinds.get(part.artifactId);
    const boxes = spans.get(part);
    const result = kind === "tower" || kind === "tractor" ? landmarkBatch(part, kind)
      : boxes ? boxBatch(part, boxes, byArtifact.get(part.artifactId)!,
        enclosedFloors.has(kind ?? ""), kind === "picnic-table") : part;
    return result.indices.length && result.indices.length < part.indices.length ? result : part;
  });
}
