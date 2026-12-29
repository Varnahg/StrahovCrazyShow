import "@babylonjs/core/Meshes/instancedMesh";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";

const roles = new Set([
  "canopy", "column", "door-frame", "fixed-door-leaf", "retaining-wall", "slab",
  "stair-baluster", "stair-handrail", "stair-landing", "stair", "venue-sign-guard",
  "wall", "window-frame", "window-gasket", "window-sill",
]);

function sharedExterior(mesh: Mesh) {
  const tag = mesh.metadata;
  const material = mesh.material;
  return tag?.cadSourceBuilding === "b06" && tag.cadRenderLod === "budget-exterior" &&
    roles.has(tag.gltf?.extras?.role) && !tag.cadDoorBatch && !tag.cadEntryDoors && !tag.cadEntrySlice &&
    material instanceof PBRMaterial && !material.metadata?.cadOpaqueGlass &&
    !material.needAlphaBlendingForMesh(mesh) && !material.needAlphaTestingForMesh(mesh) &&
    mesh.isVisible && mesh.visibility === 1 && mesh.isEnabled(false) && !mesh.isPickable &&
    mesh.subMeshes.length === 1 && !mesh.isUnIndexed && !mesh.skeleton && !mesh.morphTargetManager &&
    !mesh.hasThinInstances && !mesh.hasInstances && !mesh.hasLODLevels &&
    mesh.getScene().getEngine().getCaps().instancedArrays;
}

type Duplicate = (part: AbstractMesh, shell: TransformNode) => Mesh;

/** Isolated trial. One factory per group of jointly owned dorm shells.
 * Key by source part, never by material or a geometry shared by different parts.
 * The first copy is a real building. The original B6 and its LOD stay independent. */
export function createDormShellDraw(duplicate: Duplicate) {
  const first = new Map<AbstractMesh, Mesh>();
  return (part: AbstractMesh, shell: TransformNode): AbstractMesh => {
    const source = first.get(part);
    if (!source) {
      const owned = duplicate(part, shell);
      if (sharedExterior(owned)) first.set(part, owned);
      return owned;
    }
    const member = source.createInstance(source.name);
    member.parent = shell;
    member.isPickable = false;
    member.layerMask = source.layerMask;
    member.applyFog = source.applyFog;
    // setOwner assigns the copy's own identity and display name next.
    member.metadata = { ...source.metadata };
    return member;
  };
}
