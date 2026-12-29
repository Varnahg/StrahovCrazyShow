import { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo";
import type { CadBoundsXZ, CadBuildingSite } from "../shared/cad-building-geometry";
import b01 from "../shared/data/assets/cad-b01-surface-20261212.json";
import b06 from "../shared/data/assets/cad-b06-surface-20261212.json";
import { invalidateTreeDrawRange } from "./tree-draw-cache";

type Floor = { id: string; elevation: number };
type SurfaceRange = { mesh: Mesh; floor: string; exterior: number; landing: number; full: number };

/** Vertical openings reveal walls on both sides of the current level.
 * The footprint is the union of adjacent steps and landings in the site. */
function stairCores(site: CadBuildingSite) {
  const cores: CadBoundsXZ[] = [];
  for (const { role, bounds } of site.supportSurfaces) {
    if (role !== "stair" && role !== "stair-landing") continue;
    let box = bounds;
    for (let i = cores.length - 1; i >= 0; i--) {
      const other = cores[i];
      if (other.maxX < box.minX - 0.25 || other.minX > box.maxX + 0.25 ||
          other.maxZ < box.minZ - 0.25 || other.minZ > box.maxZ + 0.25) continue;
      box = {
        minX: Math.min(other.minX, box.minX), minZ: Math.min(other.minZ, box.minZ),
        maxX: Math.max(other.maxX, box.maxX), maxZ: Math.max(other.maxZ, box.maxZ),
      };
      cores.splice(i, 1);
      i = cores.length;
    }
    cores.push(box);
  }
  return cores;
}

export function cadFloorOf(mesh: AbstractMesh) {
  for (let node: typeof mesh.parent = mesh; node; node = node.parent) {
    const floor = node.metadata?.gltf?.extras?.floorId;
    if (typeof floor === "string") return floor;
  }
}

/** Reorder whole source triangles once. Both ranges use the same positions,
 * normals, UVs and vertex buffers, including all internally facing finishes. */
export function createCadGeometryBudget(
  site: CadBuildingSite, renderSha256: string, meshes: readonly AbstractMesh[], floors: readonly Floor[],
) {
  const { id } = site;
  const mask = id === "b01" ? b01 : id === "b06" ? b06 : undefined;
  if (!mask || mask.source !== renderSha256 || !floors.length) return;
  const cores = stairCores(site);
  const byName = new Map(meshes.map(mesh => [mesh.name, mesh]));
  const ranges: SurfaceRange[] = [];
  for (const { name, count, bits, floorId } of mask.masks) {
    const mesh = byName.get(name);
    if (!(mesh instanceof Mesh) || !mesh.isEnabled(false) || mesh.subMeshes.length !== 1 ||
        mesh.hasInstances || mesh.hasThinInstances || mesh.skeleton || mesh.morphTargetManager ||
        mesh.getTotalIndices() !== count * 3 || mesh.geometry?.meshes.length !== 1 ||
        cadFloorOf(mesh) !== floorId || !floors.some(floor => floor.id === floorId))
      throw new Error(`Nekompatibilní geometrie CAD pro úsporný výběr ${name}.`);
    const source = mesh.getIndices()!, positions = mesh.getVerticesData("position")!;
    const packed = atob(bits);
    if (packed.length !== Math.ceil(count / 8))
      throw new Error(`Nesprávný počet značek CAD pro ${name}.`);
    const indices = source instanceof Uint16Array ? new Uint16Array(source.length) : new Uint32Array(source.length);
    const categories = new Uint8Array(count);
    const lengths = [0, 0, 0];
    const doorFrame = name.includes(":door-frame:");
    for (let i = 0; i < count; i++) {
      let kind = 0;
      if (!(packed.charCodeAt(i >> 3) & (1 << (i & 7)))) {
        const a = source[i * 3] * 3, b = source[i * 3 + 1] * 3, c = source[i * 3 + 2] * 3;
        const minX = Math.min(positions[a], positions[b], positions[c]);
        const maxX = Math.max(positions[a], positions[b], positions[c]);
        const minZ = Math.min(positions[a+2], positions[b+2], positions[c+2]);
        const maxZ = Math.max(positions[a+2], positions[b+2], positions[c+2]);
        // The pinned B6 corridor wall planes are at -2.229 and +1.511 m.
        // Include the jambs across the corridor and one full entrance
        // depth along the flight, where the shaft opens into a mezzanine.
        const corridorFrame = id === "b06" && doorFrame && maxX >= -2.31 && minX <= 1.59 &&
          cores.some(box => maxZ >= box.minZ - 4.5 && minZ <= box.maxZ + 4.5);
        const staircase = cores.some(box => maxX >= box.minX - 0.5 && minX <= box.maxX + 0.5 &&
          maxZ >= box.minZ - 0.5 && minZ <= box.maxZ + 0.5);
        kind = corridorFrame || staircase ? 1 : 2;
      }
      categories[i] = kind;
      lengths[kind] += 3;
    }
    const exterior = lengths[0], core = exterior + lengths[1];
    const offsets = [0, exterior, core];
    for (let i = 0; i < count; i++) {
      const kind = categories[i], offset = offsets[kind];
      indices[offset] = source[i * 3];
      indices[offset + 1] = source[i * 3 + 1];
      indices[offset + 2] = source[i * 3 + 2];
      offsets[kind] += 3;
    }
    if (core > 0) mesh.setIndices(indices);
    mesh.metadata.cadRenderLod = "budget-surface";
    const corridor = mesh.material?.name === "B6 / b6_corridor_wall" ||
      (mesh.material?.name === "B6 / b6_frame_bronze" && !doorFrame) ||
      /:(?:fixed-door-leaf|window-sill):/.test(name);
    ranges.push({ mesh, floor: floorId, exterior, landing: corridor ? source.length : core, full: source.length });
  }
  return selectRanges(ranges, floors);
}

/** Repliky sdílejí seřazené indexy, každá však mění délku jen svého submeshe. */
export function copyCadGeometryBudget(source: CadGeometryBudget, floors: readonly Floor[],
  replica: (mesh: Mesh) => Mesh) {
  return selectRanges(source.ranges.map(range => ({ ...range, mesh: replica(range.mesh) })), floors);
}

function selectRanges(ranges: SurfaceRange[], floors: readonly Floor[]) {
  const levels = [...floors].sort((a,b) => a.elevation - b.elevation);
  const landings = new Set<string>();
  const includeStairwell = (floor: string) => {
    const index = levels.findIndex(level => level.id === floor);
    if (index < 0) return;
    for (let i = Math.max(0, index - 1); i <= Math.min(levels.length - 1, index + 1); i++)
      landings.add(levels[i].id);
  };
  return {
    // The camera may reorder within a level, never across its prefix cuts.
    ranges: ranges as readonly Readonly<SurfaceRange>[],
    select(current: string | undefined, portals: readonly {id: string; floor?: string}[], open: ReadonlySet<string>) {
      landings.clear();
      if (current) includeStairwell(current);
      else for (const portal of portals) if (portal.floor && open.has(portal.id)) includeStairwell(portal.floor);
      for (const { mesh, floor, exterior, landing, full } of ranges) {
        let count = exterior;
        if (landings.has(floor)) count = landing;
        if (floor === current) count = full;
        if (mesh.isEnabled(false) !== (count > 0)) mesh.setEnabled(count > 0);
        const subMesh = mesh.subMeshes[0];
        if (count === 0 || count === subMesh.indexCount) continue;
        invalidateTreeDrawRange(mesh, subMesh, 0, count);
        subMesh.indexCount = count;
        const { minimum, maximum } = mesh.getBoundingInfo().boundingBox;
        subMesh.setBoundingInfo(new BoundingInfo(minimum, maximum, mesh.computeWorldMatrix()));
      }
    },
    landings,
  };
}

export type CadGeometryBudget = NonNullable<ReturnType<typeof createCadGeometryBudget>>;
