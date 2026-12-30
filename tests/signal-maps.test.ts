import assert from "node:assert/strict";
import { test } from "node:test";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Viewport } from "@babylonjs/core/Maths/math.viewport";
import { movementFromKeys } from "../shared/controls";
import { SIGNAL_LIMIT, SIGNAL_PAGES } from "../shared/signal/contract";
import {
  SIGNAL_MAPS, signalFootprint, signalMap, type SignalMap, type SignalNote,
  type SignalObstacle, type SignalPoint,
} from "../shared/signal/maps";
import {
  SIGNAL_EYE, SIGNAL_RADIUS, SIGNAL_TARGET_Y, signalClear, signalFits,
  signalMove, signalPickup, signalSight, signalWatching, signalWaypoint,
} from "../shared/signal/geometry";

const point=(x:number,z:number)=>({x,z});
const distance=(a:SignalPoint,b:SignalPoint)=>Math.hypot(a.x-b.x,a.z-b.z);
function stand(n: SignalNote, offset=1.25) {
  return {x:n.x+offset*Math.sin(n.yaw), z:n.z+offset*Math.cos(n.yaw), yaw:n.yaw+Math.PI, pitch:0};
}

function route(map: SignalMap, from: SignalPoint, goal: SignalPoint) {
  let at=from;
  for(let i=0;i<32;i++) {
    const waypoint=signalWaypoint(map,at,goal);
    assert.ok(distance(at,waypoint)>1e-6, "path stopped in "+map.name+" at "+JSON.stringify(at));
    assert.ok(signalClear(map,at,waypoint));
    assert.ok(signalClear(map,waypoint,at));
    const next=signalMove(map,at,waypoint.x-at.x,waypoint.z-at.z);
    assert.ok(distance(next,waypoint)<1e-6);
    assert.ok(signalFits(map,next));
    if(distance(next,goal)<1e-6)return;
    at=next;
  }
  assert.fail("route did not converge");
}

test("three different night sets have unique messages and reject unknown map indices",()=>{
  assert.equal(SIGNAL_MAPS.length,3);
  assert.equal(new Set(SIGNAL_MAPS.map(m=>m.name)).size,3);
  assert.equal(new Set(SIGNAL_MAPS.flatMap(m=>m.notes.map(n=>n.text))).size,24);
  for(const id of [-1,.5,3,Infinity,NaN])assert.throws(()=>signalMap(id),RangeError);
});

for(const [id,map] of SIGNAL_MAPS.entries()) {
  test(map.name+" has valid solids, open lanes and three unobstructed starts",()=>{
    assert.equal(signalMap(id),map);
    assert.equal(map.id,id);
    assert.ok(map.halfSize*2>=85 && map.halfSize*2<=105);
    assert.equal(map.spawns.length,SIGNAL_LIMIT);
    assert.equal(map.notes.length,SIGNAL_PAGES);
    // The permanent sheds and trees now come from the actual campus, separately
    // from the five types of temporary obstacles.
    assert.deepEqual(new Set(map.obstacles.map(o=>o.kind)),new Set(["truck","wreck","barrier","crate","container"]));
    assert.ok(map.solids.some(o=>o.kind==="tree") && map.buildings.length>=3);
    for(const [i,o] of map.obstacles.entries()){
      const {halfX:w,halfZ:d}=signalFootprint(o);
      assert.ok(Math.abs(o.x)+w+1<map.halfSize && Math.abs(o.z)+d+1<map.halfSize);
      assert.ok(Number.isInteger(o.yaw/(Math.PI/2)) && o.h>0 && w>0 && d>0);
      assert.ok(!signalFits(map,o));
      for(const b of map.obstacles.slice(0,i)){
        const {halfX:u,halfZ:v}=signalFootprint(b);
        const gap=Math.hypot(Math.max(0,Math.abs(o.x-b.x)-w-u),Math.max(0,Math.abs(o.z-b.z)-d-v));
        assert.ok(gap>=2*SIGNAL_RADIUS+.1,"unusable gap at "+JSON.stringify(o));
      }
    }
    for(const p of map.spawns){
      assert.ok(signalFits(map,p) && signalFits(map,map.collector));
      assert.ok(distance(p,map.collector)>55 && !signalSight(map,p,map.collector));
      assert.ok(signalSight(map,p,map.notes[0],SIGNAL_EYE,map.notes[0].y));
      assert.ok(signalWatching(map,{...p,pitch:0},map.notes[0]));
      assert.ok(!signalPickup(map,{...p,pitch:0},map.notes[0]));
      for(const q of map.spawns)if(p!==q)assert.ok(distance(p,q)>2*SIGNAL_RADIUS);
    }
  });

  test(map.name+" has eight wall-mounted pages reachable on foot from every spawn and by the collector",()=>{
    for(const [i,n] of map.notes.entries()){
      assert.equal(n.id,i);
      const front=stand(n);
      assert.ok(signalFits(map,front));
      assert.ok(signalFits(map,n,0) && !signalFits(map,stand(n,-.04),0));
      assert.ok(signalPickup(map,front,n));
      assert.ok(!signalPickup(map,{...front,yaw:n.yaw},n));
      assert.ok(!signalPickup(map,{...front,pitch:1},n));
      assert.ok(!signalPickup(map,stand(n,2.01),n));
      assert.ok(!signalPickup(map,{...stand(n,-.01),yaw:n.yaw},n));
      assert.ok(!signalClear(map,front,n));
      for(const from of [...map.spawns,map.collector])route(map,from,front);
      route(map,front,stand(map.notes[(i+1)%map.notes.length]));
      route(map,front,map.spawns[0]);
    }
  });
}

function fixture(kind:SignalObstacle["kind"]="shed",h=3,yaw=0):SignalMap {
  const o={kind,x:0,z:0,w:2,d:kind==="tree"?2:6,h,yaw,color:0};
  return {id:0,name:"fixture",origin:point(0,0),buildings:[],solids:[],
    halfSize:14,spawns:[],collector:point(1,9),notes:[],obstacles:[o]};
}

test("the entire body sweeps against long and rotated walls, slides, and stops at both boundary axes",()=>{
  const m=fixture(), start=point(-7,0);
  assert.ok(!signalClear(m,start,point(7,0)));
  const stop=signalMove(m,start,14,0);
  assert.ok(stop.x < -1-SIGNAL_RADIUS && Math.abs(stop.x+1+SIGNAL_RADIUS)<.0001);
  const slide=signalMove(m,stop,1,1);
  assert.ok(Math.abs(slide.z-1)<.0001 && signalFits(m,slide));
  assert.deepEqual(start,point(-7,0));
  const turn=fixture("container",3,Math.PI/2);
  assert.ok(!signalClear(turn,point(2,-4),point(2,4)));
  assert.ok(signalClear(m,point(2,-4),point(2,4)));
  const corner=signalMove(m,start,-50,-70);
  assert.ok(signalFits(m,corner));
  assert.ok(distance(corner,point(-14+SIGNAL_RADIUS,-14+SIGNAL_RADIUS))<.0001);
  assert.deepEqual(signalMove(m,start,Infinity,0),start);
  assert.ok(!signalFits(m,point(NaN,1)) && !signalClear(m,start,point(0,NaN)));
});

test("rounded corners and circular trunks block according to true radial distance",()=>{
  const wall=fixture(), tree=fixture("tree",5);
  assert.ok(signalFits(wall,point(1.3,3.3)));
  assert.ok(!signalFits(wall,point(1.2,3.2)));
  assert.ok(signalClear(wall,point(1.1,3.5),point(1.5,3.1)));
  assert.ok(!signalClear(wall,point(1.1,3.3),point(1.3,3.1)));
  assert.ok(signalClear(tree,point(.8,1.3),point(1.3,.8)));
  assert.ok(!signalClear(tree,point(.6,1.3),point(1.3,.6)));
  assert.ok(!signalSight(tree,point(-5,.99),point(5,.99)));
  assert.ok(signalSight(tree,point(-5,1.01),point(5,1.01)));
  const slipped=signalMove(tree,point(-6,.9),9,0);
  assert.ok(signalFits(tree,slipped) && slipped.z>1.36);
});

test("eye and target height determine occlusion, including partial cover and reversed rays",()=>{
  const player={x:0,z:-8,yaw:0,pitch:0}, target=point(0,8);
  for(const kind of ["tree","container","truck","crate","shed"] as const){
    const m=fixture(kind,2);
    assert.ok(!signalWatching(m,player,target));
    assert.ok(signalWatching(m,player,point(0,-5)));
  }
  for(const kind of ["barrier","wreck"] as const){
    const m=fixture(kind,1.35);
    assert.ok(signalWatching(m,player,target));
    assert.ok(!signalClear(m,player,target));
    assert.ok(!signalSight(m,player,target,1,1.8));
    assert.ok(!signalSight(m,target,player,1.8,1));
    assert.ok(signalSight(m,player,target,1,2.5));
  }
  const note={id:0,text:"?",x:0,z:.9,y:1.55,yaw:Math.PI};
  const screen={...fixture("container"),obstacles:[{...fixture().obstacles[0],d:.2}]};
  assert.ok(!signalPickup(screen,{...player,z:-.9},note));
  assert.ok(!signalWatching(screen,{...player,yaw:NaN},point(0,-5)));
});

test("the server cone agrees with a right-handed Babylon view for tilted and rotated cameras",()=>{
  const m: SignalMap={...fixture(),obstacles:[]};
  for (const yaw of [0,.5,Math.PI/2,Math.PI,Math.PI*1.5,-2.8]) {
    const pitch=.2,player={x:0,z:0,yaw,pitch};
    const forward=movementFromKeys(1,0,yaw);
    const eye=new Vector3(0,SIGNAL_EYE,0);
    const view=Matrix.LookAtRH(eye,new Vector3(forward.x,SIGNAL_EYE+Math.tan(pitch),forward.z),Vector3.Up());
    const projection=Matrix.PerspectiveFovRH(1.08,1,.05,110);
    const project=(p:SignalPoint)=>Vector3.Project(new Vector3(p.x,SIGNAL_TARGET_Y,p.z),Matrix.Identity(),
      view.multiply(projection),new Viewport(0,0,640,640));
    const target=point(5*forward.x,5*forward.z);
    assert.ok(signalWatching(m,player,target));
    assert.ok(!signalWatching(m,{...player,pitch:-.5},target));
    assert.ok(!signalWatching(m,{...player,yaw:yaw+.36,pitch:0},target));
    assert.ok(!signalWatching(m,{...player,yaw:yaw+Math.PI},target));
    assert.ok(Math.abs(project(target).x-320)<.001 && project(target).y>320);
    for(const side of [-1,1]){
      const move=movementFromKeys(0,side,yaw);
      const next=signalMove(m,player,move.x,move.z);
      const onScreen=project(point(target.x+next.x,target.z+next.z));
      assert.ok(side*(onScreen.x-320)>0);
    }
  }
});
