import type { Vec3 } from "../types";

// Rounded centroid of the mapped central asphalt court (OSM 155743958).
export const RACE_ENTRY = Object.freeze({ x: 134, z: 8, radius: 5 });

export function atRaceEntry(p: Vec3, surfaceY: number) {
  return Math.abs(p.y - surfaceY - 0.8) <= 1.2 &&
    (p.x - RACE_ENTRY.x) ** 2 + (p.z - RACE_ENTRY.z) ** 2 <= RACE_ENTRY.radius ** 2;
}
