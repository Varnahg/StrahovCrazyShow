// Offline only. From the repository root:
// node --import tsx scripts/cad-buildings/dorm-placements.ts
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { cadLocalToWorld, type CadPlacement } from "../../shared/cad-building-geometry";
import { CAD_BUILDINGS } from "../../shared/cad-buildings";
import rawMap from "../../shared/data/map.json";
import { sourceGroundHeight } from "../../shared/terrain";
import type { WorldMap } from "../../shared/types";

type Point = readonly [number, number];
const map = rawMap as unknown as WorldMap;
const b6 = CAD_BUILDINGS.find(b => b.id === "b06")!;
const entry = b6.model.stairs.find(stair => stair.routeId === "b06-main-entry")!;

// These are the six unambiguous plan corners of the native N02 slabs at
// the millimetre precision of the CAD drawing. Check them against the asset
// rather than trusting a bounding box (which also includes protrusions).
const slab = b6.site.supportSurfaces.filter(s => s.floor === "n02" && s.role === "slab")
  .flatMap(s => s.loops.flat());
const anchors: Point[] = [
  [8.011, 35.006], [1.511, 32.781], [-8.724, 32.906],
  [-8.659, -34.914], [-2.159, -32.688], [8.061, -32.814],
];
for (const [x, z] of anchors)
  assert(slab.some(([u, v]) => Math.hypot(u - x, v - z) < 0.00001), "B6 slab anchor changed");

// Map rings need not start at the same vertex. The north reception wall
// faces out from the western projection in BOTH rows. Walking clockwise
// from it locates the two northern returns even on the split east faces.
function mappedCorners(points: Point[]): Point[] {
  assert.deepEqual(points[0], points.at(-1), "Expected a closed OSM outline");
  const ring = points.slice(0, -1);
  const front = ring.flatMap(([x, z], i) => {
    const [u, v] = ring[(i + 1) % ring.length];
    const length = Math.hypot(u - x, v - z);
    return length >= 5.1 && length <= 6.4 && u - x > 0.9 * length && v < z ? [i] : [];
  });
  assert.equal(front.length, 1, "Ambiguous reception orientation");
  const q = ring.slice(front[0]).concat(ring.slice(0, front[0]));
  const south = q.findIndex(([x], i) => i > 5 && q[(i + 1) % q.length][0] < x - 6);
  assert(south > 5 && south + 3 < q.length, "Missing southern stair head");
  return [q[2], q[4], q[5], q[south], q[south + 2], q[south + 3]];
}

function center(points: Point[]): Point {
  let x=0, z=0;
  for (const point of points) {
    x += point[0];
    z += point[1];
  }
  return [x / points.length, z / points.length];
}

// Diagnostic alternative for comparison with the collider-only correction.
// Never apply it silently: the door registry also pins every placement.
function nearestUnitYaw(yaw: number) {
  const f = Math.fround;
  const ticks = Math.round(yaw * 1e9);
  for (let i=0; i<=2400; i++) for (const sign of [1,-1]) {
    const candidate = (ticks + sign * i) / 1e9;
    const y = f(Math.sin(candidate / 2)), w = f(Math.cos(candidate / 2));
    if (f(f(y * y) + f(w * w)) === 1) return i ? candidate : yaw;
  }
  throw Error("No unit quaternion within the 0.1 mm placement allowance");
}

function rigidFit(points: Point[], unitYaw: boolean): CadPlacement {
  const [x0, z0] = center(anchors), [x1, z1] = center(points);
  let dot = 0, cross = 0;
  // Least squares over corresponding corners. Babylon rotates +X toward
  // -Z, hence z*u - x*v for the sine term. No scale or reflection.
  for (const [i, [x, z]] of anchors.entries()) {
    const [u, v] = points[i];
    dot += (x - x0) * (u - x1) + (z - z0) * (v - z1);
    cross += (z - z0) * (u - x1) - (x - x0) * (v - z1);
  }
  const angle = Math.atan2(cross, dot);
  const yaw = unitYaw ? nearestUnitYaw(angle) : angle;
  const rotate = (x: number, z: number) =>
    cadLocalToWorld({x, y: 0, z}, {yaw, translation: {x: 0, y: 0, z: 0}});
  const offset = rotate(x0, z0);
  const x = x1 - offset.x, z = z1 - offset.z;
  const [originX, originY] = b6.model.cadOrigin;
  const foot = rotate(originY - entry.a[1], originX - entry.a[0]);
  // Use the unmodified DMR, never the grade patch derived from this pose.
  const y = sourceGroundHeight(x + foot.x, z + foot.z) - entry.bottom;
  const round = (n: number) => Number(n.toFixed(9));
  return {translation: {x: round(x), y: round(y), z: round(z)}, yaw: round(yaw)};
}

export function fitDormitories({unitYaw = false} = {}) {
  const matches = map.buildings.flatMap(b => {
    const match = /blok (\d+)$/i.exec(b.name);
    const block = Number(match?.[1]);
    if (!(block >= 2 && block <= 10) || block === 6) return [];
    const points = mappedCorners(b.points), placement = rigidFit(points, unitYaw);
    const residuals = anchors.map(([x, z], i) => {
      const p = cadLocalToWorld({x, y: 0, z}, placement);
      return Math.hypot(p.x - points[i][0], p.z - points[i][1]);
    });
    assert(Math.max(...residuals) < 0.5, "Revisit footprint match on block " + block);
    return [{id: "b" + String(block).padStart(2, "0"), block, osmId: b.id, placement, residuals}];
  }).sort((a, b) => a.block - b.block);
  assert.deepEqual(matches.map(b => b.block), [2,3,4,5,7,8,9,10]);
  return matches;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(fitDormitories({unitYaw:process.argv.includes("--unit-yaw")}).map(({id,block,osmId,placement}) =>
    ({id,block,osmId,placement})), null, 2));
