import type { RenderLevel, RenderPack } from "./photo-grass-resources";

export type CandidateQuality = "low" | "medium" | "high";
export type CandidateLevel = "near" | "medium" | "far";
export const CANDIDATE_GRASS_LIMITS = {
  low: {
    triangles: 60000,
    draws: 8,
    textureSize: 1024,
    range: 6,
    fadeStart: 3.5,
  },
  medium: {
    triangles: 140000,
    draws: 12,
    textureSize: 1024,
    range: 9,
    fadeStart: 6,
  },
  high: {
    triangles: 280000,
    draws: 16,
    textureSize: 1024,
    range: 12,
    fadeStart: 8,
  },
} as const;
export const CANDIDATE_LOD_TRIANGLES = {
  near: 168,
  medium: 84,
  far: 22,
} as const;
export const CANDIDATE_LOD_LEAVES = { near: 42, medium: 42, far: 11 } as const;
export const GRASS_LEVELS = ["near", "medium", "far"] as const;

/** Source leaves 34 and 30 span two tall, almost perpendicular planes.
 * The following strips progressively fill the sides of the same clump.
 * Each strip samples three consecutive cells on a single atlas row. */
const lawnStrips = [34, 30, 14, 25, 7, 40] as const;
function lawnLevel(source: RenderLevel, stripCount: number, bent: boolean): RenderLevel {
  const positions: number[] = [], normals: number[] = [], uvs: number[] = [], indices: number[] = [];
  const quads = bent ? 2 : 1;
  for (const leaf of lawnStrips.slice(0, stripCount)) {
    for (let row = 0; row < quads; row++) {
      const start = (leaf * quads + row) * 4;
      const base = positions.length / 3;
      for (let corner = 0; corner < 4; corner++) {
        const vertex = start + corner, opposite = start + (corner ^ 1);
        // Extend across the blade width only. Keep the two source bend
        // segments, height, normal mapping and physical width per atlas cell.
        for (let axis = 0; axis < 3; axis++) {
          positions.push(2 * source.positions[vertex * 3 + axis] - source.positions[opposite * 3 + axis]);
          normals.push(source.normals[vertex * 3 + axis]);
        }
        uvs.push(2 * source.uvs[vertex * 2] - source.uvs[opposite * 2], source.uvs[vertex * 2 + 1]);
      }
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  return { positions, normals, uvs, indices, triangles: indices.length / 3,
    leafCount: stripCount * 3, materialChannel: source.materialChannel };
}

export function budgetGrassPack(source: RenderPack): RenderPack {
  if (source.runtimeGeometryId !== "4a866df9128043dcf0f61ff70a89d16db3b92e4a74964fd1a0da1112f82da7bc" ||
    source.levels.near.leafCount !== CANDIDATE_LOD_LEAVES.near ||
    source.levels.medium.leafCount !== CANDIDATE_LOD_LEAVES.medium)
    throw Error("The compact lawn requires the verified 42-leaf atlas layout");
  return {
    ...source,
    runtimeGeometryId: source.runtimeGeometryId + ":strips-v1",
    levels: {
      near: lawnLevel(source.levels.near, 6, true),
      medium: lawnLevel(source.levels.medium, 4, false),
      far: lawnLevel(source.levels.medium, 2, false),
    },
  };
}

export function projectedLeafLevel(
  distance: number,
  renderHeight: number,
  cameraFov: number,
  previous?: CandidateLevel,
): CandidateLevel | null {
  if (
    !(distance > 0) ||
    !(renderHeight > 0) ||
    !(cameraFov > 0 && cameraFov < Math.PI)
  )
    return null;
  const pixels =
    (0.055 * renderHeight) / (2 * Math.tan(cameraFov / 2) * distance);
  if (pixels >= (previous === "near" ? 26 : 32)) return "near";
  if (pixels >= (previous === "medium" ? 8 : 10)) return "medium";
  return pixels >= 2 ? "far" : null;
}
export type RootDemand = { id: number; level: CandidateLevel; score: number };
/** Input is the reusable, priority-sorted camera working set. The output reuses
 * references; the cap counts roots across all LODs, never one draw per tile. */
export function allocateGrassBudget<T extends RootDemand>(
  demands: readonly T[],
  quality: CandidateQuality,
  output: T[] = [],
): T[] {
  output.length = 0;
  let remaining = CANDIDATE_GRASS_LIMITS[quality].triangles;
  for (const demand of demands) {
    const cost = CANDIDATE_LOD_TRIANGLES[demand.level];
    if (!Number.isFinite(demand.score) || cost > remaining) continue;
    output.push(demand);
    remaining -= cost;
  }
  return output;
}
export function grassRootId(
  tileX: number,
  tileZ: number,
  index: number,
): number {
  const x = tileX >= 0 ? tileX * 2 : -tileX * 2 - 1;
  const z = tileZ >= 0 ? tileZ * 2 : -tileZ * 2 - 1;
  return (((x + z) * (x + z + 1)) / 2 + z) * 256 + index;
}
export function grassRootSeed(id: number): number {
  let value = id | 0;
  value = Math.imul(value ^ (value >>> 16), 0x45d9f3b);
  value = Math.imul(value ^ (value >>> 16), 0x45d9f3b);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967296;
}
/** Capsule around camera→player keeps foreground and the player's nearest lawn
 * inside the same fixed spatial fade even in third person. */
export function grassFocusDistance(
  x: number,
  z: number,
  eyeX: number,
  eyeZ: number,
  focusX: number,
  focusZ: number,
): number {
  const dx = focusX - eyeX,
    dz = focusZ - eyeZ,
    lengthSquared = dx * dx + dz * dz;
  const t =
    lengthSquared > 1e-8
      ? Math.max(
          0,
          Math.min(1, ((x - eyeX) * dx + (z - eyeZ) * dz) / lengthSquared),
        )
      : 0;
  return Math.hypot(x - eyeX - dx * t, z - eyeZ - dz * t);
}
