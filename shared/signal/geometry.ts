import { signalFootprint, type SignalMap, type SignalNote, type SignalPoint } from "./maps";

export const SIGNAL_EYE = 1.62;
export const SIGNAL_TARGET_Y = 1.65;
export const SIGNAL_RADIUS = .36;
export const SIGNAL_COLLECTOR_RADIUS = SIGNAL_RADIUS;

type Look = SignalPoint & {yaw: number; pitch: number};
type Solid = SignalPoint & {halfX: number; halfZ: number; trunk: number; height: number};
type Hit = {t: number; nx: number; nz: number};
const solids = new WeakMap<SignalMap, Solid[]>();
function shapes(map: SignalMap) {
  let list = solids.get(map);
  if (!list) {
    list = map.obstacles.map(o => ({
      x: o.x, z: o.z, height: o.h, ...signalFootprint(o),
      trunk: o.kind === "tree" ? o.w / 2 : 0,
    }));
    solids.set(map, list);
  }
  return list;
}

function inside(map: SignalMap, x: number, z: number, radius: number) {
  const limit = map.halfSize - radius;
  return Math.abs(x) <= limit && Math.abs(z) <= limit;
}

/** Entry fraction for a line crossing a circle centred on the origin. */
function circle(x: number, z: number, dx: number, dz: number, radius: number) {
  const gap = x*x + z*z - radius*radius;
  if (gap <= 0) return 0;
  const toward = -(x*dx + z*dz);
  if (toward <= 0) return Infinity;
  const discriminant = toward*toward - (dx*dx + dz*dz)*gap;
  if (discriminant < 0) return Infinity;
  return gap / (toward + Math.sqrt(discriminant));
}

/**
 * Sweep a disc or a zero-width ray. For a solid box, intersect the expanded
 * slabs first. An entry outside both original spans must hit the round corner.
 * The ray starts at the lower end, so the first crossing also has the lowest Y.
 */
function blocked(map: SignalMap, x: number, z: number, dx: number, dz: number,
  radius: number, y = 0, rise = 0, hit?: Hit) {
  const minX = Math.min(x, x+dx) - radius, maxX = Math.max(x, x+dx) + radius;
  const minZ = Math.min(z, z+dz) - radius, maxZ = Math.max(z, z+dz) + radius;
  for (const o of shapes(map)) {
    const w = o.halfX, d = o.halfZ;
    if (y > o.height || minX > o.x+w || maxX < o.x-w || minZ > o.z+d || maxZ < o.z-d) continue;
    const px = x-o.x, pz = z-o.z;
    let t: number, nx = 0, nz = 0;
    if (o.trunk) {
      t = circle(px, pz, dx, dz, o.trunk + radius);
    } else {
      const rx = w+radius, rz = d+radius;
      const xIn = dx ? ((dx>0 ? -rx : rx)-px)/dx : -Infinity;
      const zIn = dz ? ((dz>0 ? -rz : rz)-pz)/dz : -Infinity;
      const xOut = dx ? ((dx>0 ? rx : -rx)-px)/dx : Infinity;
      const zOut = dz ? ((dz>0 ? rz : -rz)-pz)/dz : Infinity;
      t = Math.max(0, xIn, zIn);
      if (t > Math.min(1, xOut, zOut)) continue;
      const ex = px+t*dx, ez = pz+t*dz;
      if (radius && Math.abs(ex)>w && Math.abs(ez)>d) {
        t = circle(px-Math.sign(ex)*w, pz-Math.sign(ez)*d, dx, dz, radius);
      } else if (xIn > zIn) nx = -Math.sign(dx);
      else nz = -Math.sign(dz);
    }
    if (t>1 || y+t*rise>o.height) continue;
    if (!hit) return true;
    if (t>=hit.t) continue;
    if (!nx && !nz) {
      const cx = px+t*dx, cz = pz+t*dz;
      nx = o.trunk ? cx : cx - Math.max(-w,Math.min(w,cx));
      nz = o.trunk ? cz : cz - Math.max(-d,Math.min(d,cz));
      const length = Math.hypot(nx,nz);
      if (length) { nx /= length; nz /= length; }
    }
    hit.t=t; hit.nx=nx; hit.nz=nz;
  }
  return !!hit && hit.t<=1;
}

export function signalFits(map: SignalMap, p: SignalPoint, radius = SIGNAL_RADIUS) {
  return radius>=0 && inside(map,p.x,p.z,radius) && !blocked(map,p.x,p.z,0,0,radius);
}

export function signalClear(map: SignalMap, from: SignalPoint, to: SignalPoint, radius = SIGNAL_RADIUS) {
  return radius>=0 && inside(map,from.x,from.z,radius) && inside(map,to.x,to.z,radius) &&
    !blocked(map,from.x,from.z,to.x-from.x,to.z-from.z,radius);
}

/** Sweep the entire displacement, then project its unspent part along the touched surface. */
export function signalMove(map: SignalMap, p: SignalPoint, dx: number, dz: number, radius = SIGNAL_RADIUS): SignalPoint {
  let {x,z} = p;
  if (!Number.isFinite(dx) || !Number.isFinite(dz) || !(radius>=0) || !inside(map,x,z,radius)) return {x,z};
  const edge = map.halfSize-radius;
  const hit = {t: Infinity, nx: 0, nz: 0};
  for (let i=0; i<3 && dx*dx+dz*dz>1e-16; i++) {
    const tx = dx ? (Math.sign(dx)*edge-x)/dx : Infinity;
    const tz = dz ? (Math.sign(dz)*edge-z)/dz : Infinity;
    hit.t = Math.min(tx,tz);
    hit.nx = tx<tz ? -Math.sign(dx) : 0;
    hit.nz = tx<tz ? 0 : -Math.sign(dz);
    if (!blocked(map,x,z,dx,dz,radius,0,0,hit)) return {x:x+dx,z:z+dz};
    // Keep a tiny separation so sliding along a tangent never re-hits at t=0.
    const t = Math.max(0,hit.t-1e-5/Math.hypot(dx,dz));
    x += t*dx; z += t*dz;
    const into = dx*hit.nx + dz*hit.nz;
    if (into>=0) break;
    dx = (dx-into*hit.nx)*(1-hit.t);
    dz = (dz-into*hit.nz)*(1-hit.t);
  }
  return {x,z};
}

export function signalSight(map: SignalMap, from: SignalPoint, to: SignalPoint,
  eyeY = SIGNAL_EYE, targetY = SIGNAL_TARGET_Y) {
  if (!inside(map,from.x,from.z,0) || !inside(map,to.x,to.z,0) ||
      !Number.isFinite(eyeY) || !Number.isFinite(targetY) || Math.min(eyeY,targetY)<0) return false;
  const a = eyeY<=targetY ? from : to, b = a===from ? to : from;
  return !blocked(map,a.x,a.z,b.x-a.x,b.z-a.z,0,Math.min(eyeY,targetY),Math.abs(targetY-eyeY));
}

const gaze = Math.cos(.35), reach = Math.cos(.4);
function looking(player: Look, dx: number, dz: number, dy: number, threshold: number) {
  const horizontal = dx*Math.sin(player.yaw) + dz*Math.cos(player.yaw);
  const dot = horizontal*Math.cos(player.pitch) + dy*Math.sin(player.pitch);
  return dot>0 && dot*dot >= threshold*threshold*(dx*dx+dz*dz+dy*dy);
}

export function signalWatching(map: SignalMap, player: Look, target: SignalPoint) {
  return looking(player,target.x-player.x,target.z-player.z,SIGNAL_TARGET_Y-SIGNAL_EYE,gaze) &&
    signalSight(map,player,target);
}

export function signalPickup(map: SignalMap, player: Look, note: SignalNote) {
  const dx = note.x-player.x, dz = note.z-player.z, dy = note.y-SIGNAL_EYE;
  return dx*dx + dz*dz <= 4 && dx*Math.sin(note.yaw) + dz*Math.cos(note.yaw) < -1e-6 &&
    looking(player,dx,dz,dy,reach) && signalSight(map,player,note,SIGNAL_EYE,note.y);
}

type Edge = {node: number; length: number};
type Navigation = {
  points: SignalPoint[];
  edges: (Edge[] | undefined)[];
  distance: Float64Array;
  estimate: Float64Array;
  first: Int32Array;
  visited: Uint8Array;
};
const networks = new WeakMap<SignalMap, Navigation>();
function navigation(map: SignalMap) {
  const existing = networks.get(map);
  if (existing) return existing;
  const points: SignalPoint[] = [];
  for (const o of shapes(map)) {
    for (const s of [-1,1]) for (const t of [-1,1]) {
      const p = {x:o.x+s*(o.halfX+SIGNAL_COLLECTOR_RADIUS+.1), z:o.z+t*(o.halfZ+SIGNAL_COLLECTOR_RADIUS+.1)};
      if (signalFits(map,p,SIGNAL_COLLECTOR_RADIUS)) points.push(p);
    }
  }
  const n = points.length;
  const result: Navigation = {points,edges:new Array(n),distance:new Float64Array(n),
    estimate:new Float64Array(n),first:new Int32Array(n),visited:new Uint8Array(n)};
  networks.set(map,result);
  return result;
}
const length = (a: SignalPoint,b: SignalPoint) => Math.sqrt((b.x-a.x)**2 + (b.z-a.z)**2);

/** A* over visible corners. Cache static edges only, never the moving endpoints. */
export function signalWaypoint(map: SignalMap, from: SignalPoint, to: SignalPoint): SignalPoint {
  if (signalClear(map,from,to,SIGNAL_COLLECTOR_RADIUS)) return to;
  const {points,edges,distance,estimate,first,visited} = navigation(map);
  visited.fill(0);
  for (let i=0; i<points.length; i++) {
    const p = points[i], d = length(from,p);
    distance[i] = d>1e-6 && signalClear(map,from,p,SIGNAL_COLLECTOR_RADIUS) ? d : Infinity;
    estimate[i] = distance[i]+length(p,to);
    first[i] = i;
  }
  for (;;) {
    let best = Infinity, at = -1;
    for (let i=0; i<points.length; i++) {
      if (!visited[i] && estimate[i]<best) { best=estimate[i]; at=i; }
    }
    if (at<0) return from;
    const current = points[at];
    if (signalClear(map,current,to,SIGNAL_COLLECTOR_RADIUS)) return points[first[at]];
    visited[at]=1;
    let links = edges[at];
    if (!links) {
      links = edges[at] = [];
      for (let i=0; i<points.length; i++) {
        if (at!==i && signalClear(map,current,points[i],SIGNAL_COLLECTOR_RADIUS))
          links.push({node:i,length:length(current,points[i])});
      }
    }
    for (const link of links) {
      const i=link.node, d=distance[at]+link.length;
      if (!visited[i] && d<distance[i]) {
        distance[i]=d;
        estimate[i]=d+length(points[i],to);
        first[i]=first[at];
      }
    }
  }
}
