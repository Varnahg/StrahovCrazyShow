import { Quaternion, type Matrix, type Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { TransformNode } from "@babylonjs/core/Meshes/transformNode";

/** Exact writes only. Preserve signed zero and never quantize moving poses. */
export function writeVector3(target: Vector3, x: number, y: number, z: number) {
  if (
    Object.is(target.x, x) &&
    Object.is(target.y, y) &&
    Object.is(target.z, z)
  )
    return false;
  target.set(x, y, z);
  return true;
}

/** Retain the node's own quaternion; never alias the caller's scratch storage.
 * Assign it through Babylon's public setter only when changed, preserving the
 * setter's Euler reset and transform invalidation on an actual update.
 */
export function writeQuaternion(
  node: TransformNode,
  value: { x: number; y: number; z: number; w: number },
) {
  const current = node.rotationQuaternion;
  if (
    current &&
    Object.is(current.x, value.x) &&
    Object.is(current.y, value.y) &&
    Object.is(current.z, value.z) &&
    Object.is(current.w, value.w) &&
    Object.is(node.rotation.x, 0) &&
    Object.is(node.rotation.y, 0) &&
    Object.is(node.rotation.z, 0)
  )
    return false;
  const rotation = current ?? new Quaternion();
  rotation.copyFromFloats(value.x, value.y, value.z, value.w);
  node.rotationQuaternion = rotation;
  return true;
}

// Babylon 9.40.0. getDescendants() allocates a new array on every call.
// Check the live subtree so a listener or reparent after setup takes effect.
function observesWorldUpdates(node: TransformNode): boolean {
  if (node.onAfterWorldMatrixUpdateObservable?.hasObservers() !== false)
    return true;
  const children = (node as unknown as { _children: TransformNode[] | null })
    ._children;
  if (children === null) return false;
  if (!Array.isArray(children)) return true;
  for (let i = 0; i < children.length; i++) {
    if (observesWorldUpdates(children[i])) return true;
  }
  return false;
}

/** The exterior LOD only needs to know whether the world asset stayed at
 * its original placement. Forcing a stationary root marks every descendant
 * out of sync. Keep the forced read for edits and for observed hierarchies. */
export function createCadPlacementCheck(
  root: TransformNode,
  original: Matrix,
  reuse: boolean,
) {
  const forced = () => root.computeWorldMatrix(true).equals(original);
  if (!reuse || root.metadata?.worldAsset !== true || root.parent) return forced;
  const { x, y, z } = root.position;
  return () => {
    if (
      !root.parent && !root.isWorldMatrixFrozen &&
      !root.billboardMode && !root.infiniteDistance &&
      !root.isUsingPivotMatrix() && !root.rotationQuaternion &&
      root.scalingDeterminant === 1 &&
      root.scaling.equalsToFloats(1, 1, 1) &&
      root.rotation.equalsToFloats(0, 0, 0) &&
      root.position.equalsToFloats(x, y, z) &&
      root.isSynchronized() && !observesWorldUpdates(root) &&
      root.computeWorldMatrix().equals(original)
    ) return true;
    return forced();
  };
}
