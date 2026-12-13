import { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import "@babylonjs/core/Meshes/instancedMesh";
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo";
import { Quaternion, Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { TreeFit } from "./tree-instance-plan";

/** Babylon selects the PBR normal matrix from the source mesh. Its hidden
 * identity transform must not suppress inverse-transpose for the instances. */
export class TreePrototypeMesh extends Mesh {
  override get nonUniformScaling() { return true; }
}

/** Every location, including the original prototype location, owns ordinary
 * instances. No extra source tree can render at the origin, and a single
 * visible member still uses the same INSTANCES shader and shadow variant. */
export function placeTreeInstances(lods: Mesh[][], root: TransformNode, fit: TreeFit) {
  const model = lods[2][0].metadata.sourceTreeModel;
  root.metadata.sourceTreeModel = model;
  root.metadata.independentlyAuthored = model === fit.id;
  root.computeWorldMatrix(true);
  return lods.map(meshes => meshes.map(source => {
    const instance = source.createInstance(fit.id + ":" + source.name);
    instance.setEnabled(false);
    instance.isPickable = false;
    instance.hasVertexAlpha = false;
    instance.parent = root;
    instance.scaling.set(fit.radial, fit.vertical, fit.radial);
    instance.rotationQuaternion = Quaternion.RotationYawPitchRoll(fit.yaw, 0, 0);
    instance.metadata = { ...source.metadata, osmId: fit.id, provenance: root.metadata.provenance };
    if (source.metadata.windDeformed && fit.radial < 1) {
      // InstancedMesh inherits the source's 10 cm local padding. Maintain
      // at least 10 cm in world space even for a scaled-down canopy.
      const box = source.getBoundingInfo().boundingBox;
      const extra = .1 / fit.radial - .1, pad = new Vector3(extra, 0, extra);
      instance.setBoundingInfo(new BoundingInfo(box.minimum.subtract(pad), box.maximum.add(pad)));
    }
    instance.freezeWorldMatrix();
    return instance;
  }));
}
