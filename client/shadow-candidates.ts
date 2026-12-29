import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Node } from "@babylonjs/core/node";
import type { Scene } from "@babylonjs/core/scene";

// Přesun celé skupiny zachová pořadí a identity meshů. Starý výběr podle
// vzdálenosti v takovém případě neplatí ani během prvního snímku.
const locations = new WeakMap<Scene, number>();
export function shadowPlacementRevision(scene: Scene) {
  return locations.get(scene) ?? 0;
}
export function invalidateShadowPlacement(scene: Scene) {
  locations.set(scene, shadowPlacementRevision(scene) + 1);
}

type Input = {
  player: { x: number; z: number };
  quality: string;
  avatars?: Iterable<{ root: Node; target: { id: string; vehicle: boolean } }>;
  localId?: string;
};
type ShadowMap = { renderList: AbstractMesh[] | null };
type Classifier = (mesh: AbstractMesh, activeOnly: boolean) => false | "opaque" | "alpha-test";

/** Spread the 400ms broad phase over frames. Never cache transforms, light
 * frustum tests or the current enabled state: the shadow pass owns those. */
export class ShadowCandidates {
  private readonly slots: AbstractMesh[] = [];
  private readonly included: boolean[] = [];
  private readonly roots = new Map<Node, boolean>();
  private cursor = 0;
  private span = 0;
  private x = 0;
  private z = 0;
  private previous?: ShadowMap;
  private published?: AbstractMesh[];
  private count = 0;

  reset() {
    this.slots.length = this.included.length = 0;
    this.previous = this.published = undefined;
    this.cursor = this.span = this.count = 0;
    this.roots.clear();
  }

  private permitted(mesh: AbstractMesh) {
    // Match getChildMeshes: the root itself is not a descendant. A local
    // pedestrian wins even if a second avatar root is nested below it.
    let avatar = false;
    for (let node = mesh.parent; node; node = node.parent) {
      const own = this.roots.get(node);
      if (own) return true;
      if (own === false) avatar = true;
    }
    return !avatar;
  }

  private eligible(mesh: AbstractMesh, input: Input, classify: Classifier) {
    if (mesh.isDisposed()) return false;
    mesh.receiveShadows = mesh.metadata?.receiveShadows !== false;
    if (this.roots.size && !this.permitted(mesh)) return false;
    mesh.computeWorldMatrix();
    const kind = classify(mesh, false);
    if (!kind || (kind === "alpha-test" && input.quality === "low")) return false;
    const {minimumWorld:min, maximumWorld:max} = mesh.getBoundingInfo().boundingBox;
    const {x,z} = input.player;
    return Math.hypot(Math.max(min.x-x,0,x-max.x), Math.max(min.z-z,0,z-max.z)) <= 85;
  }

  update(map: ShadowMap, meshes: AbstractMesh[], input: Input, dt: number,
    force: boolean, classify: Classifier) {
    const n = meshes.length;
    const dx = input.player.x - this.x, dz = input.player.z - this.z;
    const full = force || this.previous !== map || this.published !== map.renderList ||
      this.count !== map.renderList?.length || dx*dx+dz*dz > 12*12 || n > this.span*4;
    // Keep an index's phase fixed across additions and removals. Resizing
    // the ring mid-turn can postpone the next visit past its 400ms budget.
    // A major load starts a fresh full sweep with a new distribution.
    if (full) this.span = Math.max(12,n);
    const start = full ? 0 : this.cursor;
    const take = full ? this.span : Math.min(this.span, Math.ceil(this.span * (dt / 0.4)));
    const end = start + take, wrap = end - this.span;
    let changed = full || n !== this.slots.length, visits = 0;

    for (const {root,target} of input.avatars ?? []) {
      const own = target.id === input.localId && !target.vehicle && root.isEnabled();
      this.roots.set(root, own || this.roots.get(root) === true);
    }
    try {
      // Babylon swaps the last entry into a removed slot. Also catch a
      // same-length replacement synchronously, before deferred notifications.
      for (let i=0;i<n;i++) {
        const mesh=meshes[i];
        const replaced=this.slots[i] !== mesh;
        const phase = i < this.span ? i : i % this.span;
        if (!replaced && !(phase>=start && phase<end) && phase>=wrap) continue;
        visits++;
        const include=this.eligible(mesh,input,classify);
        if (include !== this.included[i] || (replaced && include)) changed=true;
        this.slots[i]=mesh;
        this.included[i]=include;
      }
    } finally { this.roots.clear(); }
    this.slots.length=this.included.length=n;
    this.cursor=wrap>=0?wrap:end;
    if (full || wrap>=0) {
      this.x=input.player.x;
      this.z=input.player.z;
    }
    if (changed) {
      // Mutating the observed array through zero dirties all Babylon lights.
      const list: AbstractMesh[]=[];
      for(let i=0;i<n;i++) if(this.included[i])list.push(this.slots[i]);
      map.renderList=list;
      this.published=list;
      this.previous=map;
      this.count=list.length;
    }
    return visits;
  }
}
