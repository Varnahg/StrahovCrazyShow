import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import { staticChunkSource } from "./static-submesh-chunks";

type Member = { start: number; count: number };
type Owner = {
  source: Mesh;
  geometry: Mesh["geometry"];
  material: Mesh["material"];
  indices: ReturnType<Mesh["getIndices"]>;
  parts: ReadonlyMap<SubMesh, Member>;
};

/** Isolated opt-in for fixed replica cells. This never sorts, rebuilds a
 * buffer, reassigns a material or authorizes a range on its own. */
export function createDormCellRanges(eligible: WeakSet<Mesh>) {
  const members = new WeakMap<Mesh, Owner>();
  function register(source: Mesh, copy: Mesh) {
    const chunks = staticChunkSource(source);
    if (!chunks || chunks.cellSizeMetres !== 12 || chunks.ranges.length < 2 ||
        copy === source || eligible.has(copy) || source.isDisposed() || copy.isDisposed() ||
        source.metadata?.cadBuilding !== "b06" || copy.metadata?.cadSourceBuilding !== "b06" ||
        copy.metadata?.cadDoorBatch || copy.metadata?.cadEntrySlice || copy.metadata?.cadRenderLod ||
        !source.geometry || source.geometry !== copy.geometry || !source.material || source.material !== copy.material ||
        source.subMeshes.length !== chunks.ranges.length || copy.subMeshes.length !== chunks.ranges.length)
      return false;
    const indices = copy.getIndices();
    if (!indices || source.getIndices() !== indices) return false;
    const parts = new Map<SubMesh, Member>();
    let cursor = 0;
    for (let i = 0; i < chunks.ranges.length; i++) {
      const { indexStart: start, indexCount: count } = chunks.ranges[i];
      const a = source.subMeshes[i], b = copy.subMeshes[i];
      if (start !== cursor || count <= 0 || count % 3 || a === b ||
          a.getMesh() !== source || a.getRenderingMesh() !== source ||
          b.getMesh() !== copy || b.getRenderingMesh() !== copy ||
          a.materialIndex !== 0 || b.materialIndex !== 0 ||
          a.indexStart !== start || b.indexStart !== start || a.indexCount !== count || b.indexCount !== count)
        return false;
      parts.set(b, { start, count });
      cursor += count;
    }
    if (cursor !== indices.length) return false;
    members.set(copy, { source, geometry: copy.geometry, material: copy.material, indices, parts });
    eligible.add(copy);
    return true;
  }
  // Run only after native pass, owner, material, effect, readiness, and
  // consecutiveness checks. A stale record must never admit a changed cell.
  function checkedEnd(sorted: readonly SubMesh[], first: number, last: number) {
    if (last <= first) return first;
    const mesh = sorted[first].getRenderingMesh() as Mesh;
    const saved = members.get(mesh);
    if (!saved) return last;
    if (saved.source.isDisposed() || mesh.isDisposed() ||
        mesh.geometry !== saved.geometry || mesh.getIndices() !== saved.indices ||
        mesh.material !== saved.material || mesh.subMeshes.length !== saved.parts.size) return first;
    for (let i = first; i <= last; i++) {
      const s = sorted[i], range = saved.parts.get(s);
      if (!range || s.indexStart !== range.start || s.indexCount !== range.count) return first;
    }
    return last;
  }
  return { register, checkedEnd };
}
