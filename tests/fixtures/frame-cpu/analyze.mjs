import assert from "node:assert/strict";
import { SourceMap } from "node:module";

export function summary(values) {
  assert(values.length && values.every(Number.isFinite), "Missing values");
  const a = [...values].sort((a,b)=>a-b);
  const at = p => a[Math.ceil(a.length*p)-1];
  return {count:a.length,mean:a.reduce((x,y)=>x+y,0)/a.length,p50:at(.5),p95:at(.95),p99:at(.99),max:a.at(-1)};
}

export function timing(frames) {
  for (const [i,t] of frames.entries()) {
    assert(t.total>0 && t.interval>=t.total && t.draws>0 && t.triangles>0, "Invalid frame");
    if (i) {
      const prev=frames[i-1];
      assert(prev.frameId+1===t.frameId && Math.abs(prev.start+prev.interval-t.start)<.001, "Gap");
    }
  }
  return summarize(frames);
}

function summarize(frames) {
  const metrics = ["total","interval","update","render","activeMeshes","mainDraw","renderTargets","draws","triangles"];
  const stats = Object.fromEntries(metrics.map(k=>[k,summary(frames.map(f=>f[k]))]));
  return {...stats,fps:1000/stats.interval.mean,over100:frames.filter(t=>t.interval>100).length,
    outside:summary(frames.map(f=>f.interval-f.total)),worst:frames.reduce((x,y)=>x.interval>y.interval?x:y)};
}

export function verifyCaptures(rows, views) {
  assert.deepEqual(rows.map(row=>row.frame),views.map(view=>view.id));
  assert(rows.length>0);
  for (const {captures,instances,parking,trees,templates} of rows) {
    assert(instances===80 && parking===24 && trees===110 && templates===30);
    assert.equal(captures.map(c=>c.arm).join(""),"ABBA");
    const [{arm:unused,...first}]=captures;
    for (const {arm,...capture} of captures) {
      for (const key of ["signature","depth","rgba"]) assert.match(capture[key],/^[a-f0-9]{64}$/);
      const {native}=capture;
      assert(native.valid && native.passes===1 && native.draws>0 && native.triangles>0 &&
        native.triangles<=500000 && native.submittedCommandBuffers>0 && native.unresolvedDraws===0);
      assert.deepEqual(capture,first,"Mismatch in "+arm);
    }
  }
  return rows[0].captures[0].native;
}

export function verifyActivation(data, {mode,packed,beam,bindings,pbr,orders,observed}) {
  for (const {activation:a,captures,inventory,times} of data.result) {
    assert(a && a.applied>0 && a.applied===a.attempts,"Missing activation for a measured view");
    if (beam) {
      assert((a.live===true && a.deferred>=a.applied) || a.fixed>0);
      if (orders) assert.equal(a.applied,orders.AB.B.selection.count+orders.BA.B.selection.count);
      else assert(a.applied===2 && captures.every(c=>c.casters.length>0));
    } else {
      assert.equal(a.attempts,mode==="compare" ? 256 : 2);
      if (pbr) assert(a.pbr>=a.applied);
      if (bindings && !times) {
        assert(a.pbr>0 && a.slots?.LeftOver?.skipped>=a.pbr,"No actual WGSL PBR buffer reuse");
        assert(Object.entries(a.slots).some(([name,s])=>/^Light\d+$/.test(name) && s.skipped>0));
      }
      if (packed) assert(a.live>0 && a.live<inventory.enabled && a.reserve>0);
    }
    if (times) assert(times.every(t=>t.estimate===observed.triangles));
  }
}

// Separate from the original 1 ms frame-budget study. This is the 0.5 ms
// gate agreed for the material trial before the first binding measurement.
export function materialAcceptance(orders) {
  const passes = ({A,B,savedTotal,savedInterval})=>savedTotal>=0.5 && savedInterval>=0.5 &&
    B.fps>A.fps && B.interval.p95<=A.interval.p95*1.05 && B.over100<=A.over100;
  return passes(orders.AB) && passes(orders.BA);
}

// Each adjacent pair of blocks contributes to exactly one order. The order
// reverses halfway through a cycle to spread periodic updates across both arms.
export function paired(frames, block, cycles, expected, beam=false) {
  assert(Number.isSafeInteger(block) && block>0 && Number.isSafeInteger(cycles) && cycles>0);
  assert.equal(frames.length,8*block*cycles);
  timing(frames);
  const buckets={AB:{A:[],B:[]},BA:{A:[],B:[]}};
  const sequence="ABBABAAB";
  for (const [i,f] of frames.entries()) {
    const position=Math.floor(i/block)%sequence.length;
    const start=position-position%2;
    const order=sequence.slice(start,start+2);
    assert.equal(f.arm,sequence[position],"Unexpected arm");
    assert(f.draws===expected.draws && f.triangles===expected.triangles,"Scene drift");
    buckets[order][f.arm].push(f);
  }
  return Object.fromEntries(Object.entries(buckets).map(([order,rows])=>{
    const A=summarize(rows.A), B=summarize(rows.B);
    const savedTotal=A.total.p50-B.total.p50, savedInterval=A.interval.p50-B.interval.p50;
    const passed=savedTotal>=1 && savedInterval>=1 && B.fps>A.fps &&
      B.interval.p95<=A.interval.p95*1.05 && B.over100<=A.over100;
    if (!beam) return [order,{A,B,savedTotal,savedInterval,passed}];
    for (const [name,stats] of [["A",A],["B",B]]) {
      const selected=rows[name].filter(f=>f.selection!==null);
      assert(selected.length>=10,"Not enough beam updates");
      stats.selection=summary(selected.map(f=>f.selection));
      stats.refreshInterval=summary(selected.map(f=>f.interval));
    }
    const spikePassed=A.selection.p50-B.selection.p50>=2 && A.interval.p95-B.interval.p95>=1 &&
      B.fps>A.fps && B.over100<=A.over100 && B.interval.p50<=A.interval.p50*1.05;
    return [order,{A,B,savedTotal,savedInterval,passed,spikePassed}];
  }));
}

export function sourceLabels(maps) {
  const index = new Map();
  const lines = new Map();
  return frame => {
    const {url,functionName:name,lineNumber:line,columnNumber:column} = frame;
    if (!url || line<0 || column<0) return name || "(unknown)";
    const payload = maps.get(url);
    if (!payload) return "(unmapped) "+name;
    if (!index.has(url)) index.set(url,new SourceMap(payload));
    const loc = index.get(url).findEntry(line,column);
    if (!loc?.originalSource || loc.generatedLine!==line) return "(unmapped) "+name;
    const file = loc.originalSource.replaceAll("\\","/").replace(/^.*\/(@babylonjs\/core|client|shared|tests)\//,"$1/");
    const i = payload.sources.indexOf(loc.originalSource);
    const key=url+"#"+i;
    if (!lines.has(key)) lines.set(key,payload.sourcesContent?.[i]?.split("\n") ?? []);
    const code = lines.get(key)[loc.originalLine]?.trim() ?? "";
    const declared = code.match(/^(?:export )?(?:async )?(?:function )?([\w$]+)\s*(?:\(|=)/)?.[1];
    const label = name && name.length>3 ? name : declared || loc.name || name || "<anonymous>";
    return file+":"+(loc.originalLine+1)+":"+label;
  };
}

export function gpuStats(run, count, {draws,triangles}) {
  assert(run?.available && run.records.length===count && Number.isSafeInteger(run.epoch),"Incomplete GPU measurement");
  const expected=["main","rtt","rtt","rtt","rtt","rtt","rtt","main"];
  for (const k of ["dropped","droppedFlushes","errors","invalidPairs","unavailablePairs","mapFailedSamples",
    "retiredSamples","capacityDroppedSamples","encodeFailedSamples","submitFailedSamples","maps","submittedReadbacks"]) {
    assert(Number.isSafeInteger(run.start[k]) && run.start[k]>=0 && Number.isSafeInteger(run.end[k]),k);
    assert.equal(run.end[k]-run.start[k],k==="maps" || k==="submittedReadbacks" ? count : 0,k);
  }
  const sum=[],span=[],scopeCounts={};
  let lastSubmit, lastFrame, zeroPairs=0;
  for (const f of run.records) {
    assert(f.draws===draws && f.triangles===triangles && f.submits.length===1 && Number.isSafeInteger(f.id));
    assert(lastFrame===undefined || f.id===lastFrame+1);
    lastFrame=f.id;
    let first,last,total=0n;
    for (const s of f.submits) {
      assert(s.epoch===run.epoch && Number.isSafeInteger(s.id) && s.id===s.observed && s.frameId===f.id);
      assert.deepEqual(s.passes.map(p=>p[2]),expected,"Incomplete pass sequence on 2189");
      assert(lastSubmit===undefined || s.id===lastSubmit+1);
      lastSubmit=s.id;
      for (const [position,[id,i,scope,start,end]] of s.passes.entries()) {
        assert(id===f.id && i===position && start && end);
        const a=BigInt(start),b=BigInt(end);
        assert(a>0n && b>=a && (last===undefined || a>=last),"Non-ordered GPU pairs");
        if (a===b) zeroPairs++;
        first??=a;
        last=b;
        total+=b-a;
        scopeCounts[scope]=(scopeCounts[scope]??0)+1;
      }
    }
    assert(first && last>first && Number.isSafeInteger(Number(last-first)));
    span.push(Number(last-first)/1e6);
    sum.push(Number(total)/1e6);
  }
  for (const key of ["zeroDurationSamples","invalid"]) {
    assert(Number.isSafeInteger(run.start[key]) && Number.isSafeInteger(run.end[key]));
    assert.equal(run.end[key]-run.start[key],zeroPairs);
  }
  return {sum:summary(sum),span:summary(span),callback:summary(run.records.map(r=>r.callback)),scopeCounts};
}

// Charge each hit to its leaf and once to each distinct ancestor. Weights are
// bounded midpoint intervals in the callback, not exact CPU durations. A long
// interruption is never charged in full to the next (or preceding) function.
export function analyze(profile, frames, offsetUs, label) {
  const {startTime,endTime,nodes,samples,timeDeltas} = profile;
  assert(samples?.length && samples.length===timeDeltas?.length && endTime>startTime);
  const tree = new Map(), parents = new Map();
  for (const node of nodes) {
    assert(!tree.has(node.id));
    tree.set(node.id,label(node.callFrame));
    for (const child of node.children ?? []) {
      assert(!parents.has(child));
      parents.set(child,node.id);
    }
  }
  const stacks = new Map();
  function stack(id) {
    if (!stacks.has(id)) {
      const result = [];
      for (let k=id;k!==undefined;k=parents.get(k)) {
        assert(tree.has(k) && result.length<tree.size, "Broken CPU profile");
        result.push(tree.get(k));
      }
      stacks.set(id,result);
    }
    return stacks.get(id);
  }
  const times = [];
  let stamp = startTime;
  for (const delta of timeDeltas) {
    assert(Number.isSafeInteger(delta));
    stamp+=delta;
    times.push(stamp);
  }
  // V8 occasionally serializes a later interrupt before a nearby earlier one.
  const order=samples.map((_,i)=>i).sort((a,b)=>times[a]-times[b]);
  const functions = new Map(), paths = new Map(), deltas=[];
  const windows=frames.map(f=>[offsetUs+1000*f.start,offsetUs+1000*(f.start+f.total)]);
  assert(startTime<=windows[0][0] && windows.at(-1)[1]<=endTime,"Profile does not span frames");
  const covered=Array(frames.length).fill(0);
  let frame=0,hits=0;
  for (const [n,i] of order.entries()) {
    const time=times[i];
    while (frame<frames.length && time>=windows[frame][1]) frame++;
    if (frame===frames.length) break;
    const [from,to]=windows[frame];
    if (time<from) continue;
    const previous=n?times[order[n-1]]:startTime;
    const next=times[order[n+1]] ?? endTime;
    const us=Math.min(to-time,(next-time)/2,1000)+Math.min(time-from,(time-previous)/2,1000);
    assert(us>=0);
    deltas.push(time-previous);
    covered[frame]+=us;
    const trace=stack(samples[i]);
    hits++;
    const ms=us/1000/frames.length;
    for (const symbol of new Set(trace)) {
      if (!functions.has(symbol)) functions.set(symbol,{symbol,self:0,inclusive:0,hits:0,leaf:0});
      const row=functions.get(symbol);
      row.inclusive+=ms;
      row.hits++;
      if (symbol===trace[0]) { row.self+=ms; row.leaf++; }
    }
    const key=trace.join(" ← ");
    paths.set(key,(paths.get(key)??0)+ms);
  }
  assert(covered.every(v=>v>0),"Unsampled frame");
  const rows=[...functions.values()].sort((a,b)=>b.inclusive-a.inclusive);
  const byHit=rows.filter(r=>r.symbol.startsWith("(unmapped)")).reduce((n,r)=>n+r.leaf,0);
  return {frames:frames.length,hits,rawHits:samples.length,unmappedLeaf:byHit,deltaUs:summary(deltas),
    coveredMs:summary(covered.map(x=>x/1000)),unassignedMs:summary(frames.map((f,i)=>f.total-covered[i]/1000)),
    functions:rows,stacks:[...paths].sort((a,b)=>b[1]-a[1])};
}
