import type { Scene } from "@babylonjs/core/scene";
import { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial";
import { BenchmarkRenderProfile } from "./benchmark-render-profile";
import { driveStreetLightName } from "./drive-street-light-slot";

const glCalls = [
  "drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced",
  "getQueryParameter", "clientWaitSync", "getParameter", "getProgramParameter",
  "getShaderParameter", "compileShader", "linkProgram", "getUniformLocation",
  "bufferData", "bufferSubData", "texImage2D", "texSubImage2D",
  "readPixels", "bindFramebuffer", "clear", "flush", "finish",
] as const;

type Phase = "lights" | "stable-lights" | "scene";
type EffectIdentity = { key?: string };

function fingerprint(key: string) {
  let hash = 2166136261;
  for (let index = 0; index < key.length; index++)
    hash = Math.imul(hash ^ key.charCodeAt(index), 16777619);
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function keepSlowest<T extends { ms: number }>(samples: T[], sample: T) {
  const index = samples.findIndex(entry => entry.ms < sample.ms);
  if (index >= 0) samples.splice(index, 0, sample);
  else if (samples.length < 12) samples.push(sample);
  if (samples.length > 12) samples.pop();
}

export class DriveRenderProfile {
  private readonly render: BenchmarkRenderProfile;
  private readonly restore: (() => void)[] = [];
  private readonly slow: { call: string; phase: Phase; ms: number }[] = [];
  private readonly targets: { name: string; ms: number }[] = [];
  private readonly groupStart = new Map<number, number>();
  private readonly groups: { id: number; ms: number }[] = [];
  private readonly meshes: { name: string; material?: string; indices: number; ms: number }[] = [];
  private readonly glStats: { call: string; count: number; ms: number }[] = [];
  private readonly effects = { count: 0, ms: 0, maxMs: 0 };
  private readonly linkedEffects: { key: string; requestedLightDefines: string[]; linksDuringCall: number; ms: number }[] = [];
  private linkedEffectCalls = 0;
  private lastLightSignature?: string;
  private readonly scene: Scene;
  private draw = false;
  private meshCount = 0;
  private meshMs = 0;
  private phase?: Phase;
  private disposed = false;

  constructor(scene: Scene, gl: object | undefined, private readonly now = () => performance.now(), deepDraw = false,
    private readonly traceLightTransitions = false) {
    this.scene = scene;
    this.render = new BenchmarkRenderProfile(scene, now, (target, ms) => {
      if (ms >= 2) keepSlowest(this.targets, { name: target.name, ms });
    });
    const context = gl as Record<string, unknown> | undefined;
    if (context) for (const call of glCalls) {
      const original = context[call];
      if (typeof original !== "function") continue;
      const own = Object.getOwnPropertyDescriptor(context, call);
      const profile = this;
      const counter = { call, count: 0, ms: 0 };
      const wrapped = function (this: object, ...args: unknown[]) {
        const phase = profile.phase;
        if (!phase) return Reflect.apply(original, this, args);
        const started = now();
        try { return Reflect.apply(original, this, args); }
        finally {
          const ms = now() - started;
          if (deepDraw && profile.draw) {
            counter.count++;
            counter.ms += ms;
          }
          if (ms >= 5) keepSlowest(profile.slow, { call, phase, ms });
        }
      };
      try {
        context[call] = wrapped;
        if (context[call] !== wrapped) continue;
        this.glStats.push(counter);
        this.restore.push(() => {
          if (context[call] !== wrapped) return;
          if (own) Object.defineProperty(context, call, own);
          else delete context[call];
        });
      } catch { /* A host method can be immutable; leave it untouched. */ }
    }
    if (deepDraw) {
      const observe = <T>(observable: import("@babylonjs/core/Misc/observable").Observable<T>, listener: (data: T) => void) => {
        const observer = observable.add(listener);
        this.restore.push(() => { observable.remove(observer); });
      };
      observe(scene.onBeforeDrawPhaseObservable, () => { this.draw = this.phase === "scene"; });
      observe(scene.onAfterDrawPhaseObservable, () => { this.draw = false; });
      observe(scene.onBeforeRenderingGroupObservable, group => {
        if (this.draw) this.groupStart.set(group.renderingGroupId, now());
      });
      observe(scene.onAfterRenderingGroupObservable, group => {
        const start = this.groupStart.get(group.renderingGroupId);
        if (start !== undefined) {
          this.groupStart.delete(group.renderingGroupId);
          keepSlowest(this.groups, { id: group.renderingGroupId, ms: now() - start });
        }
      });
      const profile = this, original = SubMesh.prototype.render;
      const render: typeof original = function (this: SubMesh, alpha, submittedIndexCount) {
        if (!profile.draw) return original.call(this, alpha, submittedIndexCount);
        const start = now();
        try { return original.call(this, alpha, submittedIndexCount); }
        finally {
          const ms = now() - start;
          profile.meshCount++;
          profile.meshMs += ms;
          if (ms >= 3) {
            const mesh = this.getMesh();
            const avatar = mesh.name.startsWith("avatar ");
            const renderingMesh = this.getRenderingMesh();
            const root = renderingMesh.getMaterialForRenderPass(scene.getEngine().currentRenderPassId) ?? renderingMesh.material;
            const material = root instanceof MultiMaterial ? root.subMaterials[this.materialIndex] : root;
            keepSlowest(profile.meshes, {
              name: avatar ? "avatar" : mesh.name,
              material: avatar ? undefined : material?.name,
              indices: submittedIndexCount ?? this.indexCount, ms,
            });
          }
        }
      };
      SubMesh.prototype.render = render;
      this.restore.push(() => { if (SubMesh.prototype.render === render) SubMesh.prototype.render = original; });
      const effectHost = scene.getEngine() as unknown as { createEffect: (...args: unknown[]) => unknown };
      const create = effectHost.createEffect;
      const link = this.glStats.find(stat => stat.call === "linkProgram");
      const wrapped = function (this: typeof effectHost, ...args: unknown[]) {
        if (!profile.draw) return Reflect.apply(create, this, args);
        const beforeLink = link?.count ?? 0;
        const start = now();
        let result: unknown;
        try { return result = Reflect.apply(create, this, args); }
        finally {
          const ms = now() - start;
          profile.effects.count++;
          profile.effects.ms += ms;
          profile.effects.maxMs = Math.max(profile.effects.maxMs, ms);
          const programs = (link?.count ?? 0) - beforeLink;
          const effect = result as EffectIdentity | undefined;
          if (profile.traceLightTransitions && programs) {
            profile.linkedEffectCalls++;
            if (typeof effect?.key === "string") {
              // A call may link a fallback before it returns. The key contains
              // the requested defines, including the pre-fallback variant.
              const requestedLightDefines = effect.key.match(
                /#define (?:LIGHT|POINTLIGHT|DIRLIGHT|SPOTLIGHT|HEMILIGHT|SHADOW|LIGHT_FALLOFF)[A-Z_]*\d+\b/g,
              ) ?? [];
              keepSlowest(profile.linkedEffects, { key: fingerprint(effect.key),
                requestedLightDefines: requestedLightDefines.slice(0, 24), linksDuringCall: programs, ms });
            }
          }
        }
      };
      effectHost.createEffect = wrapped;
      this.restore.push(() => { if (effectHost.createEffect === wrapped) effectHost.createEffect = create; });
    }
    scene.onDisposeObservable.addOnce(() => this.dispose());
  }

  run(prepareLights: () => void, stabilizeLights: () => void, renderScene: () => void) {
    const start = this.now();
    this.slow.length = 0;
    this.targets.length = 0;
    this.meshes.length = 0;
    this.groups.length = 0;
    this.groupStart.clear();
    this.meshCount = this.meshMs = 0;
    this.effects.count = this.effects.ms = this.effects.maxMs = 0;
    this.linkedEffects.length = 0;
    this.linkedEffectCalls = 0;
    for (const stat of this.glStats) stat.count = stat.ms = 0;
    this.render.beginFrame();
    let prepared = start, stable = start, done = start;
    try {
      this.phase = "lights";
      prepareLights();
      prepared = this.now();
      this.phase = "stable-lights";
      stabilizeLights();
      stable = this.now();
      this.phase = "scene";
      renderScene();
      done = this.now();
    } finally {
      this.phase = undefined;
      this.draw = false;
    }
    const linkedPrograms = this.glStats.find(stat => stat.call === "linkProgram")?.count ?? 0;
    const lights = linkedPrograms || this.traceLightTransitions ? this.scene.lights.filter(light => light.isEnabled())
      .map(light => {
        const generator = light.getShadowGenerator(this.scene.activeCamera) ?? light.getShadowGenerator();
        return { type: light.getTypeID(), shadowEnabled: light.shadowEnabled,
          hasShadowMap: Boolean(generator?.getShadowMap()), name: light.name,
          ...(light.name === driveStreetLightName ? { muted: light.intensity === 0 } : {}),
        };
      }) : undefined;
    const signature = this.traceLightTransitions ? JSON.stringify(lights) : undefined;
    const lightTransition = signature !== this.lastLightSignature;
    this.lastLightSignature = signature;
    return {
      startedAtMs: start, endedAtMs: done, totalMs: done - start,
      lightsMs: prepared - start, stableLightsMs: stable - prepared, sceneMs: done - stable,
      sceneCpu: this.render.endFrame(), glHooks: this.glStats.length,
      slowGl: this.slow.slice(), slowTargets: this.targets.slice(),
      groups: this.groups.slice(), meshCount: this.meshCount, meshMs: this.meshMs, slowMeshes: this.meshes.slice(),
      glDraw: this.glStats.filter(stat => stat.count > 0).map(stat => ({ ...stat })),
      linkedPrograms, effects: { ...this.effects },
      ...(linkedPrograms || lightTransition ? { lights } : {}),
      ...(this.traceLightTransitions ? { lightTransition, linkedEffects: this.linkedEffects.slice(),
        linkedEffectCallsOmitted: this.linkedEffectCalls - this.linkedEffects.length,
      } : {}),
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.phase = undefined;
    for (const restore of this.restore.splice(0)) restore();
    this.render.dispose();
  }
}
