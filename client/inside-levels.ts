import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { IObserver } from "@babylonjs/core/Misc/observable";
import { Camera } from "@babylonjs/core/Cameras/camera";
import type { CadPoint3, CadSpace } from "../shared/cad-building-geometry";
import { cadFloorOf } from "./cad-geometry-budget";
import { cadMeshRole } from "./cad-interior-visibility";
import { createCadCandidateFilter } from "./cad-facing-ranges";

// A local display LOD. Leave the actual active list, shadow casters, collision
// geometry, tree budget and the selection of interactive doors untouched.
const shell = new Set(["wall", "column", "slab", "window-frame", "window-sill",
  "window-gasket", "door-frame", "fixed-door-leaf"]);

export function installInsideLevels(pivot: TransformNode, meshes: readonly AbstractMesh[],
  floors: readonly {id:string; elevation:number}[]) {
  const scene=pivot.getScene(), camera=scene.activeCamera, engine=scene.getEngine();
  if (!camera || camera.parent || engine.snapshotRendering) return;
  const world=pivot.computeWorldMatrix(true).clone();
  const levels=new Map([...floors].sort((a,b)=>a.elevation-b.elevation).map((f,i)=>[f.id,i]));
  const parts=new Map<AbstractMesh,{floor:number; structural:boolean}>();
  for (const mesh of meshes) {
    const tag=mesh.metadata, role=cadMeshRole(mesh,pivot);
    if ((tag?.cadBuilding!=="b06" && tag?.cadSourceBuilding!=="b06") ||
        tag.cadEntrySlice || tag.cadDoorBatch || tag.cadRenderLod==="budget-exterior" ||
        mesh.material?.metadata?.cadOpaqueGlass || !shell.has(role)) continue;
    const id=cadFloorOf(mesh), floor=id && levels.get(id);
    if(typeof floor!=="number")continue;
    parts.set(mesh,{floor,structural:role==="wall" || role==="column" || role==="slab"});
  }
  if(!parts.size)return;
  const candidates=createCadCandidateFilter(scene);
  let active: number | undefined;
  let lower=0, upper=0;
  let x=0,y=0,z=0;
  let frame=-1;
  let disposed=false;
  const exclude=(mesh:AbstractMesh)=>{
    const level=parts.get(mesh);
    if (active===undefined || !level || level.floor===active) return false;
    // Through a staircase we may see an adjacent landing and its walls.
    if (level.structural && Math.abs(level.floor-active)===1) return false;
    // Both heights and the local mesh box are expressed in CAD coordinates.
    // Keep the full surface if any part projects into this level.
    const box=mesh.getBoundingInfo().boundingBox;
    if ((box.maximum.y<lower || box.minimum.y>upper) &&
        scene.activeCamera===camera && engine.currentRenderPassId===camera.renderPassId &&
        frame===scene.getFrameId() && !mesh.alwaysSelectAsActiveMesh && !mesh.actionManager &&
        !mesh.isAnInstance && !mesh.hasInstances && !mesh.hasThinInstances &&
        !mesh.skeleton && !mesh.morphTargetManager && mesh.getWorldMatrix().equals(world))
      return true;
    return false;
  };
  const restore=()=>{
    if(frame!==-1)candidates.restoreLevels(exclude);
    frame=-1;
  };
  const select=()=>{
    if (active===undefined || disposed || scene.activeCamera!==camera || camera.parent ||
        camera.mode!==Camera.PERSPECTIVE_CAMERA || scene._mirroredCameraPosition ||
        engine.currentRenderPassId!==camera.renderPassId || (engine.isWebGPU && !engine.compatibilityMode) ||
        engine.snapshotRendering || scene.skipFrustumClipping || scene.dispatchAllSubMeshesOfActiveMeshes) return;
    const eye=camera.globalPosition;
    if(Math.abs(x-eye.x)>.001 || Math.abs(y-eye.y)>.001 || Math.abs(z-eye.z)>.001)return;
    frame=scene.getFrameId();
    candidates.excludeLevels(exclude);
  };
  // The CAD update occurs before rendering. Attach only at room boundaries.
  // Disposal may happen during a notification, so let Babylon defer it.
  let before: IObserver | undefined, after: IObserver | undefined;
  const detach=(defer=false)=>{
    before?.remove(defer);
    after?.remove(defer);
    before=after=undefined;
    active=undefined;
  };
  return {
    get attached(){return !!before;},
    // Pouze při přidělení stejné místní geometrie jinému kořeni koleje.
    relocate() {
      if (disposed) return;
      restore();
      detach();
      world.copyFrom(pivot.computeWorldMatrix(true));
    },
    update(eye:CadPoint3, space:CadSpace|undefined, preparing:boolean) {
      if(frame!==-1)restore();
      if(disposed || preparing || !space || space.support.role!=="slab" || space.cover.role!=="slab" ||
          !levels.has(space.floor) || !(space.coverHeight>space.supportHeight)) return detach();
      active=levels.get(space.floor);
      lower=space.supportHeight-.1;
      upper=space.coverHeight+.1;
      x=eye.x;y=eye.y;z=eye.z;
      if (!before) {
        before=scene.onBeforeActiveMeshesEvaluationObservable.add(select);
        after=scene.onAfterActiveMeshesEvaluationObservable.add(restore);
      }
    },
    dispose() {
      if(disposed)return;
      disposed=true;
      restore();
      detach(true);
      parts.clear();
    },
  };
}
