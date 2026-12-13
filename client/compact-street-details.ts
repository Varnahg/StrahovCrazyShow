import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { TERRAIN, type TerrainMeshData } from "../shared/terrain";
import { terrainPatchIntersects } from "../shared/terrain-patches";
import { chunkStaticMesh, STATIC_CHUNK_METRES } from "./static-submesh-chunks";
import { enableStaticOpaqueRanges } from "./static-opaque-ranges";

/** Split only long, dispersed batches. The denser ground cells would more
 * than double the largest number of visible ranges for the thin joints. */
export function partitionStreetDetails(mesh: Mesh, opaque: boolean) {
  chunkStaticMesh(mesh, 2 * STATIC_CHUNK_METRES);
  if (opaque) enableStaticOpaqueRanges(mesh);
}

/** A box has separate vertices on each flat face. Only drop the pole bottom
 * inside its base, both arm ends inside the pole and housing, and the lens
 * top inside its housing. All exposed sides keep their exact positions. */
export function trimLampFaces(mesh: Mesh, role: "pole" | "arm" | "lens") {
  const normals = mesh.getVerticesData("normal")!;
  const retained = Array.from(mesh.getIndices()!).filter(index => {
    if (role === "arm") return normals[index * 3 + 2] === 0;
    return normals[index * 3 + 1] !== (role === "pole" ? -1 : 1);
  });
  mesh.setIndices(retained);
}

/** The two input triangles of a single painted rectangle are clipped separately
 * against each DMR triangle. Rejoin their convex intersection on that exact
 * plane. Every retained position, normal and UV is an original vertex. */
export function compactStreetQuad(
  { positions, normals, indices }: TerrainMeshData,
) {
  if (indices.length <= 6) return indices;
  const { minX, minZ, columns, step } = TERRAIN.grid;
  const x = (v: number) => positions[3 * v], z = (v: number) => positions[3 * v + 2];
  const cross = (a: number, b: number, c: number) =>
    (x(b) - x(a)) * (z(c) - z(a)) - (x(c) - x(a)) * (z(b) - z(a));
  const faces = new Map<number, { vertices: number[]; area: number; patch: boolean }>();
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    const cx = (x(a) + x(b) + x(c)) / 3, cz = (z(a) + z(b) + z(c)) / 3;
    const column = Math.floor((cx - minX) / step), row = Math.floor((cz - minZ) / step);
    const west = minX + column * step, north = minZ + row * step;
    const half = Number(cx - west + cz - north > step);
    const key = 2 * (row * columns + column) + half;
    let face = faces.get(key);
    if (!face) {
      face = { vertices: [], area: 0, patch: terrainPatchIntersects(west, west + step, north, north + step) };
      faces.set(key, face);
    }
    face.vertices.push(a, b, c);
    face.area += cross(a, b, c);
  }
  const chain = (ordered: number[]) => {
    const hull: number[] = [];
    for (const index of ordered) {
      while (hull.length >= 2 && cross(hull[hull.length - 2], hull[hull.length - 1], index) <= 1e-10)
        hull.pop();
      hull.push(index);
    }
    hull.pop();
    return hull;
  };
  const output: number[] = [];
  for (const { vertices, area, patch } of faces.values()) {
    if (patch || vertices.length <= 6 || !consistentNormals(vertices, normals)) {
      output.push(...vertices);
      continue;
    }
    const ordered = vertices.slice().sort((a, b) => x(a) - x(b) || z(a) - z(b));
    const hull = [...chain(ordered), ...chain(ordered.reverse())];
    let covered = 0;
    for (let i = 2; i < hull.length; i++) covered += cross(hull[0], hull[i - 1], hull[i]);
    // Missing faces at buildings, CAD cutouts and slivers are never filled.
    // Original pieces partition a single rectangle, so the area check rejects
    // a hull spanning a hole or adding any unpainted region.
    if (hull.length < 3 || (hull.length - 2) * 3 >= vertices.length || Math.abs(covered - area) > 1e-9) {
      output.push(...vertices);
      continue;
    }
    for (let i = 2; i < hull.length; i++) output.push(hull[0], hull[i - 1], hull[i]);
  }
  return output.length < indices.length ? output : indices;
}

// All interpolants lie in this componentwise envelope, including points
// where an old diagonal crosses a new one.
function consistentNormals(vertices: number[], normals: number[]) {
  let spread = 0;
  for (let axis = 0; axis < 3; axis++) {
    let low = Infinity, high = -Infinity;
    for (const vertex of vertices) {
      const n = normals[3 * vertex + axis];
      low = Math.min(low, n);
      high = Math.max(high, n);
    }
    spread += (high - low) ** 2;
  }
  return spread <= 0.025 ** 2;
}
