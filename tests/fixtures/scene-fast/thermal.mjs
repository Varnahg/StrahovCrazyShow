import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { summary } from "../frame-cpu/analyze.mjs";

export function correlate(frames,origin,sensors) {
  const first=frames[0],last=frames.at(-1);
  const start=origin+first.start,end=origin+last.start+last.interval;
  const [header,...samples]=sensors;
  assert.deepEqual(header.labels,["% Processor Time","% Processor Performance","% Performance Limit",
    "Performance Limit Flags","Processor Frequency","Actual Frequency"]);
  assert(header.cores[0]==="_Total" && header.cores.length>1);
  const rows=[];
  let previous=start;
  for (const [i,s] of samples.entries()) {
    if (!i || samples[i-1].utcMs<start || s.utcMs>end) continue;
    assert(s.utcMs>previous && s.utcMs-previous<=2000 && s.readMs>=0 && s.readMs<250);
    assert(s.rows.length===header.cores.length &&
      s.rows.every(a=>a.length===6 && a.every(Number.isFinite)));
    const block=frames.filter(f=>f.start+origin>=samples[i-1].utcMs && f.start+origin<s.utcMs);
    assert(block.length>0);
    const busy=s.rows.slice(1).reduce((a,b)=>a[0]>=b[0]?a:b);
    assert(busy[5]>0);
    rows.push({offset:s.utcMs-start,mhz:busy[5],busy:busy[0],all:s.rows[0][0],avgMHz:s.rows[0][5],
      limit:Math.min(...s.rows.map(r=>r[2])),flags:Math.max(...s.rows.map(r=>r[3])),
      ms:summary(block.map(f=>f.total)).mean,readMs:s.readMs});
    previous=s.utcMs;
  }
  assert(end-previous<=2000 && rows.length>=.9*(end-start)/500,"Missing processor coverage");
  const blocks=Array.from({length:3},(_,i)=>{
    const from=(end-start)*i/3,to=(end-start)*(i+1)/3;
    const time=f=>origin+f.start-start;
    const host=rows.filter(s=>s.offset>=from && s.offset<to);
    const indicators=Object.fromEntries(["mhz","busy","all","avgMHz","ms","limit","flags","readMs"].map(k=>
      [k,{...summary(host.map(r=>r[k])),min:Math.min(...host.map(r=>r[k]))}]));
    const arms=Object.fromEntries(["A","B"].map(key=>{
      const selected=frames.filter(f=>f.arm===key && time(f)>=from && time(f)<to);
      const interval=summary(selected.map(t=>t.interval));
      return [key,{interval,fps:1000/interval.mean}];
    }));
    return {indicators,arms};
  });
  const base=blocks[0].indicators.mhz.p50;
  let duration=0,longest=0;
  for (const [i,r] of rows.entries()) {
    duration=r.mhz<.8*base ? duration+(i?r.offset-rows[i-1].offset:500) : 0;
    longest=Math.max(longest,duration);
  }
  return {start,end,rows,blocks,ratio:blocks[2].indicators.mhz.p50/base,lowClockMs:longest};
}

export async function processorReport(dir) {
  const {timeOrigin,result}=JSON.parse(await readFile(join(dir,"frames.json"),"utf8"));
  const lines=await readFile(join(dir,"processor.jsonl"),"utf8");
  return correlate(result[0].times,timeOrigin,lines.trim().split(/\r?\n/).map(line=>JSON.parse(line)));
}
