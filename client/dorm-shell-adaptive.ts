import { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import type { Scene } from "@babylonjs/core/scene";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";

// QA only, Babylon 9.40. One pass-local native batch per repeated run.
// The original meshes stay in every selection, receiver and shadow list.
class DormBatch extends Mesh {
  readonly members: Mesh[] = [];
  used = 0;
  detach?: () => void;

  override _getInstancesRenderList(index: number, replacement = false) {
    const batch = super._getInstancesRenderList(index, replacement);
    if (!replacement && index === 0 && this.members.length >= 2) {
      batch.renderSelf[index] = false;
      // The pinned opaque path consumes getWorldMatrix only. No previous
      // transforms, custom instance attributes or alpha sorting are permitted.
      batch.visibleInstances[index] = this.members as unknown as InstancedMesh[];
      batch.hardwareInstancedRendering[index] = true;
    }
    return batch;
  }
}

function eligible(mesh: Mesh, sub: SubMesh, pass: number, first: Mesh) {
  const mat = mesh.material;
  const tag = mesh.metadata;
  if (mesh.getClassName() !== "Mesh" || mesh.isDisposed() || !mesh.isEnabled() || !mesh.isVisible ||
      !mesh.geometry || mesh.geometry !== first.geometry || mesh.skeleton || mesh.morphTargetManager ||
      mesh.isUnIndexed || mesh.hasThinInstances || mesh.hasInstances || mesh.hasLODLevels ||
      mesh.getMaterialForRenderPass(pass) || mesh.visibility !== 1 || mesh.billboardMode ||
      mesh.alwaysSelectAsActiveMesh || mesh.actionManager || mesh.renderOutline || mesh.renderOverlay ||
      mesh.overrideRenderingFillMode != null || mesh.forcedInstanceCount || mesh.occlusionType ||
      mesh.subMeshes.length !== 1 || mesh.subMeshes[0] !== sub || sub.getMesh() !== mesh ||
      sub.indexStart || sub.materialIndex || sub.indexCount !== mesh.getTotalIndices() ||
      !tag || tag.cadSourceBuilding !== "b06" || tag.cadRenderLod !== "budget-exterior" ||
      tag.cadDoorBatch || tag.cadEntrySlice || tag.cadEntryDoors ||
      tag.cadSourceName !== first.metadata.cadSourceName || !tag.cadSourceName ||
      tag.gltf?.extras?.role === "window-glass" ||
      !(mat instanceof PBRMaterial) || mat !== first.material || mat.metadata?.cadOpaqueGlass ||
      mat.separateCullingPass || mat.needDepthPrePass || mat.fillMode || mat.useVertexPulling ||
      mat.needAlphaTestingForMesh(mesh) || mat.needAlphaBlendingForMesh(mesh) ||
      mesh.sideOrientation !== first.sideOrientation || mesh.receiveShadows !== first.receiveShadows ||
      mesh.applyFog !== first.applyFog || mesh.useVertexColors !== first.useVertexColors ||
      mesh.hasVertexAlpha !== first.hasVertexAlpha || mesh.layerMask !== first.layerMask ||
      !(mesh._getWorldMatrixDeterminant() > 0) ||
      mesh.onBeforeRenderObservable.hasObservers() || mesh.onAfterRenderObservable.hasObservers()) return false;
  return true;
}

type Span = { at: number; subs: SubMesh[] };
const sameLights = (a: Mesh, b: Mesh) => {
  const x = a.lightSources, y = b.lightSources;
  if (x.length !== y.length) return false;
  for (let j = 0; j < x.length; j++) if (x[j] !== y[j]) return false;
  return true;
};

export function createDormBatches(scene: Scene) {
  const engine = scene.getEngine();
  const spans: Span[] = [], shortened: SubMesh[] = [];
  const batches = new Map<Mesh["geometry"], DormBatch>();
  let planned = false, epoch = 0;
  const release = () => {
    planned = false;
    spans.length = shortened.length = 0;
    for (const mesh of batches.values()) {
      mesh.detach?.();
      mesh.members.length = 0;
      mesh.dispose(false, false);
    }
    batches.clear();
  };
  const dispose = scene.onDisposeObservable.addOnce(release);
  const close = () => { scene.onDisposeObservable.remove(dispose); release(); };

  function plan(queue: SubMesh[]) {
    spans.length = 0;
    for (let i = 0; i + 1 < queue.length; i++) {
      const first = queue[i].getRenderingMesh();
      const tag = first.metadata;
      if (tag?.cadSourceBuilding !== "b06" || tag.cadRenderLod !== "budget-exterior" ||
          tag.cadDoorBatch || !first.geometry || first.material?.metadata?.cadOpaqueGlass) continue;
      let end = i + 1;
      while (end < queue.length) {
        const part = queue[end].getRenderingMesh();
        if (part.geometry !== first.geometry || part.material !== first.material ||
            part.metadata?.cadSourceBuilding !== "b06" || part.metadata?.cadSourceName !== tag.cadSourceName) break;
        end++;
      }
      if (end > i + 1) {
        spans.push({ at: i, subs: queue.slice(i, end) });
        i = end - 1;
      }
    }
    planned = true;
  }

  function batchFor(span: Span, pass: number) {
    const first = span.subs[0].getRenderingMesh();
    const geometry = first.geometry;
    if (!geometry || span.subs.length > 8) return;
    for (const sub of span.subs) {
      const mesh = sub.getRenderingMesh();
      if (!eligible(mesh, sub, pass, first) || !sameLights(mesh, first)) return;
    }
    let alias = batches.get(geometry);
    if (!alias) {
      alias = scene._executeWithBlockedEntityCollection(true,
        () => new DormBatch("dorm batch " + first.name, scene));
      batches.set(geometry, alias);
      // The CAD controller can be disposed before its scene. Its meshes own
      // the lifetime of the auxiliary draw, not the shared Geometry object.
      const current = alias;
      const observer = first.onDisposeObservable.addOnce(() => {
        planned = false;
        spans.length = shortened.length = current.members.length = 0;
        batches.delete(geometry);
        current.detach = undefined;
        current.dispose(false, false);
      });
      alias.detach = () => first.onDisposeObservable.remove(observer);
      alias.setEnabled(false);
      alias.isPickable = alias.isVisible = false;
      alias.doNotSyncBoundingInfo = true;
      geometry.applyToMesh(alias);
      alias.material = first.material;
      alias.sideOrientation = first.sideOrientation;
      alias.receiveShadows = first.receiveShadows;
      alias.useVertexColors = first.useVertexColors;
      alias.hasVertexAlpha = first.hasVertexAlpha;
      alias.applyFog = first.applyFog;
      alias.layerMask = first.layerMask;
      alias.metadata = { ...first.metadata, shadowCaster: false, depthCaster: false, dormBatch: true };
      alias.computeWorldMatrix(true);
    }
    if (alias.used === epoch || alias.isDisposed() || alias.geometry !== geometry || alias.material !== first.material ||
        alias.metadata.cadSourceName !== first.metadata.cadSourceName || alias.subMeshes.length !== 1 ||
        alias.receiveShadows !== first.receiveShadows || alias.applyFog !== first.applyFog ||
        alias.sideOrientation !== first.sideOrientation || alias.layerMask !== first.layerMask ||
        alias.useVertexColors !== first.useVertexColors || alias.hasVertexAlpha !== first.hasVertexAlpha ||
        alias.getMaterialForRenderPass(pass)) return;
    // Not in scene.meshes, so the proxy cannot invalidate the light topology
    // and must follow the common selection (including order) of all members.
    if (!sameLights(alias, first)) {
      alias._lightSources.length = 0;
      for (const light of first.lightSources) alias._lightSources.push(light);
      alias._markSubMeshesAsLightDirty();
    }
    const sub = alias.subMeshes[0];
    if (sub.indexStart || sub.indexCount !== span.subs[0].indexCount ||
        !alias.material!.isReadyForSubMesh(alias, sub, true) || !sub.effect?.isReady() ||
        sub.materialDefines?.isDirty !== false) return;
    alias.members.length = 0;
    for (const item of span.subs) alias.members.push(item.getRenderingMesh());
    alias.used = epoch;
    return sub;
  }

  function select(queue: SubMesh[], changed: boolean) {
    const camera = scene.activeCamera;
    if (!camera || camera.name !== "follow" || !engine.isWebGPU || !engine.compatibilityMode ||
        !engine.getCaps().instancedArrays || engine.snapshotRendering || scene.needsPreviousWorldMatrices ||
        scene.forcePointsCloud || scene.forceWireframe || scene._activeMeshesFrozen ||
        scene._isInIntermediateRendering() || engine.currentRenderPassId !== camera.renderPassId ||
        camera.outputRenderTarget || scene.isDisposed) {
      planned = false;
      return queue;
    }
    if (changed || !planned) plan(queue);
    if (!spans.length) return queue;
    epoch++;
    let read = 0, write = 0;
    const pass = engine.currentRenderPassId;
    for (const span of spans) {
      const { at, subs } = span;
      let valid = true;
      for (let j = 0; j < subs.length; j++) {
        if (queue[at+j] !== subs[j]) { valid = false; planned = false; break; }
      }
      if (!valid) continue;
      const sub = batchFor(span, pass);
      if (!sub) continue;
      while (read < at) shortened[write++] = queue[read++];
      shortened[write++] = sub;
      read += subs.length;
    }
    if (!read) return queue;
    while (read < queue.length) shortened[write++] = queue[read++];
    shortened.length = write;
    return shortened;
  }
  return { select, dispose: close };
}
