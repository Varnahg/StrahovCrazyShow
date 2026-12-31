import assert from "node:assert/strict";
import test from "node:test";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { createDistantBuildings, hideRacePassage } from "../client/distant-buildings";
import { horizonCrownState, setHorizonTreeSeason } from "../client/horizon-tree-season";
import { treeFamilyForPlacement, treeSeasonSeed } from "../client/tree-instance-plan";
import { groundHeight } from "../shared/terrain";
import { getTreeSeasonState, phenologyForTree, treePhenologyBucket } from "../shared/tree-season";
import { TREES } from "../shared/world";

const utc = (month:number, day = 15) => Date.UTC(2026,month-1,day,12);
const winter = getTreeSeasonState(utc(12)), summer = getTreeSeasonState(utc(7));

test("distant crowns follow the actual family and the same individual offset as the near mesh", () => {
  const seeds = new Set<number>();
  const amounts = new Set<number>();
  const spring = getTreeSeasonState(utc(4,21),"demo");
  for (const tree of TREES) {
    const seed=treeSeasonSeed(tree.osmId),family=treeFamilyForPlacement(tree);
    if (family==="deciduous-broadleaf") {
      seeds.add(treePhenologyBucket(seed));
      amounts.add(horizonCrownState(family,seed,spring).amount);
    }
    for (const state of [winter,summer,spring,getTreeSeasonState(utc(10,22))]) {
      for (const type of [family,"deciduous-conifer"] as const) {
        const crown=horizonCrownState(type,seed,state);
        const actual=phenologyForTree(state,type,seed);
        assert.ok(Math.abs(crown.amount/64-actual.leafAmount)<=1/128);
        if (type.startsWith("deciduous") && crown.amount)
          assert.ok(Math.abs(crown.autumn/64-actual.senescence)<=1/128);
      }
    }
  }
  assert.equal(seeds.size,17);
  assert.ok(amounts.size>1);
  assert.equal(horizonCrownState("deciduous-conifer",1,winter).amount,0);
  assert.equal(horizonCrownState("deciduous-conifer",1,summer).amount,64);
  assert.equal(horizonCrownState("reference-bare",1,summer).amount,0);
  assert.equal(horizonCrownState("evergreen-conifer",1,winter).amount,64);
});

test("the scene keeps its tree span, summer ring geometry and passage while winter draws real forks", t => {
  const location=Object.getOwnPropertyDescriptor(globalThis,"location");
  Object.defineProperty(globalThis,"location",{configurable:true,value:new URL(
    "http://127.0.0.1/?speed60=1&longSight=1&horizonLod=1&clearHorizon=1&horizonClip=1")});
  const engine=new NullEngine(),scene=new Scene(engine);
  t.after(()=>{
    scene.dispose();engine.dispose();
    if(location)Object.defineProperty(globalThis,"location",location);
    else Reflect.deleteProperty(globalThis,"location");
  });
  const camera=new FreeCamera("follow",new Vector3(12,75,-40),scene);
  camera.maxZ=54;scene.fogEnd=50;
  const updates=t.mock.method(engine,"updateDynamicVertexBuffer");
  setHorizonTreeSeason(scene,winter);
  const layer=createDistantBuildings(scene,camera);
  const status=layer.metadata.horizonTreeSeason;
  assert.equal(status.revision,winter.revision);
  assert.equal(status.writes,1);
  assert.equal(layer.subMeshes.length,1);
  const n=layer.getTotalVertices(),first=n-56*TREES.length;
  const p=layer.getVerticesData("position")!,uv=layer.getVerticesData("uv")!,map=layer.getVerticesData("uv2")!;
  const winterP=p.slice(),winterUV=uv.slice(),winterMap=map.slice(),bounds=layer.getVerticesData("shellBound")!.slice();
  const triangles=layer.getIndices()!.slice();
  const offset=triangles.length-120*TREES.length;
  assert.ok(first>0&&offset>0);
  const afterConstruction=updates.mock.callCount();
  for(let i=0;i<120;i++)setHorizonTreeSeason(scene,winter);
  setHorizonTreeSeason(scene,getTreeSeasonState(winter.sampledAt+60000));
  assert.equal(status.writes,1);
  assert.equal(updates.mock.callCount(),afterConstruction);
  const restore=hideRacePassage(scene),start=layer.subMeshes[0].indexStart;
  assert.ok(start>0);
  setHorizonTreeSeason(scene,summer);
  assert.equal(updates.mock.callCount()-afterConstruction,3);
  assert.equal(layer.subMeshes[0].indexStart,start);
  restore();
  assert.equal(layer.subMeshes[0].indexStart,0);
  assert.deepEqual(layer.getIndices(),triangles);
  assert.deepEqual(layer.getVerticesData("shellBound"),bounds);
  for(const [data,old,stride] of [[p,winterP,3],[uv,winterUV,2],[map,winterMap,2]] as const)
    assert.deepEqual(data.slice(0,first*stride),old.slice(0,first*stride));
  for(const {arguments:args} of updates.mock.calls.slice(afterConstruction)) {
    const size=args[1].length;
    assert.ok(size<=(n-first)*3);
    assert.ok(args[2]!>=first*2*4);
  }
  const familyCounts:Record<string,number>={};
  for (const [k,tree] of TREES.entries()) {
    const family=treeFamilyForPlacement(tree), ref=tree.reconstruction!;
    familyCounts[family]=(familyCounts[family]??0)+1;
    const base=groundHeight(tree.x,tree.z),stem=first+56*k,cap=stem+8;
    const conifer=family==="evergreen-conifer",bare=family==="reference-bare";
    assert.deepEqual(winterP.slice(stem*3,cap*3),p.slice(stem*3,cap*3));
    if (bare||conifer) assert.deepEqual(winterP.slice(cap*3,(cap+48)*3),p.slice(cap*3,(cap+48)*3));
    const faces=triangles.slice(offset+k*120,offset+(k+1)*120);
    assert.ok(faces.every(i=>i>=stem && i<cap+48));
    let highest=-Infinity;
    for(let i=cap;i<cap+48;i++) {
      highest=Math.max(highest,winterP[i*3+1]);
      assert.equal(winterUV[i*2],conifer?-4:-5);
      assert.equal(uv[i*2],conifer?-4:bare?-5:-3);
      assert.equal(map[i*2+1],1);
    }
    assert.ok(Math.abs(highest-(base+ref.height))<.0001);
    for(let j=0;j<8;j++){
      const v=cap+j*6;
      if (!conifer) {
        // Every secondary fork is physically rooted in the previous one.
        const origin=3*(v+4);
        if(j%2===0) {
          assert.ok(Math.abs(winterP[origin]-tree.x)<.0001);
          assert.ok(Math.abs(winterP[origin+2]-tree.z)<.0001);
          assert.ok(winterP[origin+1]<base+ref.height*.58);
        } else for(let axis=0;axis<3;axis++) {
          const a=3*(v-6)+axis;
          assert.ok(Math.abs((winterP[a]+winterP[a+3])*.5-winterP[origin+axis])<.0001);
        }
      }
      if(bare)continue;
      // Reconstruct both original rings and both caps, independent of the
      // new indexing. All comparisons use the actual float vertex payload.
      for (let t=0;t<4;t++) {
        const sector=(j+t%2)%8, a=sector*2*Math.PI/8, upper=t>=2;
        const r=ref.crownDiameter*.5*(upper?(conifer?.38:.93):(conifer?1:.86))*
          (.65+.35*ref.radialOutline[Math.floor(sector*ref.radialOutline.length/8)]);
        const x=Math.cos(a)*r,z=Math.sin(a)*r*ref.crownMinorRatio;
        const c=Math.cos(ref.crownAzimuth),s=Math.sin(ref.crownAzimuth);
        const i=3*(v+t);
        assert.equal(p[i],Math.fround(tree.x+x*c-z*s+ref.crownOffset[0]));
        assert.equal(p[i+1],Math.fround(base+ref.height*(upper?.78:conifer?.26:.48)));
        assert.equal(p[i+2],Math.fround(tree.z+x*s+z*c+ref.crownOffset[1]));
      }
      assert.equal(p[3*(v+4)+1],Math.fround(base+ref.height*(conifer?.24:.31)));
      assert.equal(p[3*(v+5)+1],Math.fround(base+ref.height));
    }
  }
  assert.deepEqual(familyCounts,{"deciduous-broadleaf":107,"evergreen-conifer":2,"reference-bare":1});
  const summerP=p.slice(),summerUV=uv.slice();
  setHorizonTreeSeason(scene,getTreeSeasonState(utc(10,20),"demo"));
  assert.ok(map.slice(2*first).some((n,i)=>!(i%2)&&n>0));
  setHorizonTreeSeason(scene,winter);
  assert.deepEqual(p,winterP);assert.deepEqual(uv,winterUV);assert.deepEqual(map,winterMap);
  setHorizonTreeSeason(scene,undefined);
  assert.deepEqual(p,summerP);assert.deepEqual(uv,summerUV);
  layer.dispose();
  const final=updates.mock.callCount();
  setHorizonTreeSeason(scene,winter);
  assert.equal(updates.mock.callCount(),final);
});
