import { cadLocalToWorld } from "../shared/cad-building-geometry";
import { CAD_BUILDINGS } from "../shared/cad-buildings";
import type { GroundBounds, TerrainMeshData } from "../shared/terrain";

// Visual infill under B6's P01 landing. Model-local metres from the floor,
// stair landing and basement sill in b06.json. The foundation itself is an
// interpretation of their junction with DMR, not a measured wall or a step.
// See docs/agents/handoffs/stohbase-20261229.md for the two sight lines.
export function appendStohPlinth(data: TerrainMeshData, bounds: GroundBounds) {
  const b6 = CAD_BUILDINGS.find(building => building.id === "b06");
  if (!b6) return;
  const { placement } = b6;
  const underside = -1.7;
  const outer = -8.464;
  const corner = -14.926;
  const from = -17.9;
  const inner = -8.214;
  const world = (x: number, z: number) => cadLocalToWorld({ x, y: underside, z }, placement);
  const a = world(outer, from), b = world(outer, corner);
  const c = world(inner, -15.75), d = world(inner, corner);
  if ([a, b, c, d].some(p => p.x < bounds.minX || p.x > bounds.maxX ||
      p.z < bounds.minZ || p.z > bounds.maxZ)) return;

  // Outward faces only. Same clockwise winding and four-metre UV repeat as
  // the existing soil. The cutout, walkable planes and physics stay intact.
  function face(start: typeof a, end: typeof a, lower: number) {
    const dx = end.x - start.x, dz = end.z - start.z;
    const length = Math.hypot(dx, dz);
    const base = data.positions.length / 3;
    for (const y of [start.y, placement.translation.y + lower]) {
      data.positions.push(start.x, y, start.z, end.x, y, end.z);
      data.normals.push(-dz / length, 0, dx / length, -dz / length, 0, dx / length);
      data.uvs.push(0, y / 4, length / 4, y / 4);
    }
    data.indices.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
  }

  face(a, b, -3);   // Under the landing, down to the basement floor.
  face(c, d, -3);   // Recessed behind the corner, facing away from the basement.
}
