import RAPIER from "@dimforge/rapier3d-compat";
import type { CadPlacement } from "./cad-building-geometry";
import type { CadBuildingModel } from "./cad-buildings";

type Dorm = { placement: CadPlacement; model: Pick<CadBuildingModel, "parts"> };

// A slightly short f32 quaternion turns a vertical floor normal into
// (0, 0.99999994, 0). Rapier can then treat a level step as slipping and
// discard its horizontal movement. Complete the unit circle at f32 precision
// only for the affected placements. Never adjust actor or stair settings.
function dormRotation(yaw: number) {
  const f = Math.fround;
  const y = f(Math.sin(yaw / 2)), w = f(Math.cos(yaw / 2));
  if (f(f(y * y) + f(w * w)) === 1) return { x: 0, y, z: 0, w };
  const unitW = Math.sign(w) * f(Math.sqrt(1 - f(y * y)));
  return { x: 0, y, z: 0, w: unitW };
}

// Rapier 0.21 converts even a reused ColliderDesc with intoRaw on each
// createCollider call and frees the returned RawShape. coShape returns a
// fresh owning reference to the same immutable native mesh and its BVH.
class DormPart extends RAPIER.TriMesh {
  source?: { colliders: RAPIER.ColliderSet; handle: number };
  override intoRaw() {
    return this.source
      ? this.source.colliders.raw.coShape(this.source.handle)
      : super.intoRaw();
  }
}

/** Fixed colliders only. All placements use exactly the same local export.
 * No global handles, no scene callbacks, no rebuilding during actor movement. */
export function installDormCollisions(
  world: RAPIER.World,
  copies: readonly Dorm[],
  movingParts: ReadonlySet<string>,
) {
  if (!copies.length) return;
  const { parts } = copies[0].model;
  if (copies.some(copy => copy.model.parts !== parts))
    throw new Error("Dorm copies require one shared source collision model");
  const poses = copies.map(({ placement: { translation, yaw } }) => ({
    translation, rotation: dormRotation(yaw),
  }));
  for (const part of parts) {
    if (movingParts.has(part.id)) continue;
    const shape = new DormPart(
      Float32Array.from(part.positions), Uint32Array.from(part.indices),
      RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES,
    );
    const desc = new RAPIER.ColliderDesc(shape);
    try {
      for (const { translation: p, rotation } of poses) {
        const collider = world.createCollider(desc.setTranslation(p.x, p.y, p.z).setRotation(rotation));
        shape.source ??= { colliders: world.colliders, handle: collider.handle };
      }
    } finally {
      // The colliders retain the JS shape. It must not keep a sibling alive.
      shape.source = undefined;
    }
  }
}
