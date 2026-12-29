import gridData from "./data/terrain-grid.json";
import { cadLocalToWorld, type CadBuildingSite, type CadPlacement } from "./cad-building-geometry";
import type { TerrainPatchDataset } from "./terrain-patches";

type Dorm = { placement: CadPlacement; site: CadBuildingSite };
const grid = gridData.grid;
const split = 4;
const spacing = grid.step / split;

// Same Float32 vertices and NE–SW diagonal as the unmodified DMR tiles.
function originalHeight(column: number, row: number, u: number, v: number) {
  const at = (dx: number, dz: number) => Math.fround(
    gridData.heights[(row + dz) * grid.columns + column + dx] - gridData.reference.absoluteHeight);
  const ne = at(1, 0), sw = at(0, 1);
  return u + v <= 1
    ? at(0, 0) * (1 - u - v) + ne * u + sw * v
    : at(1, 1) * (u + v - 1) + sw * (1 - u) + ne * (1 - v);
}

/** Game adaptation at the two bottom landings, not a resurvey. The front
 * landing sits in the CAD cutout. The rear one rests on top of the DMR. */
export function dormAccessGrades({ site, placement }: Dorm): TerrainPatchDataset[] {
  const landings = site.supportSurfaces.filter(s =>
    s.role === "stair-landing" && s.floor === "n01" && s.plane.c < -.5);
  if (landings.length !== 2) throw new Error("Missing B6 exterior stair landings");
  const approaches = landings.map(landing=>({
    points:landing.loops[0].map(([x, z]) => cadLocalToWorld({x, y:landing.plane.c, z}, placement)),
    blendEnd:4,
  }));
  if (site.id === "b07") {
    // The accessible edge between the south post and the corner of the N01
    // slab. Use its exported endpoints, never the annex wall or door swing.
    const slab = site.supportSurfaces.find(s=>s.id==="b06:n01:slab:floor:support:00006");
    const edge = slab?.loops[0].filter(([x,z])=>Math.abs(z+34.913)<.001 && x>-1.6 && x<1.6);
    if (!slab || edge?.length!==2) throw new Error("Missing B7 south apron edge");
    approaches.push({
      points:edge.map(([x,z])=>cadLocalToWorld({x,y:slab.plane.c,z},placement)),
      blendEnd:5,
    });
  }
  return approaches.map(({points,blendEnd}) => {
    const xs = points.map(p => p.x), zs = points.map(p => p.z);
    const left = Math.min(...xs), right = Math.max(...xs), front = Math.min(...zs), back = Math.max(...zs);
    const col0 = Math.floor((left - blendEnd - grid.minX) / grid.step);
    const col1 = Math.ceil((right + blendEnd - grid.minX) / grid.step);
    const row0 = Math.floor((front - blendEnd - grid.minZ) / grid.step);
    const row1 = Math.ceil((back + blendEnd - grid.minZ) / grid.step);
    const patch: TerrainPatchDataset = {
      bounds: {
        minX: grid.minX + grid.step * col0, maxX: grid.minX + grid.step * col1,
        minZ: grid.minZ + grid.step * row0, maxZ: grid.minZ + grid.step * row1,
      },
      sourceGrid: { minX: grid.minX, minZ: grid.minZ, step: grid.step },
      positions: [], indices: [], cells: [],
    };
    // Keep the entire cell containing an edge of the landing level. Taper
    // out to the original terrain without extending a flat block foundation.
    const bottom = points[0].y - .02;
    for (let row = row0; row < row1; row++) for (let column = col0; column < col1; column++) {
      const firstIndex = patch.indices.length, offset = patch.positions.length / 3;
      for (let j = 0; j <= split; j++) for (let i = 0; i <= split; i++) {
        const x = grid.minX + grid.step * column + i * spacing;
        const z = grid.minZ + grid.step * row + j * spacing;
        const dx = Math.max(0, left - x - spacing, x - right - spacing);
        const dz = Math.max(0, front - z - spacing, z - back - spacing);
        const t = Math.min(1, Math.hypot(dx,dz) / (blendEnd - spacing));
        const source = originalHeight(column, row, i / split, j / split);
        patch.positions.push(x, bottom * (1 - t) + source * t, z);
        if (i === split || j === split) continue;
        const nw = offset + j * (split + 1) + i, sw = nw + split + 1;
        patch.indices.push(nw, nw + 1, sw, sw, nw + 1, sw + 1);
      }
      patch.cells.push({column, row, firstIndex, indexCount:patch.indices.length - firstIndex});
    }
    return patch;
  });
}
