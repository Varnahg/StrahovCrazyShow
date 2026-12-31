import { Camera } from "@babylonjs/core/Cameras/camera";
import type { BoundingSphere } from "@babylonjs/core/Culling/boundingSphere";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { Mesh } from "@babylonjs/core/Meshes/mesh";

const getLevels = Mesh.prototype.getLODLevels;
const getLOD = Mesh.prototype.getLOD;
const subtract = Vector3.prototype.subtract;

/** One distance cache per wheel template. Capture the source's original
 * selector before installation. Instances retain their own culling bounds
 * and Babylon still assigns _currentLOD for every wheel. */
export function createWheelLod(
  wheel: Mesh,
  owners: WeakMap<BoundingSphere, AbstractMesh>,
  original: Mesh["getLOD"] = wheel.getLOD,
): Mesh["getLOD"] {
  let x = NaN, y = NaN, z = NaN, distance = NaN;
  return (camera, sphere) => {
    const body = sphere && owners.get(sphere);
    const reference = body ? body.getBoundingInfo().boundingSphere : sphere;
    if (!body || !reference || original !== getLOD || wheel.getLODLevels !== getLevels ||
        typeof wheel.onLODLevelSelection === "function" || wheel.useLODScreenCoverage ||
        camera.mode !== Camera.PERSPECTIVE_CAMERA || reference.centerWorld.subtract !== subtract)
      return original.call(wheel, camera, reference);

    const levels = wheel.getLODLevels();
    if (levels.length !== 1 || levels[0].mesh !== null)
      return original.call(wheel, camera, reference);

    // The four siblings normally share a displacement. Re-read all six
    // coordinates even within a render id. Never cache the threshold or LOD.
    const center = reference.centerWorld, eye = camera.globalPosition;
    const dx = center._x - eye._x, dy = center._y - eye._y, dz = center._z - eye._z;
    if (x !== dx || y !== dy || z !== dz) {
      x = dx;
      y = dy;
      z = dz;
      distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
    }
    return distance > levels[0].distanceOrScreenCoverage ? null : wheel;
  };
}
