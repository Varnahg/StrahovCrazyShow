import {test} from "node:test";
import assert from "node:assert/strict";
import { verifyInstancing } from "./fixtures/instances/assessment.mjs";

function results() {
  const part=()=>({instances:5,draws:2,multi:1,triangles:280});
  return ["base","trees","both"].map(variant=>({
    variant,
    result:["1739-winter","2189-winter","2189-summer","2396-parking"].map(frame=>({
      frame,templates:variant==="base"?110:30,trees:110,parking:24,instances:80,
      captures:[0,1].map(()=>({
        native:{draws:6,triangles:840,unresolvedDraws:0,valid:true},
        groups:{parking:part(),dorms:part(),trees:part()},
      })),
    })),
  }));
}
test("a loaded but unsubmitted tree, facade or parking instance cannot pass the colour proof",()=>{
  verifyInstancing(results());
  for(const layer of ["trees","parking","dorms"]) {
    const broken=results();
    for(const frame of broken[2].result)for(const sample of frame.captures)sample.groups[layer].multi=0;
    assert.throws(()=>verifyInstancing(broken));
  }
});
test("reject lost camera, invalid, oversized, unaccounted or incomplete geometry",()=>{
  for(const breakIt of [
    r=>r[0].result.pop(),
    r=>r[1].result[1].templates=31,
    r=>r[2].result[0].captures.pop(),
    r=>r[2].result[0].captures[1].native.unresolvedDraws=1,
    r=>r[2].result[0].captures[0].native.triangles=500001,
    r=>r[2].result[0].captures[0].groups.parking.triangles++,
  ]){
    const value=results();breakIt(value);
    assert.throws(()=>verifyInstancing(value));
  }
});
