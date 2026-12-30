import { groundHeight } from "../terrain";
import { signalToWorld, type SignalMap, type SignalNote, type SignalObstacle, type SignalPoint } from "./maps";

export const SIGNAL_EYE = 1.62;
export const SIGNAL_TARGET_Y = 1.65;
export const SIGNAL_RADIUS = .36;
export const SIGNAL_COLLECTOR_RADIUS = SIGNAL_RADIUS;

type Look = SignalPoint & {yaw: number; pitch: number};
type Solid = SignalPoint & {
  halfX: number; halfZ: number; trunk: number; height: number;
  c: number; s: number; extentX: number; extentZ: number;
  slopeX: number; slopeZ: number; highest: number;
};
type Hit = {t: number; nx: number; nz: number};
type Ring = {points: readonly SignalPoint[]; minX:number; maxX:number; minZ:number; maxZ:number};
type Collision = {solids: Solid[]; rings: Ring[]; objectCount: number};
const cache = new WeakMap<SignalMap, Collision>();

export function signalGround(map: SignalMap, p: SignalPoint) {
  return groundHeight(p.x+map.origin.x,p.z+map.origin.z);
}

/** Position and grade used by both the rendered prop and its sight obstruction. */
export function signalPlacement(map:SignalMap,o:SignalObstacle):
  [x:number,z:number,yaw:number,y:number,slopeX:number,slopeZ:number] {
  const c=Math.cos(o.yaw),s=Math.sin(o.yaw),q=signalToWorld(map,o);
  const ground=(x:number,z:number)=>groundHeight(q.x+c*x+s*z,q.z-s*x+c*z);
  return [q.x,q.z,o.yaw,ground(0,0),(ground(o.w/2,0)-ground(-o.w/2,0))/o.w,
    (ground(0,o.d/2)-ground(0,-o.d/2))/o.d];
}

function shapes(map: SignalMap) {
  const cached=cache.get(map);
  if(cached)return cached;
  const solids: Solid[]=[],rings: Ring[]=[];
  function box(x:number,z:number,halfX:number,halfZ:number,c:number,s:number,top:number,trunk=0,slopeX=0,slopeZ=0) {
    const extentX=Math.abs(c)*halfX+Math.abs(s)*halfZ;
    const extentZ=Math.abs(s)*halfX+Math.abs(c)*halfZ;
    if(Math.abs(x)>map.halfSize+extentX+1 || Math.abs(z)>map.halfSize+extentZ+1)return;
    const highest=top+Math.abs(slopeX)*halfX+Math.abs(slopeZ)*halfZ;
    solids.push({x,z,halfX,halfZ,c,s,trunk,height:top,extentX,extentZ,slopeX,slopeZ,highest});
  }
  for(const o of map.obstacles) {
    const [,,yaw,y,slopeX,slopeZ]=signalPlacement(map,o);
    box(o.x,o.z,o.w/2,o.d/2,Math.cos(yaw),Math.sin(yaw),y+o.h,o.kind==="tree"?o.w/2:0,slopeX,slopeZ);
  }
  for(const o of map.solids) {
    box(o.x,o.z,o.w/2,o.d/2,Math.cos(o.yaw),Math.sin(o.yaw),signalGround(map,o)+o.h,
      o.kind==="tree"?o.w/2:0);
  }
  const objectCount=solids.length;
  for(const b of map.buildings) {
    const points=b.points;
    const xs=points.map(p=>p.x), zs=points.map(p=>p.z);
    rings.push({points,minX:Math.min(...xs),maxX:Math.max(...xs),minZ:Math.min(...zs),maxZ:Math.max(...zs)});
    // Close the ground-floor perimeter, even at an open door. The passages
    // of this activity stay outdoors. Preserve the 50 cm campus wall width.
    for(let i=0,j=points.length-1;i<points.length;j=i++) {
      const a=points[j],p=points[i],dx=p.x-a.x,dz=p.z-a.z,d=Math.hypot(dx,dz);
      if(d<1e-6)continue;
      box((a.x+p.x)/2,(a.z+p.z)/2,.25,d/2,dz/d,dx/d,signalGround(map,a)+b.height);
    }
  }
  const data={solids,rings,objectCount};
  cache.set(map,data);
  return data;
}

function inside(map: SignalMap, x: number, z: number, radius: number) {
  const limit = map.halfSize - radius;
  if(!(Math.abs(x)<=limit && Math.abs(z)<=limit))return false;
  for(const ring of shapes(map).rings){
    if(x<ring.minX || x>ring.maxX || z<ring.minZ || z>ring.maxZ)continue;
    const {points}=ring;
    let contained=false;
    for(let i=0,j=points.length-1;i<points.length;j=i++){
      const a=points[j],b=points[i];
      if((a.z>z)!==(b.z>z) && x<a.x+(b.x-a.x)*(z-a.z)/(b.z-a.z))contained=!contained;
    }
    if(contained)return false;
  }
  return true;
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
 * The ray starts at its lower end. A sloping roof can still intercept the
 * ray at the far face, so also check the height at the exit of the slab.
 */
function blocked(map: SignalMap, x: number, z: number, vx: number, vz: number,
  radius: number, y = -Infinity, rise = 0, hit?: Hit) {
  const minX = Math.min(x, x+vx) - radius, maxX = Math.max(x, x+vx) + radius;
  const minZ = Math.min(z, z+vz) - radius, maxZ = Math.max(z, z+vz) + radius;
  for (const o of shapes(map).solids) {
    const w = o.halfX, d = o.halfZ;
    if (y > o.highest || minX > o.x+o.extentX || maxX < o.x-o.extentX ||
        minZ > o.z+o.extentZ || maxZ < o.z-o.extentZ) continue;
    const px = (x-o.x)*o.c-(z-o.z)*o.s, pz = (z-o.z)*o.c+(x-o.x)*o.s;
    const dx = vx*o.c-vz*o.s, dz = vz*o.c+vx*o.s;
    let t: number, nx = 0, nz = 0, exit = 1;
    if (o.trunk) {
      t = circle(px, pz, dx, dz, o.trunk + radius);
    } else {
      const rx = w+radius, rz = d+radius;
      if ((!dx && Math.abs(px)>rx) || (!dz && Math.abs(pz)>rz))continue;
      const xIn = dx ? ((dx>0 ? -rx : rx)-px)/dx : -Infinity;
      const zIn = dz ? ((dz>0 ? -rz : rz)-pz)/dz : -Infinity;
      const xOut = dx ? ((dx>0 ? rx : -rx)-px)/dx : Infinity;
      const zOut = dz ? ((dz>0 ? rz : -rz)-pz)/dz : Infinity;
      t = Math.max(0, xIn, zIn);
      exit = Math.min(1, xOut, zOut);
      if (t > exit) continue;
      const ex = px+t*dx, ez = pz+t*dz;
      if (radius && Math.abs(ex)>w && Math.abs(ez)>d) {
        t = circle(px-Math.sign(ex)*w, pz-Math.sign(ez)*d, dx, dz, radius);
      } else if (xIn > zIn) nx = -Math.sign(dx);
      else nz = -Math.sign(dz);
    }
    if (t>1) continue;
    if (y!==-Infinity) {
      const vertical=rise-dx*o.slopeX-dz*o.slopeZ;
      if (y+vertical*(vertical<0 ? exit : t)>o.height+px*o.slopeX+pz*o.slopeZ) continue;
    }
    if (!hit) return true;
    if (t>=hit.t) continue;
    if (!nx && !nz) {
      const cx = px+t*dx, cz = pz+t*dz;
      nx = o.trunk ? cx : cx - Math.max(-w,Math.min(w,cx));
      nz = o.trunk ? cz : cz - Math.max(-d,Math.min(d,cz));
      const length = Math.hypot(nx,nz);
      if (length) { nx /= length; nz /= length; }
    }
    hit.t=t; hit.nx=nx*o.c+nz*o.s; hit.nz=nz*o.c-nx*o.s;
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
    if (!blocked(map,x,z,dx,dz,radius,-Infinity,0,hit)) return {x:x+dx,z:z+dz};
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

function clearRay(map: SignalMap, from: SignalPoint, to: SignalPoint, start:number, end:number) {
  if (!inside(map,from.x,from.z,0) || !inside(map,to.x,to.z,0) ||
      !Number.isFinite(start) || !Number.isFinite(end)) return false;
  const a = start<=end ? from : to, b = start<=end ? to : from;
  const dx=b.x-a.x,dz=b.z-a.z,y=Math.min(start,end),rise=Math.abs(end-start);
  if(blocked(map,a.x,a.z,dx,dz,0,y,rise))return false;
  const steps=Math.ceil(Math.hypot(dx,dz));
  for(let i=1;i<steps;i++){
    const t=i/steps;
    if(groundHeight(a.x+map.origin.x+t*dx,a.z+map.origin.z+t*dz)>=y+t*rise)return false;
  }
  return true;
}

/** Both offsets are metres above the DMR, including the entrance grade patches. */
export function signalSight(map: SignalMap, from: SignalPoint, to: SignalPoint,
  eyeY = SIGNAL_EYE, targetY = SIGNAL_TARGET_Y) {
  return eyeY>=0 && targetY>=0 &&
    clearRay(map,from,to,signalGround(map,from)+eyeY,signalGround(map,to)+targetY);
}

const gaze = Math.cos(.35), reach = Math.cos(.4);
function looking(player: Look, dx: number, dz: number, dy: number, threshold: number) {
  const horizontal = dx*Math.sin(player.yaw) + dz*Math.cos(player.yaw);
  const dot = horizontal*Math.cos(player.pitch) + dy*Math.sin(player.pitch);
  return dot>0 && dot*dot >= threshold*threshold*(dx*dx+dz*dz+dy*dy);
}

export function signalWatching(map: SignalMap, player: Look, target: SignalPoint) {
  const eye=signalGround(map,player)+SIGNAL_EYE, end=signalGround(map,target)+SIGNAL_TARGET_Y;
  return looking(player,target.x-player.x,target.z-player.z,end-eye,gaze) && clearRay(map,player,target,eye,end);
}

export function signalPickup(map: SignalMap, player: Look, note: SignalNote) {
  const dx = note.x-player.x, dz = note.z-player.z;
  if (!(dx*dx + dz*dz <= 4 && dx*Math.sin(note.yaw) + dz*Math.cos(note.yaw) < -1e-6))return false;
  const eye=signalGround(map,player)+SIGNAL_EYE,end=signalGround(map,note)+note.y;
  return looking(player,dx,dz,end-eye,reach) && clearRay(map,player,note,eye,end);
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
  const {solids,rings,objectCount}=shapes(map);
  function corners(minX:number,maxX:number,minZ:number,maxZ:number,margin:number) {
    const offset=margin+SIGNAL_COLLECTOR_RADIUS+.1;
    for(const x of [minX-offset,maxX+offset])for(const z of [minZ-offset,maxZ+offset]){
      const p={x,z};
      if(signalFits(map,p,SIGNAL_COLLECTOR_RADIUS))points.push(p);
    }
  }
  for(const o of solids.slice(0,objectCount))
    corners(o.x-o.extentX,o.x+o.extentX,o.z-o.extentZ,o.z+o.extentZ,0);
  for(const o of rings)corners(o.minX,o.maxX,o.minZ,o.maxZ,.25);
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
