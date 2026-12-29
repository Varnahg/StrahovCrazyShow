import { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { Node } from "@babylonjs/core/node";
import type { Scene } from "@babylonjs/core/scene";
import { NearView } from "./frame-priority";

type Candidates = ReturnType<Scene["getActiveMeshCandidates"]>;
type Owner = { root: Node; checked: number; revision: number };
type Part = { mesh: AbstractMesh; owner: Owner; revision: number };
type State = { _isDirty: boolean; _boundingInfoIsDirty: boolean; _parentUpdateId: number };

const node = Node.prototype, transform = TransformNode.prototype;

export function staticRangeRequested(location?: Pick<Location,"hostname" | "search">) {
  if (!location || !["127.0.0.1","localhost","[::1]"].includes(location.hostname)) return false;
  const flags = new URLSearchParams(location.search).getAll("staticRange");
  return flags.length === 1 && flags[0] === "1";
}

function outside(mesh: AbstractMesh, x: number, z: number, limit: number) {
  const box = mesh.getBoundingInfo().boundingBox;
  return box.minimumWorld.x-x > limit || box.minimumWorld.z-z > limit ||
    x-box.maximumWorld.x > limit || z-box.maximumWorld.z > limit;
}

/** One proof per root per synchronous scan, even for nonadjacent siblings.
 * Never share a proof across a callback, camera, retry or second selection
 * with the same render id. Children and their live bounds remain independent. */
export class StaticRangeSelection {
  private readonly candidates: Candidates = {data:[],length:0};
  private readonly owners = new WeakMap<Node,Owner>();
  private readonly far: (Part | undefined)[] = [];
  private readonly pending: (AbstractMesh | undefined)[] = [];
  private x = Infinity;
  private z = Infinity;
  private reach = 0;
  private epoch = 0;

  constructor(scene: Scene, private readonly camera: Camera) {
    // Use the very same camera, distant geometry and fog initialization.
    new NearView(scene,camera);
  }

  private owner(root: Node) {
    let owner = this.owners.get(root);
    if (!owner) {
      owner = {root,checked:0,revision:-1};
      this.owners.set(root,owner);
    }
    return owner;
  }

  private valid(mesh: AbstractMesh, hit: Part, border: number) {
    const owner = hit.owner, root = owner.root;
    const state = mesh as unknown as State;
    if (mesh !== hit.mesh || mesh.parent !== root || mesh.alwaysSelectAsActiveMesh ||
        mesh.actionManager || mesh._currentRenderId === Number.MAX_VALUE ||
        state._isDirty !== false || state._boundingInfoIsDirty) return false;

    // Nonstandard methods can run application code between two siblings.
    if (mesh.getBoundingInfo !== AbstractMesh.prototype.getBoundingInfo || mesh._masterMesh ||
        mesh.isSynchronized !== node.isSynchronized || mesh.isSynchronizedWithParent !== node.isSynchronizedWithParent ||
        mesh._isSynchronized !== transform._isSynchronized || root.parent ||
        root.isSynchronized !== node.isSynchronized || root._isSynchronized !== transform._isSynchronized) {
      const result = outside(mesh,this.x,this.z,border) &&
        mesh._childUpdateId === hit.revision && mesh.isSynchronized();
      this.epoch++;
      return result;
    }
    if (!outside(mesh,this.x,this.z,border) || mesh._childUpdateId !== hit.revision) return false;
    if (owner.checked !== this.epoch) {
      if ((root as unknown as State)._isDirty || !root.isSynchronized()) return false;
      owner.revision = root._childUpdateId;
      owner.checked = this.epoch;
    }
    return state._parentUpdateId === owner.revision && mesh._isSynchronized();
  }

  select(input: Candidates) {
    const eye = this.camera.globalPosition, output = this.candidates;
    const limitSquared = this.camera.maxZ*this.camera.maxZ;
    const far = this.far, pending = this.pending;
    if (Math.abs(eye.x-this.x)>4 || Math.abs(eye.z-this.z)>4 || this.reach !== this.camera.maxZ) {
      far.length = 0;
      this.x = eye.x;
      this.z = eye.z;
      this.reach = this.camera.maxZ;
    }
    if (far.length > input.length) far.length = input.length;
    const border = this.reach+4;
    this.epoch++;
    let remaining = 0;
    try {
      // Snapshot membership before computeWorldMatrix can run observers.
      for (let i=0; i<input.length; i++) {
        const mesh = input.data[i], hit = far[i];
        if (hit && this.valid(mesh,hit,border)) continue;
        if (hit) far[i] = undefined;
        pending[remaining++] = mesh;
      }

      let count = 0, slot = 0;
      for (let i=0; i<remaining; i++) {
        const m = pending[i]!, tag = m.metadata;
        if (tag && !m.alwaysSelectAsActiveMesh && !m.infiniteDistance && !m.actionManager) {
          if (tag.kind === "vehicle-part" && tag.assetId === "campus-hatchback") {
            const root = tag.wheelIndex === undefined ? m.parent : m.parent?.parent;
            if (root && !root.parent && root.metadata?.representation === "parking-bay" && "position" in root) {
              const p = root.position as {x:number;z:number};
              const dx = eye.x-p.x, dz = eye.z-p.z;
              if (dx*dx+dz*dz > limitSquared) continue;
            }
          } else if (tag.sourcePack || tag.cadBuilding || tag.sourceTreeModel || tag.buildingFoundation) {
            m.computeWorldMatrix();
            const box = m.getBoundingInfo().boundingBox;
            const dx = Math.max(0,box.minimumWorld.x-eye.x,eye.x-box.maximumWorld.x);
            const dz = Math.max(0,box.minimumWorld.z-eye.z,eye.z-box.maximumWorld.z);
            if (dx*dx+dz*dz > limitSquared) {
              const root = m.parent;
              if (tag.assetKey && root?.metadata?.worldAsset && root.metadata.key === tag.assetKey &&
                  !root.parent && !m._masterMesh && !m.hasThinInstances && !m.skeleton && !m.morphTargetManager &&
                  (box.minimumWorld.x-this.x>border || box.minimumWorld.z-this.z>border ||
                   this.x-box.maximumWorld.x>border || this.z-box.maximumWorld.z>border)) {
                while (slot<input.length && input.data[slot]!==m) slot++;
                if (slot<input.length) far[slot++] = {mesh:m,owner:this.owner(root),revision:m._childUpdateId};
              }
              continue;
            }
          }
        }
        output.data[count++] = m;
      }
      output.length = output.data.length = count;
      return output;
    } finally {
      pending.fill(undefined,0,remaining);
    }
  }

  release() { this.candidates.length = this.candidates.data.length = 0; }
}
