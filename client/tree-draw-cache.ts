import { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.pure.js";
import { WebGPUDrawContext } from "@babylonjs/core/Engines/WebGPU/webgpuDrawContext.js";
import { DrawWrapper } from "@babylonjs/core/Materials/drawWrapper.js";
import { ShadowDepthWrapper } from "@babylonjs/core/Materials/shadowDepthWrapper.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { SubMesh } from "@babylonjs/core/Meshes/subMesh";

const unsupported = () => new Error("Unsupported pinned tree draw-cache ownership or layout");
function data(owner: object, name: string, writable = false): unknown {
  const property = Object.getOwnPropertyDescriptor(owner, name);
  if (!property || !("value" in property) || writable && !property.writable) throw unsupported();
  return property.value;
}
function optionalData(owner: object, name: string): unknown {
  return Object.hasOwn(owner, name) ? data(owner, name) : undefined;
}
function nativeMap(value: unknown): Map<unknown, unknown> {
  if (!(value instanceof Map) || Object.getPrototypeOf(value) !== Map.prototype) throw unsupported();
  return value;
}
function wrappersFrom(value: unknown, result: Set<DrawWrapper>, label: "main" | "shadow") {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) throw unsupported();
  // These arrays are sparse render-pass tables. Observe existing entries only;
  // a high historic pass id must not allocate/scan all missing aliases.
  for (const key of Object.keys(value)) {
    // Babylon 9.40 ObjectRenderer first releases its empty pass list. That calls
    // SubMesh._removeDrawWrapper(undefined), leaving this exact main-table
    // tombstone. It owns no context; preserve it without admitting named aliases.
    if (label === "main" && key === "undefined") {
      const slot = Object.getOwnPropertyDescriptor(value, key);
      if (slot && "value" in slot && slot.value === undefined && slot.writable && slot.enumerable && slot.configurable) continue;
    }
    if (!/^(0|[1-9]\d*)$/.test(key)) {
      let preview = key.slice(0, 78), escaped = JSON.stringify(preview);
      while (escaped.length > 80) { preview = preview.slice(0, -1); escaped = JSON.stringify(preview); }
      throw new Error(`Unsupported pinned tree draw-cache ${label} pass key ${escaped}`);
    }
    const pass = data(value, key);
    if (pass == null) continue;
    if (label === "shadow" && (typeof pass !== "object" || Object.getPrototypeOf(pass) !== Object.prototype)) throw unsupported();
    const wrapper = label === "shadow" ? data(pass as object, "drawWrapper") : pass;
    if (!(wrapper instanceof DrawWrapper)) throw unsupported();
    result.add(wrapper);
  }
}

/** Call before changing a live tree/litter submesh's index range. The pinned
 * adapter invalidates commands only, never Effects, material data or UBO slots.
 * It has no persistent cache and does not create missing shadow pass aliases. */
export function invalidateTreeDrawRange(mesh: Mesh, subMesh: SubMesh, nextIndexStart: number, nextIndexCount: number): void {
  if (subMesh.indexStart === nextIndexStart && subMesh.indexCount === nextIndexCount) return;
  invalidateCommands(mesh, subMesh, nextIndexStart, nextIndexCount, false);
}

/** Replacing physical index/vertex buffers also changes a zero-based draw
 * whose numeric range stays identical. Only invoked on an explicit edit. */
export function invalidatePackedDrawGeometry(mesh: Mesh, subMesh: SubMesh): void {
  invalidateCommands(mesh, subMesh, subMesh.indexStart, subMesh.indexCount, true);
}

function invalidateCommands(mesh: Mesh, subMesh: SubMesh, nextIndexStart: number, nextIndexCount: number, replaceGeometry: boolean): void {
  const scene = mesh.getScene(), engine = scene.getEngine();
  if (!engine.isWebGPU || engine.compatibilityMode !== false) return;
  if (mesh.isDisposed() || scene.isDisposed || engine.isDisposed) return;
  if (AbstractEngine.Version !== "9.40.0" || engine.snapshotRendering !== false ||
      subMesh.getMesh() !== mesh || subMesh.getRenderingMesh() !== mesh || !mesh.subMeshes.includes(subMesh) ||
      !Number.isSafeInteger(nextIndexStart) || !Number.isSafeInteger(nextIndexCount) || nextIndexStart < 0 || nextIndexCount < 0 ||
      nextIndexStart + nextIndexCount > mesh.getTotalIndices()) throw unsupported();

  const wrappers = new Set<DrawWrapper>();
  wrappersFrom(data(subMesh, "_drawWrappers"), wrappers, "main");
  const materials = new Set([mesh.material]);
  if (replaceGeometry) {
    if (mesh.subMeshes.length !== 1 || subMesh.materialIndex !== 0) throw unsupported();
    const overrides = optionalData(mesh._internalAbstractMeshDataInfo, "_materialForRenderPass");
    if (Array.isArray(overrides)) for (const id of Object.keys(overrides)) materials.add(mesh.getMaterialForRenderPass(Number(id)) ?? null);
    for (const material of materials) {
      // A caller-supplied material/RTT can draw using its own shared wrapper.
      // Never discard another owner's commands to complete this local edit.
      const context = material && !material._storeEffectOnSubMeshes ? material._getDrawWrapper().drawContext as WebGPUDrawContext | undefined : undefined;
      if (context?.fastBundle || context?.indirectDrawBuffer) throw unsupported();
    }
    // An earlier shared shadow material can still hold this exact SubMesh
    // after a material change. Collect only its entries for this owner.
    for (const material of scene.materials) {
      const wrapper = material.shadowDepthWrapper;
      if (wrapper instanceof ShadowDepthWrapper) materials.add(material);
    }
  }
  const foreignDepth = new Set<DrawWrapper>();
  for (const material of materials) {
    if (material && material.getScene() !== scene) throw unsupported();
    const shadow = material?.shadowDepthWrapper;
    if (!shadow) continue;
    if (!(shadow instanceof ShadowDepthWrapper) || shadow.baseMaterial !== material || data(shadow, "_scene") !== scene)
      throw unsupported();
    const table = data(shadow, "_subMeshToDepthWrapper");
    if (!table || typeof table !== "object") throw unsupported();
    const owners = nativeMap(data(table, "mm")), entries = owners.get(subMesh);
    const disposed = data(shadow, "_depthDisposed");
    if (typeof disposed !== "boolean" || disposed && entries !== undefined) throw unsupported();
    // Each generator now owns a sparse array of per-pass records (Babylon 9.40).
    if (entries !== undefined) for (const passes of nativeMap(entries).values()) wrappersFrom(passes, wrappers, "shadow");
    if (replaceGeometry) for (const [other, records] of owners) {
      if (other !== subMesh) for (const passes of nativeMap(records).values()) wrappersFrom(passes, foreignDepth, "shadow");
    }
  }
  const override = optionalData(subMesh, "_mainDrawWrapperOverride");
  if (override != null && !wrappers.has(override as DrawWrapper)) throw unsupported();

  if (!wrappers.size) return;
  const manager = data(engine, "_bufferManager"), contexts = new Set<WebGPUDrawContext>();
  if (!manager || typeof manager !== "object") throw unsupported();
  for (const wrapper of wrappers) {
    const context = data(wrapper, "drawContext"), effect = data(wrapper, "effect") as { getEngine(): unknown } | null;
    if (!(context instanceof WebGPUDrawContext) || data(context, "_bufferManager") !== manager) throw unsupported();
    const bundle = data(context, "fastBundle", true), buffers = data(context, "buffers");
    const indirect = optionalData(context, "indirectDrawBuffer");
    if (buffers === undefined && !effect && bundle === undefined && indirect === undefined) continue; // retired alias
    if (!buffers || Object.getPrototypeOf(buffers) !== Object.prototype ||
        bundle !== undefined && (!bundle || typeof bundle !== "object") ||
        effect && (typeof effect.getEngine !== "function" || effect.getEngine() !== engine))
      throw unsupported();
    if (indirect !== undefined) {
      const count = data(context, "_currentInstanceCount", true), values = data(context, "_indirectDrawData");
      if (!indirect || typeof indirect !== "object" || !Number.isSafeInteger(count) || (count as number) < -1 ||
          !(values instanceof Uint32Array) || values.length !== 5) throw unsupported();
    }
    // Validate every slot before clearing any owner's cached pipeline or range.
    for (const name of ["_fastBundlePipeline", "_fastBundleWithoutColorWrite",
      "_fastBundleWithoutColorWritePipeline", "_previousFastBundle", "_previousFastBundlePipeline",
      "_previousFastBundleWithoutColorWrite", "_previousFastBundleWithoutColorWritePipeline", "_fastBundleDraw"]) {
      data(context, name, true);
    }
    if (data(context, "_externalIndirectDrawBuffer") != null) throw unsupported();
    contexts.add(context);
  }
  if (replaceGeometry) {
    const guard = (wrapper: DrawWrapper | undefined) => {
      if (wrapper && (wrappers.has(wrapper) || contexts.has(wrapper.drawContext as WebGPUDrawContext))) throw unsupported();
    };
    for (const wrapper of foreignDepth) guard(wrapper);
    for (const material of scene.materials) guard(material._getDrawWrapper());
    for (const owner of scene.meshes) for (const other of owner.subMeshes ?? []) {
      if (other === subMesh) continue;
      const passes = optionalData(other, "_drawWrappers");
      if (Array.isArray(passes)) for (const id of Object.keys(passes)) guard(passes[Number(id)]);
      guard(optionalData(other, "_mainDrawWrapperOverride") as DrawWrapper | undefined);
    }
  }
  // All owners/fields are validated before either mutation. Native draw owns
  // rebuilding and refreshing indirect GPU data with its actual instance count.
  for (const context of contexts) {
    WebGPUDrawContext.prototype._invalidateFastBundles.call(context);
    if (context.indirectDrawBuffer) (context as unknown as { _currentInstanceCount: number })._currentInstanceCount = -1;
  }
}
