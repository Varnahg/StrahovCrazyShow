import { Constants } from "@babylonjs/core/Engines/constants";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Node } from "@babylonjs/core/node";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import type { Scene } from "@babylonjs/core/scene";
import { MAIN_SCENE_TRIANGLE_LIMIT } from "../shared/render-quality";
import { readNativeLod } from "./opaque-sort";
import { framePriority, NearView } from "./frame-priority";
import { createPragueWebGL } from "./prague-webgl";
import { StaticRangeSelection, staticRangeRequested } from "./static-range-selection";

type Candidates = ReturnType<Scene["getActiveMeshCandidates"]>;
type Trees = { readonly minimumTreeTriangles: number; setTreeTriangleLimit(limit: number): void };
type ObjectCost = {
  root: Node;
  triangles: number;
  detail: number;
  distance: number;
  priority: number;
};

/** Match the native main camera's frustum, instance and submesh decisions.
 * A depth prepass never increases the color cost. Readiness can only reduce it. */
function visibleCost(mesh: AbstractMesh, scene: Scene, camera: Camera) {
  if (!mesh.isVisible || mesh.visibility <= 0 || !mesh.isEnabled() || mesh.isBlocked ||
      !(mesh.layerMask & camera.layerMask) || mesh.scaling.hasAZeroComponent) return 0;
  mesh.computeWorldMatrix();
  const all = scene.skipFrustumClipping || mesh.alwaysSelectAsActiveMesh;
  if (!all && !mesh.isInFrustum(scene.frustumPlanes)) return 0;
  const source = mesh instanceof InstancedMesh ? mesh.sourceMesh : mesh;
  const selected = source instanceof Mesh && source.hasLODLevels
    ? readNativeLod(source, camera, mesh.getBoundingInfo().boundingSphere)
    : source;
  return selectedCost(mesh, selected, scene, camera, all, source);
}

function selectedCost(mesh: AbstractMesh, selected: AbstractMesh | null, scene: Scene, camera: Camera,
  all = scene.skipFrustumClipping || mesh.alwaysSelectAsActiveMesh,
  source = mesh instanceof InstancedMesh ? mesh.sourceMesh : mesh) {
  // Babylon renders a mirrored instance through its own original submeshes
  // when its world determinant differs in sign from the chosen master.
  if (selected && mesh instanceof InstancedMesh && selected !== source &&
      (selected._getWorldMatrixDeterminant() >= 0) !== (mesh._getWorldMatrixDeterminant() >= 0))
    selected = source;
  if (!selected?.subMeshes?.length) return 0;
  const whole = all || mesh.isAnInstance || mesh.hasInstances ||
    scene.dispatchAllSubMeshesOfActiveMeshes || selected.subMeshes.length === 1;
  const indexed = !(selected instanceof Mesh && selected.isUnIndexed);
  const passMaterial = selected.getMaterialForRenderPass(camera.renderPassId) ?? selected.material;
  const overrideMode = selected instanceof Mesh ? selected.overrideRenderingFillMode : null;
  let triangles = 0;
  for (const sub of selected.subMeshes) {
    if (!whole && !sub.isInFrustum(scene.frustumPlanes)) continue;
    const material = passMaterial instanceof MultiMaterial ? passMaterial.subMaterials[sub.materialIndex] : passMaterial;
    const count = indexed ? sub.indexCount : sub.verticesCount;
    const mode = overrideMode ?? material?.fillMode;
    const primitives = mode === Constants.MATERIAL_TriangleStripDrawMode ||
      mode === Constants.MATERIAL_TriangleFanDrawMode ? Math.max(0, count - 2) : Math.floor(count / 3);
    triangles += primitives * (material?.separateCullingPass && !material.backFaceCulling ? 2 : 1);
  }
  if (selected instanceof Mesh) {
    if (selected.forcedInstanceCount) return triangles * selected.forcedInstanceCount;
    if (selected.hasThinInstances) return triangles * selected.thinInstanceCount;
    // Babylon 9.30 exposes this count as a setter only. It also consumes
    // the stored count for a regular (non-thin) draw of the source.
    if (selected === mesh && selected._instanceDataStorage.overridenInstanceCount)
      return triangles * selected._instanceDataStorage.overridenInstanceCount;
  }
  return triangles;
}

function owner(mesh: AbstractMesh): Node {
  let node: Node = mesh;
  while (node.parent) {
    if (node.metadata?.worldAsset || node.metadata?.kind === "vehicle" ||
        node.metadata?.sourceTreeId) break;
    node = node.parent;
  }
  return node;
}

function priority(mesh: AbstractMesh) {
  if (mesh.metadata?.cadBuilding || mesh.metadata?.vegetation === "mapped-surface" ||
      mesh.name === "source-dmr5g-terrain" || mesh.name.startsWith("mapped-surfaces:") ||
      mesh.alwaysSelectAsActiveMesh || mesh.infiniteDistance) return 0;
  return 1;
}

function additiveDetail(mesh: AbstractMesh) {
  const tag = mesh.metadata;
  return tag?.lod === "near" &&
    (tag.sourcePack === "outdoor-artifacts" || tag.sourcePack === "campus-exterior");
}

/** Own only the main-camera candidate query. The original source is still
 * authoritative for shadows, auxiliary cameras and future scene edits. */
export class SceneObjectBudget {
  private readonly prague?: Mesh;
  readonly stats = { estimatedTriangles: 0, treeLimit: 95_000, reducedDetails: 0, distanceLimitedObjects: 0, nearestLimitedMetres: 0 };
  private readonly original: Scene["getActiveMeshCandidates"];
  private readonly near?: Pick<NearView, "select" | "release">;
  private readonly result: Candidates = { data: [], length: 0 };
  private readonly costs = new Map<Node, ObjectCost>();
  private readonly omitted = new Set<Node>();
  private readonly reduced = new Set<Node>();
  private readonly before;
  private readonly after;
  private readonly teardown;
  private evaluating = false;
  private disposed = false;
  private staging = false;
  private pendingCost = 0;
  readonly pendingMeshes: AbstractMesh[] = [];
  readonly pendingLods: AbstractMesh[] = [];

  constructor(private readonly scene: Scene, private readonly camera: Camera,
    private readonly trees: () => Trees | undefined) {
    this.original = scene.getActiveMeshCandidates;
    if (framePriority(scene)) {
      this.near = staticRangeRequested(globalThis.location)
        ? new StaticRangeSelection(scene, camera)
        : new NearView(scene, camera);
    } else {
      this.prague = createPragueWebGL(scene, camera);
    }
    this.before = scene.onBeforeActiveMeshesEvaluationObservable.add(() => {
      this.evaluating = scene.activeCamera === camera && scene.getEngine().currentRenderPassId === camera.renderPassId;
    });
    this.after = scene.onAfterActiveMeshesEvaluationObservable.add(() => {
      this.evaluating = false;
      this.result.data.length = this.result.length = 0;
      this.near?.release();
    });
    // The pinned optional Scene adapter checks this exact provider. A
    // replacement provider or a regular Babylon build uses the original path.
    scene.getActiveMeshCandidates = Object.assign(this.provide, { scsBudget: this });
    this.teardown = scene.onDisposeObservable.addOnce(() => this.dispose());
  }

  beginSelection() {
    if (!this.evaluating || this.staging || this.disposed || (this.scene.customLODSelector as Scene["customLODSelector"] | undefined) ||
        this.scene.getActiveMeshCandidates !== this.provide || this.scene.activeCamera !== this.camera ||
        this.scene.getEngine().currentRenderPassId !== this.camera.renderPassId ||
        this.stats.treeLimit !== 95_000) return null;
    this.evaluating = false;
    const candidates = this.mainCandidates();
    this.staging = true;
    this.pendingCost = 0;
    return candidates;
  }

  stageVisible(mesh: AbstractMesh, lod: AbstractMesh) {
    this.pendingCost += selectedCost(mesh, lod, this.scene, this.camera);
    this.pendingMeshes.push(mesh);
    this.pendingLods.push(lod);
  }

  stageUnready(mesh: AbstractMesh) {
    // Keep the conservative charge even before a material can draw.
    this.pendingCost += visibleCost(mesh, this.scene, this.camera);
  }

  finishSelection(candidates: Candidates) {
    if (this.pendingCost <= MAIN_SCENE_TRIANGLE_LIMIT) {
      this.stats.estimatedTriangles = this.pendingCost;
      this.stats.reducedDetails = this.stats.distanceLimitedObjects = this.stats.nearestLimitedMetres = 0;
      return null;
    }
    // EnabledMeshCandidates reuses the array when a lower tree LOD is
    // enabled. Remember the original decisions before triggering that change.
    const prepared = new Map<AbstractMesh, AbstractMesh | null>();
    for (let i=0; i<candidates.length; i++) {
      const mesh = candidates.data[i];
      if (mesh.isEnabled()) prepared.set(mesh, null);
    }
    for (let i=0; i<this.pendingMeshes.length; i++) prepared.set(this.pendingMeshes[i], this.pendingLods[i]);
    const filtered = this.applyLimit(candidates);
    // The default Babylon provider can include both sides of an LOD swap.
    // Neither the old disabled mesh nor the newly enabled one can reuse a hit.
    for (const mesh of prepared.keys()) if (!mesh.isEnabled()) prepared.delete(mesh);
    return { prepared, filtered };
  }

  releaseSelection() {
    this.staging = false;
    this.near?.release();
    this.pendingMeshes.length = this.pendingLods.length = 0;
  }

  private mainCandidates() {
    const input=this.original.call(this.scene);
    return this.near?.select(input) ?? input;
  }

  private readonly provide = (): Candidates => {
    if (!this.evaluating || this.disposed) return this.original.call(this.scene);
    const candidates=this.mainCandidates();
    this.evaluating = false;
    return this.applyLimit(candidates);
  };

  private applyLimit(candidates: Candidates): Candidates {
    const trees = this.trees();
    let fixed = 0, treeCost = 0;
    for (let i = 0; i < candidates.length; i++) {
      const mesh = candidates.data[i];
      const cost = visibleCost(mesh, this.scene, this.camera);
      if (mesh.metadata?.treeBudgetVariant) treeCost += cost;
      else fixed += cost;
    }
    this.stats.reducedDetails = this.stats.distanceLimitedObjects = this.stats.nearestLimitedMetres = 0;
    if (trees && trees.minimumTreeTriangles > 0) {
      const available = MAIN_SCENE_TRIANGLE_LIMIT - fixed;
      let limit = this.stats.treeLimit;
      if (treeCost > available) limit = Math.max(trees.minimumTreeTriangles, Math.floor(available / 5000) * 5000);
      else if (limit < 95_000 && available >= limit + 10_000)
        limit = Math.min(95_000, Math.floor((available - 5000) / 5000) * 5000);
      if (limit !== this.stats.treeLimit) {
        trees.setTreeTriangleLimit(limit);
        this.stats.treeLimit = limit;
        candidates = this.mainCandidates();
        treeCost = 0;
        for (let i = 0; i < candidates.length; i++) {
          const mesh = candidates.data[i];
          if (mesh.metadata?.treeBudgetVariant) treeCost += visibleCost(mesh, this.scene, this.camera);
        }
      }
    }
    this.stats.estimatedTriangles = fixed + treeCost;
    if (this.stats.estimatedTriangles <= MAIN_SCENE_TRIANGLE_LIMIT) return candidates;
    return this.limitDistantObjects(candidates);
  }

  /** Exceptional pressure after LOD selection. Keep the terrain and structural
   * envelope first, then prefer complete nearby objects over distant detail. */
  private limitDistantObjects(candidates: Candidates) {
    this.costs.clear();
    this.omitted.clear();
    this.reduced.clear();
    const eye = this.camera.globalPosition;
    for (let i = 0; i < candidates.length; i++) {
      const mesh = candidates.data[i];
      const triangles = visibleCost(mesh, this.scene, this.camera);
      if (!triangles) continue;
      const root = owner(mesh);
      const sphere = mesh.getBoundingInfo().boundingSphere;
      const distance = Math.max(0, Math.hypot(sphere.centerWorld.x - eye.x,
        sphere.centerWorld.y - eye.y, sphere.centerWorld.z - eye.z) - sphere.radiusWorld);
      const rank = distance < 20 ? 0 : priority(mesh);
      const cost = this.costs.get(root);
      const detail = additiveDetail(mesh) ? triangles : 0;
      if (!cost) this.costs.set(root, { root, triangles, detail, distance, priority: rank });
      else {
        cost.triangles += triangles;
        cost.detail += detail;
        cost.distance = Math.min(distance, cost.distance);
        cost.priority = Math.min(rank, cost.priority);
      }
    }
    const ordered = [...this.costs.values()].sort((a,b) =>
      b.priority - a.priority || b.distance - a.distance || a.root.uniqueId - b.root.uniqueId);
    // These parts augment a permanent base. Ordinary near/far facade meshes
    // replace each other, so they cannot be dropped as independent detail.
    for (const group of ordered) {
      if (this.stats.estimatedTriangles <= MAIN_SCENE_TRIANGLE_LIMIT) break;
      if (!group.detail || group.detail === group.triangles) continue;
      this.reduced.add(group.root);
      this.stats.estimatedTriangles -= group.detail;
      group.triangles -= group.detail;
    }
    let nearest = Infinity;
    for (const group of ordered) {
      if (this.stats.estimatedTriangles <= MAIN_SCENE_TRIANGLE_LIMIT) break;
      this.omitted.add(group.root);
      nearest = Math.min(nearest, group.distance);
      this.stats.estimatedTriangles -= group.triangles;
    }
    this.stats.distanceLimitedObjects = this.omitted.size;
    this.stats.reducedDetails = this.reduced.size;
    this.stats.nearestLimitedMetres = Number.isFinite(nearest) ? nearest : 0;
    this.result.length = 0;
    for (let i = 0; i < candidates.length; i++) {
      const mesh = candidates.data[i];
      const root = owner(mesh);
      if (this.omitted.has(root) || (this.reduced.has(root) && additiveDetail(mesh))) continue;
      this.result.data[this.result.length++] = mesh;
    }
    this.result.data.length = this.result.length;
    this.costs.clear();
    this.omitted.clear();
    this.reduced.clear();
    return this.result;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.prague && !this.prague.isDisposed()) this.prague.dispose();
    this.releaseSelection();
    this.scene.onBeforeActiveMeshesEvaluationObservable.remove(this.before);
    this.scene.onAfterActiveMeshesEvaluationObservable.remove(this.after);
    this.scene.onDisposeObservable.remove(this.teardown);
    if (this.scene.getActiveMeshCandidates === this.provide) this.scene.getActiveMeshCandidates = this.original;
    this.result.data.length = this.result.length = 0;
    this.costs.clear();
    this.omitted.clear();
    this.reduced.clear();
  }
}
