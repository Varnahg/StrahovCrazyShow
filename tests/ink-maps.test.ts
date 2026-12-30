import assert from "node:assert/strict";
import {test} from "node:test";
import {BUILDINGS,TREES} from "../shared/world";
import {groundHeight} from "../shared/terrain";
import {pointInPolygon,treeTrunkCollision} from "../shared/vegetation";
import {STREET_COLLISIONS} from "../shared/streets";
import {buildOutdoorWorldPlan} from "../shared/outdoor-world";
import {SIGNAL_MAPS, signalFootprint, signalFromWorld, signalToWorld, type SignalPoint} from "../shared/signal/maps";
import {signalMessage} from "../shared/signal/messages";
import {
  signalClear, signalFits, signalGround, signalMove, signalPickup, signalPlacement, signalSight,
  signalWatching, signalWaypoint, SIGNAL_EYE, SIGNAL_RADIUS,
} from "../shared/signal/geometry";

const ids=[
  ["53929060","53929069","53929057"],
  ["53929066","53929071","53929068","1374441208"],
  ["53929065","53929062","53929067"],
];
const point=(x:number,z:number)=>({x,z});
const distance=(a:SignalPoint,b:SignalPoint)=>Math.hypot(a.x-b.x,a.z-b.z);
const close=(a:number,b:number)=>assert.ok(Math.abs(a-b)<1e-8, a+" vs "+b);

for(const map of SIGNAL_MAPS) {
  test(map.name+" uses the original OSM perimeter in both directions and keeps walkers outside",()=>{
    assert.deepEqual(map.buildings.map(b=>b.id).sort(),[...ids[map.id]].sort());
    const isolated={...map,obstacles:[],solids:[]};
    assert(!signalFits(map,point(0,0)));
    assert(!signalClear(isolated,point(-25,0),point(25,0)));
    assert(!signalSight(isolated,point(-25,0),point(25,0)));
    assert(!signalWatching(isolated,{x:-25,z:0,yaw:Math.PI/2,pitch:0},point(25,0)));
    for (const z of [-43,43]) assert(signalClear(isolated,point(-25,z),point(25,z)));
    for (const b of map.buildings) {
      const source=BUILDINGS.find(building=>building.id===b.id)!;
      assert.equal(b.height,source.height);
      assert.equal(b.points.length,source.points.length);
      let walls=0;
      for (const [i,p] of b.points.entries()) {
        const q=signalToWorld(map,p);
        close(q.x,source.points[i][0]);
        close(q.z,source.points[i][1]);
        const a=b.points[(i+1)%b.points.length],d=distance(p,a);
        if(d<2)continue;
        const normal=point((p.z-a.z)/d,(a.x-p.x)/d);
        const sample=(k:number)=>point((p.x+a.x)/2+k*normal.x,(p.z+a.z)/2+k*normal.z);
        for (const sign of [-1,1]) {
          const start=sample(2*sign),end=sample(-2*sign);
          if(!signalFits(isolated,start))continue;
          assert(!signalClear(isolated,start,end));
          assert(!signalSight(isolated,start,end));
          const stopped=signalMove(isolated,start,end.x-start.x,end.z-start.z);
          assert(signalFits(isolated,stopped));
          const world=signalToWorld(map,stopped);
          assert(!pointInPolygon(world.x,world.z,source.points));
          assert(distance(start,stopped)<=2-SIGNAL_RADIUS+.0001);
          walls++;
        }
      }
      assert(walls>0,"no checked edges for "+b.id);
    }
  });

  test(map.name+" has matching native trunks, poles and furniture with free space around the temporary set",()=>{
    const permanent={...map,obstacles:[]};
    const objects=buildOutdoorWorldPlan().colliders;
    for (const o of map.solids) {
      const {x,z}=signalToWorld(map,o);
      if (o.kind==="tree") {
        const tree=TREES.find(t=>t.osmId===o.sourceId && Math.hypot(t.x-x,t.z-z)<1e-8)!;
        const actual=treeTrunkCollision(tree);
        close(o.w,actual.radius*2);
        close(o.h,actual.height);
      } else if (o.kind==="lamp") {
        const lamp=STREET_COLLISIONS.find(p=>p.id===o.sourceId)!;
        close(lamp.x,x); close(lamp.z,z); close(lamp.h,o.h);
      } else {
        assert(objects.some(c=>c.artifactId===o.sourceId && c.w===o.w && c.yaw===o.yaw &&
          Math.hypot(c.x-x,c.z-z,c.y+c.h/2-groundHeight(x,z)-o.h)<1e-8));
      }
      assert(!signalFits(map,o));
    }
    for (const o of map.obstacles) {
      assert(!["tree","shed"].includes(o.kind));
      const [x,z,yaw,y,sx,sz]=signalPlacement(map,o);
      close(y,groundHeight(x,z));
      close(yaw,o.yaw);
      const c=Math.cos(yaw),s=Math.sin(yaw);
      const grade=(u:number,v:number)=>groundHeight(x+c*u+s*v,z-s*u+c*v);
      close(sx*o.w,grade(o.w/2,0)-grade(-o.w/2,0));
      close(sz*o.d,grade(0,o.d/2)-grade(0,-o.d/2));
      const {halfX:w,halfZ:d}=signalFootprint(o);
      for(const sign of [-1,1])for(let f=-10;f<=10;f++){
        assert(signalFits(permanent,point(o.x+w*sign,o.z+d*f/10),.82));
        assert(signalFits(permanent,point(o.x+w*f/10,o.z+d*sign),.82));
      }
    }
  });

  test(map.name+" uses DMR heights for message targeting and routes around the middle building",()=>{
    const heights:number[]=[];
    for(const n of map.notes){
      assert.equal(n.text,signalMessage(map.id,n.id));
      const w=signalToWorld(map,n),back=signalFromWorld(map,w);
      assert(distance(back,n)<1e-8);
      const y=groundHeight(w.x,w.z);
      heights.push(y);
      assert.equal(signalGround(map,n),y);
      const p=point(n.x+1.4*Math.sin(n.yaw),n.z+1.4*Math.cos(n.yaw));
      const pitch=Math.atan2(y+n.y-signalGround(map,p)-SIGNAL_EYE,1.4);
      assert(signalPickup(map,{...p,yaw:n.yaw+Math.PI,pitch},n));
      assert(!signalPickup(map,{...p,yaw:n.yaw+Math.PI,pitch:pitch+.45},n));
    }
    assert(Math.max(...heights)-Math.min(...heights)>1);
    const goal=map.spawns[0];
    let at=map.collector,turns=0;
    for(;turns<32&&distance(goal,at)>.001;turns++){
      const next=signalWaypoint(map,at,goal);
      assert(signalClear(map,at,next) && distance(at,next)>.001);
      const count=Math.ceil(distance(at,next)/.2);
      for(let j=1;j<=count;j++)assert(signalFits(map,point(at.x+(next.x-at.x)*j/count,at.z+(next.z-at.z)*j/count)));
      at=next;
    }
    assert(turns>1 && distance(at,goal)<.001);
  });
}
