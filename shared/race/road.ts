import { STREET_SURFACE_Y, streetSurfaceAt } from "../streets";
import { groundHeight, isRealityGroundSurface } from "../terrain";
import { VEHICLES } from "../vehicle-models";

/** Match the native draped streets and the photographic court infill.
 * On the temporary links the exposed ground has no pavement offset. */
export function roadHeight(x: number, z: number) {
  return groundHeight(x, z) + (streetSurfaceAt(x, z) ? STREET_SURFACE_Y : isRealityGroundSurface(x, z) ? .011 : 0);
}

const { wheels, wheelbase } = VEHICLES.octavia;
const trackWidth = wheels[1].x - wheels[0].x;

/** One reusable set of four contacts per car. The axle means pitch the
 * chassis and the side means roll it. Opposite diagonal errors are taken
 * up by the individual wheels, including when crossing a pavement edge. */
export class RoadPose {
  y = 0;
  pitch = 0;
  roll = 0;
  readonly travel = [0, 0, 0, 0];

  update(x: number, z: number, yaw: number) {
    const s = Math.sin(yaw), c = Math.cos(yaw);
    const h = this.travel;
    for (let i = 0; i < wheels.length; i++) {
      const wheel = wheels[i];
      h[i] = roadHeight(x + s * wheel.z + c * wheel.x, z + c * wheel.z - s * wheel.x);
    }
    this.y = (h[0] + h[1] + h[2] + h[3]) / 4;
    this.pitch = -Math.atan2(h[0] + h[1] - h[2] - h[3], 2 * wheelbase);
    // Babylon applies local roll, then pitch, then yaw. Local +X is left.
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    this.roll = Math.atan2((h[1] + h[3] - h[0] - h[2]) * cp, 2 * trackWidth);
    const sideY = Math.sin(this.roll) * cp, upY = Math.cos(this.roll) * cp;
    for (let i = 0; i < wheels.length; i++) {
      const wheel = wheels[i];
      h[i] = (h[i] - this.y - wheel.x * sideY + wheel.z * sp) / upY;
    }
  }
}
