import assert from "node:assert/strict";
import test from "node:test";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { fitDormitories } from "../scripts/cad-buildings/dorm-placements";
import {
  CAD_B6_ENTRY, CAD_BUILDINGS, DORM_COPIES, cadDoorPosition, cadLevelHeight,
} from "../shared/cad-buildings";
import {
  cadLocalToWorld, cadSurfaceHeightAtXZ, cadWorldToLocal, type CadPoint3,
} from "../shared/cad-building-geometry";
import { cadDoorPose, placeCadDoorDefinition } from "../shared/cad-doors";
import { DORM_COPIES_ENABLED } from "../shared/dorm-mode";
import { DORM_PLACEMENTS } from "../shared/dorm-placements";
import { mappedDormEntrances } from "../shared/landmark-reality";
import { STREET_FEATURES, STREET_COLLISIONS } from "../shared/streets";
import { groundHeight, sourceGroundHeight, PARKING_SLOTS } from "../shared/terrain";
import { BUILDINGS, TREES } from "../shared/world";

const original = CAD_B6_ENTRY.building;
const entry = CAD_B6_ENTRY;
const local = (p: CadPoint3) => cadWorldToLocal(p, original.placement);
const close = (x: number, y: number, epsilon = 1e-6) =>
  assert.ok(Math.abs(x - y) < epsilon, `${x} differs from ${y}`);

test("the eight pinned poses reproduce the CAD slab fit and all entrance steps", t => {
  const fitted = fitDormitories();
  assert.deepEqual(DORM_PLACEMENTS, fitted.map(({id,block,osmId,placement}) => ({id,block,osmId,placement})));
  assert.equal(new Set(DORM_PLACEMENTS.map(p => p.osmId)).size, 8);
  assert.deepEqual(CAD_BUILDINGS.map(b => b.id), ["b01","b06"]);
  assert.equal(DORM_COPIES.length, DORM_COPIES_ENABLED ? 8 : 0);
  const mapped = mappedDormEntrances(BUILDINGS);
  for (const {id,block,osmId,placement,residuals} of fitted) {
    const target = mapped.find(e => e.buildingId === osmId);
    assert.ok(target, id);
    assert.equal(target.block, block);
    const world = (p: CadPoint3) => cadLocalToWorld(local(p), placement);
    const foot = world(entry.start), head = world(entry.end), door = world(entry);
    const error = Math.hypot(door.x-target.x, door.z-target.z);
    const dx = foot.x-head.x, dz = foot.z-head.z;
    const length = Math.hypot(dx,dz);
    assert.ok(error < 1 && (dx*target.nx + dz*target.nz) / length > 0.99, id);
    assert.ok(foot.z < head.z && head.z < door.z && door.x < placement.translation.x, id);
    close(foot.y, sourceGroundHeight(foot.x, foot.z));
    close(door.y - foot.y, entry.rise);
    const rotation = Matrix.RotationY(placement.yaw);
    const translation = placement.translation;
    rotation.setTranslation(new Vector3(translation.x, translation.y, translation.z));
    close(rotation.determinant(), 1);
    for (const p of [entry.start,...entry.treads,entry.end,entry]) {
      const expected = world(p), src = local(p);
      const rendered = Vector3.TransformCoordinates(new Vector3(src.x,src.y,src.z),rotation);
      close(rendered.x,expected.x,0.00005);
      close(rendered.y,expected.y,0.00005);
      close(rendered.z,expected.z,0.00005);
      // Start/end are vertical riser boundaries. Even the original B6
      // returns its last tread at the exact upper edge. Keep the transform
      // assertion there, and probe 2 cm onto each horizontal landing.
      const shift = p === entry.start ? 0.02 : p === entry.end ? -0.02 : 0;
      const point = cadWorldToLocal({
        x: rendered.x + shift * dx / length,
        y: rendered.y,
        z: rendered.z + shift * dz / length,
      },placement);
      assert.ok(entry.surfaces.some(s => {
        const height = cadSurfaceHeightAtXZ(s,point.x,point.z);
        return height !== undefined && Math.abs(height - point.y) < 0.00005;
      }), `${id} support at ${JSON.stringify(src)}`);
    }
    const actual = cadDoorPosition(id,entry.doorId);
    if (DORM_COPIES_ENABLED) {
      assert.ok(actual);
      close(actual.x,door.x);
      close(actual.y,door.y);
      close(actual.z,door.z);
      for (const floor of original.model.floors)
        close(cadLevelHeight(id,floor.id)!,floor.elevation + placement.translation.y);
    } else assert.equal(actual, undefined);
    t.diagnostic(`${id} corner max ${Math.max(...residuals).toFixed(3)} m, entrance ${error.toFixed(3)} m`);
  }
});

type Point = readonly [number, number];
type Ring = readonly Point[];
test("the optional unit-yaw comparison stays within 0.1 mm of the rigid fit", () => {
  for (const candidate of fitDormitories({unitYaw:true})) {
    const base = DORM_PLACEMENTS.find(b => b.id === candidate.id)!.placement;
    const {yaw, translation: p} = candidate.placement, q = base.translation;
    const y = Math.fround(Math.sin(yaw/2)), w = Math.fround(Math.cos(yaw/2));
    assert.equal(Math.fround(Math.fround(y*y)+Math.fround(w*w)),1);
    // The local horizontal model fits within 41 m of its origin.
    const distance = Math.hypot(p.x-q.x,p.y-q.y,p.z-q.z) + 41 * Math.abs(yaw-base.yaw);
    assert.ok(distance < 0.0001, candidate.id);
  }
});

function inside([x,z]: Point, ring: Ring) {
  let yes = false;
  for (let i=0, j=ring.length-1; i<ring.length; j=i++) {
    const a=ring[i], b=ring[j];
    if ((a[1]>z)!==(b[1]>z) && x<(b[0]-a[0])*(z-a[1])/(b[1]-a[1])+a[0]) yes=!yes;
  }
  return yes;
}
const cross = (a: Point, b: Point, c: Point) =>
  (b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0]);
function squared([x,z]: Point, a: Point, b: Point) {
  const dx=b[0]-a[0], dz=b[1]-a[1], length2=dx*dx+dz*dz;
  const t=length2 ? Math.max(0,Math.min(1,((x-a[0])*dx+(z-a[1])*dz)/length2)) : 0;
  return (x-a[0]-t*dx)**2 + (z-a[1]-t*dz)**2;
}

// Outer contours suffice for clearance (intentionally conservative at holes).
// A street axis is open. Never join its first and last point across the campus.
function gap(p: Ring, q: Ring, closed=true) {
  if (inside(q[0],p) || (closed && inside(p[0],q))) return 0;
  let min=Infinity;
  for (let i=0,j=p.length-1; i<p.length; j=i++) {
    const a=p[i], b=p[j];
    for (let k=closed?0:1,l=closed?q.length-1:0; k<q.length; l=k++) {
      const c=q[k], d=q[l];
      if (cross(a,b,c)*cross(a,b,d)<0 && cross(c,d,a)*cross(c,d,b)<0) return 0;
      min=Math.min(min,squared(a,c,d),squared(b,c,d),squared(c,a,b),squared(d,a,b));
    }
  }
  return Math.sqrt(min);
}

test("front and rear flights clear neighbours, road widths, parking, poles and tree stems", t => {
  const surfaces = original.site.supportSurfaces.filter(s => s.floor==="n01" &&
    (s.role==="slab" || ((s.role==="stair" || s.role==="stair-landing") &&
      (s.bounds.minX < -8.8 || (s.bounds.minZ > 20 && s.bounds.minX > 8.8)))));
  const roads = STREET_FEATURES.filter(f => f.kind==="road");
  for (const {id,block,osmId,placement} of DORM_PLACEMENTS) {
    const transform = (x:number,y:number,z:number) => cadLocalToWorld({x,y,z}, placement);
    const walls: Ring[] = [], steps: Ring[] = [];
    let maxGrade=0;
    for (const s of surfaces) {
      const ring = s.loops[0].map(([x,z]): Point => {
        const p=transform(x,s.plane.c,z);
        if (s.role==="stair-landing" && s.plane.c < -0.5) {
          maxGrade=Math.max(maxGrade,Math.abs(sourceGroundHeight(p.x,p.z)-p.y));
          if (DORM_COPIES_ENABLED) close(groundHeight(p.x,p.z),p.y-0.02);
        }
        return [p.x,p.z];
      });
      (s.role==="slab" ? walls : steps).push(ring);
    }
    assert.equal(steps.length,29);
    const all=[...walls,...steps];
    const minimum=(rings: Ring[], other: Ring, closed=true) => Math.min(...rings.map(r=>gap(r,other,closed)));
    let neighbour=Infinity;
    for (const b of BUILDINGS) if (b.id !== osmId) {
      const distance = minimum(all,b.points);
      // The B7 extension shares an OSM edge. Its gameplay inset must
      // clear the full south slab as well as both exterior staircases.
      if (block===7 && b.id==="1374441208") {
        assert.ok(minimum(steps,b.points)>1);
        if (DORM_COPIES_ENABLED) assert.ok(distance > 0.4);
        t.diagnostic(`B7 south annex ${b.id}, N01 slab clearance ${distance.toFixed(3)} m`);
      } else neighbour=Math.min(neighbour,distance);
    }
    const road=Math.min(...roads.map(r=>minimum(all,r.points,r.isArea)-r.width/2));
    const pointGap = (x:number,z:number) => minimum(all,[[x,z]]);
    assert.ok(neighbour>1 && road>0, `${id}: ${neighbour}, ${road}`);
    for (const p of PARKING_SLOTS) assert.ok(pointGap(p.x,p.z)>Math.hypot(p.width,p.depth)/2);
    for (const p of STREET_COLLISIONS) assert.ok(pointGap(p.x,p.z)>Math.hypot(p.w,p.d)/2);
    for (const p of TREES) assert.ok(pointGap(p.x,p.z)>0.25);
    t.diagnostic(`${id} road ${road.toFixed(3)}, neighbour ${neighbour.toFixed(3)}, raw grade max ${maxGrade.toFixed(3)} m`);
  }
});

test("the B7 inset clears the full width of every southern leaf in both poses", t => {
  const b7 = DORM_PLACEMENTS.find(b => b.block === 7)!;
  const annex = BUILDINGS.find(b => b.id === "1374441208");
  assert.ok(annex, "the adjoining building must stay in the world");
  const building = DORM_COPIES_ENABLED ? DORM_COPIES.find(b => b.id === b7.id)! : original;
  const doors = building.model.interactiveDoors!.filter(d =>
    ["n01-door-2303","n01-door-2318","n01-door-2324","n01-door-2339"].includes(d.sourceDoorId));
  assert.equal(doors.length, 4);
  for (const definition of doors) {
    const door = placeCadDoorDefinition(definition, b7.placement);
    const {x, z} = definition.collider.halfExtents;
    const gaps = [false,true].map(open => {
      const pose = cadDoorPose(door,open);
      const corners = [[x,z],[-x,z],[-x,-z],[x,-z]].map(([u,v]):Point => {
        const p = cadLocalToWorld({x:u,y:0,z:v}, {translation:pose.position,yaw:pose.rotationY});
        return [p.x,p.z];
      });
      // Simulation uses a 0.5 m thick wall centred on each OSM segment.
      return gap(corners,annex.points) - 0.25;
    });
    assert.ok(gaps.every(value => value > (DORM_COPIES_ENABLED ? 3 : 0)), definition.id);
    t.diagnostic(`B7 ${definition.sourceDoorId} closed/open gap (mm): ${gaps.map(v=>(v*1000).toFixed(2)).join("/")}`);
  }
});
