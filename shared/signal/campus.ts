import { BUILDINGS, TREES } from "../world";
import { STREET_COLLISIONS } from "../streets";
import { buildOutdoorWorldPlan } from "../outdoor-world";
import { pointInPolygon, treeTrunkCollision } from "../vegetation";
import { groundHeight } from "../terrain";
import type { SignalPoint } from "./maps";

export type SignalBuilding = {
  id: string;
  height: number;
  points: readonly SignalPoint[];
};
export type SignalSolid = SignalPoint & {
  kind: "tree" | "lamp" | "artifact";
  sourceId: string;
  w: number; d: number; h: number; yaw: number;
};

/** Reuse the same OSM footprints, trunks and furniture as the main world.
 * The playable fence may cross a building. Never clamp its corners into the yard. */
export function campusSlice(origin: SignalPoint, halfSize: number) {
  const local = ([x,z]: readonly number[]) => ({x:x-origin.x,z:z-origin.z});
  const inRange = (x:number,z:number,extra:number) =>
    Math.abs(x-origin.x)<=halfSize+extra && Math.abs(z-origin.z)<=halfSize+extra;
  function collectBuildings() {
    const result: SignalBuilding[] = [];
    for (const b of BUILDINGS) {
      // Check the edges, not the bounding rectangle of a winding footprint
      // such as Hladová zeď, whose envelope spans much of the campus.
      const nearEdge = b.points.some(([x,z],i,points)=>{
        const [u,v] = points[(i+1)%points.length];
        return Math.abs((x+u)/2-origin.x)<=halfSize+1+Math.abs(x-u)/2 &&
          Math.abs((z+v)/2-origin.z)<=halfSize+1+Math.abs(z-v)/2;
      });
      if (!nearEdge && !pointInPolygon(origin.x,origin.z,b.points)) continue;
      // The night scene uses a continuous outdoor DMR even by B6. Do not
      // import the main simulation's separate CAD stair or basement cutouts.
      result.push({id:b.id,points:b.points.map(local),height:b.height});
    }
    return result;
  }
  // Loading the menu or showing a channel name does not need a full outdoor plan.
  let solids: SignalSolid[] | undefined, buildings: SignalBuilding[] | undefined;
  function collect() {
    const out: SignalSolid[] = [];
    for (const tree of TREES) {
      if (!inRange(tree.x,tree.z,2)) continue;
      const {x,z,radius,height} = treeTrunkCollision(tree);
      out.push({kind:"tree",sourceId:tree.osmId,x:x-origin.x,z:z-origin.z,w:2*radius,d:2*radius,h:height,yaw:0});
    }
    for (const {id,x,z,w,d,h,yaw} of STREET_COLLISIONS) {
      if (inRange(x,z,1)) out.push({kind:"lamp",sourceId:id,x:x-origin.x,z:z-origin.z,w,d,h,yaw});
    }
    for (const {artifactId,x,z,y,w,d,h,yaw} of buildOutdoorWorldPlan().colliders) {
      if (!inRange(x,z,Math.hypot(w,d)/2+1)) continue;
      const top=y+h/2-groundHeight(x,z);
      if (top>0) out.push({kind:"artifact",sourceId:artifactId,x:x-origin.x,z:z-origin.z,w,d,h:top,yaw});
    }
    return out;
  }
  return {get buildings(){return buildings ??= collectBuildings();},get solids(){return solids ??= collect();}};
}
