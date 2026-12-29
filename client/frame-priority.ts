import type { Scene } from "@babylonjs/core/scene";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { renderOption } from "./render-options.mjs";
import { createDistantBuildings } from "./distant-buildings";

export const FAST_FOG_START = 28;
export const FAST_FOG_END = 50;
// Keep a whole parked car behind the opaque end before dropping its root.
export const FAST_FAR_PLANE = FAST_FOG_END + 4;

export function framePriorityRequested(url: Pick<Location,"hostname"|"search"> & Partial<Pick<Location,"origin">> | undefined) {
  return renderOption(url,"speed60");
}

const requested=framePriorityRequested(globalThis.location);

export function framePriority(scene: Scene) {
  return requested && scene.getEngine().isWebGPU && scene.activeCamera?.name==="follow";
}

type Candidates = ReturnType<Scene["getActiveMeshCandidates"]>;

type FarPart = { mesh: AbstractMesh; root: AbstractMesh["parent"]; revision: number };

function outsideBand(box: ReturnType<AbstractMesh["getBoundingInfo"]>["boundingBox"], x: number, z: number, border: number) {
  return box.minimumWorld.x-x>border || box.minimumWorld.z-z>border ||
    x-box.maximumWorld.x>border || z-box.maximumWorld.z>border;
}

function stillOutside(mesh: AbstractMesh, x: number, z: number, border: number) {
  // Babylon 9.40 can replace a transform with an already clean vector.
  // isSynchronized() checks the vector, computeWorldMatrix also checks the node.
  const state=mesh as unknown as { _isDirty: boolean; _boundingInfoIsDirty: boolean };
  if (state._isDirty!==false || state._boundingInfoIsDirty) return false;
  // Bounds can also change in place without a new world-matrix revision.
  return outsideBand(mesh.getBoundingInfo().boundingBox,x,z,border);
}

/** Only the primary speed view has limited draw distance. Keep all simulation,
 * controller and shadow owners intact. Camera motion never uses a stale list. */
export class NearView {
  private readonly candidates: Candidates={data:[],length:0};
  private readonly far: (FarPart | undefined)[]=[];
  private readonly remainder: AbstractMesh[]=[];
  private x=Infinity;
  private z=Infinity;
  private reach=0;

  constructor(scene: Scene,private readonly camera: Camera) {
    camera.maxZ=FAST_FAR_PLANE;
    scene.fogMode=3; // Scene.FOGMODE_LINEAR
    scene.fogStart=FAST_FOG_START;
    scene.fogEnd=FAST_FOG_END;
    if (framePriority(scene) && scene.activeCamera === camera) createDistantBuildings(scene,camera);
  }

  select(input: Candidates) {
    const eye=this.camera.globalPosition, output=this.candidates;
    const limitSquared=this.camera.maxZ*this.camera.maxZ;
    const far=this.far;
    if (Math.abs(eye.x-this.x)>4 || Math.abs(eye.z-this.z)>4 || this.reach!==this.camera.maxZ) {
      far.length=0;
      this.x=eye.x;
      this.z=eye.z;
      this.reach=this.camera.maxZ;
    }
    if(far.length>input.length)far.length=input.length;
    const border=this.reach+4, rest=this.remainder;
    let remaining=0;
    for(let i=0;i<input.length;i++){
      const m=input.data[i], hit=far[i];
      if(hit && hit.mesh===m && m.parent===hit.root && !m.alwaysSelectAsActiveMesh && !m.actionManager &&
          m._currentRenderId!==Number.MAX_VALUE && stillOutside(m,this.x,this.z,border) &&
          m._childUpdateId===hit.revision && m.isSynchronized()) continue;
      if(hit)far[i]=undefined;
      rest[remaining++]=m;
    }
    let count=0;
    let slot=0;
    for(let i=0;i<remaining;i++) {
      const m=rest[i], tag=m.metadata;
      if(tag && !m.alwaysSelectAsActiveMesh && !m.infiniteDistance && !m.actionManager) {
        if(tag.kind==="vehicle-part" && tag.assetId==="campus-hatchback") {
          const root=tag.wheelIndex===undefined ? m.parent : m.parent?.parent;
          if(root && !root.parent && root.metadata?.representation==="parking-bay" && "position" in root) {
            const p=root.position as {x:number;z:number};
            const dx=eye.x-p.x, dz=eye.z-p.z;
            if(dx*dx+dz*dz>limitSquared)continue;
          }
        } else if(tag.sourcePack || tag.cadBuilding || tag.sourceTreeModel || tag.buildingFoundation) {
          m.computeWorldMatrix();
          const box=m.getBoundingInfo().boundingBox;
          const dx=Math.max(0,box.minimumWorld.x-eye.x,eye.x-box.maximumWorld.x);
          const dz=Math.max(0,box.minimumWorld.z-eye.z,eye.z-box.maximumWorld.z);
          if(dx*dx+dz*dz>limitSquared) {
            if(tag.assetKey && m.parent?.metadata?.worldAsset && m.parent.metadata.key===tag.assetKey &&
                !m.parent.parent && !m._masterMesh &&
                !m.hasThinInstances && !m.skeleton && !m.morphTargetManager){
              if(outsideBand(box,this.x,this.z,border)){
                while(slot<input.length && input.data[slot]!==m)slot++;
                if(slot<input.length)far[slot++]={mesh:m,root:m.parent,revision:m._childUpdateId};
              }
            }
            continue;
          }
        }
      }
      output.data[count++]=m;
    }
    rest.length=0;
    output.length=output.data.length=count;
    return output;
  }

  release() {this.candidates.length=this.candidates.data.length=0;}
}
