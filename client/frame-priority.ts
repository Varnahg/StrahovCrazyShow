import type { Scene } from "@babylonjs/core/scene";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import { renderOption } from "./render-options.mjs";

export const FAST_FOG_END = 38;
export const FAST_FAR_PLANE = 42;

export function framePriorityRequested(url: Pick<Location,"hostname"|"search"> & Partial<Pick<Location,"origin">> | undefined) {
  return renderOption(url,"speed60");
}

const requested=framePriorityRequested(globalThis.location);

export function framePriority(scene: Scene) {
  return requested && scene.getEngine().isWebGPU && scene.activeCamera?.name==="follow";
}

type Candidates = ReturnType<Scene["getActiveMeshCandidates"]>;

/** Only the primary speed view has limited draw distance. Keep all simulation,
 * controller and shadow owners intact. Camera motion never uses a stale list. */
export class NearView {
  private readonly candidates: Candidates={data:[],length:0};

  constructor(scene: Scene,private readonly camera: Camera) {
    camera.maxZ=FAST_FAR_PLANE;
    scene.fogMode=3; // Scene.FOGMODE_LINEAR
    scene.fogStart=14;
    scene.fogEnd=FAST_FOG_END;
  }

  select(input: Candidates) {
    const eye=this.camera.globalPosition, output=this.candidates;
    let count=0;
    for(let i=0;i<input.length;i++) {
      const m=input.data[i], tag=m.metadata;
      if(tag && !m.alwaysSelectAsActiveMesh && !m.infiniteDistance && !m.actionManager) {
        if(tag.kind==="vehicle-part" && tag.assetId==="campus-hatchback") {
          const root=tag.wheelIndex===undefined ? m.parent : m.parent?.parent;
          if(root && !root.parent && root.metadata?.representation==="parking-bay" && "position" in root) {
            const p=root.position as {x:number;z:number};
            const dx=eye.x-p.x, dz=eye.z-p.z;
            if(dx*dx+dz*dz>FAST_FAR_PLANE*FAST_FAR_PLANE)continue;
          }
        } else if(tag.sourcePack || tag.cadBuilding || tag.sourceTreeModel || tag.buildingFoundation) {
          m.computeWorldMatrix();
          const box=m.getBoundingInfo().boundingBox;
          const dx=Math.max(0,box.minimumWorld.x-eye.x,eye.x-box.maximumWorld.x);
          const dz=Math.max(0,box.minimumWorld.z-eye.z,eye.z-box.maximumWorld.z);
          if(dx*dx+dz*dz>FAST_FAR_PLANE*FAST_FAR_PLANE) continue;
        }
      }
      output.data[count++]=m;
    }
    output.length=output.data.length=count;
    return output;
  }

  release() {this.candidates.length=this.candidates.data.length=0;}
}
