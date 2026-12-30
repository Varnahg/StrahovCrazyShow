import { campusSlice, type SignalBuilding, type SignalSolid } from "./campus";
import { signalMessage } from "./messages";

/** Local metres, aligned with the real map. North is -Z. Yaw turns local +Z towards +X. */
export type SignalPoint = { x: number; z: number };
export type SignalMapId = 0 | 1 | 2;
export type SignalObstacle = SignalPoint & {
  kind: "truck" | "wreck" | "tree" | "container" | "barrier" | "shed" | "crate";
  /** Local width, depth and height. For trees w and d are the trunk diameter. */
  w: number; d: number; h: number; yaw: number; color: number;
};
export type SignalNote = SignalPoint & {
  /** Yaw is the outward normal of the writing, id indexes the shared bit mask. */
  id: number; y: number; yaw: number; text: string;
};
export type SignalMap = {
  id: SignalMapId; name: string; halfSize: number;
  origin: SignalPoint;
  buildings: readonly SignalBuilding[];
  solids: readonly SignalSolid[];
  spawns: readonly (SignalPoint & {yaw: number})[];
  collector: SignalPoint;
  obstacles: readonly SignalObstacle[];
  notes: readonly SignalNote[];
};

export function signalToWorld(map: SignalMap, p: SignalPoint): SignalPoint {
  return {x:p.x+map.origin.x,z:p.z+map.origin.z};
}
export function signalFromWorld(map: SignalMap, p: SignalPoint): SignalPoint {
  return {x:p.x-map.origin.x,z:p.z-map.origin.z};
}

type Turn = 0 | 1 | 2 | 3;
const quarter = Math.PI / 2;
const grey = 0x7d898a, rust = 0xad4f32, teal = 0x277373, yellow = 0xd19232;
const ivory = 0xbeb9a3, blue = 0x426b91, red = 0x923437, moss = 0x53674b;

/** The temporary props have cardinal axes. The renderer uses the same local box. */
export function signalFootprint(o: SignalObstacle) {
  const across = Math.round(o.yaw/quarter)%2 !== 0;
  return { halfX: (across ? o.d : o.w) / 2, halfZ: (across ? o.w : o.d) / 2 };
}

// The entrances and streets retain their mapped positions. Only these
// temporary vehicles, cargo and barricades belong to the night activity.
function layout(id: SignalMapId, name: string, origin: SignalPoint, startX: number, collector: SignalPoint) {
  const halfSize = 48;
  const campus = campusSlice(origin,halfSize);
  const obstacles: SignalObstacle[] = [], notes: SignalNote[] = [];
  function add(kind: SignalObstacle["kind"], x: number, z: number, w: number, d: number, h: number,
    turn: Turn, color: number) {
    const item = { kind, x, z, w, d, h, yaw: turn * quarter, color };
    obstacles.push(item);
    return item;
  }
  function note(o: SignalObstacle, side: "N" | "S" | "E" | "W", offset = 0) {
    const {halfX, halfZ} = signalFootprint(o);
    const x = o.x + (side === "E" ? halfX + .02 : side === "W" ? -halfX - .02 : offset);
    const z = o.z + (side === "S" ? halfZ + .02 : side === "N" ? -halfZ - .02 : offset);
    const text = signalMessage(id,notes.length);
    notes.push({id: notes.length, x, z, y: 1.53, yaw: { S: 0, E: quarter, N: Math.PI, W: -quarter }[side], text});
  }
  const map: SignalMap = {
    id, name, origin, halfSize, collector, obstacles, notes,
    get buildings() { return campus.buildings; },
    get solids() { return campus.solids; },
    spawns: [0,-1.7,1.7].map(dx=>({x:startX+dx,z:4.5-halfSize,yaw:0})),
  };
  return {
    map, note,
    truck: (x: number, z: number, turn: Turn, color: number) => add("truck", x, z, 2.55, 9, 3.4, turn, color),
    wreck: (x: number, z: number, turn: Turn, color = rust) => add("wreck", x, z, 1.94, 4.8, 1.35, turn, color),
    container: (x: number, z: number, turn: Turn, color: number, length: 6 | 12 = 6) =>
      add("container", x, z, 2.5, length, 2.65, turn, color),
    crate: (x: number, z: number) => add("crate", x, z, 2, 2, 2, 0, 0x97683d),
    barrier: (x: number, z: number, turn: Turn, length = 6) => add("barrier", x, z, .55, length, .95, turn, grey),
  };
}

function south() {
  const {map,note,container,truck,wreck,crate,barrier} =
    layout(0,"Dvory B2–B4",{x:33,z:77},-31.5,{x:29,z:29});
  note(container(-31.5,-31,1,red),"N");
  note(crate(-18,-9),"W");
  note(truck(-32,10,0,ivory),"N");
  note(container(-28,31,1,blue),"E");
  note(crate(3,41),"S");
  note(truck(32,23,3,yellow),"E");
  note(container(20,3,0,teal,12),"E",2);
  note(crate(34,-26),"W");
  wreck(-32,-12,0); barrier(-25,1,1); crate(-35,21);
  container(-17,20,0,moss); wreck(-12,39,1,grey);
  barrier(21,30,0); wreck(27,10,1,ivory);
  truck(34,-6,2,teal); barrier(22,-12,1); wreck(19,-26,0);
  crate(16,-40); wreck(-8,-42,3,blue);
  return map;
}

function north() {
  const {map,note,container,truck,wreck,crate,barrier} =
    layout(1,"Dvory B5–B7",{x:5,z:-55},24,{x:-27,z:29});
  note(truck(24,-28,0,ivory),"N");
  note(crate(-2,-42),"N");
  note(container(-27,-27,1,blue,12),"S");
  note(truck(-23,-4,2,teal),"S");
  note(crate(-34,29),"E");
  note(container(5,41,1,yellow),"N");
  note(crate(19,22),"W");
  note(container(34,2,0,moss),"W");
  wreck(-36,-12,2); barrier(-15,1,0); crate(-32,9);
  wreck(-29,17,1,red); barrier(-15,33,1);
  truck(33,18,0,red); wreck(23,10,3); crate(18,-7);
  barrier(30,-10,1); wreck(34,-22,2,blue); container(35,-32,1,rust);
  return map;
}

function east() {
  const {map,note,container,truck,wreck,crate,barrier} =
    layout(2,"Dvory B8–B10",{x:215,z:87},-22,{x:29,z:32});
  note(crate(-22,-32),"N");
  note(truck(-32,-13,0,blue),"N");
  note(container(-17,11,0,red),"W");
  note(crate(-23,32),"S");
  note(truck(25,22,3,rust),"E");
  note(container(26,0,0,teal,12),"W",-1);
  note(crate(17,-26),"E");
  note(container(-7,-41,1,yellow),"N");
  wreck(-32,-29,1); barrier(-21,-14,0); crate(-30,-4);
  truck(-32,10,2,ivory); barrier(-20,25,0); wreck(-36,33,0,grey);
  wreck(6,42,3,red); container(16,30,0,blue); crate(34,15);
  barrier(20,9,1); truck(33,-17,0,yellow); wreck(18,-13,2);
  return map;
}

export const SIGNAL_MAPS: readonly SignalMap[] = [south(), north(), east()];
export function signalMap(mapIndex: number): SignalMap {
  if (!Number.isInteger(mapIndex) || mapIndex < 0 || mapIndex >= SIGNAL_MAPS.length)
    throw new RangeError("Neznámý výřez Strahova.");
  return SIGNAL_MAPS[mapIndex];
}
