import assert from "node:assert/strict";

/** Hard evidence is a real multi-instance draw in the measured colour pass,
 * not the number of loaded templates, hidden roots or index buffers. */
export function verifyInstancing(results) {
  assert.deepEqual(results.map(arm=>arm.variant),["base","trees","both"]);
  for(const arm of results) {
    assert.deepEqual(arm.result.map(v=>v.frame),["1739-winter","2189-winter","2189-summer","2396-parking"]);
    for(const v of arm.result) {
      assert.equal(v.captures.length,2);
      assert.equal(v.trees,110);
      assert.equal(v.templates,arm.variant==="base"?110:30);
      assert.equal(v.parking,24);
      if(arm.variant==="both")assert(v.instances>=8);
      for(const sample of v.captures) {
        const {native,groups}=sample;
        assert(native.valid && native.draws>0 && native.triangles>0 && native.triangles<=500000);
        assert.equal(native.unresolvedDraws,0);
        const parts=Object.values(groups);
        assert.equal(parts.reduce((s,p)=>s+p.draws,0),native.draws);
        assert.equal(parts.reduce((s,p)=>s+p.triangles,0),native.triangles);
        assert(parts.every(p=>p.instances>=p.draws+p.multi && p.multi>=0 && p.multi<=p.draws));
      }
    }
    const samples=arm.result.flatMap(v=>v.captures);
    const required=["parking"];
    if(arm.variant!=="base")required.push("trees");
    if(arm.variant==="both")required.push("dorms");
    for(const name of required)
      assert(samples.some(s=>s.groups[name]?.multi>0),"No instanced draws for "+name+" in "+arm.variant);
    assert(arm.result.at(-1).captures.every(c=>c.groups.parking?.multi>0),"No parking batch");
  }
}
