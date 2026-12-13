import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {canReuseWorlds} from "../client/parking-instances.mjs";
import {parkingEntry,parkingReport,verifyLamps} from "./fixtures/scene-fast/parking.mjs";

const views=[{id:"2396-parking"}];
test("the lamp diagnostic distinguishes zero intensity from illuminated output and requires equal depth",()=>{
  const states=["off","idle","idle","off","on"].map(phase=>({phase,rgba:(phase==="on"?"b":"a").repeat(64),depth:"f".repeat(64)}));
  verifyLamps(states);
  states[1].rgba="c".repeat(64);
  assert.throws(()=>verifyLamps(states),/changed/);
  states[1].rgba=states[0].rgba;
  states[4].rgba=states[0].rgba;
  assert.throws(()=>verifyLamps(states),/visible/);
  states[1].depth="1".repeat(64);
  assert.throws(()=>verifyLamps(states),/Beam/);
});
function recording() {
  const captures=[..."ABBA"].map(arm=>({arm,vertices:2063746,groups:{parking:{instances:624}},
    signature:"a".repeat(64),rgba:"c".repeat(64),depth:"f".repeat(64),
    native:{valid:true,passes:1,submittedCommandBuffers:1,unresolvedDraws:0,triangles:294085,draws:751},
    budget:{estimatedTriangles:294085}}));
  const result=[{frame:"2396-parking",instances:80,parking:24,trees:110,templates:30,
    captures,activation:{attempts:2,applied:2},inventory:{groups:{packedSources:578}},demand:{all:{draws:751}}}];
  return {result};
}

test("parking proof requires the original work, live instances and equal images in each arm",()=>{
  assert.equal(parkingReport(recording(),views).observed.draws,751);
  assert.throws(()=>parkingReport(recording(),views,{draws:751,triangles:294085}),/No parking candidate/);
  for(const change of [
    row=>row.activation.applied--,
    row=>row.captures[1].rgba="d".repeat(64),
    row=>row.captures[2].depth="1".repeat(64),
    row=>row.captures[3].signature="2".repeat(64),
    row=>row.captures.forEach(c=>c.groups.parking.instances--),
    row=>row.captures.forEach(c=>c.native.draws=749),
    row=>row.captures.forEach(c=>c.native.triangles=289969),
    row=>row.demand.all.draws--,
  ]){
    const data=recording();
    change(data.result[0]);
    assert.throws(()=>parkingReport(data,views));
  }
});

test("the first two views only warm the selection and profiling does not disable 4335",async()=>{
  const text=await readFile(new URL("./fixtures/instances/entry.mjs",import.meta.url),"utf8");
  const source=parkingEntry(text,true,false);
  assert.match(source,/viewIndex<2/);
  assert.match(source,/parkArm=true/);
  assert.match(source,/commandArm=globalThis.orderArm=true/);
  assert.doesNotMatch(source,/movedOwners/);
  assert.match(parkingEntry(text,false,true),/movedOwners/);
  assert.match(parkingEntry(text,false,true),/Missing edited part on B/);
  assert.match(parkingEntry(text,true,true),/parkArm=arm==='B'/);
  assert.match(parkingEntry(text,false,true,true,true),/Wrong car matrix/);
  assert.throws(()=>parkingEntry("unknown"),/Unexpected/);
});

test("the matrix experiment rejects a changed wheel, swapped order, signed zero or LOD",()=>{
  const owner={};
  const part=(x)=>{
    const world={m:new Float32Array(16)};
    world.m[12]=x;
    return {_sourceMesh:owner,_currentLOD:owner,getWorldMatrix:()=>world};
  };
  const a=part(1), b=part(3);
  const bytes=new Float32Array([...a.getWorldMatrix().m,...b.getWorldMatrix().m]);
  const reuse=()=>canReuseWorlds([a,b],bytes,owner);
  assert.equal(reuse(),true);
  assert.equal(canReuseWorlds([b,a],bytes,owner),false);
  b.getWorldMatrix().m[2]=-0;
  assert.equal(reuse(),false);
  b.getWorldMatrix().m[2]=0;
  b.getWorldMatrix().m[12]=4;
  assert.equal(reuse(),false);
  b.getWorldMatrix().m[12]=3;
  assert.equal(reuse(),true);
  b._currentLOD={};
  assert.equal(reuse(),false);
});
