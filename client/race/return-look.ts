import type { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";

/** Retain the view that owned the scene before this visit, never the car's pose. */
export function captureRaceCamera(camera: UniversalCamera): () => void {
  const position = camera.position.clone();
  const rotation = camera.rotation.clone();
  const quaternion = camera.rotationQuaternion?.clone() ?? null;
  const up = camera.upVector.clone();
  const fov = camera.fov;
  let restored = false;

  return () => {
    // A second teardown must not overwrite a fresher authoritative pose.
    if (restored || camera.isDisposed()) return;
    restored = true;
    camera.position.copyFrom(position);
    camera.rotationQuaternion = quaternion;
    camera.rotation.copyFrom(rotation);
    camera.upVector.copyFrom(up);
    camera.fov = fov;

    // TargetCamera can rotate up once more on the first Euler view after
    // cockpit roll. It looks level then, but that tilted axis banks later
    // turns. Consume the transition here, before handing control back.
    camera.getViewMatrix(true);
    if (!camera.upVector.equals(up)) {
      camera.upVector.copyFrom(up);
      camera.getViewMatrix(true);
    }
  };
}
