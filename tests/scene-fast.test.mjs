import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { selectionSource,sceneFastPlugin } from "../scripts/performance/scene-fast-plugin.mjs";
import { assess,prepareEntry,outsideView } from "./fixtures/scene-fast/adapt.mjs";
import { orderSource } from "../scripts/performance/scene-command-plugin.mjs";
import { correlate } from "./fixtures/scene-fast/thermal.mjs";

test("the scene adapter checks the installed engine and fails closed on drift",async()=>{
  const id=import.meta.resolve("@babylonjs/core/scene.pure.js");
  const source=await readFile(new URL(id),"utf8");
  const plugin=sceneFastPlugin();
  assert.throws(()=>plugin.buildEnd(),/not installed/);
  assert.throws(()=>selectionSource(source+" "),/Unexpected/);
  const output=plugin.transform(source,id);
  assert.match(output,/scsSelectionEnabled/);
  assert.match(output,/finally \{ budget.releaseSelection/);
  assert.equal(output.includes("globalThis.selectionTrial"),false);
  assert.match(output,/budget.stageVisible/);
  assert.match(output,/this._scsRecover/);
  assert.match(output,/const recordsEvaluation = this\._renderingManager\._recordsEvaluation;/);
  assert.match(output,/!this\._renderingManager\._recordsEvaluation && this\.getActiveMeshCandidates\.scsBudget/);
  assert.match(output,/_scsActivate\(mesh, meshToRender\) \{\s+const internalAbstractMeshDataInfo = mesh\._internalAbstractMeshDataInfo;/);
  assert.throws(()=>selectionSource(source+" ",true,true),/Unexpected/);
  plugin.buildEnd();
  assert.equal(plugin.transform("unused","other"),undefined);
  const entry=prepareEntry(await readFile(new URL("./fixtures/instances/entry.mjs",import.meta.url),"utf8"));
  assert.match(entry,/selectionHit>0/);
  assert.throws(()=>assess({result:[{activation:{attempts:2,applied:0}}]},[{}]),/Inactive/);
});

test("the full comparison checks each camera and rejects missing activations and shifted geometry",async()=>{
  assert.throws(()=>assess({result:[]},[],[]),/No camera views/);
  const views=[{id:"winter"},{id:"parking"}];
  const reference=views.map(({id},i)=>({frame:id,native:{draws:10+i,triangles:50+i}}));
  const result=reference.map(({frame,native})=>({
    frame,activation:{attempts:256,applied:256},inventory:{groups:{packedSources:578}},
    times:Array.from({length:512},(_,i)=>{
      const arm="ABBABAAB"[Math.floor(i/8)%8];
      return {arm,start:i*20,frameId:i,total:arm==="A"?19:17,interval:20,...native,
        estimate:native.triangles,render:15,update:1,activeMeshes:4,mainDraw:7,renderTargets:1};
    }),
  }));
  const report=assess({result},views,reference);
  assert.equal(report.measurements.length,2);
  assert.equal(report.passed,false,"a shorter callback alone is insufficient");
  assert.throws(()=>assess({result},views,[...reference].reverse()));
  result[1].times[0].draws++;
  assert.throws(()=>assess({result},views,reference),/drift/);
  result[1].times[0].draws--;
  result[1].activation.applied--;
  assert.throws(()=>assess({result},views,reference),/Inactive/);
  const entry=prepareEntry(await readFile(new URL("./fixtures/instances/entry.mjs",import.meta.url),"utf8"),
    true,false,true,false,true);
  assert.match(entry,/Unexpected change on baseline/);
  assert.doesNotMatch(entry,/omitArm|omitSet/);
  const id=import.meta.resolve("@babylonjs/core/Rendering/renderingGroup.js");
  const source=await readFile(new URL(id),"utf8");
  const transformed=orderSource(source);
  assert.match(transformed,/getIndexedRangeEnd && !transparent && sortCompareFn.scsOrder/);
  assert.doesNotMatch(transformed,/globalThis.orderArm/);
  assert.throws(()=>orderSource(source+" "),/Unexpected/);
});

test("the experimental early reject falls back on dirty bounds, transform changes and LODs",()=>{
  const mesh={metadata:{sourcePack:"architecture-reality"},cullingStrategy:0,isSynchronized:()=>true,
    _boundingInfo:{boundingSphere:{isInFrustum:p=>p.visible}}};
  const scene={_frustumPlanes:{visible:false}};
  assert.equal(outsideView(mesh,scene),true);
  for (const change of [{_isDirty:true},{_boundingInfoIsDirty:true},{isSynchronized:()=>false},
    {hasInstances:true},{sourceMesh:{hasLODLevels:true}},{actionManager:{}},{isInFrustum:()=>true}])
    assert.equal(outsideView({...mesh,...change},scene),false);
  scene._frustumPlanes.visible=true;
  assert.equal(outsideView(mesh,scene),false);
});

test("CPU windows compare time-aligned frames, retain limits and refuse missing data",()=>{
  const header={cores:["_Total","0,0"],labels:["% Processor Time","% Processor Performance","% Performance Limit",
    "Performance Limit Flags","Processor Frequency","Actual Frequency"]};
  const frames=Array.from({length:600},(_,i)=>({arm:i%2?"A":"B",total:19,start:i*20,interval:20}));
  const sensors=[header,...Array.from({length:25},(_,i)=>({utcMs:500*i,readMs:1,
    rows:[[23,155,100,0,2208,3400],[82,160,100,0,2208,i>18?2400:3600]]}))];
  const result=correlate(frames,0,sensors);
  assert.equal(result.lowClockMs,3000);
  assert.equal(result.rows.length,24);
  assert.throws(()=>correlate(frames,0,sensors.slice(0,20)),/coverage/);
  const bad=structuredClone(sensors);
  bad[3].rows[1][5]=null;
  assert.throws(()=>correlate(frames,0,bad));
});
