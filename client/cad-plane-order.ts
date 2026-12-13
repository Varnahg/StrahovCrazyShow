import type { Vector3 } from "@babylonjs/core/Maths/math.vector";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import { staticChunkSource } from "./static-submesh-chunks";

type Axis = "x" | "y" | "z";
type Section = { axis: Axis; start: number; middle: number; positive: number; end: number };
export type CadInterval = { selectedStart: number; selectedEnd: number };
export type CadPlaneOrder = (eye: Vector3, start: number, end: number, out: CadInterval) => void;

const axes = ["x", "y", "z"] as const;
const margin = .1;

/** Do not capture the temporary direction tables or the original index
 * buffer in the camera callback. The live mesh already owns both arrays. */
function selector(
  positions: ArrayLike<number>, indices: ArrayLike<number>,
  byStart: ReadonlyMap<number, Section>, byEnd: ReadonlyMap<number, Section>,
): CadPlaneOrder {
  function boundary(first: number, last: number, axis: Axis, target: number, inclusive: boolean) {
    const component = axis === "x" ? 0 : axis === "y" ? 1 : 2;
    let low = first / 3, high = last / 3;
    while (low < high) {
      const mid = (low + high) >>> 1, value = positions[indices[mid * 3] * 3 + component];
      if (value < target || (inclusive && value === target)) low = mid + 1;
      else high = mid;
    }
    return low * 3;
  }
  return (eye, start, end, out) => {
    const left = byStart.get(start), right = byEnd.get(end);
    if (left && left.end <= end && left.middle > start)
      out.selectedStart = boundary(start, left.middle, left.axis, eye[left.axis] - margin, false);
    if (right && right.start >= start && right.positive < end)
      out.selectedEnd = boundary(right.positive, end, right.axis, eye[right.axis] + margin, true);
  };
}

/** Capture complete source triangles. For each independent section group
 * exact axial faces along its dominant axis. Sloping and zero-area triangles
 * retain their place in the always eligible middle of the section. */
export function orderCadPlanes(mesh: Mesh, stops: readonly number[]): CadPlaneOrder | undefined {
  const pos = mesh.getVerticesData("position"), source = mesh.getIndices();
  if (!pos || !source || !source.length || source.length % 3) return;
  const cuts = new Set([0, source.length, ...stops]);
  for (const owner of mesh.geometry!.meshes) {
    for (const sub of owner.subMeshes) {
      cuts.add(sub.indexStart);
      cuts.add(sub.indexStart + sub.indexCount);
    }
  }
  const limits = [...cuts].sort((a, b) => a - b);
  if (limits.some(n => !Number.isSafeInteger(n) || n < 0 || n > source.length || n % 3)) return;

  const ordered = source instanceof Uint16Array ? new Uint16Array(source.length) : new Uint32Array(source.length);
  const chunk = staticChunkSource(mesh);
  const originalIds = chunk?.sourceTriangles.slice();
  const byStart = new Map<number, Section>(), byEnd = new Map<number, Section>();
  const direction = new Int8Array(source.length / 3);
  const negative: number[] = [], positive: number[] = [];
  for (let boundary = 1; boundary < limits.length; boundary++) {
    const start = limits[boundary - 1], end = limits[boundary];
    const histogram = [0, 0, 0];
    for (let i = start; i < end; i += 3) {
      const a = source[i] * 3, b = source[i + 1] * 3, c = source[i + 2] * 3;
      for (let axis = 0; axis < 3; axis++) {
        if (pos[a + axis] !== pos[b + axis] || pos[a + axis] !== pos[c + axis]) continue;
        const u = (axis + 1) % 3, v = (axis + 2) % 3;
        const normal = (pos[b + u] - pos[a + u]) * (pos[c + v] - pos[a + v]) -
          (pos[c + u] - pos[a + u]) * (pos[b + v] - pos[a + v]);
        if (normal) {
          direction[i / 3] = Math.sign(normal) * (axis + 1);
          histogram[axis]++;
        }
        break;
      }
    }
    const axis = histogram.indexOf(Math.max(...histogram));
    if (histogram[axis] === 0) {
      for (let i = start; i < end; i++) ordered[i] = source[i];
      continue;
    }
    negative.length = positive.length = 0;
    for (let i = start; i < end; i += 3) {
      if (direction[i / 3] === -(axis + 1)) negative.push(i);
      if (direction[i / 3] === axis + 1) positive.push(i);
    }
    const compare = (a: number, b: number) => pos[source[a] * 3 + axis] - pos[source[b] * 3 + axis];
    negative.sort(compare);
    positive.sort(compare);
    let at = start;
    const emit = (i: number) => {
      if (chunk && originalIds) chunk.sourceTriangles[at / 3] = originalIds[i / 3];
      ordered[at++] = source[i];
      ordered[at++] = source[i + 1];
      ordered[at++] = source[i + 2];
    };
    for (const i of negative) emit(i);
    const middle = at;
    for (let i = start; i < end; i += 3) if (Math.abs(direction[i / 3]) !== axis + 1) emit(i);
    const positiveStart = at;
    for (const i of positive) emit(i);
    const section = { axis: axes[axis], start, middle, positive: positiveStart, end };
    byStart.set(start, section);
    byEnd.set(end, section);
  }
  if (!byStart.size) return;
  // All sections keep the same membership, index width and endpoints,
  // including entry slices that refer to the same geometry as the room.
  mesh.setIndices(ordered, null, false, true);
  return selector(pos, ordered, byStart, byEnd);
}
