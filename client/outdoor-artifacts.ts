import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import type { Scene } from "@babylonjs/core/scene";
import {
  buildOutdoorArtifactPlan,
  type OutdoorArtifact,
  type OutdoorArtifactMaterial,
  type OutdoorArtifactPart,
  type OutdoorArtifactPlan,
} from "../shared/outdoor-artifacts";
import { renderBudget, type RenderQuality } from "../shared/render-quality";
import { OUTDOOR_PROXY_DISTANCE_METRES, outdoorBudgetParts } from "./outdoor-budget-geometry";
import { chunkStaticMesh } from "./static-submesh-chunks";
import { enableStaticOpaqueRanges, partitionStaticPalette } from "./static-opaque-ranges";
import { createOutdoorPalette, outdoorMaterial, outdoorPaletteRequested, supportsOutdoorPalette } from "./outdoor-palette";

const OUTDOOR_FENCE_CHUNK_METRES = 32;
const furniture = new Set(["bench", "picnic-table", "waste-basket", "dumpster", "recycling", "information-board"]);

/** Generic material response is an interpretation, not a sampled photograph.
 * Painted steel is dielectric; only exposed galvanized surfaces are metallic. */
const SURFACES: Record<
  OutdoorArtifactMaterial,
  readonly [color: string, metallic: number, roughness: number]
> = {
  "outdoor-wood": ["#806342", 0, 0.85],
  "outdoor-dark-metal": ["#38403d", 0.08, 0.68],
  "outdoor-galvanized": ["#969d99", 0.82, 0.48],
  "outdoor-green": ["#426347", 0.02, 0.77],
  "outdoor-black": ["#252826", 0, 0.94],
  "outdoor-board": ["#536154", 0.02, 0.78],
  "outdoor-paper": ["#d8d4bd", 0, 0.9],
  "outdoor-concrete": ["#94968b", 0, 0.94],
  "outdoor-pink": ["#d5639d", 0.02, 0.43],
  "outdoor-pink-dark": ["#913a68", 0.02, 0.54],
  "outdoor-ivory": ["#d7d4c4", 0.02, 0.59],
  "outdoor-glass": ["#43585d", 0.02, 0.2],
};

type Batch = {
  artifactId: string;
  material: OutdoorArtifactMaterial;
  lod: "both" | "near" | "far";
  parts: OutdoorArtifactPart[];
  ranges?: { kind: OutdoorArtifactMaterial; count: number }[];
  vertices: number;
  indices: number;
};

// Keep the already grouped parts contiguous, in the order of the original
// surfaces. The default path does not allocate additional maps or buffers.
function combineFurniture(batches: Map<string, Batch>, artifacts: Map<string, OutdoorArtifact>) {
  const first = new Map<string, Batch>();
  for (const [key, batch] of batches) {
    if (!furniture.has(artifacts.get(batch.artifactId)!.kind) || batch.material === "outdoor-glass") continue;
    const owner = `${batch.artifactId}/${batch.lod}`;
    const head = first.get(owner);
    if (!head) {
      first.set(owner, batch);
      continue;
    }
    head.ranges ??= [{ kind: head.material, count: head.indices }];
    head.ranges.push({ kind: batch.material, count: batch.indices });
    for (const part of batch.parts) head.parts.push(part);
    head.vertices += batch.vertices;
    head.indices += batch.indices;
    batches.delete(key);
  }
}

type ArtifactState = {
  root: TransformNode;
  radius: number;
  proxyRadius: number;
  skyline: boolean;
  visible: boolean;
  detail: boolean;
  farActive: boolean;
  both: Mesh[];
  near: Mesh[];
  far: Mesh[];
  bothTriangles: number;
  nearTriangles: number;
  farTriangles: number;
};

/** Parts stay grouped by source object and detail level. Relative
 * vertices retain precision, while one editable root preserves mapped identity.
 * No source geometry or collider is changed by rendering or distance budgets. */
export function createOutdoorArtifacts(
  scene: Scene,
  plan: OutdoorArtifactPlan = buildOutdoorArtifactPlan(),
  compact = false,
  requestPalette = outdoorPaletteRequested(),
) {
  const combine = compact && requestPalette && supportsOutdoorPalette(scene);
  const artifacts = new Map(
    plan.artifacts.map((artifact) => [artifact.id, artifact]),
  );
  if (artifacts.size !== plan.artifacts.length)
    throw new Error("Outdoor artifact IDs must be unique");
  const batches = new Map<string, Batch>();
  const bounds = new Map<string, { minY: number; radiusSquared: number; maxX: number; maxZ: number }>();
  // Validate references before allocating scene resources. Group references
  // first, then allocate each destination vertex/index buffer exactly once.
  const source = plan.parts.map(part => ({ part, lod: part.lod ?? "both" }));
  const proxy = compact ? outdoorBudgetParts(plan).map(part => ({ part, lod: "far" as const })) : [];
  for (const { part, lod } of [...source, ...proxy]) {
    const artifact = artifacts.get(part.artifactId);
    if (!artifact)
      throw new Error(`Missing outdoor artifact source: ${part.artifactId}`);
    if (!part.positions.length || !part.indices.length) continue;
    const key = `${part.artifactId}/${part.material}/${lod}`;
    let batch = batches.get(key);
    if (!batch) {
      batch = {
        artifactId: part.artifactId,
        material: part.material,
        lod,
        parts: [],
        vertices: 0,
        indices: 0,
      };
      batches.set(key, batch);
    }
    batch.parts.push(part);
    batch.vertices += part.positions.length / 3;
    batch.indices += part.indices.length;
    if (lod === "far") continue;
    let bound = bounds.get(part.artifactId);
    if (!bound) {
      bound = { minY: Infinity, radiusSquared: 0, maxX: 0, maxZ: 0 };
      bounds.set(part.artifactId, bound);
    }
    for (let i = 0; i < part.positions.length; i += 3) {
      bound.minY = Math.min(bound.minY, part.positions[i + 1]);
      const dx = part.positions[i] - artifact.x;
      const dz = part.positions[i + 2] - artifact.z;
      bound.radiusSquared = Math.max(bound.radiusSquared, dx * dx + dz * dz);
      bound.maxX = Math.max(bound.maxX, Math.abs(dx));
      bound.maxZ = Math.max(bound.maxZ, Math.abs(dz));
    }
  }
  if (combine) combineFurniture(batches, artifacts);
  const meshes: Mesh[] = [];
  const materials = new Map<OutdoorArtifactMaterial, PBRMaterial>();
  let palette: ReturnType<typeof createOutdoorPalette> | undefined;
  const states = new Map<string, ArtifactState>();
  const material = (kind: OutdoorArtifactMaterial) => {
    let result = materials.get(kind);
    if (result) return result;
    const [color, metallic, roughness] = SURFACES[kind];
    result = outdoorMaterial(scene, kind);
    result.albedoColor = Color3.FromHexString(color).toLinearSpace();
    result.metallic = metallic;
    result.roughness = roughness;
    materials.set(kind, result);
    return result;
  };
  for (const batch of batches.values()) {
    const artifact = artifacts.get(batch.artifactId)!;
    let state = states.get(artifact.id);
    if (!state) {
      const bound = bounds.get(artifact.id)!;
      const root = new TransformNode(
        `world-asset:outdoor:${artifact.id}`,
        scene,
      );
      root.position.set(artifact.x, bound.minY, artifact.z);
      root.metadata = {
        worldAsset: true,
        key: `outdoor:${artifact.id}`,
        kind: artifact.kind,
        sourceId: artifact.osmId || artifact.id,
        sourceType: artifact.osmType,
        sourceUrl: artifact.source,
        sourcePack: "outdoor-artifacts",
        artifactId: artifact.id,
        sourceOrigin: { x: artifact.x, y: bound.minY, z: artifact.z },
        provenance: artifact,
      };
      state = {
        root,
        radius: Math.sqrt(bound.radiusSquared),
        proxyRadius: Math.hypot(bound.maxX, bound.maxZ),
        skyline: artifact.kind === "tower",
        visible: true,
        detail: false,
        farActive: compact,
        both: [],
        near: [],
        far: [],
        bothTriangles: 0,
        nearTriangles: 0,
        farTriangles: 0,
      };
      states.set(artifact.id, state);
    }
    const positions = new Float32Array(batch.vertices * 3);
    const normals = new Float32Array(batch.vertices * 3);
    const uvs = new Float32Array(batch.vertices * 2);
    const indices =
      batch.vertices > 65535
        ? new Uint32Array(batch.indices)
        : new Uint16Array(batch.indices);
    let vertexOffset = 0,
      indexOffset = 0;
    const shared = batch.ranges ? (palette ??= createOutdoorPalette(scene, SURFACES)) : undefined;
    const uvs2 = shared && new Float32Array(batch.vertices * 2);
    for (const part of batch.parts) {
      for (let i = 0; i < part.positions.length; i += 3) {
        const destination = vertexOffset * 3 + i;
        positions[destination] = part.positions[i] - state.root.position.x;
        positions[destination + 1] =
          part.positions[i + 1] - state.root.position.y;
        positions[destination + 2] =
          part.positions[i + 2] - state.root.position.z;
      }
      normals.set(part.normals, vertexOffset * 3);
      uvs.set(part.uvs, vertexOffset * 2);
      for (const index of part.indices)
        indices[indexOffset++] = index + vertexOffset;
      if (uvs2 && shared) {
        const u = shared.u.get(part.material)!;
        for (let i = 0; i < part.uvs.length; i += 2) {
          uvs2[vertexOffset * 2 + i] = u;
          uvs2[vertexOffset * 2 + i + 1] = 0.5;
        }
      }
      vertexOffset += part.positions.length / 3;
    }
    const mesh = new Mesh(
      `outdoor-artifact:${artifact.id}:${shared ? "palette" : batch.material}:${batch.lod}`,
      scene,
    );
    const data = new VertexData();
    Object.assign(data, { positions, normals, uvs, indices });
    if (uvs2) data.uvs2 = uvs2;
    data.applyToMesh(mesh);
    mesh.parent = state.root;
    mesh.sideOrientation = 1;
    mesh.material = shared?.material ?? material(batch.material);
    mesh.isPickable = false;
    mesh.receiveShadows = true;
    mesh.metadata = {
      sourcePack: "outdoor-artifacts",
      assetKey: state.root.metadata.key,
      artifactId: artifact.id,
      artifactKind: artifact.kind,
      sourceId: artifact.osmId || artifact.id,
      source: artifact.source,
      provenance: artifact,
      lod: batch.lod,
      depthCaster: "opaque",
    };
    mesh.computeWorldMatrix(true);
    if (batch.ranges) {
      mesh.metadata.paletteSurfaces = batch.ranges.map(r => r.kind);
      partitionStaticPalette(mesh, batch.ranges.map(r => r.count));
    }
    if (compact && artifact.kind === "fence") {
      chunkStaticMesh(mesh, OUTDOOR_FENCE_CHUNK_METRES);
      if (combine) enableStaticOpaqueRanges(mesh);
    }
    state[batch.lod].push(mesh);
    if (batch.lod === "near") state.nearTriangles += batch.indices / 3;
    else if (batch.lod === "far") state.farTriangles += batch.indices / 3;
    else state.bothTriangles += batch.indices / 3;
    mesh.setEnabled(batch.lod === (compact ? "far" : "both"));
    meshes.push(mesh);
  }
  const objects = [...states.values()];
  const assetRoots = objects.map((state) => state.root);
  const stats = {
    ...plan.stats,
    meshes: meshes.length,
    materials: materials.size + (palette ? 1 : 0),
    nearTriangles: objects.reduce(
      (sum, state) => sum + state.bothTriangles + state.nearTriangles,
      0,
    ),
    farTriangles: objects.reduce((sum, state) => sum + (compact ? state.farTriangles : state.bothTriangles), 0),
    visibleArtifacts: objects.length,
    detailArtifacts: 0,
    enabledMeshes: objects.reduce((sum, state) => sum + (compact ? state.far.length : state.both.length), 0),
    enabledTriangles: objects.reduce(
      (sum, state) => sum + (compact ? state.farTriangles : state.bothTriangles),
      0,
    ),
    detail: false,
  };
  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    scene.onDisposeObservable.removeCallback(dispose);
    for (const mesh of meshes) mesh.dispose();
    for (const root of assetRoots) root.dispose();
    for (const value of materials.values()) value.dispose(false, false);
    materials.clear();
    palette?.dispose();
    palette = undefined;
    stats.visibleArtifacts =
      stats.detailArtifacts =
      stats.enabledMeshes =
      stats.enabledTriangles =
        0;
    stats.detail = false;
  }
  scene.onDisposeObservable.addOnce(dispose);
  return {
    plan,
    meshes,
    assetRoots,
    stats,
    update(x: number, z: number, quality: RenderQuality = "low") {
      if (disposed || !Number.isFinite(x) || !Number.isFinite(z)) return;
      const detailRange = renderBudget(quality).architectureDetailMetres;
      const range = detailRange * 3 + 40;
      let visibleArtifacts = 0,
        detailArtifacts = 0,
        enabledMeshes = 0,
        enabledTriangles = 0;
      const activeCamera = compact ? scene.activeCamera : undefined;
      if (activeCamera?.parent) activeCamera.getViewMatrix();
      const camera = activeCamera?.parent ? activeCamera.globalPosition : activeCamera?.position;
      // One allocation-free pass; mesh traversal happens only on a transition.
      // Tower silhouette remains eligible even beyond the walkable campus.
      for (const state of objects) {
        const dx = x - state.root.position.x,
          dz = z - state.root.position.z;
        const distanceSquared = dx * dx + dz * dz;
        const scale = Math.max(Math.abs(state.root.scaling.x), Math.abs(state.root.scaling.z));
        const radius = state.radius * scale;
        const visibleRange = range + radius + (state.visible ? 12 : 0);
        const visible =
          compact || state.skyline || distanceSquared < visibleRange * visibleRange;
        const proxyRange = OUTDOOR_PROXY_DISTANCE_METRES + state.proxyRadius * scale + (state.farActive ? 0 : 8);
        const cameraSquared = camera
          ? (camera.x - state.root.position.x) ** 2 + (camera.z - state.root.position.z) ** 2
          : distanceSquared;
        const far = compact && Math.min(distanceSquared, cameraSquared) >= proxyRange * proxyRange;
        const nearRange = detailRange + radius + (state.detail ? 8 : 0);
        const detail =
          visible &&
          !far && state.near.length > 0 &&
          distanceSquared < nearRange * nearRange;
        if (visible !== state.visible) {
          state.root.setEnabled(visible);
          state.visible = visible;
        }
        if (far !== state.farActive) {
          if (far) {
            for (const mesh of state.both) mesh.setEnabled(false);
            for (const mesh of state.near) mesh.setEnabled(false);
            for (const mesh of state.far) mesh.setEnabled(true);
          } else {
            for (const mesh of state.far) mesh.setEnabled(false);
            for (const mesh of state.both) mesh.setEnabled(true);
          }
          state.farActive = far;
        }
        if (detail !== state.detail) {
          for (const mesh of state.near) mesh.setEnabled(detail);
          state.detail = detail;
        }
        if (visible) {
          visibleArtifacts++;
          if (far) {
            enabledMeshes += state.far.length;
            enabledTriangles += state.farTriangles;
            continue;
          }
          enabledMeshes += state.both.length;
          enabledTriangles += state.bothTriangles;
          if (detail) {
            detailArtifacts++;
            enabledMeshes += state.near.length;
            enabledTriangles += state.nearTriangles;
          }
        }
      }
      stats.visibleArtifacts = visibleArtifacts;
      stats.detailArtifacts = detailArtifacts;
      stats.enabledMeshes = enabledMeshes;
      stats.enabledTriangles = enabledTriangles;
      stats.detail = detailArtifacts > 0;
    },
    dispose,
  };
}

export type OutdoorArtifactsController = ReturnType<
  typeof createOutdoorArtifacts
>;
