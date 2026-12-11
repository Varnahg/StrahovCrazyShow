import { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Material } from "@babylonjs/core/Materials/material";
import type { Observable } from "@babylonjs/core/Misc/observable";
import type { Scene } from "@babylonjs/core/scene";
import { renderMaterialName, renderMeshIdentity } from "./render-cost";

const TOP_LIMIT = 8;
const ATTEMPT_LIMIT = 2048;
const GROUP_LIMIT = ATTEMPT_LIMIT;
const technicalName = (value: string) => value.slice(0, 96);
const UNIFORM_BUFFER_USAGE = 0x40; // GPUBufferUsage.UNIFORM

export const MESH_DRAW_PROFILE_SCOPE = {
  cpu: "sampled CPU wall intervals inside a camera's Scene draw phase with a matching renderPassId; these intervals can include driver waits",
  completed:
    "only beforeRender -> beforeBind -> afterRender chains are timed; initial occlusion/instance-list/geometry checks before beforeRender are outside the interval",
  preparation:
    "beforeRender to beforeBind: material readiness, effective effect/state preparation; not a shader-compilation claim",
  bindDraw:
    "beforeBind to afterRender: buffer/material binding, submission, unbind and after-mesh stages; can include driver waits",
  pairing:
    "any unfinished attempt invalidates its mesh for this draw phase; ambiguous/nested or early-return attempts are omitted rather than paired with a later completion",
  materials:
    "effective material is identified by its public onBindObservable; an unobserved bind remains unknown, never inferred from a MultiMaterial container",
  instances:
    "native instanced batches are attributed to the rendering source Mesh; calls are completed Mesh.render observer chains",
  drawCalls:
    "successful Babylon drawElementsType/drawArraysType calls observed in that pass; direct WebGPU compatibility without snapshot rendering encodes one draw per call; other modes can record or reuse bundles",
  uniformWrites:
    "successful synchronous queue.writeBuffer calls to GPUBufferUsage.UNIFORM and bytes specified by the source arguments; GPU execution and asynchronous validation are outside this probe",
  attribution:
    "completed and grouped draw/write counts cover completed mesh chains; mainDraw includes attributable and unattributed work, and observed counts overlapping the phase report coverage",
  omissions:
    "top 8 per dimension; up to 2048 identities and timed attempts per sample; omitted counts/CPU and incomplete intervals are explicit",
  coverage:
    "current scene members are attached before sampled frames; deferred additions during rendering may be unobserved; opt-in idle frames dispatch owned observers without reading per-mesh clocks until disposal",
} as const;

type Cost = {
  calls: number;
  cpuMs: number;
  preparationMs: number;
  bindDrawMs: number;
} & Commands;
type Commands = {
  drawCalls: number;
  uniformWrites: number;
  uniformBytes: number;
  unknownUniformByteCounts: number;
};
type Group = Cost & { key: string; name: string; source: string; kind: string };
type Attempt = {
  mesh: Mesh;
  started: number;
  binding: number | null;
  material: Material | null;
} & Commands;
type Tracked = { active: boolean; detach: (() => void)[] };
type Hook = { intact: () => boolean; detach: () => void };
type Method = (this: unknown, ...args: unknown[]) => unknown;
type DrawHooks = {
  elements: Hook | null;
  arrays: Hook | null;
  queue: Hook | null;
};
const emptyCommands = (): Commands => ({
  drawCalls: 0,
  uniformWrites: 0,
  uniformBytes: 0,
  unknownUniformByteCounts: 0,
});
const emptyCost = (): Cost => ({
  calls: 0,
  cpuMs: 0,
  preparationMs: 0,
  bindDrawMs: 0,
  ...emptyCommands(),
});
const addCost = (target: Cost, cost: Cost) => {
  target.calls += cost.calls;
  target.cpuMs += cost.cpuMs;
  target.preparationMs += cost.preparationMs;
  target.bindDrawMs += cost.bindDrawMs;
  target.drawCalls += cost.drawCalls;
  target.uniformWrites += cost.uniformWrites;
  target.uniformBytes += cost.uniformBytes;
  target.unknownUniformByteCounts += cost.unknownUniformByteCounts;
};

function observeSuccessfulCall(
  target: object,
  name: string,
  after: (args: unknown[]) => void,
): Hook | null {
  const original = Reflect.get(target, name) as unknown;
  const descriptor = Object.getOwnPropertyDescriptor(target, name);
  if (
    typeof original !== "function" ||
    (descriptor && !descriptor.configurable)
  )
    return null;
  const wrapper: Method = function (...args) {
    const result: unknown = Reflect.apply(original, this, args);
    after(args);
    return result;
  };
  if (
    !Reflect.defineProperty(target, name, {
      value: wrapper,
      writable: true,
      configurable: true,
      enumerable: descriptor?.enumerable ?? false,
    })
  )
    return null;
  const intact = () =>
    Object.getOwnPropertyDescriptor(target, name)?.value === wrapper;
  return {
    intact,
    detach: () => {
      if (!intact()) return;
      if (descriptor) Reflect.defineProperty(target, name, descriptor);
      else Reflect.deleteProperty(target, name);
    },
  };
}

function writeByteLength(args: unknown[]) {
  const [, , data, offset = 0, size] = args;
  if (
    typeof offset !== "number" ||
    (size !== undefined && typeof size !== "number")
  )
    return null;
  if (
    !(data instanceof ArrayBuffer) &&
    !ArrayBuffer.isView(data) &&
    !(
      typeof SharedArrayBuffer !== "undefined" &&
      data instanceof SharedArrayBuffer
    )
  )
    return null;
  const unit =
    "BYTES_PER_ELEMENT" in data && typeof data.BYTES_PER_ELEMENT === "number"
      ? data.BYTES_PER_ELEMENT
      : 1;
  const bytes =
    size === undefined ? data.byteLength - offset * unit : size * unit;
  return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : null;
}

export type MeshDrawSnapshot = {
  reason: string;
  mainDrawCpuMs: number;
  completed: Cost;
  observed: Commands;
  renderPassIds: number[];
  coverage: {
    drawElements: boolean;
    drawArrays: boolean;
    uniformQueue: boolean;
    directWebGpuCompatibility: boolean;
  };
  counts: {
    attempts: number;
    abandoned: number;
    ambiguousSkipped: number;
    budgetSkipped: number;
    unmatchedBind: number;
    unmatchedAfter: number;
    unknownMaterials: number;
    incompletePhases: number;
    nonCameraPhases: number;
    phases: number;
    trackedMeshes: number;
    trackedMaterials: number;
  };
  topMeshes: Group[];
  topMaterials: Group[];
  topSources: Group[];
  topSourceMaterials: Group[];
  omitted: {
    meshes: Cost;
    materials: Cost;
    sources: Cost;
    sourceMaterials: Cost;
  };
};

/** Scene and mesh timing use public Babylon observables. Low-level counters
 * wrap only owned engine/queue instances for the duration of a sample. */
export class MeshDrawProfile {
  private readonly detach: (() => void)[] = [];
  private readonly meshes = new Map<Mesh, Tracked>();
  private readonly materials = new Map<Material, Tracked>();
  private readonly tainted = new Set<Mesh>();
  private readonly meshCosts = new Map<string, Group>();
  private readonly materialCosts = new Map<string, Group>();
  private readonly sourceCosts = new Map<string, Group>();
  private readonly sourceMaterialCosts = new Map<string, Group>();
  private reason: string | null = null;
  private phaseOpen = false;
  private phaseStarted = 0;
  private phasePass = -1;
  private pending: Attempt | null = null;
  private disposed = false;
  private trackingStarted = false;
  private hooks: DrawHooks | null = null;
  private directWebGpuCompatibility = false;
  private mainDrawCpuMs = 0;
  private completed = emptyCost();
  private observed = emptyCommands();
  private readonly renderPassIds = new Set<number>();
  private omitted = {
    meshes: emptyCost(),
    materials: emptyCost(),
    sources: emptyCost(),
    sourceMaterials: emptyCost(),
  };
  private counts = this.emptyCounts();

  constructor(
    private readonly scene: Scene,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.detach.push(
      this.observe(scene.onNewMeshAddedObservable, (mesh) => {
        if (this.trackingStarted && scene.meshes.includes(mesh))
          this.trackMesh(mesh);
      }),
      this.observe(scene.onMeshRemovedObservable, (mesh) =>
        this.removeMesh(mesh),
      ),
      this.observe(scene.onNewMaterialAddedObservable, (material) => {
        if (this.trackingStarted && scene.materials.includes(material))
          this.trackMaterial(material);
      }),
      this.observe(scene.onMaterialRemovedObservable, (material) =>
        this.removeMaterial(material),
      ),
      this.observe(scene.onBeforeDrawPhaseObservable, () => this.beginPhase()),
      this.observe(scene.onAfterDrawPhaseObservable, () => this.endPhase()),
      this.observe(scene.onDisposeObservable, () => this.dispose()),
    );
  }

  private emptyCounts(): MeshDrawSnapshot["counts"] {
    return {
      attempts: 0,
      abandoned: 0,
      ambiguousSkipped: 0,
      budgetSkipped: 0,
      unmatchedBind: 0,
      unmatchedAfter: 0,
      unknownMaterials: 0,
      incompletePhases: 0,
      nonCameraPhases: 0,
      phases: 0,
      trackedMeshes: 0,
      trackedMaterials: 0,
    };
  }
  private observe<T>(observable: Observable<T>, callback: (value: T) => void) {
    const observer = observable.add(callback);
    return () => {
      observable.remove(observer);
    };
  }
  private trackCurrent() {
    for (const mesh of this.scene.meshes) this.trackMesh(mesh);
    for (const material of this.scene.materials) this.trackMaterial(material);
  }
  private attachHooks() {
    const engine = this.scene.getEngine();
    // WebGPUEngine 9.30 owns a private device; do not patch GPUQueue.prototype.
    const device = engine.isWebGPU
      ? (engine as typeof engine & { _device?: { queue?: object } })._device
      : undefined;
    this.directWebGpuCompatibility = Boolean(
      device && engine.compatibilityMode && !engine.snapshotRendering,
    );
    const countDraw = () => {
      if (!this.observing()) return;
      this.observed.drawCalls++;
      if (this.pending?.binding != null) this.pending.drawCalls++;
    };
    const queue = device?.queue;
    this.hooks = {
      elements: observeSuccessfulCall(engine, "drawElementsType", countDraw),
      arrays: observeSuccessfulCall(engine, "drawArraysType", countDraw),
      queue: queue
        ? observeSuccessfulCall(queue, "writeBuffer", (args) =>
            this.countUniformWrite(args),
          )
        : null,
    };
  }
  private detachHooks() {
    this.hooks?.queue?.detach();
    this.hooks?.arrays?.detach();
    this.hooks?.elements?.detach();
    this.hooks = null;
  }
  private countUniformWrite(args: unknown[]) {
    if (!this.observing()) return;
    const usage = (args[0] as { usage?: unknown } | null | undefined)?.usage;
    if (typeof usage !== "number" || !(usage & UNIFORM_BUFFER_USAGE)) return;
    const bytes = writeByteLength(args);
    this.observed.uniformWrites++;
    this.observed.uniformBytes += bytes ?? 0;
    this.observed.unknownUniformByteCounts += Number(bytes === null);
    if (this.pending) {
      this.pending.uniformWrites++;
      this.pending.uniformBytes += bytes ?? 0;
      this.pending.unknownUniformByteCounts += Number(bytes === null);
    }
  }
  private observing() {
    if (this.disposed || this.reason === null || !this.phaseOpen) return false;
    if (this.scene.getEngine().currentRenderPassId !== this.phasePass) {
      this.abandon();
      return false;
    }
    return true;
  }
  private trackMesh(mesh: AbstractMesh) {
    // InstancedMesh has no Mesh.render observer chain: Babylon renders its
    // actual near/far source. The source is tracked independently.
    if (
      this.disposed ||
      !(mesh instanceof Mesh) ||
      this.meshes.has(mesh) ||
      !mesh.geometry
    )
      return;
    const owned: Tracked = { active: true, detach: [] };
    owned.detach.push(
      this.observe(mesh.onBeforeRenderObservable, () => {
        if (owned.active) this.before(mesh);
      }),
      this.observe(mesh.onBeforeBindObservable, () => {
        if (owned.active) this.bind(mesh);
      }),
      this.observe(mesh.onAfterRenderObservable, () => {
        if (owned.active) this.after(mesh);
      }),
    );
    this.meshes.set(mesh, owned);
  }
  private trackMaterial(material: Material) {
    if (this.disposed || this.materials.has(material)) return;
    const owned: Tracked = { active: true, detach: [] };
    owned.detach.push(
      this.observe(material.onBindObservable, (mesh) => {
        if (
          owned.active &&
          this.observing() &&
          this.pending?.mesh === mesh &&
          this.pending.binding !== null
        )
          this.pending.material = material;
      }),
    );
    this.materials.set(material, owned);
  }
  private removeMesh(mesh: AbstractMesh) {
    if (!(mesh instanceof Mesh)) return;
    const owned = this.meshes.get(mesh);
    if (!owned) return;
    if (this.pending?.mesh === mesh) this.abandon();
    owned.active = false;
    for (const detach of owned.detach) detach();
    this.meshes.delete(mesh);
  }
  private removeMaterial(material: Material) {
    const owned = this.materials.get(material);
    if (!owned) return;
    if (this.pending?.material === material) this.pending.material = null;
    owned.active = false;
    for (const detach of owned.detach) detach();
    this.materials.delete(material);
  }
  private abandon() {
    if (!this.pending) return;
    this.tainted.add(this.pending.mesh);
    this.counts.abandoned++;
    this.pending = null;
  }
  private beginPhase() {
    if (this.disposed || this.reason === null) return;
    if (this.phaseOpen) this.counts.incompletePhases++;
    this.abandon();
    this.tainted.clear();
    this.phaseOpen = false;
    this.phasePass = this.scene.getEngine().currentRenderPassId;
    if (this.phasePass !== this.scene.activeCamera?.renderPassId) {
      this.counts.nonCameraPhases++;
      return;
    }
    if (this.renderPassIds.size < TOP_LIMIT)
      this.renderPassIds.add(this.phasePass);
    this.phaseStarted = this.now();
    this.phaseOpen = true;
    this.counts.phases++;
  }
  private endPhase() {
    if (this.disposed || this.reason === null || !this.phaseOpen) return;
    this.abandon();
    const elapsed = this.now() - this.phaseStarted;
    if (Number.isFinite(elapsed) && elapsed >= 0) this.mainDrawCpuMs += elapsed;
    else this.counts.incompletePhases++;
    this.phaseOpen = false;
    this.tainted.clear();
  }
  private before(mesh: Mesh) {
    if (!this.observing()) return;
    this.counts.attempts++;
    // A previous early return and a nested draw look identical to public
    // observers. Never allow either start to leak into a later completion.
    this.abandon();
    if (this.tainted.has(mesh)) {
      this.counts.ambiguousSkipped++;
      return;
    }
    if (this.counts.attempts > ATTEMPT_LIMIT) {
      this.counts.budgetSkipped++;
      return;
    }
    this.pending = {
      mesh,
      started: this.now(),
      binding: null,
      material: null,
      ...emptyCommands(),
    };
  }
  private bind(mesh: Mesh) {
    if (!this.observing()) return;
    if (
      !this.pending ||
      this.pending.mesh !== mesh ||
      this.pending.binding !== null
    ) {
      this.counts.unmatchedBind++;
      if (this.pending?.mesh === mesh) this.abandon();
      return;
    }
    this.pending.binding = this.now();
  }
  private group(
    groups: Map<string, Group>,
    key: string,
    name: string,
    source: string,
    kind: string,
    cost: Cost,
    omitted: Cost,
  ) {
    let group = groups.get(key);
    if (!group) {
      if (groups.size === GROUP_LIMIT) {
        addCost(omitted, cost);
        return;
      }
      group = { key, name: technicalName(name), source, kind, ...emptyCost() };
      groups.set(key, group);
    }
    addCost(group, cost);
  }
  private after(mesh: Mesh) {
    if (!this.observing()) return;
    const pending = this.pending;
    if (
      !pending ||
      pending.mesh !== mesh ||
      pending.binding === null ||
      this.tainted.has(mesh)
    ) {
      this.counts.unmatchedAfter++;
      if (pending?.mesh === mesh) this.abandon();
      return;
    }
    this.pending = null;
    const ended = this.now(),
      preparation = pending.binding - pending.started,
      bindDraw = ended - pending.binding;
    if (
      !Number.isFinite(preparation) ||
      preparation < 0 ||
      !Number.isFinite(bindDraw) ||
      bindDraw < 0
    ) {
      this.counts.abandoned++;
      return;
    }
    const cost = {
      calls: 1,
      cpuMs: preparation + bindDraw,
      preparationMs: preparation,
      bindDrawMs: bindDraw,
      drawCalls: pending.drawCalls,
      uniformWrites: pending.uniformWrites,
      uniformBytes: pending.uniformBytes,
      unknownUniformByteCounts: pending.unknownUniformByteCounts,
    };
    addCost(this.completed, cost);
    const existing = this.meshCosts.get(String(mesh.uniqueId));
    const identity = existing ?? renderMeshIdentity(mesh);
    this.group(
      this.meshCosts,
      String(mesh.uniqueId),
      identity.name,
      identity.source,
      mesh.getClassName(),
      cost,
      this.omitted.meshes,
    );
    const material = pending.material;
    if (!material) this.counts.unknownMaterials++;
    const materialKind = material?.getClassName() ?? "unknown";
    const materialKey = material
      ? identity.source === "avatar"
        ? `avatar:${materialKind}`
        : String(material.uniqueId)
      : "unknown";
    const materialName = material
      ? identity.source === "avatar"
        ? "avatar material"
        : renderMaterialName(material)
      : "unobserved effective material";
    this.group(
      this.materialCosts,
      materialKey,
      materialName,
      "material-bind",
      materialKind,
      cost,
      this.omitted.materials,
    );
    this.group(
      this.sourceCosts,
      identity.source,
      identity.source,
      identity.source,
      "source",
      cost,
      this.omitted.sources,
    );
    this.group(
      this.sourceMaterialCosts,
      `${identity.source}/${materialKey}`,
      materialName,
      identity.source,
      materialKind,
      cost,
      this.omitted.sourceMaterials,
    );
  }

  /** Null pauses sampling and attachment of new observers. Existing observers
   * stay idle until dispose so stopping a capture need not delay a frame. */
  beginFrame(reason: string | null = null) {
    if (this.disposed) return;
    this.detachHooks();
    this.pending = null;
    this.phaseOpen = false;
    this.tainted.clear();
    this.reason = reason === null ? null : technicalName(reason);
    this.trackingStarted = this.reason !== null;
    if (this.reason === null) return;
    this.trackCurrent(); // catch same-task additions before deferred callbacks
    this.meshCosts.clear();
    this.materialCosts.clear();
    this.sourceCosts.clear();
    this.sourceMaterialCosts.clear();
    this.completed = emptyCost();
    this.observed = emptyCommands();
    this.renderPassIds.clear();
    this.omitted = {
      meshes: emptyCost(),
      materials: emptyCost(),
      sources: emptyCost(),
      sourceMaterials: emptyCost(),
    };
    this.counts = this.emptyCounts();
    this.mainDrawCpuMs = 0;
    this.attachHooks();
  }
  endFrame(): MeshDrawSnapshot | null {
    if (this.disposed || this.reason === null) return null;
    this.abandon();
    if (this.phaseOpen) this.counts.incompletePhases++;
    this.phaseOpen = false;
    const reason = this.reason;
    this.reason = null;
    const coverage = {
      drawElements: this.hooks?.elements?.intact() ?? false,
      drawArrays: this.hooks?.arrays?.intact() ?? false,
      uniformQueue: this.hooks?.queue?.intact() ?? false,
      directWebGpuCompatibility: this.directWebGpuCompatibility,
    };
    this.detachHooks();
    const top = (groups: Map<string, Group>, omitted: Cost) => {
      const ordered = [...groups.values()].sort((a, b) => b.cpuMs - a.cpuMs);
      for (let index = TOP_LIMIT; index < ordered.length; index++)
        addCost(omitted, ordered[index]);
      return ordered.slice(0, TOP_LIMIT).map((group) => ({ ...group }));
    };
    const omitted = {
      meshes: { ...this.omitted.meshes },
      materials: { ...this.omitted.materials },
      sources: { ...this.omitted.sources },
      sourceMaterials: { ...this.omitted.sourceMaterials },
    };
    return {
      reason,
      mainDrawCpuMs: this.mainDrawCpuMs,
      completed: { ...this.completed },
      observed: { ...this.observed },
      renderPassIds: [...this.renderPassIds],
      coverage,
      counts: {
        ...this.counts,
        trackedMeshes: this.meshes.size,
        trackedMaterials: this.materials.size,
      },
      topMeshes: top(this.meshCosts, omitted.meshes),
      topMaterials: top(this.materialCosts, omitted.materials),
      topSources: top(this.sourceCosts, omitted.sources),
      topSourceMaterials: top(
        this.sourceMaterialCosts,
        omitted.sourceMaterials,
      ),
      omitted,
    };
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.reason = null;
    this.pending = null;
    this.phaseOpen = false;
    this.detachHooks();
    for (const detach of this.detach) detach();
    this.detach.length = 0;
    for (const mesh of this.meshes.keys()) this.removeMesh(mesh);
    for (const material of this.materials.keys()) this.removeMaterial(material);
    this.tainted.clear();
    this.meshCosts.clear();
    this.materialCosts.clear();
    this.sourceCosts.clear();
    this.sourceMaterialCosts.clear();
  }
}
