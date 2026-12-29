import { CAD_B6_ENTRY, cadB6EntranceHeight } from "./cad-buildings";
import { cadLocalToWorld, cadWorldToLocal, type CadPoint3 } from "./cad-building-geometry";
import { DORM_PLACEMENTS } from "./dorm-placements";

// The bake needs both worlds in a single process. Do not select by build mode
// here. Each copy inherits the native door normal and the actual stair axis.
export function copyPassengerEntrances() {
  const entry = CAD_B6_ENTRY;
  const local = (p: CadPoint3) => cadWorldToLocal(p, entry.building.placement);
  const door = local(entry), start = local(entry.start), end = local(entry.end);
  const outside = local({x:entry.x + entry.nx, y:entry.y, z:entry.z + entry.nz});
  return DORM_PLACEMENTS.map(({block,osmId,placement}) => {
    const p = cadLocalToWorld(door, placement), q = cadLocalToWorld(outside, placement);
    const foot = cadLocalToWorld(start,placement), head = cadLocalToWorld(end,placement);
    const dx = foot.x - head.x, dz = foot.z - head.z;
    // The bottom landing extends 0.60 m past the first riser. Line up
    // another half metre before it, instead of climbing over a side rail.
    const advance = 1.10 / Math.hypot(dx,dz);
    const margin = 2.5;
    return {
      block, buildingId: osmId, placement, x:p.x, z:p.z, nx:q.x-p.x, nz:q.z-p.z,
      start:foot, end:head,
      approach: [foot.x+dx*advance,foot.z+dz*advance] as [number,number],
      minX:Math.min(foot.x,p.x)-margin, maxX:Math.max(foot.x,p.x)+margin,
      minZ:Math.min(foot.z,p.z)-margin, maxZ:Math.max(foot.z,p.z)+margin,
    };
  });
}

/** The last CAD riser and upper landing leave a 0.32 mm seam on the
 * passenger centreline. Only fill absent support within one CAD millimetre
 * of the junction. Existing treads and the player's physics are unchanged. */
export function nativePassengerHeight(x: number, z: number) {
  const y = cadB6EntranceHeight(x,z);
  if (y !== undefined) return y;
  const end = CAD_B6_ENTRY.end;
  if (Math.abs(x - end.x) <= 0.001 && Math.hypot(x - end.x, z - end.z) <= 0.001)
    return end.y;
}

// Project a nearby point onto the original stair before sampling. The
// inverse relative rotation is constant for the lifetime of the world.
export function createCopyEntranceHeight() {
  const b6 = CAD_B6_ENTRY, source = b6.building.placement;
  const entries = copyPassengerEntrances().map(e => {
    const angle = source.yaw - e.placement.yaw;
    return {...e, cos:Math.cos(angle), sin:Math.sin(angle), dy:e.placement.translation.y - source.translation.y};
  });
  return (x: number, z: number) => {
    for (const e of entries) {
      if (x < e.minX || x > e.maxX || z < e.minZ || z > e.maxZ) continue;
      const dx = x - e.x, dz = z - e.z;
      const y = nativePassengerHeight(b6.x + e.cos*dx + e.sin*dz, b6.z - e.sin*dx + e.cos*dz);
      if (y !== undefined) return y + e.dy;
    }
    return undefined;
  };
}
