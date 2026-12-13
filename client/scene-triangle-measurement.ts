import { Constants } from "@babylonjs/core/Engines/constants";
import type { WebGPUEngine } from "@babylonjs/core/Engines/webgpuEngine";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Scene } from "@babylonjs/core/scene";
import { MAIN_SCENE_TRIANGLE_LIMIT } from "../shared/render-quality";
import { renderMeshIdentity } from "./render-cost";

type Model = { source: string; model: string; lod: string | null };
type ModelDraws = Model & { triangles: number; draws: number; instancesAcrossDraws: number };
type Detach = () => boolean;

const unknownModel: Model = { source: "engine", model: "unattributed", lod: null };
const maxModelRows = 24;

/** Retain the whole image even when hundreds of small objects fall below the model list. */
function groupTotals(rows: Iterable<ModelDraws>) {
  const totals = { cad: 0, facades: 0, ground: 0, trees: 0, vehicles: 0, avatars: 0, other: 0 };
  for (const { source, model, triangles } of rows) {
    if (source === "cad") totals.cad += triangles;
    else if (source === "architecture-reality") totals.facades += triangles;
    else if (source === "trees") totals.trees += triangles;
    else if (source === "vehicles") totals.vehicles += triangles;
    else if (source === "avatar") totals.avatars += triangles;
    else if (source === "mapped-surface" || model === "source-dmr5g-terrain" ||
      model.startsWith("central-asphalt-court:") || model === "central-silicon-hill-ground-paint" ||
      model.startsWith("mapped-surfaces:") || model.startsWith("photo:central-") ||
      model === "mapped-flush-material-joints") totals.ground += triangles;
    else totals.other += triangles;
  }
  return totals;
}

function modelOf(mesh: Mesh): Model {
  const identity = renderMeshIdentity(mesh), metadata = mesh.metadata;
  if (identity.source === "avatar") return { source: "avatar", model: "avatar", lod: null };
  if (typeof metadata?.sourceTreeModel === "string") {
    const level = typeof metadata.detailLevel === "number" ? String(metadata.detailLevel) : null;
    return { source: "trees", model: metadata.sourceTreeModel,
      lod: metadata.treeBudgetVariant && level !== null ? "budget-" + level : level };
  }
  if (typeof metadata?.assetId === "string")
    return { source: "vehicles", model: metadata.assetId, lod: typeof metadata.lod === "string" ? metadata.lod : null };
  if (typeof metadata?.cadBuilding === "string")
    return { source: "cad", model: metadata.cadBuilding,
      lod: typeof metadata.cadRenderLod === "string" ? metadata.cadRenderLod : null };
  return { source: identity.source, model: identity.name, lod: typeof metadata?.lod === "string" ? metadata.lod : null };
}

function primitives(mode: number, count: number, indexed: boolean): number | undefined {
  if (!Number.isSafeInteger(count) || count < 0) return undefined;
  switch (mode) {
    case Constants.MATERIAL_TriangleFillMode:
      return Math.floor(count / 3);
    case Constants.MATERIAL_TriangleFanDrawMode:
    case Constants.MATERIAL_TriangleStripDrawMode:
      // An index buffer may contain primitive-restart markers.
      return indexed ? undefined : Math.max(0, count - 2);
    case Constants.MATERIAL_WireFrameFillMode:
    case Constants.MATERIAL_PointFillMode:
    case Constants.MATERIAL_PointListDrawMode:
    case Constants.MATERIAL_LineListDrawMode:
    case Constants.MATERIAL_LineLoopDrawMode:
    case Constants.MATERIAL_LineStripDrawMode:
      return 0;
  }
}

function replaceMethod<T extends object, K extends keyof T>(
  target: T, key: K, replacement: T[K],
): Detach {
  const existing = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, {
    value: replacement,
    configurable: true,
    writable: true,
    enumerable: existing?.enumerable ?? false,
  });
  return () => {
    if (Object.getOwnPropertyDescriptor(target, key)?.value !== replacement) return false;
    if (existing) Object.defineProperty(target, key, existing);
    else Reflect.deleteProperty(target, key);
    return true;
  };
}

/** Opt-in observability of the main camera's color dispatch on WebGL2 and
 * compatibility WebGPU. Native bundle and snapshot replay can reuse counts
 * that differ from the arguments passed to the draw method. */
export class SceneTriangleMeasurement {
  private readonly models = new Map<string, ModelDraws>();
  private readonly detach: Detach[] = [];
  private readonly identities = new WeakMap<Mesh, Model>();
  private triangles = 0;
  private draws = 0;
  private unresolvedDraws = 0;
  private complete = true;
  private passes = 0;
  private peakGroups: ReturnType<typeof groupTotals> | null = null;
  private readonly coverage = { attemptedFrames: 0, invalidFrames: 0, framesOverLimit: 0, maxTriangles: 0, triangleSum: 0 };

  constructor(private readonly scene: Scene) {}

  reset() {
    this.endPass();
    this.models.clear();
    this.triangles = this.draws = this.passes = this.unresolvedDraws = 0;
    this.complete = true;
  }

  beginPass(renderPassId: number) {
    const engine = this.scene.getEngine();
    if (this.detach.length || engine.snapshotRendering || (engine.isWebGPU && !engine.compatibilityMode)) {
      this.complete = false;
      return;
    }

    const measurement = this, scene = this.scene;
    const { drawElementsType, drawArraysType } = engine;
    const render = Mesh.prototype.render;
    let activeMesh: Mesh | undefined;
    const observeDraw = (draw: typeof drawElementsType, indexed: boolean): typeof drawElementsType =>
      function (this: typeof engine, mode, start, count, instances) {
        const color = this === engine && this.currentRenderPassId === renderPassId && this.getColorWrite();
        draw.call(this, mode, start, count, instances);
        if (!color) return;
        const context = engine.isWebGPU ? (engine as WebGPUEngine)._currentDrawContext : undefined;
        if (engine.isWebGPU && (!context || (context.indirectDrawBuffer && context._enableIndirectDrawInCompatMode))) {
          measurement.draws++;
          measurement.unresolvedDraws++;
          return;
        }
        measurement.add(mode, count, instances || 1, indexed, activeMesh);
      };
    try {
      this.detach.push(replaceMethod(Mesh.prototype, "render", function (this: Mesh, ...args) {
        const previous = activeMesh;
        if (this.getScene() === scene) activeMesh = this;
        try { return render.apply(this, args); }
        finally { activeMesh = previous; }
      }));
      this.detach.push(replaceMethod(engine, "drawElementsType", observeDraw(drawElementsType, true)));
      this.detach.push(replaceMethod(engine, "drawArraysType", observeDraw(drawArraysType, false)));
      this.passes++;
    } catch {
      this.complete = false;
      this.endPass();
    }
  }

  private add(mode: number, count: number, instances: number, indexed: boolean, mesh?: Mesh) {
    this.draws++;
    const perInstance = primitives(mode, count, indexed);
    if (perInstance === undefined || !Number.isSafeInteger(instances) || instances < 0 ||
      !Number.isSafeInteger(this.triangles + perInstance * instances)) {
      this.unresolvedDraws++;
      return;
    }
    const triangles = perInstance * instances;
    this.triangles += triangles;
    let identity = unknownModel;
    if (mesh) {
      identity = this.identities.get(mesh) ?? modelOf(mesh);
      this.identities.set(mesh, identity);
    }
    const key = JSON.stringify([identity.source, identity.model, identity.lod]);
    let row = this.models.get(key);
    if (!row) {
      row = { ...identity, triangles: 0, draws: 0, instancesAcrossDraws: 0 };
      this.models.set(key, row);
    }
    row.triangles += triangles;
    row.draws++;
    row.instancesAcrossDraws += instances;
  }

  endPass() {
    for (const detach of this.detach.splice(0).reverse()) {
      if (!detach()) this.complete = false;
    }
  }

  private get valid() {
    return this.complete && this.passes > 0 && !this.detach.length && !this.unresolvedDraws;
  }

  completeFrame() {
    this.coverage.attemptedFrames++;
    if (!this.valid) {
      this.coverage.invalidFrames++;
      this.endPass();
      return;
    }
    this.coverage.framesOverLimit += Number(this.triangles > MAIN_SCENE_TRIANGLE_LIMIT);
    if (!this.peakGroups || this.triangles > this.coverage.maxTriangles) {
      this.peakGroups = groupTotals(this.models.values());
      this.coverage.maxTriangles = this.triangles;
    }
    this.coverage.triangleSum += this.triangles;
  }

  abortFrame() {
    this.complete = false;
    this.endPass();
    this.completeFrame();
  }

  readout() {
    const { attemptedFrames, invalidFrames, maxTriangles } = this.coverage;
    return {
      current: this.valid && attemptedFrames ? this.triangles : null,
      maximum: attemptedFrames && invalidFrames === 0 ? maxTriangles : null,
    };
  }

  snapshot() {
    const valid = this.valid;
    const rows = [...this.models.values()].sort((a, b) => b.triangles - a.triangles);
    const models = rows.slice(0, maxModelRows).map(row => ({ ...row }));
    const validFrames = this.coverage.attemptedFrames - this.coverage.invalidFrames;
    return {
      scope: "Babylon draw arguments for the main camera color pass",
      valid,
      limit: MAIN_SCENE_TRIANGLE_LIMIT,
      triangles: valid ? this.triangles : null,
      exceedsLimit: valid ? this.triangles > MAIN_SCENE_TRIANGLE_LIMIT : null,
      draws: this.draws,
      unresolvedDraws: this.unresolvedDraws,
      coverage: { ...this.coverage, meanTriangles: validFrames ? this.coverage.triangleSum / validFrames : null },
      trianglesByGroup: valid ? groupTotals(rows) : null,
      budgetTreeTriangles: valid ? rows.reduce((sum, row) =>
        row.source === "trees" && row.lod?.startsWith("budget-") ? sum + row.triangles : sum, 0) : null,
      peakTrianglesByGroup: this.peakGroups ? { ...this.peakGroups } : null,
      omittedModels: Math.max(0, rows.length - maxModelRows),
      omittedTriangles: this.triangles - models.reduce((sum, row) => sum + row.triangles, 0),
      models,
    };
  }
}
