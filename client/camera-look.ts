const PITCH_RADIANS_PER_UNIT = 0.002;
export const YAW_RADIANS_PER_UNIT = 0.003;
const FIRST_PERSON_LIMIT = (85 * Math.PI) / 180;
const DEFAULT_PITCH = 0.28;

/** Orbit pitch is the existing camera-height control, not an angle. */
export function clampOrbitPitch(pitch: number) {
  return Math.max(
    -0.55,
    Math.min(1.1, Number.isFinite(pitch) ? pitch : DEFAULT_PITCH),
  );
}

/** First-person target is (sin(yaw), -pitch, cos(yaw)), so pitch stores the
 * tangent of the look angle. Apply mouse movement to its angle before restoring
 * that slope; otherwise looking near the zenith becomes progressively slower.
 * Staying 5 degrees from either pole keeps Babylon's upright camera basis valid. */
export function nextCameraPitch(
  pitch: number,
  deltaY: number,
  firstPerson: boolean,
) {
  const value = Number.isFinite(pitch) ? pitch : DEFAULT_PITCH;
  const delta = Number.isFinite(deltaY) ? deltaY * PITCH_RADIANS_PER_UNIT : 0;
  if (!firstPerson) return clampOrbitPitch(value + delta);
  const angle = Math.max(
    -FIRST_PERSON_LIMIT,
    Math.min(FIRST_PERSON_LIMIT, Math.atan(value) + delta),
  );
  return Math.tan(angle);
}

// A fractional reversal can put the new target between the previous raw and
// displayed angles. In that case settle instead of moving past either endpoint.
function remainder(delta: number, previous: number, fraction: number) {
  const travel = delta + previous;
  const next = delta * fraction;
  return Math.sign(next) === Math.sign(travel) && Math.abs(next) < Math.abs(travel) ? next : 0;
}

/** Split a fine turn across two displayed frames. With no further
 * input the next frame uses the exact direction, without a trailing drift. */
export class FirstPersonLook {
  private pending = false;
  private deferredYaw = 0;
  private deferredPitch = 0;
  yaw = 0;
  pitch = 0;

  begin(yaw: number, pitch: number) {
    if (this.pending) return;
    this.pending = true;
    this.yaw = yaw;
    this.pitch = pitch;
  }

  reset() {
    this.pending = false;
    this.deferredYaw = this.deferredPitch = 0;
  }

  consume(yaw: number, pitch: number, dt: number) {
    if (!this.pending || !(dt > 0 && dt <= 0.025)) {
      this.reset();
      return;
    }
    this.pending = false;
    const dx = yaw - this.yaw;
    const angle = Math.atan(pitch);
    const dy = angle - Math.atan(this.pitch);
    const units = Math.max(Math.abs(dx) / YAW_RADIANS_PER_UNIT, Math.abs(dy) / PITCH_RADIANS_PER_UNIT);
    if (!(units > 0 && units < 24)) {
      this.reset();
      return;
    }
    // At most 0.4 units behind the raw target on either axis. Fade out
    // continuously above four units so a change of speed cannot toggle a step.
    const deferred = 0.4 * Math.min(1, (24 - units) / 20) / Math.max(1, units);
    this.deferredYaw = remainder(dx, this.deferredYaw, deferred);
    this.deferredPitch = remainder(dy, this.deferredPitch, deferred);
    this.yaw = yaw - this.deferredYaw;
    this.pitch = this.deferredPitch ? Math.tan(angle - this.deferredPitch) : pitch;
    return this;
  }
}
