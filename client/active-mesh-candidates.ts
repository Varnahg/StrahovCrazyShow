import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Observer } from "@babylonjs/core/Misc/observable";
import type { Scene } from "@babylonjs/core/scene";

type CandidateProvider = Scene["getActiveMeshCandidates"];
type Registration = { mesh: AbstractMesh | null; observer: Observer<boolean> };
const tracked = new WeakMap<Scene, EnabledMeshCandidates>();
let activation = 0;

function useRegistrationSlots() {
  const url = globalThis.location;
  if (!url || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
    return false;
  const values = new URLSearchParams(url.search).getAll("enabledSlots");
  return values.length === 1 && values[0] === "1";
}

/** Removes only effectively disabled nodes that native Scene evaluation would
 * skip. Visibility, frustum, readiness, instances and LOD stay Babylon's job.
 * Pass the known default provider captured directly after constructing Scene;
 * an already replaced provider is deliberately left alone.
 */
export class EnabledMeshCandidates {
  private readonly observers = new Map<
    AbstractMesh,
    Observer<boolean> | Registration
  >();
  private readonly slots?: Registration[];
  private readonly candidates = { data: [] as AbstractMesh[], length: 0 };
  private readonly detachScene: (() => void)[] = [];
  private sourceLength = -1;
  private dirty = true;
  private disposed = false;
  private revision = 0;
  private readonly invalidate = (enabled?: boolean) => {
    this.dirty = true;
    if (enabled !== false) this.revision = ++activation;
  };

  /** The beam may defer disabled transforms only while *all* nodes are
   * observed. An add can precede Babylon's deferred notification. */
  static activationRevision(scene: Scene) {
    const owner = tracked.get(scene);
    return owner && owner.observers.size === scene.meshes.length ? owner.revision : undefined;
  }

  constructor(
    private readonly scene: Scene,
    private readonly defaultProvider: CandidateProvider,
  ) {
    if (scene.getActiveMeshCandidates !== defaultProvider) return;
    const source = defaultProvider.call(scene);
    if (source.data !== scene.meshes || source.length !== scene.meshes.length)
      return;
    if (useRegistrationSlots()) this.slots = [];
    const added = scene.onNewMeshAddedObservable.add((mesh) => {
      // Babylon defers added notifications. Removal/disposal can precede them.
      if (!this.disposed && scene.meshes.includes(mesh)) {
        this.track(mesh);
        this.invalidate();
      }
    });
    const removed = scene.onMeshRemovedObservable.add((mesh) => {
      this.untrack(mesh);
      this.invalidate();
    });
    const disposed = scene.onDisposeObservable.add(() => this.dispose());
    this.detachScene.push(
      () => scene.onNewMeshAddedObservable.remove(added),
      () => scene.onMeshRemovedObservable.remove(removed),
      () => scene.onDisposeObservable.remove(disposed),
    );
    for (const mesh of scene.meshes) this.track(mesh);
    this.revision = ++activation;
    tracked.set(scene, this);
    scene.getActiveMeshCandidates = this.provide;
  }

  private track(mesh: AbstractMesh) {
    if (!this.observers.has(mesh)) this.register(mesh);
  }

  private register(mesh: AbstractMesh) {
    const observer = mesh.onEffectiveEnabledStateChangedObservable.add(
      this.invalidate,
    );
    const entry = this.slots ? { mesh, observer } : observer;
    this.observers.set(mesh, entry);
    // provide() can register a replacement before the deferred add callback.
    this.revision = ++activation;
    return entry;
  }

  private untrack(mesh: AbstractMesh) {
    const entry = this.observers.get(mesh);
    if (!entry) return;
    // All slots for the same mesh share one registration. Invalidate even a
    // duplicate or a remove/add in one task, without retaining a removed mesh.
    let observer: Observer<boolean>;
    if ("observer" in entry) {
      entry.mesh = null;
      observer = entry.observer;
    } else observer = entry;
    mesh.onEffectiveEnabledStateChangedObservable.remove(observer);
    this.observers.delete(mesh);
  }

  private readonly provide: CandidateProvider = () => {
    const source = this.defaultProvider.call(this.scene);
    // Unknown candidate policies are not cached or narrowed. Retained references
    // to this callback also remain safe after its owner is disposed.
    if (
      this.disposed ||
      source.data !== this.scene.meshes ||
      source.length !== this.scene.meshes.length
    ) {
      this.dirty = true;
      return source;
    }
    // Newly constructed meshes must be seen in this JS task, before Babylon's
    // deferred onNewMeshAddedObservable. A same-length remove/add marks dirty
    // synchronously through onMeshRemovedObservable.
    if (this.dirty || this.sourceLength !== source.length) {
      this.candidates.length = 0;
      const slots = this.slots;
      if (slots) {
        // Cache registration only. A child can query its parent's live
        // enabled state before the parent's notification has run.
        for (let i = 0; i < source.length; i++) {
          const mesh = source.data[i];
          if (slots[i]?.mesh !== mesh) {
            const entry = this.observers.get(mesh) ?? this.register(mesh);
            // This owner always creates registrations when slots exist.
            slots[i] = entry as Registration;
          }
          if (mesh.isEnabled())
            this.candidates.data[this.candidates.length++] = mesh;
        }
        slots.length = source.length;
      } else {
        for (let i = 0; i < source.length; i++) {
          const mesh = source.data[i];
          this.track(mesh);
          if (mesh.isEnabled())
            this.candidates.data[this.candidates.length++] = mesh;
        }
      }
      this.candidates.data.length = this.candidates.length;
      this.sourceLength = source.length;
      this.dirty = false;
    }
    return this.candidates;
  };

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (tracked.get(this.scene) === this) tracked.delete(this.scene);
    // Do not replace an octree/custom provider installed by a later owner.
    if (this.scene.getActiveMeshCandidates === this.provide)
      this.scene.getActiveMeshCandidates = this.defaultProvider;
    for (const detach of this.detachScene) detach();
    this.detachScene.length = 0;
    for (const mesh of this.observers.keys()) this.untrack(mesh);
    if (this.slots) this.slots.length = 0;
    this.candidates.data.length = this.candidates.length = 0;
  }
}
