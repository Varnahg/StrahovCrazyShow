import type { CadBoundsXZ, CadBuildingSite } from "../shared/cad-building-geometry";
import { CAD_DOOR_INTERACTION_RANGE } from "../shared/cad-doors";
import { CAD_ENTRY_DEPTH } from "./cad-interior-visibility";

type Site = Pick<CadBuildingSite, "supportSurfaces">;
type KeepDetail = (eyeX: number, eyeZ: number, playerX?: number, playerZ?: number) => boolean;
const keep: KeepDetail = () => true;
const radius = CAD_ENTRY_DEPTH + CAD_DOOR_INTERACTION_RANGE;
const covers = (a: CadBoundsXZ, b: CadBoundsXZ) =>
  a.minX <= b.minX && a.minZ <= b.minZ && a.maxX >= b.maxX && a.maxZ >= b.maxZ;

function close(x: number, z: number, box: CadBoundsXZ) {
  const dx = Math.max(0, box.minX - x, x - box.maxX);
  const dz = Math.max(0, box.minZ - z, z - box.maxZ);
  return dx * dx + dz * dz <= radius * radius;
}

/**
 * Refine only a successful 4/6 m broad-phase hit. Both positions are local
 * XZ. A false result identifies a corner, not proof of visual equivalence.
 * Keep the original model for open portals, shadows or uncertain visibility.
 */
export function createDormDetailRange(site?: Site): KeepDetail {
  if (!site?.supportSurfaces?.length) return keep;
  const boxes: CadBoundsXZ[] = [];
  for (const { bounds: b } of site.supportSurfaces) {
    if (!b || !Number.isFinite(b.minX) || !Number.isFinite(b.maxX) ||
        !Number.isFinite(b.minZ) || !Number.isFinite(b.maxZ) ||
        b.minX > b.maxX || b.minZ > b.maxZ) return keep;
    // Removing a contained rectangle leaves the union and its distance
    // unchanged. The large floor slabs replace all nested floor duplicates.
    if (boxes.some(a => covers(a, b))) continue;
    for (let i = boxes.length - 1; i >= 0; --i) {
      if (covers(b, boxes[i])) boxes.splice(i, 1);
    }
    boxes.push({ minX: b.minX, minZ: b.minZ, maxX: b.maxX, maxZ: b.maxZ });
  }
  return (eyeX, eyeZ, playerX, playerZ) => {
    if (playerX === undefined || playerZ === undefined || !Number.isFinite(eyeX) ||
        !Number.isFinite(eyeZ) || !Number.isFinite(playerX) || !Number.isFinite(playerZ)) return true;
    for (let i = 0; i < boxes.length; i++) {
      if (close(eyeX, eyeZ, boxes[i]) || close(playerX, playerZ, boxes[i])) return true;
    }
    return false;
  };
}
