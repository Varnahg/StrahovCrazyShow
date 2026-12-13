import type { Scene } from "@babylonjs/core/scene";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { Geometry } from "@babylonjs/core/Meshes/geometry";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { attachLogicalPackedSource, registerStaticPackedParts, type PackedSource } from "./static-packed-ranges.mjs";

type Part = {
  source: Mesh;
  original: Geometry;
  count: number;
  first: number;
  vertices: number;
  indices: ArrayLike<number>;
  min: number[];
  max: number[];
};

type Page = { vertices: number; count: number; parts: Part[] };
const streams = [["position", 3], ["normal", 3], ["uv", 2]] as const;

/** Only the two procedural building producers are eligible. Retain the native
 * mesh, parent, material, and exact original bounds for each independently
 * culled owner. This is called after computing the per-building LOD costs. */
function materialOf(mesh: Mesh) {
  const meta = mesh.metadata;
  if (!(meta?.sourcePack === "architecture-reality" && meta.lod === "far") &&
      meta?.buildingFoundation !== true) return;
  const material = mesh.material, geometry = mesh.geometry;
  if (!geometry || geometry.meshes.length !== 1 || meta.staticPackedRange ||
      !(material instanceof StandardMaterial) || Object.getPrototypeOf(material) !== StandardMaterial.prototype ||
      material.alpha < 1 || material.needAlphaTesting() || material.needAlphaBlendingForMesh(mesh) ||
      mesh.isUnIndexed || mesh.hasInstances || mesh.hasThinInstances || mesh.skeleton || mesh.morphTargetManager ||
      mesh.isPickable || mesh.subMeshes?.length !== 1 || mesh.subMeshes[0].materialIndex !== 0 ||
      mesh.subMeshes[0].indexStart !== 0 || mesh.subMeshes[0].indexCount !== geometry.getTotalIndices() ||
      geometry.getVerticesDataKinds().length !== streams.length) return;
  for (const [kind, size] of streams) {
    const buffer = geometry.getVertexBuffer(kind);
    if (!buffer || buffer.isUpdatable() || buffer.getSize() !== size) return;
  }
  return material;
}

function pack(scene: Scene, page: Page, group: number, sources: PackedSource[]) {
  const geometry = new Geometry("building-page-" + group, scene);
  for (const [kind, stride] of streams) {
    const data = new Float32Array(page.vertices * stride);
    for (const part of page.parts) {
      const values = part.original.getVerticesData(kind);
      if (!values || values.length !== part.vertices * stride) {
        geometry.dispose();
        return;
      }
      data.set(values, part.first * stride);
    }
    geometry.setVerticesData(kind, data, false, stride);
  }
  const indices = new Uint16Array(page.count);
  for (const part of page.parts) {
    for (let i = 0; i < part.indices.length; i++) {
      const index = part.indices[i];
      if (!Number.isInteger(index) || index < 0 || index >= part.vertices) {
        geometry.dispose();
        return;
      }
      indices[part.count + i] = index + part.first;
    }
  }
  geometry.setIndices(indices, page.vertices);
  for (const part of page.parts) {
    const { source, original } = part;
    geometry.applyToMesh(source);
    sources.push(attachLogicalPackedSource(source, {
      vertexStart: part.first, vertexCount: part.vertices,
      indexStart: part.count, indexCount: part.indices.length, min: part.min, max: part.max,
    }, { family: "district", group, paletteMaterial: source.material! }));
    if (!original.meshes.length && !original.isDisposed()) original.dispose();
  }
}

export function installStaticDrawBatches(scene: Scene) {
  const engine = scene.getEngine();
  if (!engine.isWebGPU || !engine.compatibilityMode || engine.snapshotRendering) return null;
  const start = performance.now();
  const pages: Page[] = [], active = new Map<StandardMaterial, Page>();
  // The CM opaque comparator uses material and then uniqueId, not distance.
  for (const source of scene.meshes.filter((m): m is Mesh => m instanceof Mesh)
    .sort((a,b) => a.uniqueId-b.uniqueId)) {
    const material = materialOf(source);
    if (!material) continue;
    const original = source.geometry!, vertices = original.getTotalVertices(), indices = original.getIndices();
    // uint16 max is reserved. Never split one logical owner.
    if (!vertices || vertices > 65535 || !indices?.length || indices.length % 3) continue;
    let page = active.get(material);
    if (!page || page.vertices + vertices > 65535) {
      page = { vertices: 0, count: 0, parts: [] };
      active.set(material,page);
      pages.push(page);
    }
    const box = source.getBoundingInfo().boundingBox;
    page.parts.push({source, original, vertices, indices, first:page.vertices, count:page.count,
      min:box.minimum.asArray(),max:box.maximum.asArray()});
    page.vertices += vertices;
    page.count += indices.length;
  }
  const sources: PackedSource[] = [];
  for (const [i,page] of pages.entries()) if (page.parts.length > 1) pack(scene,page,i,sources);
  if (!sources.length) return null;
  const registration = registerStaticPackedParts(scene,sources);
  registration.stats.constructionMs = performance.now() - start;
  return registration;
}
