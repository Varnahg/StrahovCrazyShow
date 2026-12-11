import { Camera } from "@babylonjs/core/Cameras/camera";
import { Constants } from "@babylonjs/core/Engines/constants";
import { Material } from "@babylonjs/core/Materials/material";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Geometry } from "@babylonjs/core/Meshes/geometry";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import type { Scene } from "@babylonjs/core/scene";
import { staticChunkSource } from "./static-submesh-chunks";

type Role = "terrain" | "grass" | "asphalt";
type Compare = (a: SubMesh, b: SubMesh) => number;
type Source = NonNullable<ReturnType<typeof staticChunkSource>>;
type Owner = {
  mesh: Mesh;
  geometry: Geometry;
  indices: ReturnType<Geometry["getIndexBuffer"]>;
  positions: ReturnType<Geometry["getVertexBuffer"]>;
  chunks: Source;
  original: Material;
  side: number;
  backFaceCulling: boolean;
  materialSide: number | null;
};
type Sources = Record<Role, Owner[]>;
const registries = new WeakMap<Scene, Sources>();
const sourceMaterials = new WeakMap<Material, { converted?: PBRMaterial }>();

/** Called only by the three geometry producers, after baking world-space data. */
export function registerDrapedGround(mesh: Mesh, role: Role) {
  const scene = mesh.getScene();
  const engine = scene.getEngine();
  const chunks = staticChunkSource(mesh), geometry = mesh.geometry, material = mesh.material;
  if (!engine.isWebGPU || !chunks || !geometry || !material) return;
  let sources = registries.get(scene);
  if (!sources) {
    sources = { terrain: [], grass: [], asphalt: [] };
    registries.set(scene, sources);
  }
  const owners = sources[role];
  if (owners.some(owner => owner.mesh === mesh)) return;
  const owner: Owner = {mesh, geometry, chunks, original:material, side:mesh.sideOrientation,
    backFaceCulling:material.backFaceCulling, materialSide:material.sideOrientation,
    indices:geometry.getIndexBuffer(), positions:geometry.getVertexBuffer("position")};
  owners.push(owner);
  if (!sourceMaterials.has(material)) sourceMaterials.set(material, {});
  mesh.onDisposeObservable.addOnce(() => {
    owners.splice(owners.indexOf(owner), 1);
    if (!sources.terrain.length && !sources.grass.length && !sources.asphalt.length) registries.delete(scene);
  });
}

/** Provenance from the normal SurfaceMaterialPack conversion. A clone or
 * another mesh's material cannot substitute for this producer's PBR owner. */
export function registerDrapedGroundMaterial(original: StandardMaterial, converted: PBRMaterial) {
  const record = sourceMaterials.get(original);
  if (record) record.converted = converted;
}

function eligible(owner: Owner, bias: number, pass: number) {
  const {mesh, geometry} = owner;
  const material = sourceMaterials.get(owner.original)?.converted;
  const p = mesh.position, r = mesh.rotation, s = mesh.scaling, q = mesh.rotationQuaternion;
  if (!material || mesh.material !== material || mesh.getMaterialForRenderPass(pass) ||
      mesh.geometry !== geometry || !owner.indices || geometry.getIndexBuffer() !== owner.indices ||
      !owner.positions || geometry.getVertexBuffer("position") !== owner.positions || owner.positions.isUpdatable() ||
      staticChunkSource(mesh) !== owner.chunks || mesh.subMeshes.length !== owner.chunks.ranges.length ||
      mesh.parent || !mesh.isWorldMatrixFrozen || p.x !== 0 || p.y !== 0 || p.z !== 0 ||
      r.x !== 0 || r.y !== 0 || r.z !== 0 || s.x !== 1 || s.y !== 1 || s.z !== 1 ||
      (q && (q.x !== 0 || q.y !== 0 || q.z !== 0 || q.w !== 1)) || !mesh.getWorldMatrix().isIdentity() ||
      mesh.billboardMode || mesh.infiniteDistance || mesh.sideOrientation !== owner.side ||
      mesh.renderingGroupId !== 0 || !mesh.isEnabled() || !mesh.isVisible || mesh.visibility !== 1 ||
      mesh.hasVertexAlpha || mesh.isUnIndexed || mesh.hasInstances || mesh.hasThinInstances || mesh.forcedInstanceCount ||
      mesh.skeleton || mesh.morphTargetManager || mesh.occlusionType || mesh.getLODLevels().length ||
      mesh.renderOverlay || mesh.renderOutline || mesh.overrideRenderingFillMode != null) return false;
  return !Object.hasOwn(material, "isReadyForSubMesh") && material.alpha === 1 &&
    !material.needAlphaBlendingForMesh(mesh) && !material.needAlphaTestingForMesh(mesh) &&
    material.fillMode === Material.TriangleFillMode && !material.separateCullingPass &&
    !material.needDepthPrePass && !material.disableDepthWrite && !material.forceDepthWrite && !material.disableColorWrite &&
    material.depthFunction === 0 && !material.stencil.enabled && !material.useLogarithmicDepth &&
    material.zOffset === bias && material.zOffsetUnits === bias &&
    material.backFaceCulling === owner.backFaceCulling && material.sideOrientation === owner.materialSide;
}

/** Native sorting already groups a single-material mesh by its index ranges.
 * The first source range is also a lower bound when it is outside the frustum. */
function lowerBound(sorted: SubMesh[], probe: SubMesh, compare: Compare) {
  let low = 0, high = sorted.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (compare(sorted[mid], probe) < 0) low = mid + 1;
    else high = mid;
  }
  return low;
}

function blockEnd(sorted: SubMesh[], start: number, owner: Owner) {
  let i = start, previousEnd = -1;
  while (i < sorted.length && sorted[i].getRenderingMesh() === owner.mesh) {
    const sub = sorted[i], range = owner.chunks.ranges[sub._id];
    if (sub.getMesh() !== owner.mesh || sub.materialIndex !== 0 || owner.mesh.subMeshes[sub._id] !== sub ||
        !range || range.indexStart !== sub.indexStart || range.indexCount !== sub.indexCount ||
        sub.indexStart < previousEnd || !sub.effect?.isReady() || sub.materialDefines?.isDirty !== false) return -1;
    previousEnd = sub.indexStart + sub.indexCount;
    i++;
  }
  return i;
}

function reverse(items: SubMesh[], first: number, end: number) {
  for (let last = end - 1; first < last; first++, last--) {
    const value = items[first]; items[first] = items[last]; items[last] = value;
  }
}

export function createDrapedGroundOrder(scene: Scene, compare: Compare) {
  const engine = scene.getEngine();
  return function prepareDrapedTerrainOrder(this: unknown, sorted: SubMesh[], camera: Camera | null) {
    if (this !== compare || !camera || scene.activeCamera !== camera || engine.currentRenderPassId !== camera.renderPassId ||
        !engine.isWebGPU || engine.snapshotRendering || engine.useReverseDepthBuffer ||
        camera.outputRenderTarget || camera.cameraRigMode !== Camera.RIG_MODE_NONE || camera.mode !== Camera.PERSPECTIVE_CAMERA ||
        camera.minZ !== .08 || camera.maxZ !== 1100 || !scene.useRightHandedSystem || scene._isInIntermediateRendering() ||
        scene._activeMeshesFrozen || scene._activeMeshesFrozenButKeepClipping || scene.forceWireframe || scene.forcePointsCloud ||
        !engine.getDepthBuffer() || !engine.getDepthWrite() || engine.getDepthFunction() !== Constants.LEQUAL ||
        !engine.getColorWrite() || engine.getStencilBuffer() || sorted.length < 2) return;
    const sources = registries.get(scene);
    if (!sources || sources.terrain.length !== 1 || sources.grass.length !== 1 || sources.asphalt.length !== 1) return;
    const terrain = sources.terrain[0], grass = sources.grass[0], asphalt = sources.asphalt[0];
    const first = terrain.mesh.subMeshes[0];
    if (!first) return;
    const begin = lowerBound(sorted, first, compare);
    if (sorted[begin]?.getRenderingMesh() !== terrain.mesh || !eligible(terrain,0,camera.renderPassId)) return;
    const middle = blockEnd(sorted, begin, terrain);
    if (middle < 0 || middle === sorted.length) return;
    let roadStart = middle;
    if (sorted[middle].getRenderingMesh() === grass.mesh) {
      if (!eligible(grass,-1,camera.renderPassId)) return;
      roadStart = blockEnd(sorted, middle, grass);
    }
    if (roadStart < 0 || sorted[roadStart]?.getRenderingMesh() !== asphalt.mesh || !eligible(asphalt,-2,camera.renderPassId)) return;
    const end = blockEnd(sorted, roadStart, asphalt);
    if (end < 0) return;
    // Rotate complete native submesh references, without retaining the queue
    // or allocating scratch storage. Both blocks preserve their exact order.
    reverse(sorted, begin, middle);
    reverse(sorted, middle, end);
    reverse(sorted, begin, end);
  };
}
