import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import { Material } from "@babylonjs/core/Materials/material";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Scene } from "@babylonjs/core/scene";
import { staticChunkSource } from "./static-submesh-chunks";

// Only a geometry producer can opt its mesh in. Per-frame selection still
// belongs to Babylon. Neither the pass nor its visible list is cached here.
const eligible = new WeakSet<Mesh>();

export function enableStaticOpaqueRanges(mesh: Mesh): void {
  if (staticChunkSource(mesh) && mesh.subMeshes.length > 1)
    eligible.add(mesh);
}

/** Separate bounds for the original surfaces of one static, opaque owner.
 * The native queues still choose which parts are visible in each pass. */
export function partitionStaticPalette(mesh: Mesh, counts: readonly number[]) {
  if (counts.length < 2 || counts.some(n => !Number.isSafeInteger(n) || n <= 0 || n % 3) ||
      counts.reduce((total, n) => total + n, 0) !== mesh.getTotalIndices())
    throw new Error("Invalid static palette ranges");
  mesh.releaseSubMeshes();
  let first = 0;
  for (const count of counts) {
    const sub = new SubMesh(0, 0, mesh.getTotalVertices(), first, count, mesh);
    sub.updateBoundingInfo(mesh.getWorldMatrix());
    first += count;
  }
  mesh.metadata.exactStaticSubmeshes = true;
  eligible.add(mesh);
}

/** Returns the inclusive last cell in the already sorted native opaque queue. */
export function staticOpaqueRangeEnd(scene: Scene, sorted: readonly SubMesh[], first: number): number {
  const head = sorted[first];
  const mesh = head.getRenderingMesh();
  if (!eligible.has(mesh) || first + 1 >= sorted.length || sorted[first + 1].getRenderingMesh() !== mesh)
    return first;

  const engine = scene.getEngine();
  const camera = scene.activeCamera;
  if (!engine.isWebGPU || !engine.compatibilityMode || engine.snapshotRendering ||
      !camera || engine.currentRenderPassId !== camera.renderPassId || camera.outputRenderTarget ||
      scene._isInIntermediateRendering() || scene.forceWireframe || scene.forcePointsCloud)
    return first;

  const material = mesh.material;
  if (!(material instanceof StandardMaterial || material instanceof PBRMaterial) ||
      Object.hasOwn(material, "isReadyForSubMesh") ||
      material.fillMode !== Material.TriangleFillMode || material.separateCullingPass ||
      material.needDepthPrePass || mesh.overrideRenderingFillMode != null ||
      mesh.getMaterialForRenderPass(engine.currentRenderPassId) ||
      mesh.isUnIndexed || mesh.hasInstances || mesh.hasThinInstances || mesh.forcedInstanceCount ||
      mesh.skeleton || mesh.morphTargetManager || mesh.occlusionType ||
      mesh.renderOutline || mesh.renderOverlay || head.getMesh() !== mesh ||
      head.materialIndex !== 0)
    return first;

  // Newly visible cells and cells invalidated by a light/material change must
  // complete their own native readiness and hot-swap before they can join.
  const effect = head.effect;
  if (!effect?.isReady() || head.materialDefines?.isDirty !== false) return first;
  let end = first;
  let nextIndex = head.indexStart + head.indexCount;
  while (end + 1 < sorted.length) {
    const next = sorted[end + 1];
    if (next.getRenderingMesh() !== mesh || next.getMesh() !== mesh ||
        next.materialIndex !== head.materialIndex || next.indexStart !== nextIndex ||
        next.effect !== effect || next.materialDefines?.isDirty !== false)
      break;
    nextIndex += next.indexCount;
    end++;
  }
  return end;
}
