import { MAIN_SCENE_TRIANGLE_LIMIT } from "../shared/render-quality";

type TriangleUpgrade = {
  id: string;
  distance: number;
  additionalTriangles: number;
};

/** Reserve the established minimum before granting detail, even for models
 * outside the current view. An unaffordable minimum cannot be hidden. */
export function selectTriangleUpgrades(
  minimum: number,
  upgrades: readonly TriangleUpgrade[],
  limit = MAIN_SCENE_TRIANGLE_LIMIT,
) {
  if (!Number.isSafeInteger(minimum) || !Number.isSafeInteger(limit) ||
      minimum < 0 || minimum > limit || limit > MAIN_SCENE_TRIANGLE_LIMIT)
    throw new RangeError("Základní geometrie překračuje rozpočet trojúhelníků.");

  const selected = new Set<string>();
  const ordered = upgrades
    .filter(({ distance, additionalTriangles }) =>
      Number.isFinite(distance) && Number.isSafeInteger(additionalTriangles))
    .sort((a, b) => a.distance - b.distance ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  let triangles = minimum;
  for (const { id, additionalTriangles } of ordered) {
    if (selected.has(id)) continue;
    const next = triangles + additionalTriangles;
    if (!Number.isSafeInteger(next) || next < 0 || next > limit) continue;
    triangles = next;
    selected.add(id);
  }
  return { selected, triangles };
}
