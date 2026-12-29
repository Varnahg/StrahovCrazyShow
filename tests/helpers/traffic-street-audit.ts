import assert from "node:assert/strict";
import earcut from "earcut";
import { DORM_COPIES, CAD_TERRAIN_CUTOUTS } from "../../shared/cad-buildings";
import { dormAccessGrades } from "../../shared/dorm-access";
import { DORM_COPIES_ENABLED } from "../../shared/dorm-mode";
import { TERRAIN } from "../../shared/terrain";
import { compileTerrainCutouts, subtractTerrainTriangle, type TerrainCutoutVertex } from "../../shared/terrain-cutouts";
import { terrainPatchCellTriangles } from "../../shared/terrain-patches";
import type { StreetPoint as Point, StreetPolygon } from "../../shared/streets";

const cross = (a: Point, b: Point, p: Point) =>
  (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);

/** Independent XZ-only intersection. No access to Babylon buffers, terrain
 * draping or the production street renderer. The clip triangle is CCW. */
function intersection(subject: Point[], clip: Point[]) {
  for (let i = 0; i < 3 && subject.length; i++) {
    const a = clip[i], b = clip[(i + 1) % 3], input = subject;
    subject = [];
    for (let j = 0; j < input.length; j++) {
      const p = input[j], q = input[(j + 1) % input.length];
      const u = cross(a, b, p), v = cross(a, b, q);
      if (u >= 0) subject.push(p);
      if ((u < 0) !== (v < 0)) {
        const f = u / (u - v);
        subject.push([p[0] + f * (q[0] - p[0]), p[1] + f * (q[1] - p[1])]);
      }
    }
  }
  return subject;
}

function* sourceFaces(polygon: StreetPolygon) {
  const vertices = [...polygon.outer], holes: number[] = [];
  for (const hole of polygon.holes) {
    holes.push(vertices.length);
    vertices.push(...hole);
  }
  const ids = earcut(vertices.flat(), holes, 2);
  for (let i = 0; i < ids.length; i += 3)
    yield [vertices[ids[i]], vertices[ids[i + 1]], vertices[ids[i + 2]]];
}

function distanceToSegment([x, z]: Point, [u, v]: Point, [w, h]: Point) {
  const dx = w - u, dz = h - v;
  const t = Math.max(0, Math.min(1, ((x - u) * dx + (z - v) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(x - u - dx * t, z - v - dz * t);
}

/** Every clipped vertex must be in the same narrow strip along a real
 * boundary. Distance to a segment is convex, hence this bounds interiors too.
 * A centroid near an edge cannot excuse a large triangle of actual overlap. */
export function overlapDepth(triangle: Point[], material: StreetPolygon[], source: StreetPolygon[]) {
  assert.ok(cross(triangle[0], triangle[1], triangle[2]) > 0);
  const clipped: Point[] = [];
  for (const polygon of material) {
    for (const face of sourceFaces(polygon)) {
      const part = intersection(face, triangle);
      if (part.length >= 3) clipped.push(...part);
    }
  }
  assert.ok(clipped.length, "different indexed material must have a geometric intersection");
  return Math.max(stripDepth(clipped, source), stripDepth(clipped, material));
}

function stripDepth(clipped: Point[], polygons: StreetPolygon[]) {
  let maxDepth = Infinity;
  for (const polygon of polygons) for (const ring of [polygon.outer, ...polygon.holes]) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (!length) continue;
      let bound = 0, lo = Infinity, hi = -Infinity;
      for (const p of clipped) {
        bound = Math.max(bound, distanceToSegment(p, a, b));
        const signed = cross(a, b, p) / length;
        lo = Math.min(lo, signed);
        hi = Math.max(hi, signed);
      }
      // Check the full width as well as depth, even at a concave corner.
      maxDepth = Math.min(maxDepth, Math.max(bound, hi - lo));
    }
  }
  return maxDepth;
}

const { minX, minZ, step, columns } = TERRAIN.grid;
const column = (x: number) => Math.floor((x - minX) / step);
const row = (z: number) => Math.floor((z - minZ) / step);

function splitCell(x: number, z: number, spacing: number) {
  const result: Point[][] = [];
  for (let a = x; a < x + step; a += spacing) for (let b = z; b < z + step; b += spacing) {
    const ne: Point = [a + spacing, b], sw: Point = [a, b + spacing];
    result.push([[a, b], ne, sw], [sw, ne, [a + spacing, b + spacing]]);
  }
  return result;
}

function changedCells() {
  assert.equal(DORM_COPIES.length, DORM_COPIES_ENABLED ? 8 : 0);
  if (!DORM_COPIES.length) return;
  const ids = new Set<string>(DORM_COPIES.map(d => d.id));
  const extra = compileTerrainCutouts(CAD_TERRAIN_CUTOUTS.filter(c => ids.has(c.id.split(":")[0])));
  assert.equal(extra.polygons.length, ids.size);
  const aprons = DORM_COPIES.flatMap(dormAccessGrades);
  assert.equal(aprons.length, 2 * ids.size + 1, "two landings per copy and B7 south apron");
  const grades = new Set(aprons.flatMap(g => g.cells.map(cell => cell.row * columns + cell.column)));
  const affected = new Set(grades);
  for (const { bounds: b } of extra.polygons)
    for (let r = row(b.minZ); r <= row(b.maxZ); r++)
      for (let c = column(b.minX); c <= column(b.maxX); c++) affected.add(r * columns + c);

  const cells = new Map<number, { native: Point[][]; expanded: Point[][] }>();
  const original = compileTerrainCutouts(CAD_TERRAIN_CUTOUTS.filter(c => !ids.has(c.id.split(":")[0])));
  for (const key of affected) {
    const c = key % columns, r = Math.floor(key / columns);
    const x = minX + c * step, z = minZ + r * step;
    assert.ok(!original.polygons.some(({ bounds: b }) =>
      x < b.maxX && x + step > b.minX && z < b.maxZ && z + step > b.minZ),
    "native CAD must not be subtracted twice");
    const grade = grades.has(key);
    const native = (!grade && terrainPatchCellTriangles(c, r)) || splitCell(x, z, step);
    cells.set(key, { native, expanded: grade ? splitCell(x, z, 1) : native });
  }
  return { cells, extra };
}

const changes = changedCells();
function* draped(face: Point[], grid: Point[][]) {
  for (const terrain of grid) {
    const points = intersection(face, terrain);
    for (let k = 2; k < points.length; k++) {
      // Match the source draper's 1 mm² area floor before CAD cuts.
      if (Math.abs(cross(points[0], points[k - 1], points[k])) >= 2e-6)
        yield [points[0], points[k - 1], points[k]];
    }
  }
}

/** Reproject the OSM faces in the changed cells twice, using the native
 * grid and the 1 m apron grid. Start with the pinned native counts in the
 * caller. Neither index buffer is an input to this calculation. */
export function dormStreetDelta(polygons: StreetPolygon[]) {
  let refined = 0, removed = 0, appended = 0;
  if (!changes) return { triangles: 0, vertices: 0 };
  for (const polygon of polygons) for (const face of sourceFaces(polygon)) {
    const xs = face.map(p => column(p[0])), zs = face.map(p => row(p[1]));
    for (let r = Math.min(...zs); r <= Math.max(...zs); r++) {
      for (let c = Math.min(...xs); c <= Math.max(...xs); c++) {
        const cell = changes.cells.get(r * columns + c);
        if (!cell) continue;
        for (const _ of draped(face, cell.native)) refined--;
        for (const tri of draped(face, cell.expanded)) {
          refined++;
          const raw = tri.map(([u, v]): TerrainCutoutVertex => [u, 0, v]);
          const pieces = subtractTerrainTriangle(raw, changes.extra);
          if (pieces.length === 1 && pieces[0] === raw) continue;
          removed++;
          for (const [a, b, d] of pieces)
            if (Math.abs((b[0] - a[0]) * (d[2] - a[2]) - (b[2] - a[2]) * (d[0] - a[0])) >= 1e-10)
              appended++;
        }
      }
    }
  }
  // CAD clipping keeps old vertex records and appends the new fragments.
  return { triangles: refined - removed + appended, vertices: 3 * (refined + appended) };
}
