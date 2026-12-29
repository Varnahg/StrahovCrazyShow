import test from "node:test";
import assert from "node:assert/strict";
import {fpsLimits,parkingClose,speedReport,speedClocks,submissionReport,fogViews,fogReference} from "./fixtures/scene-fast/speed.mjs";

test("fog comparisons use the proof of the same view and range in both orders",()=>{
  const views=[{id:"near"},{id:"winter"}];
  const proof=fogViews(views,false,false).map(({id,range})=>({frame:id,range,far:range[2]}));
  const reversed=fogViews(views,true,false);
  assert.deepEqual(fogReference(proof,reversed),[proof[1],proof[0],proof[3],proof[2]]);
  assert.deepEqual(fogReference(proof,fogViews(views,false,true)),[proof[1],proof[3]]);
  assert.throws(()=>fogReference(proof.slice(1),reversed));
  assert.throws(()=>fogReference([...proof,proof[0]],reversed));
  assert.throws(()=>fogReference(proof,[{id:"near",range:[20,38,42]}]));
});

test("60 fps acceptance rejects isolated stalls, missing activation and incomplete cameras",()=>{
  const rows=Array.from({length:512},(_,i)=>({frameId:i,start:i*16,total:11,interval:16,draws:50,triangles:99,
    activeMeshes:3,mainDraw:5,render:10,update:1,renderTargets:0}));
  assert(fpsLimits(rows).stable);
  rows.at(-1).interval=35;
  const score=fpsLimits(rows);
  assert(score.sample.fps>=60);
  assert.equal(score.stable,false);
  assert.equal(score.over33,1);
  assert.throws(()=>fpsLimits(rows.slice(0,200).concat(rows.slice(201))),/Gap/);
  assert.throws(()=>speedReport({result:[]},[],null,true));
  assert.throws(()=>speedReport({result:[{}]},[{id:"parking-close"}],null,true));
});

test("the extra near view translates both eye and target, including the view matrix",()=>{
  const base={matrix:[1,0,0,0,0,1,0,0,0,0,1,0,44,-6,-8,1],player:[-36,2,9],eye:[-44,6,8]};
  const near=parkingClose(base);
  assert.equal(near.eye[0],74);
  assert.equal(near.matrix[12],-74);
  assert.equal(near.player[0]-near.eye[0],8);
  assert.equal(base.matrix[12],44);
});

test("clock coverage is mandatory for each view, including the last",()=>{
  const header={cores:["_Total","0,0"],labels:["% Processor Time","% Processor Performance","% Performance Limit",
    "Performance Limit Flags","Processor Frequency","Actual Frequency"]};
  const times=start=>Array.from({length:600},(_,i)=>({arm:i%2?"A":"B",total:14,start:start+i*20,interval:20}));
  const data={timeOrigin:0,result:[{frame:"first",times:times(0)},{frame:"last",times:times(13000)}]};
  const sensors=[header,...Array.from({length:51},(_,i)=>({utcMs:500*i,readMs:1,
    rows:[[23,155,100,0,2208,3400],[82,160,100,0,2208,3600]]}))];
  assert.deepEqual(speedClocks(data,sensors).map(v=>v.frame),["first","last"]);
  assert.throws(()=>speedClocks(data,sensors.slice(0,39)),/coverage/);
});

test("submit in the final clock tick is covered, missing submit is rejected",()=>{
  const data={result:[{frame:"close",times:[{start:0,total:9,update:1,render:7,interval:16.7,frameId:2}]}],
    submissions:[[8,8,0],[8,8.5,0],[9,9,1]]};
  assert.equal(submissionReport(data)[0].worst.sent,1);
  data.submissions.pop();
  assert.throws(()=>submissionReport(data),/Incomplete submission/);
  data.submissions=[[1,2,1],[3,4,0],[5,6,0]];
  assert.throws(()=>submissionReport(data),/Incomplete submission/);
  data.submissions=[[8,8,1],[8,8,0],[9,9,0]];
  assert.throws(()=>submissionReport(data));
});
