import type { TrackPoint } from "./contract";
import { roadHeight } from "./road";
import { COURSE_CORNERS } from "./route-data";

export const HALF_WIDTH = 4;
type XZ = Pick<TrackPoint, "x" | "z">;
export type TrackCorner = Readonly<XZ & { trim: number }>;
const distance = (a: XZ, b: XZ) => Math.hypot(b.x - a.x, b.z - a.z);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

// Cubic approximation of a circular fillet, tangent to both adjoining lines.
// Integrate the short chords once. The closing point lives only in this table.
function path(corners: readonly TrackCorner[]) {
  if (corners.length < 4 || corners[0].trim !== 0 ||
      corners.some(({ x, z, trim }, i) => !Number.isFinite(x) || !Number.isFinite(z) ||
        !Number.isFinite(trim) || (i > 0 && trim <= 0)))
    throw new RangeError("Expected a straight start and at least three trimmed corners");
  const points: (XZ & { s: number })[] = [];
  function add(x: number, z: number) {
    const last = points.at(-1);
    points.push({ x, z, s: last ? last.s + Math.hypot(x - last.x, z - last.z) : 0 });
  }
  add(corners[0].x, corners[0].z);
  for (let i = 1; i < corners.length; i++) {
    const a = corners[i - 1], b = corners[i], c = corners[(i + 1) % corners.length];
    const incoming = distance(a, b), outgoing = distance(b, c);
    if (incoming <= a.trim + b.trim || outgoing <= b.trim + c.trim)
      throw Error("Overlapping race corner trims at " + i);
    const ux = (b.x - a.x) / incoming, uz = (b.z - a.z) / incoming;
    const vx = (c.x - b.x) / outgoing, vz = (c.z - b.z) / outgoing;
    const cosine = Math.sqrt(Math.max(0, (1 + ux * vx + uz * vz) / 2));
    const d = b.trim, inner = d - 4 * d * cosine / (3 * (1 + cosine));
    const steps = Math.ceil(4 * d);
    for (let j = 0; j <= steps; j++) {
      const t = j / steps, u = 1 - t;
      const before = u * u * (d * u + 3 * inner * t);
      const after = t * t * (d * t + 3 * inner * u);
      add(b.x - ux * before + vx * after, b.z - uz * before + vz * after);
    }
  }
  add(corners[0].x, corners[0].z);
  return points;
}

function build(corners: readonly TrackCorner[]) {
  const dense = path(corners), length = dense[dense.length - 1].s;
  const count = Math.ceil(length / 2), step = length / count;
  const track: TrackPoint[] = [];
  let end = 1;
  for (let i = 0; i < count; i++) {
    const s = i * step;
    while (dense[end].s < s) end++;
    const a = dense[end - 1], b = dense[end], t = (s - a.s) / (b.s - a.s);
    const x = mix(a.x, b.x, t), z = mix(a.z, b.z, t);
    track.push({ x, z, y: roadHeight(x, z), yaw: 0, s });
  }
  for (let i = 0; i < count; i++) {
    const prev = track[(i + count - 1) % count], next = track[(i + 1) % count];
    track[i].yaw = Math.atan2(next.x - prev.x, next.z - prev.z);
    Object.freeze(track[i]);
  }
  return { track: Object.freeze(track), length, step };
}

/** Constant-time centreline interpolation, including the last-to-first seam. */
function sample(course: ReturnType<typeof build>, s: number): TrackPoint {
  if (!Number.isFinite(s)) throw new RangeError("Track distance must be finite");
  const { track, length, step } = course;
  const rem = s % length;
  const wrapped = rem < 0 ? rem + length : rem;
  const at = wrapped === length || wrapped === 0 ? 0 : wrapped;
  const i = Math.min(track.length - 1, Math.floor(at / step));
  const a = track[i], b = track[(i + 1) % track.length], t = (at - a.s) / step;
  let turn = b.yaw - a.yaw;
  if (turn > Math.PI) turn -= Math.PI * 2;
  else if (turn < -Math.PI) turn += Math.PI * 2;
  const yaw = a.yaw + turn * t;
  return { x: mix(a.x, b.x, t), y: mix(a.y, b.y, t), z: mix(a.z, b.z, t),
    yaw: yaw > Math.PI ? yaw - Math.PI * 2 : yaw < -Math.PI ? yaw + Math.PI * 2 : yaw, s: at };
}

function gates({ track, length }: ReturnType<typeof build>) {
  const result = [track[0]];
  for (const point of track) {
    const last = result[result.length - 1];
    if (length - point.s < 26) break;
    const gap = point.s - last.s;
    if (gap >= 72 || (gap >= 22 && Math.cos(point.yaw - last.yaw) < .75))
      result.push(point);
  }
  return Object.freeze(result);
}

// Distances refer to plan-view metres, as used by the shared XZ car dynamics.
export function buildTrack(corners: readonly TrackCorner[]) {
  const course = build(corners);
  return Object.freeze({
    track: course.track,
    length: course.length,
    gates: gates(course),
    sampleTrack: (s: number) => sample(course, s),
  });
}

const original = buildTrack(COURSE_CORNERS);
export const TRACK = original.track;
export const TRACK_LENGTH = original.length;
export const GATES = original.gates;
export const sampleTrack = original.sampleTrack;
