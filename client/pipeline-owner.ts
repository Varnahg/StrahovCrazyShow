import type { PipelineCalls, WebGpuCompilationProfile } from "./webgpu-compilation-profile";
import { MAX_OWNERS, OWNER } from "../shared/pipeline-owner-codes.ts";

// Local opt-in. No id, name, shader, hash, position or descriptor leaves the probe.
export { MAX_OWNERS, OWNER };
type Category = (typeof OWNER)[keyof typeof OWNER];
const ACTIVE_LIMIT = 1024;
type Counter = Pick<WebGpuCompilationProfile, "readPipelineCalls">;
type Frame = Pick<PipelineCalls, "generation" | "sync"> & { frameId: number; fromMs: number; toMs: number };
type Method = (this: unknown, ...args: unknown[]) => unknown;
type Cache = { _createRenderPipeline: Method; _device: object };
type Engine = {
  isWebGPU: boolean;
  compatibilityMode: boolean;
  frameId: number;
  currentRenderPassId: number;
  _currentMaterialContext?: object;
  _currentDrawContext?: object;
  _currentEffect?: object;
  _device?: object;
  _cacheRenderPipeline?: Cache;
  onDisposeObservable: { addOnce(fn: () => void): { remove(defer?: boolean): void } };
};
type Material = {
  name?: unknown;
  _materialContext?: object;
  metadata?: { vegetation?: string };
  getClassName(): string;
};
type Mesh = {
  material?: Material;
  metadata?: { kind?: string; vegetation?: string; photographicGrass?: boolean; sourceLevel?: string; sourcePack?: string };
  subMeshes?: {
    _getDrawWrapper(
      passId: number,
      create: false,
    ):
      | {
          drawContext: object;
          materialContext: object;
          effect: object;
        }
      | undefined;
  }[];
};
type Scene = {
  activeCamera?: { renderPassId: number };
  getCachedMaterial(): Material | null;
  getActiveMeshes(): { length: number; data: Mesh[] };
};

export function pipelineOwnersRequested(location?: Pick<Location, "hostname" | "search">) {
  if (!location || !["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)) return false;
  const values = new URLSearchParams(location.search).getAll("pipelineOwners");
  return values.length === 1 && values[0] === "1";
}

function category(engine: Engine, scene: Scene, effect: unknown): Category {
  const pass = engine.currentRenderPassId;
  if (
    !Number.isSafeInteger(pass) ||
    pass < 0 ||
    !effect ||
    engine._currentEffect !== effect ||
    !engine._currentDrawContext ||
    scene.activeCamera?.renderPassId !== pass
  )
    return OWNER.unknown;
  const mat = scene.getCachedMaterial();
  if (!mat?._materialContext || mat._materialContext !== engine._currentMaterialContext) return OWNER.unknown;
  const className = mat.getClassName();
  const grass = mat.metadata?.vegetation === "grass" && className === "PBRMaterial";
  let kind: Category = OWNER.unknown;
  if (!grass) {
    if (className !== "StandardMaterial") return OWNER.otherMaterial;
    switch (mat.name) {
      case "cockpit:brushed-trim":
        kind = OWNER.cockpitTrim;
        break;
      case "instrument lighting":
        kind = OWNER.instruments;
        break;
      case "reality brown timber frames":
        kind = OWNER.timber;
        break;
      case "reality glass 0 0":
      case "reality glass 1 0":
      case "reality glass 2 0":
        kind = OWNER.glass;
        break;
      case "reality glass 0 1":
      case "reality glass 1 1":
      case "reality glass 2 1":
        kind = OWNER.litGlass;
        break;
      default:
        return OWNER.otherMaterial;
    }
  }

  // The medium and far batches share a material. Confirm the already bound
  // wrapper for this pass instead of inferring the LOD from the material.
  const active = scene.getActiveMeshes();
  if (
    !Number.isSafeInteger(active.length) ||
    active.length < 1 ||
    active.length > ACTIVE_LIMIT ||
    active.length > active.data.length
  )
    return OWNER.unknown;
  for (let i = 0; i < active.length; i++) {
    const mesh = active.data[i];
    if (mesh?.material !== mat || mesh.subMeshes?.length !== 1) continue;
    const draw = mesh.subMeshes[0]._getDrawWrapper(pass, false);
    if (
      !draw ||
      draw.drawContext !== engine._currentDrawContext ||
      draw.materialContext !== mat._materialContext ||
      draw.effect !== effect
    )
      continue;
    const meta = mesh.metadata;
    if (kind === OWNER.cockpitTrim || kind === OWNER.instruments)
      return meta?.kind === "cockpit" ? kind : OWNER.unknown;
    if (!grass) return meta?.sourcePack === "architecture-reality" ? kind : OWNER.unknown;
    if (meta?.photographicGrass !== true || meta.vegetation !== "grass") return OWNER.unknown;
    if (meta.sourceLevel === "far") return OWNER.farGrass;
    if (meta.sourceLevel === "medium" || meta.sourceLevel === "near") return OWNER.otherGrass;
    return OWNER.unknown;
  }
  return OWNER.unknown;
}

const slot = () => ({ frameId: -1, generation: 0, first: 0, last: 0, count: 0, codes: new Uint8Array(MAX_OWNERS) });
const counters = (): PipelineCalls => ({ generation: 0, sync: 0, async: 0, modules: 0 });
type Lifetime = {
  engine: Engine;
  scene: Scene;
  cache: Cache;
  device: object;
  counter: Counter;
  now: () => number;
  slots: ReturnType<typeof slot>[];
  calls: PipelineCalls;
};

function capture(s: Lifetime, effect: unknown) {
  const { engine, scene, calls } = s;
  const id = engine.frameId;
  if (
    !Number.isSafeInteger(id) ||
    id < 0 ||
    engine._cacheRenderPipeline !== s.cache ||
    s.cache._device !== s.device ||
    engine._device !== s.device ||
    !s.counter.readPipelineCalls(calls)
  )
    return;
  if (!Number.isSafeInteger(calls.generation) || calls.generation < 1) return;
  const t = s.now();
  const entry = s.slots[id % s.slots.length];
  if (entry.frameId !== id || entry.generation !== calls.generation) {
    entry.frameId = id;
    entry.generation = calls.generation;
    entry.count = 0;
    entry.first = t;
  }
  if (entry.count > MAX_OWNERS) return;
  entry.last = t;
  if (++entry.count > MAX_OWNERS) return;
  entry.codes[entry.count - 1] = OWNER.unknown;
  entry.codes[entry.count - 1] = category(engine, scene, effect);
}

export type PipelineOwnerProbe = {
  /** Call only when copying a completed history into a detected hitch.
   * Undefined means unavailable, incomplete, overflowed or no sync calls. */
  read(frame: Frame): number[] | undefined;
  dispose(): void;
};

function copyCodes(s: Lifetime, frame: Frame, wrapper: Method) {
  if (
    s.engine._device !== s.device ||
    s.engine._cacheRenderPipeline !== s.cache ||
    s.cache._device !== s.device ||
    Object.getOwnPropertyDescriptor(s.cache, "_createRenderPipeline")?.value !== wrapper ||
    !Number.isSafeInteger(frame.frameId) ||
    !Number.isFinite(frame.fromMs) ||
    !Number.isFinite(frame.toMs) ||
    frame.fromMs < 0 ||
    frame.frameId < 0 ||
    !Number.isSafeInteger(frame.sync) ||
    frame.sync < 1 ||
    frame.sync > MAX_OWNERS
  )
    return;
  const entry = s.slots[frame.frameId % s.slots.length];
  if (
    entry.frameId !== frame.frameId ||
    entry.generation !== frame.generation ||
    entry.count !== frame.sync ||
    !(entry.first >= frame.fromMs && entry.last <= frame.toMs && entry.last >= entry.first) ||
    !s.counter.readPipelineCalls(s.calls) ||
    s.calls.generation !== frame.generation
  )
    return;
  return Array.from(entry.codes.subarray(0, entry.count));
}

export function installPipelineOwners(
  host: object,
  activeScene: object,
  counter: Counter,
  location: Pick<Location, "hostname" | "search"> | undefined,
  now: () => number = () => performance.now(),
): PipelineOwnerProbe | undefined {
  if (!pipelineOwnersRequested(location)) return;
  const engine = host as Engine,
    scene = activeScene as Scene;
  const cache = engine._cacheRenderPipeline,
    device = engine._device;
  if (
    !engine.isWebGPU ||
    !engine.compatibilityMode ||
    (engine.constructor as { Version?: string }).Version !== "9.40.0" ||
    !device ||
    !cache ||
    cache._device !== device ||
    typeof cache._createRenderPipeline !== "function" ||
    Object.hasOwn(cache, "_createRenderPipeline") ||
    !Object.isExtensible(cache)
  )
    return;
  const original = cache._createRenderPipeline;
  // N+1 may already be open when the hitch copies N-3 through N.
  let state: Lifetime | undefined = {
    engine,
    scene,
    cache,
    device,
    counter,
    now,
    slots: Array.from({ length: 5 }, slot),
    calls: counters(),
  };
  const wrapper: Method = function (effect) {
    const value = Reflect.apply(original, this, arguments);
    if (state && this === state.cache) {
      try {
        capture(state, effect);
      } catch {
        /* The observer cannot fail a draw. */
      }
    }
    return value;
  };
  let onDispose: { remove(defer?: boolean): void } | undefined;
  function dispose() {
    if (!state) return;
    const target = state.cache;
    state = undefined;
    if (Object.getOwnPropertyDescriptor(target, "_createRenderPipeline")?.value === wrapper)
      Reflect.deleteProperty(target, "_createRenderPipeline");
    onDispose?.remove(true);
    onDispose = undefined;
  }
  try {
    Object.defineProperty(cache, "_createRenderPipeline", { configurable: true, writable: true, value: wrapper });
    onDispose = engine.onDisposeObservable.addOnce(dispose);
  } catch {
    dispose();
    return;
  }
  return {
    read(frame) {
      try {
        return state && copyCodes(state, frame, wrapper);
      } catch {
        return undefined;
      }
    },
    dispose,
  };
}
