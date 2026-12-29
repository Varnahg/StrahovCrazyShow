import { Camera } from "@babylonjs/core/Cameras/camera";
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo";
import { Material } from "@babylonjs/core/Materials/material";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Scene } from "@babylonjs/core/scene";
import { orderCadPlanes, type CadPlaneOrder } from "./cad-plane-order";
import type { CadGeometryBudget } from "./cad-geometry-budget";

type Axis = "x" | "z";

/** CCW, right-handed source triangles. A slanted or degenerate face always
 * remains in the middle interval, even if it is almost parallel to an axis. */
function organize(mesh: Mesh): CadPlaneOrder | undefined {
  const positions = mesh.getVerticesData("position"), indices = mesh.getIndices();
  if (!positions || !indices || !indices.length || indices.length % 3) return;
  const directions = new Int8Array(indices.length / 3);
  let acrossX = 0, acrossZ = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1];
    const uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1];
    const vz = positions[c + 2] - positions[a + 2];
    if (ux === 0 && vx === 0) {
      directions[i / 3] = Math.sign(uy * vz - uz * vy);
      if (directions[i / 3]) acrossX++;
    } else if (uz === 0 && vz === 0) {
      directions[i / 3] = 2 * Math.sign(ux * vy - uy * vx);
      if (directions[i / 3]) acrossZ++;
    }
  }
  if (!acrossX && !acrossZ) return;
  const axis: Axis = acrossX > acrossZ ? "x" : "z";
  const code = axis === "x" ? 1 : 2;
  const ordered = indices instanceof Uint16Array ? new Uint16Array(indices.length) : new Uint32Array(indices.length);
  let start = 0, end = indices.length;
  for (const dir of directions) {
    if (dir === -code) start += 3;
    if (dir === code) end -= 3;
  }
  let negative = 0, middle = start, positive = end;
  for (let i = 0; i < indices.length; i += 3) {
    const direction = directions[i / 3];
    let dest: number;
    if (direction === -code) { dest = negative; negative += 3; }
    else if (direction === code) { dest = positive; positive += 3; }
    else { dest = middle; middle += 3; }
    ordered[dest] = indices[i];
    ordered[dest + 1] = indices[i + 1];
    ordered[dest + 2] = indices[i + 2];
  }
  mesh.setIndices(ordered);
  const box = mesh.getBoundingInfo().boundingBox;
  const low = box.minimum[axis] - .1, high = box.maximum[axis] + .1, full = indices.length;
  return (eye, from, to, out) => {
    if (from !== 0 || to !== full) return;
    if (eye[axis] > high) out.selectedStart = start;
    else if (eye[axis] < low) out.selectedEnd = end;
  };
}

type Interval = {
  sub: SubMesh; ordinal: number; originalStart: number; originalCount: number;
  selectedStart: number; selectedEnd: number;
};
type Owner = {
  mesh: Mesh; choose: CadPlaneOrder; intervals: Interval[];
  positions: ReturnType<Mesh["getVertexBuffer"]>; indices: ReturnType<Mesh["getIndices"]>;
};

function staticMesh(mesh: AbstractMesh): mesh is Mesh {
  return mesh instanceof Mesh && !mesh.isUnIndexed && mesh.subMeshes.length > 0 &&
    !mesh.hasInstances && !mesh.hasThinInstances && !mesh.skeleton && !mesh.morphTargetManager &&
    !!mesh.geometry && mesh.subMeshes.every(sub => sub.materialIndex === 0);
}

function movable(mesh: Mesh) {
  if (mesh.metadata?.cadDoorBatch) return true;
  for (let node: typeof mesh.parent = mesh; node; node = node.parent)
    if (node.metadata?.gltf?.extras?.doorId) return true;
  return false;
}

const filters = new WeakMap<Scene, ReturnType<typeof candidateFilter>>();

function localRangeTrial(location?: Pick<Location, "hostname" | "search">) {
  if (!location || !["127.0.0.1", "localhost", "[::1]"].includes(location.hostname)) return false;
  const flag = new URLSearchParams(location.search).getAll("portals62");
  return flag.length === 1 && flag[0] === "1";
}

/** Multiple independently loaded buildings may finish evaluation in any order.
 * The scene keeps one filter for empty ranges and distant indoor levels. */
export function createCadCandidateFilter(scene: Scene) {
  let filter = filters.get(scene);
  if (!filter) {
    filter = candidateFilter(scene);
    filters.set(scene, filter);
  }
  return filter;
}

function candidateFilter(scene: Scene) {
  const empty = new Set<SubMesh>();
  const none: ReturnType<Scene["getActiveSubMeshCandidates"]> = { data: [], length: 0 };
  let exclude: ((mesh: AbstractMesh) => boolean) | undefined;
  const filtered: ReturnType<Scene["getActiveSubMeshCandidates"]> = { data: [], length: 0 };
  const original = scene.getActiveSubMeshCandidates;
  const provide: Scene["getActiveSubMeshCandidates"] = mesh => {
    if (exclude?.(mesh)) return none;
    const source = original.call(scene, mesh);
    if (!empty.size || !mesh.metadata?.cadBuilding) return source;
    let length = 0;
    for (let i = 0; i < source.length; i++) {
      const sub = source.data[i];
      if (sub.indexCount || !empty.has(sub)) filtered.data[length++] = sub;
    }
    if (length === source.length) return source;
    // Babylon force-pushes a single candidate. A filtered multi-cell mesh
    // still needs its last remaining cell tested against the frustum.
    if (length === 1 && !scene.dispatchAllSubMeshesOfActiveMeshes && !scene.skipFrustumClipping &&
        !mesh.alwaysSelectAsActiveMesh && !mesh.hasInstances && !mesh.isAnInstance &&
        !filtered.data[0].isInFrustum(scene.frustumPlanes)) length = 0;
    filtered.length = length;
    return filtered;
  };
  const attach = () => {
    if (scene.getActiveSubMeshCandidates === original) scene.getActiveSubMeshCandidates = provide;
  };
  const detachIfIdle = () => {
    if (!exclude && !empty.size && scene.getActiveSubMeshCandidates === provide)
      scene.getActiveSubMeshCandidates = original;
  };
  return {
    excludeLevels(test: (mesh: AbstractMesh) => boolean) {
      if (exclude) return;
      attach();
      if (scene.getActiveSubMeshCandidates === provide) exclude = test;
    },
    restoreLevels(test: (mesh: AbstractMesh) => boolean) {
      if (exclude !== test) return;
      exclude = undefined;
      detachIfIdle();
    },
    omit(sub: SubMesh) {
      if (!empty.size) attach();
      empty.add(sub);
    },
    restore(sub: SubMesh) {
      if (!empty.delete(sub) || empty.size) return;
      detachIfIdle();
      filtered.data.length = filtered.length = 0;
    },
  };
}

/** All cameras and auxiliary passes retain the complete active floor.
 * Only the primary perspective draw uses the camera's narrower interval. */
export function installCadFacingRanges(
  scene: Scene, pivot: TransformNode, meshes: readonly AbstractMesh[], budget?: CadGeometryBudget,
) {
  const camera = scene.activeCamera, engine = scene.getEngine();
  if (!camera || !scene.useRightHandedSystem || engine.snapshotRendering ||
      (engine.isWebGPU && !engine.compatibilityMode)) return;
  const world = pivot.computeWorldMatrix(true).clone();
  if (world.determinant() <= 0) return;
  const inverse = world.clone().invert();
  const eye = Vector3.Zero();
  const owners: Owner[] = [];
  const cuts = new Map(budget?.ranges.map(r => [r.mesh, [r.exterior, r.landing]] as const));
  for (const mesh of meshes) {
    if (!staticMesh(mesh) || !mesh.computeWorldMatrix(true).equals(world)) continue;
    const users = mesh.geometry!.meshes;
    if (!budget) {
      if (mesh.subMeshes.length !== 1 || !mesh.subMeshes[0].IsGlobal || users.length !== 1) continue;
    } else {
      if (mesh.metadata?.cadEntrySlice || movable(mesh) || mesh.metadata?.cadPackedRange ||
          users.some(owner => !staticMesh(owner) || (owner !== mesh && !owner.metadata?.cadEntrySlice) ||
            !owner.computeWorldMatrix(true).equals(world) || !owner.material?.backFaceCulling ||
            !owner.material.cullBackFaces ||
            owner.material instanceof MultiMaterial || owner.material.needAlphaBlendingForMesh(owner))) continue;
    }
    const choose = budget ? orderCadPlanes(mesh, cuts.get(mesh) ?? []) : organize(mesh);
    if (!choose) continue;
    for (const owner of users) {
      const intervals = owner.subMeshes.map((sub, ordinal) => {
        // Restricting the range loses the implicit global bounding box.
        // Preserve the actual cell bounds for all partitioned submeshes.
        if (sub.IsGlobal) sub.setBoundingInfo(owner.getBoundingInfo());
        return { sub, ordinal, originalStart: 0, originalCount: 0, selectedStart: 0, selectedEnd: 0 };
      });
      owners.push({ mesh: owner, choose, intervals, positions: owner.getVertexBuffer("position"), indices: owner.getIndices() });
    }
  }
  if (!owners.length) return;
  // Only the two native, single-submesh exterior proxies. Portal slices and
  // floor prefixes belong to the full model and must keep their original path.
  const checkView = !budget && localRangeTrial(globalThis.location) &&
    owners.every(({ mesh }) => mesh.metadata?.cadRenderLod === "budget-exterior");
  const candidates = createCadCandidateFilter(scene);
  const active: Interval[] = [];
  let selectedFrame = -1;
  let published = false;
  const restore = () => {
    if (!published) return;
    for (const { sub, originalStart, originalCount, selectedStart, selectedEnd } of active) {
      if (selectedStart === selectedEnd) candidates.restore(sub);
      sub.indexStart = originalStart;
      sub.indexCount = originalCount;
    }
    published = false;
  };
  const reset = () => {
    restore();
    active.length = 0;
    selectedFrame = -1;
  };
  const publish = (evaluating: boolean) => {
    if (published) return;
    for (const item of active) {
      const { sub, selectedStart, selectedEnd } = item;
      item.originalStart = sub.indexStart;
      item.originalCount = sub.indexCount;
      sub.indexStart = selectedStart;
      sub.indexCount = selectedEnd - selectedStart;
      if (evaluating && !sub.indexCount) candidates.omit(sub);
    }
    published = true;
  };
  const select = () => {
    reset();
    if (scene.activeCamera !== camera || camera.mode !== Camera.PERSPECTIVE_CAMERA ||
        engine.currentRenderPassId !== camera.renderPassId || scene._mirroredCameraPosition ||
        !pivot.isEnabled() || !pivot.computeWorldMatrix().equals(world) ||
        engine.snapshotRendering || (engine.isWebGPU && !engine.compatibilityMode)) return;
    Vector3.TransformCoordinatesToRef(camera.globalPosition, inverse, eye);
    const planes = checkView && !scene.skipFrustumClipping && !scene.dispatchAllSubMeshesOfActiveMeshes &&
      !(scene.customLODSelector as Scene["customLODSelector"] | undefined) && !camera.parent && !camera.isRigCamera
      ? scene.frustumPlanes : undefined;
    for (const { mesh, choose, intervals, positions, indices } of owners) {
      if (mesh.isDisposed() || !mesh.isEnabled() || mesh.isUnIndexed ||
          mesh.getIndices() !== indices || mesh.getVertexBuffer("position") !== positions ||
          !mesh.computeWorldMatrix().equals(world)) continue;
      // Same live sphere as Babylon's STANDARD / BOUNDINGSPHERE_ONLY test.
      // Do not call Mesh.isInFrustum here: it can initiate delayed loading.
      // This skips range publication only, never scene or shadow selection.
      if (planes?.length === 6 && !mesh.alwaysSelectAsActiveMesh && !mesh.hasLODLevels &&
          mesh.isInFrustum === Mesh.prototype.isInFrustum &&
          (mesh.cullingStrategy === Mesh.CULLINGSTRATEGY_STANDARD ||
           mesh.cullingStrategy === Mesh.CULLINGSTRATEGY_BOUNDINGSPHERE_ONLY)) {
        const info = mesh.getBoundingInfo();
        if (info.isInFrustum === BoundingInfo.prototype.isInFrustum &&
            !info.boundingSphere.isInFrustum(planes)) continue;
      }
      const material = mesh.getMaterialForRenderPass(camera.renderPassId) ?? mesh.material;
      if (!material?.backFaceCulling || !material.cullBackFaces || material instanceof MultiMaterial ||
          (material.sideOrientation ?? mesh.sideOrientation) !== Material.CounterClockWiseSideOrientation ||
          mesh._getRenderingFillMode(material.fillMode) !== Material.TriangleFillMode ||
          mesh.hasInstances || mesh.hasThinInstances || mesh.skeleton || mesh.morphTargetManager) continue;
      for (const item of intervals) {
        const { sub, ordinal } = item;
        if (mesh.subMeshes[ordinal] !== sub || !sub.indexCount) continue;
        const start = sub.indexStart, end = start + sub.indexCount;
        item.selectedStart = start;
        item.selectedEnd = end;
        choose(eye, start, end, item);
        if (item.selectedStart !== start || item.selectedEnd !== end) active.push(item);
      }
    }
    selectedFrame = scene.getFrameId();
    publish(true);
  };
  const frame = scene.onBeforeRenderObservable.add(reset);
  const before = scene.onBeforeActiveMeshesEvaluationObservable.add(select);
  const after = scene.onAfterActiveMeshesEvaluationObservable.add(restore);
  // Use exactly the range already charged by the budget. A material change
  // between the two callbacks must not increase this frame's geometry.
  const draw = scene.onBeforeDrawPhaseObservable.add(() => {
    if (scene.activeCamera === camera && selectedFrame === scene.getFrameId() &&
        engine.currentRenderPassId === camera.renderPassId) publish(false);
  });
  const drawn = scene.onAfterDrawPhaseObservable.add(reset);
  return {
    // A thrown draw skips Babylon's after-draw notification. Unwind that
    // publication before the floor controller writes a new active prefix.
    restoreInterrupted() {
      if (published) reset();
    },
    dispose() {
      reset();
      scene.onBeforeRenderObservable.remove(frame);
      scene.onBeforeActiveMeshesEvaluationObservable.remove(before);
      scene.onAfterActiveMeshesEvaluationObservable.remove(after);
      scene.onBeforeDrawPhaseObservable.remove(draw);
      scene.onAfterDrawPhaseObservable.remove(drawn);
    },
  };
}
