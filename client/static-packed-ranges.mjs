import { Material } from "@babylonjs/core/Materials/material.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { StandardMaterial as BuildingMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { Geometry } from "@babylonjs/core/Meshes/geometry.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { SubMesh } from "@babylonjs/core/Meshes/subMesh.js";
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { invalidatePackedDrawGeometry } from "./tree-draw-cache.ts";

const parts = new WeakMap();
export function staticPackedPart(mesh) {
  const part = parts.get(mesh);
  return part && mesh.geometry === part.geometry ? part : null;
}

/** Restore one original owner after Babylon has applied the shared Geometry.
 * The per-owner bounds may come from higher precision source positions. */
export function attachLogicalPackedSource(source, range, properties) {
  const {vertexStart,vertexCount,indexStart,indexCount,min,max} = range;
  source.releaseSubMeshes();
  const sub = new SubMesh(0,vertexStart,vertexCount,indexStart,indexCount,source,source,false);
  const part = { ...properties, source, sourceName: source.name, sub, geometry: source.geometry,
    packedStart: indexStart, count: indexCount, baseVertex: vertexStart, vertexCount, originalStart: 0,
    min: min.slice(), max: max.slice(), low: Vector3.FromArray(min), high: Vector3.FromArray(max), packedMesh: null };
  restoreBounds(part);
  part.logicalRange = Object.freeze({vertexStart,vertexCount,indexStart,indexCount});
  source.metadata = {...source.metadata,staticPackedRange:part.logicalRange};
  if (properties.family === "cad") source.metadata.cadPackedRange = part.logicalRange;
  parts.set(source,part);
  installLogicalSource(part);
  return part;
}

function restoreBounds(part) {
  const { source, sub, low, high } = part, world = source.getWorldMatrix();
  source.buildBoundingInfo(low,high,world);
  sub.setBoundingInfo(new BoundingInfo(low,high,world));
}

// Per-owner CPU view for inventory/export. Babylon Geometry always exposes
// the physical group; indices below are still group-relative, with no copy.
export function logicalPackedSource(mesh) {
  const part = parts.get(mesh);
  if (!part || mesh.geometry !== part.geometry) return null;
  const geometry = part.geometry;
  return { ...part, groupIndices: geometry.getIndices().subarray(part.packedStart,part.packedStart+part.count),
    vertexData(kind) {
      const vb = geometry.getVertexBuffer(kind);
      if (!vb) return null;
      const data = geometry.getVerticesData(kind), size = vb.getSize();
      return data.subarray(part.baseVertex*size,(part.baseVertex+part.vertexCount)*size);
    } };
}

// For an explicit CPU-side geometry edit, detach just the source being edited.
// Building/pivot movement, material, lighting and LOD changes do not detach.
export function detachPackedSource(mesh) {
  const view = logicalPackedSource(mesh);
  if (!view) return false;
  const shared = view.geometry, container = mesh._parentContainer, scene = mesh.getScene();
  const local = new Geometry("editing-"+mesh.name,scene);
  try {
    // Future position edits use the native editable Geometry bounds.
    for (const kind of shared.getVerticesDataKinds()) {
      const size = shared.getVertexBuffer(kind).getSize();
      local.setVerticesData(kind,view.vertexData(kind).slice(),true,size);
    }
    const localIndices = view.vertexCount > 65535 ? new Uint32Array(view.count) : new Uint16Array(view.count);
    for (let i=0;i<localIndices.length;i++) localIndices[i]=view.groupIndices[i]-view.baseVertex;
    local.setIndices(localIndices,view.vertexCount);
    // A pure detach or UV edit preserves the authored bounds, which can be
    // more precise than the uploaded float32 positions. The initial extent
    // remains a normal mutable Babylon extent for subsequent position edits.
    local.extend.minimum.copyFrom(view.low);
    local.extend.maximum.copyFrom(view.high);
    // Validate and retire geometry-bound commands before publishing even the
    // first source, whose logical offset stays zero after copy-on-write.
    const nativeBundles = scene.getEngine().isWebGPU && scene.getEngine().compatibilityMode === false;
    if (nativeBundles) invalidatePackedDrawGeometry(mesh, view.sub);
    local.applyToMesh(mesh);
    // Historical shadow materials key their private wrappers by SubMesh.
    // A shifted range gets a fresh owner from Babylon itself. Give an
    // unchanged zero-based range the same lifetime when its buffers change.
    if (nativeBundles && mesh.subMeshes.includes(view.sub)) mesh._createGlobalSubMesh(true);
  } catch(error) { local.dispose(); throw error; }
  forgetSource(mesh);
  if (container) {
    local._parentContainer = container;
    if (!container.geometries.includes(local)) container.geometries.push(local);
  }
  if (!shared.meshes.length && !shared.isDisposed()) {
    const index = container?.geometries.indexOf(shared) ?? -1;
    if (index >= 0) container.geometries.splice(index,1);
    shared.dispose();
  }
  return true;
}

const mutators = ["setVerticesData","setVerticesBuffer","updateVerticesData","removeVerticesData",
  "markVerticesDataAsUpdatable","setIndices","updateIndices","setIndexBuffer","bakeTransformIntoVertices","flipFaces",
  "subdivide","forceSharedVertices"];
const sourceMethods = new Map(mutators.filter(key=>typeof Mesh.prototype[key]==="function").map(key=>{
  const native = Mesh.prototype[key];
  return [key,function (...args) {
    detachPackedSource(this);
    return native.apply(this,args);
  }];
}));
sourceMethods.set("makeGeometryUnique",function () {
  return detachPackedSource(this) ? this : Mesh.prototype.makeGeometryUnique.call(this);
});
sourceMethods.set("updateMeshPositions",function (update, computeNormals) {
  // Babylon gives the caller a writable position array before invoking
  // updateVerticesData. Detaching at the later setter would mutate siblings.
  const detached = detachPackedSource(this);
  const result = Mesh.prototype.updateMeshPositions.call(this,update,computeNormals);
  if (detached) this.refreshBoundingInfo();
  return result;
});
sourceMethods.set("refreshBoundingInfo",function (...args) {
  const part = parts.get(this);
  if (!part || this.geometry !== part.geometry) return Mesh.prototype.refreshBoundingInfo.apply(this,args);
  restoreBounds(part);
  return this;
});
function installLogicalSource(part) {
  const mesh = part.source;
  for (const key of sourceMethods.keys()) {
    if (Object.hasOwn(mesh,key)) throw Error("Custom geometry method on static packed source");
  }
  for (const [key,method] of sourceMethods)
    Object.defineProperty(mesh,key,{configurable:true,writable:true,value:method});
  part.removed = mesh.onDisposeObservable.add(()=>forgetSource(mesh));
}
function forgetSource(mesh) {
  const part = parts.get(mesh);
  if (!part) return;
  parts.delete(mesh);
  if (mesh.metadata?.staticPackedRange===part.logicalRange) delete mesh.metadata.staticPackedRange;
  if (mesh.metadata?.cadPackedRange===part.logicalRange) delete mesh.metadata.cadPackedRange;
  for (const [key,method] of sourceMethods) if (mesh[key]===method) delete mesh[key];
  mesh.onDisposeObservable.remove(part.removed);
  part.drop?.();
}

function same(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// A scene can install the material comparator before, during or after loading
// packed geometry. The weak key owns no scene globally and each registration
// removes only its own meshes on disposal.
const sceneStates = new WeakMap();
export function createPackedState() {
  return { mark: Symbol("verified shared geometry"), sources: new Map(), cells: new WeakMap(), epoch: 0 };
}
function stateFor(scene) {
  let state = sceneStates.get(scene);
  if (!state) { state = createPackedState(); sceneStates.set(scene, state); }
  return state;
}

function hotEffect(sub, pass) {
  const wrapper = sub._getDrawWrapper(pass);
  return !sub._drawWrapperOverride && wrapper?._wasPreviouslyReady && wrapper.defines?.isDirty===false &&
    wrapper.effect?.shaderLanguage===ShaderLanguage.WGSL && wrapper.effect.isReady() ? wrapper.effect : null;
}
function unchangedWorld(part) {
  const world = part.source.getWorldMatrix();
  if (part.update !== world.updateFlag) {
    part.unchanged = same(part.world.m,world.m);
    part.update = world.updateFlag;
  }
  return part.unchanged;
}
function eligible(part, head, effect, pass) {
  const m=part.source, ref=head.source, sub=part.sub;
  if (part.family === "district") {
    const info = m._internalMeshDataInfo;
    if (m.useVertexColors !== ref.useVertexColors || m.hasVertexAlpha !== ref.hasVertexAlpha ||
        info._onBeforeRenderObservable?.hasObservers() || info._onBeforeBindObservable?.hasObservers() ||
        info._onBeforeDrawObservable?.hasObservers() || info._onAfterRenderObservable?.hasObservers() ||
        info._onBetweenPassObservable?.hasObservers() || Object.hasOwn(m,"render") ||
        Object.hasOwn(m,"_draw")) return false;
  }
  return !m.isDisposed() && m.geometry===part.geometry && m.subMeshes.length===1 && m.subMeshes[0]===sub &&
    sub.getMesh()===m && sub.getRenderingMesh()===m && sub.indexStart===part.packedStart && sub.indexCount===part.count &&
    sub.verticesStart===part.baseVertex && sub.verticesCount===part.vertexCount && sub.materialIndex===0 &&
    m.material===ref.material && !m.getMaterialForRenderPass(pass) && m.parent===part.parent &&
    m.isEnabled() && m.isVisible && m.visibility===1 && m.renderingGroupId===ref.renderingGroupId &&
    m.sideOrientation===ref.sideOrientation && m.receiveShadows===ref.receiveShadows &&
    m.metadata?.shadowCaster===ref.metadata?.shadowCaster && m.layerMask===ref.layerMask && m.applyFog===ref.applyFog &&
    !m.isUnIndexed && !m.hasInstances && !m.hasThinInstances && !m.forcedInstanceCount &&
    !m._userInstancedBuffersStorage && !m._instanceDataStorage?.overridenInstanceCount &&
    !m.skeleton && !m.morphTargetManager && !m.occlusionType && !m.renderOutline && !m.renderOverlay &&
    m.overrideRenderingFillMode == null && unchangedWorld(part) && same(m.lightSources,ref.lightSources) &&
    hotEffect(sub,pass)===effect;
}

/** Each part owns a native logical Mesh/SubMesh into the same physical
 * Geometry. Producers call this only after final parenting and render policy. */
export function registerStaticPackedParts(scene, parts, state = stateFor(scene)) {
  const sources = new Map(), packed = new Map(), byGeometry = new Map();
  const start = performance.now();
  let vertexBytes = 0, indexBytes = 0, disposed = false;
  const unregister = part => {
    delete part.sub[state.mark]; state.sources.delete(part.source); state.cells.delete(part.sub);
    sources.delete(part.source);
    const group = byGeometry.get(part.geometry);
    const pos = group.indexOf(part);
    if (pos >= 0) group.splice(pos, 1);
    if (packed.delete(part.source) && group.length) {
      const next = group[0].source;
      packed.set(next, group);
      for (const remaining of group) remaining.packedMesh = next;
    }
    part.packedMesh = null; part.drop = null;
  };
  let onSceneDispose;
  function dispose() {
    if (disposed) return;
    disposed = true;
    if (onSceneDispose) scene.onDisposeObservable.remove(onSceneDispose);
    for (const part of sources.values()) unregister(part);
    byGeometry.clear(); packed.clear();
  }
  try {
    for (const part of parts) {
      const mesh = part.source;
      if (state.sources.has(mesh) || part.drop || mesh.getScene() !== scene || mesh.geometry !== part.geometry)
        throw Error("Invalid or already registered static draw owner");
      let group = byGeometry.get(part.geometry);
      if (!group) {
        group = []; byGeometry.set(part.geometry, group);
        indexBytes += part.geometry.getIndices().byteLength;
        for (const kind of part.geometry.getVerticesDataKinds()) {
          const buffer = part.geometry.getVertexBuffer(kind);
          vertexBytes += part.geometry.getTotalVertices() * buffer.byteStride;
        }
      }
      part.parent = mesh.parent;
      const world = mesh.computeWorldMatrix(true);
      part.world = world.clone(); part.update = world.updateFlag; part.unchanged = true;
      part.sub[state.mark] = part.geometry;
      sources.set(mesh, part); state.sources.set(mesh, part); group.push(part);
      part.drop = () => unregister(part);
    }
    for (const group of byGeometry.values()) {
      group.sort((a, b) => a.packedStart - b.packedStart);
      const representative = group[0].source;
      packed.set(representative, group);
      let previous;
      for (const part of group) {
        part.packedMesh = representative;
        const cell = { epoch: 0, index: -1, previous, next: null };
        if (previous) previous.next = cell;
        state.cells.set(part.sub, cell); previous = cell;
      }
    }
    onSceneDispose = scene.onDisposeObservable.addOnce(dispose);
  } catch (error) { dispose(); throw error; }
  return { sources, packed, dispose, stats: { packedSources: sources.size, groups: byGeometry.size,
    holders: 0, sourceVertexBytes: vertexBytes, sourceIndexBytes: indexBytes, additionalGeometryBytes: 0,
    constructionMs: performance.now() - start } };
}

// The native callback sees the already-culled active prefix before sorting.
// Return the ordinary ground callback when there is no physical neighbour in
// this frame. A former positive only hints at two indices to check again.
export function packedRangeSelectors(scene, comparator, state = stateFor(scene), fixedCamera) {
  const ground = comparator.getIndexedRangeEnd, engine = scene.getEngine(), mark = state.mark;
  let lastQueue = null, left = -1, right = -1;
  function mainCamera() {
    const camera = scene.activeCamera;
    return camera && (!fixedCamera || camera === fixedCamera) && !camera.outputRenderTarget &&
      engine.currentRenderPassId === camera.renderPassId && !scene._isInIntermediateRendering() &&
      engine.isWebGPU && engine.compatibilityMode && !engine.snapshotRendering &&
      !scene._activeMeshesFrozenButKeepClipping && !scene.forceWireframe && !scene.forcePointsCloud;
  }
  function supportedMaterial(head, material, effect) {
    // SurfacePack converts some palette entries into PBR after world creation.
    // A native Standard entry is eligible only with its original material.
    if (head?.family === "district" && material && material === head.paletteMaterial &&
        Object.getPrototypeOf(material) === BuildingMaterial.prototype)
      return effect && !material.useVertexPulling;
    if (!effect || !(material instanceof PBRMaterial) || material.useVertexPulling ||
        material.separateCullingPass) return false;
    return true;
  }
  function select(sorted, first) {
    const sub = sorted[first], geometry = sub[mark];
    if (!geometry) return ground?.(sorted, first) ?? first;
    if (sorted[first + 1]?.[mark] !== geometry || !mainCamera()) return first;
    const pass = engine.currentRenderPassId, head = state.sources.get(sub.getRenderingMesh());
    const material = head?.source.material, effect = hotEffect(sub, pass);
    if (!supportedMaterial(head,material,effect) ||
        material.fillMode !== Material.TriangleFillMode || material.separateCullingPass || material.needDepthPrePass ||
        Object.hasOwn(material, "isReadyForSubMesh") || !eligible(head, head, effect, pass)) return first;
    let last = first, end = sub.indexStart + sub.indexCount;
    while (last + 1 < sorted.length) {
      const next = sorted[last + 1];
      if (next[mark] !== geometry || next.indexStart !== end) break;
      const part = state.sources.get(next.getRenderingMesh());
      if (!part || !same(part.world.m, head.world.m) || !eligible(part, head, effect, pass)) break;
      end += next.indexCount; last++;
    }
    return last;
  }
  select.sharedCadMark = mark;
  function adjacent(a, b) {
    return a?.[mark] && a[mark] === b?.[mark] &&
      (a.indexStart + a.indexCount === b.indexStart || b.indexStart + b.indexCount === a.indexStart);
  }
  function choose(group, queue, current) {
    if (!state.sources.size || group._opaqueSortCompareFn?.chooseVisibleCadRange !== choose ||
        !current || current !== ground || queue.length < 2 || !mainCamera() || scene._activeMeshesFrozen ||
        scene.renderingManager.renderingGroups[group.index] !== group) return current;
    const data = queue.data, count = queue.length;
    if (queue === lastQueue && left < count && right < count && adjacent(data[left], data[right])) return select;
    const sweep = ++state.epoch;
    for (let i = 0; i < count; i++) {
      const sub = data[i];
      if (!sub[mark]) continue;
      const cell = state.cells.get(sub);
      if (!cell) continue;
      cell.epoch = sweep; cell.index = i;
      const neighbor = cell.previous?.epoch === sweep ? cell.previous : cell.next?.epoch === sweep ? cell.next : null;
      if (neighbor && adjacent(sub, data[neighbor.index])) {
        lastQueue = queue; left = i; right = neighbor.index; return select;
      }
    }
    return current;
  }
  return { select, choose };
}
