import assert from "node:assert/strict";
import {entrySource} from "../frame-cpu/adapt.mjs";
import {summary,timing} from "../frame-cpu/analyze.mjs";
import {splice} from "./adapt.mjs";
import {correlate} from "./thermal.mjs";

export function parkingClose(base) {
  const matrix=base.matrix.slice();
  const dx=74-base.eye[0], dy=-2.3339819642525867+0.8-base.player[1];
  const translate=([x,y,z])=>[x+dx,y+dy,z];
  for(let i=0;i<3;i++)matrix[i+12]-=dx*matrix[i]+dy*matrix[i+4];
  return {...base,id:"parking-close",synthetic:true,player:translate(base.player),eye:translate(base.eye),matrix};
}

const oldRange=[14,38,42];
const targetRange=[28,50,54];

export function fogViews(views,reverse,final) {
  const ranges=final?[targetRange]:reverse?[targetRange,oldRange]:[oldRange,targetRange];
  return views.flatMap(view=>ranges.map(range=>({...view,range})));
}

export function fogReference(observed,views) {
  return views.map(({id,range})=>{
    const matches=observed.filter(r=>r.frame===id && r.far===range[2]);
    assert.equal(matches.length,1,"Missing or duplicate reference for "+id);
    assert.deepEqual(matches[0].range,range);
    return matches[0];
  });
}

export function speedEntry(source,passengers=false) {
  let code=entrySource(source,true);
  code='import {canonicalRgba8} from "../webgpu-campus/pixels.mjs";\n'+code;
  code=splice(code,"for (const view of views) {",`
    const fast=new URL(location.href).searchParams.get("speed60")==="1";
    globalThis.selectionTrial=globalThis.orderArm=globalThis.commandArm=globalThis.carArm=globalThis.parkArm=true;
    const preset=[scene.fogStart,scene.fogEnd,scene.activeCamera.maxZ];
    for(const [index,view] of views.entries()) {
      const range=view.range??preset;
      if(view.range) {
        check(preset.join()===${JSON.stringify(targetRange.join())},"Unexpected game preset");
        [scene.fogStart,scene.fogEnd,scene.activeCamera.maxZ]=range;
      }
      const cold=[];
      let pipelines=0;
      const create=device.createRenderPipeline;
      if(proof && view.range) device.createRenderPipeline=function(desc) {
        pipelines++;
        return create.call(this,desc);
      };`);
  code=splice(code,"tick();\n        campus.settleGround();",`
        const entered=now();
        tick();
        campus.settleGround();`);
  code=splice(code,"const s=campus.stats();\n        stable",`
        if(proof && view.range) {
          cold.push({entered,work:now()-entered,pipelines});
          pipelines=0;
        }
        const s=campus.stats();
        stable`);
  code=splice(code,"const readyMs = now()-begin;",`
    if(proof && view.range) {
      delete device.createRenderPipeline;
      await globalThis.recordInstance({type:"cold",id:view.id,range,cold,completed:now()});
    }
    if(index<2)continue;
    if(samples>512)samples=index<4?3600:1024;
    const transition=[];
    let then=now();
    for(let i=0;i<48;i++){
      await next();
      const start=now();
      tick();
      campus.draw();
      transition.push([start-then,now()-start,metrics.mainDrawCalls]);
      then=start;
    }
    await fence();
    await globalThis.recordInstance({type:"transition",id:view.id,transition});
    const readyMs = now()-begin;`);
  code=splice(code,"s.actors.driving && s.actors.beamShadows","s.actors.driving && s.actors.beam===!view.day && s.actors.beamShadows===!fast");
  code=splice(code,'const depth=await shadowHash(light,device);',`
    check(light.isEnabled()===!view.day && (view.day?light.intensity===0:light.intensity>0) && light.shadowEnabled===!fast,"Beam state mismatch");
    if(fast)check(!light.getShadowGenerator(),"Unexpected beam target");
    const depth=fast?null:await shadowHash(light,device);`);
  code=splice(code,"const stats=campus.stats();",`
    const stats=campus.stats();
    const lamps=scene.lights.filter(l=>l.metadata?.artLamp && l.isEnabled());
    if(fast)check(!lamps.length && scene.fogMode===3 && [scene.fogStart,scene.fogEnd,camera.maxZ].join()===range.join(),"Missing speed mode");
    else check(camera.maxZ===1100 && scene.fogMode===1,"Wrong baseline");
    check(stats.actors.players===48,"Actor count changed");`);
  code=splice(code,"const pixels=await sample.pixels;",`
    const pixels=await sample.pixels;
    if(n===0) {
      const canvas=document.createElement("canvas");
      [canvas.width,canvas.height]=view.size;
      const data=canonicalRgba8(new Uint8ClampedArray(pixels),engine._options.swapChainFormat);
      canvas.getContext("2d").putImageData(new ImageData(data,...view.size),0,0);
      await globalThis.recordView(view.id+(view.range?"-"+camera.maxZ:""),canvas.toDataURL());
    }`);
  code=splice(code,"const row={frame:view.id,readyMs,",`const row={frame:view.id,readyMs,fast,lamps:lamps.length,transition,range,cold,
      far:camera.maxZ,beam:stats.actors.beam,shadow:stats.actors.beamShadows,`);
  const begin=" globalThis.selectionHit=globalThis.orderHits=globalThis.commandHits=globalThis.carHits=globalThis.parkHits=globalThis.parkReuse=0;";
  const end=`
    globalThis.activation.attempts++;
    if(globalThis.selectionHit>0 && globalThis.orderHits>0 && globalThis.commandHits>0)globalThis.activation.applied++;
    globalThis.activation.carParts=(globalThis.activation.carParts??0)+globalThis.carHits;
    globalThis.activation.reused=(globalThis.activation.reused??0)+globalThis.parkReuse;
    globalThis.activation.translated=(globalThis.activation.translated??0)+globalThis.parkHits;`;
  for(const anchor of ['globalThis.arm="ABBA"[n];','globalThis.arm="ABBABAAB"[Math.floor((i+64)/8)%8];'])
    code=splice(code,anchor,anchor+begin);
  for(const anchor of ["const pixels=await sample.pixels;","previous=start;"])
    code=splice(code,anchor,end+anchor);
  if(passengers) {
    code=splice(code,"const range=view.range??preset;",`
      globalThis.initArm=view.passengerArm;
      globalThis.initCount=0;
      const range=view.range??preset;`);
    code=splice(code,"const entered=now();\n        tick();",`
        const entered=now(), phases={};
        let last=entered;
        tick(name=>{const end=now(); phases[name]=end-last;last=end;});`);
    code=splice(code,"cold.push({entered,work:now()-entered,pipelines});",
      "cold.push({entered,work:now()-entered,pipelines,phases,materials:globalThis.initCount});");
  }
  return code;
}

export function fpsLimits(times) {
  const sample=timing(times);
  const over20=times.filter(t=>t.interval>20).length;
  const over33=times.filter(t=>t.interval>1000/30).length;
  const within=times.filter(t=>t.total<=1000/60).length;
  return {sample,over20,over33,within,stable:sample.fps>=60 && sample.total.p95<=1000/60 &&
    sample.interval.p95<=17 && sample.interval.p99<=20 && !over33};
}

export function speedClocks(data,sensors) {
  return data.result.map(({frame,times})=>{
    const {rows,...stats}=correlate(times,data.timeOrigin,sensors);
    return {frame,count:rows.length,...stats};
  });
}

export function submissionReport(data) {
  const calls=data.submissions;
  assert(calls?.length && calls.length<32768);
  let k=0;
  return data.result.map(({frame,times})=>{
    const records=times.map(t=>{
      let finish=0,submit=0,finished=0,sent=0;
      const renderEnd=t.start+t.update+t.render;
      while(k<calls.length && calls[k][0]<renderEnd-.001)k++;
      // The sampled clock can assign the same tick to submit and endFrame.
      while(k<calls.length && calls[k][0]<=t.start+t.total+.001) {
        const [from,end,type]=calls[k++];
        assert(end>=from && end<=t.start+t.total+.001);
        if(type===0) {assert(!sent);finished++;finish+=end-from;}
        else {assert(type===1 && finished===2);sent++;submit+=end-from;}
      }
      assert(finished===2 && sent===1,"Incomplete submission "+t.frameId);
      return {id:t.frameId,finish,submit,finished,sent,tail:t.total-t.update-t.render,interval:t.interval,total:t.total};
    });
    const metrics=Object.fromEntries(["finish","submit","tail"].map(key=>[key,summary(records.map(r=>r[key]))]));
    return {frame,...metrics,worst:records.reduce((a,b)=>a.interval>b.interval?a:b),
      late:records.filter(r=>r.interval>20 || r.tail>10)};
  });
}

export function speedReport(data,views,observed,fast,mode) {
  assert(views.length && views.length===data.result.length);
  const rows=data.result.map((r,i)=>{
    const {frame,activation:a,captures,times,transition}=r;
    assert.equal(frame,views[i].id);
    const range=views[i].range;
    if(range)assert.deepEqual(r.range,range);
    const expected=range??(r.range?targetRange:oldRange);
    const beam=views[i].holdBeam || !(views[i].day || views[i].beamOff);
    assert(r.fast===fast && r.beam===beam && r.shadow===!fast && r.far===(fast?expected[2]:1100));
    if(fast && r.range)assert.deepEqual(r.range,expected);
    assert(r.trees===110 && r.templates===30 && r.instances===80 && r.parking===24);
    assert(transition.length===48 && transition.every(([interval,ms,n])=>interval>=0 && ms>0 && n>0));
    assert.equal(a.applied,a.attempts);
    assert.equal(a.attempts,times?.length??4);
    if(frame==="parking-close" || frame==="parking-day" || frame==="2396-parking" && !fast)assert(a.carParts>0 && a.reused>0);
    const common={frame,fast,activation:a,lamps:r.lamps,far:r.far,...(range?{range}:{}),shadow:r.shadow,readyMs:r.readyMs,
      transitionMax:Math.max(...transition.map(s=>s[0])),active:r.inventory.active};
    if(!observed) {
      assert.equal(captures.map(c=>c.arm).join(""),"ABBA");
      const [{arm:unused,...first}]=captures;
      for(const {arm,...capture} of captures) {
        assert.match(capture.rgba,/^[a-f0-9]{64}$/);
        assert.match(capture.signature,/^[a-f0-9]{64}$/);
        if(fast)assert.equal(capture.depth,null);
        else assert.match(capture.depth,/^[a-f0-9]{64}$/);
        const n=capture.native;
        assert(n.valid && n.draws>0 && n.passes===1 && n.triangles<=500000 && n.triangles>0 &&
          n.submittedCommandBuffers>0 && n.unresolvedDraws===0);
        assert.equal(capture.budget.estimatedTriangles,n.triangles);
        assert(capture.layers.playerCar>0);
        assert.deepEqual(capture,first);
      }
      if(frame==="2396-parking" && !fast)assert.deepEqual([first.native.draws,first.native.triangles],[751,294085]);
      if(frame==="parking-close" || frame==="parking-day")assert(first.groups.parking?.instances>=26*5,"Missing nearby cars");
      return {...common,...first};
    }
    const ref=observed[i];
    assert(ref.frame===frame && ref.fast===fast && ref.far===r.far);
    if(range)assert.deepEqual(ref.range,range);
    assert.equal(times.length,mode==="thermal"?(i<2?3600:1024):512);
    assert(times.every(t=>t.draws===ref.native.draws && t.triangles===ref.native.triangles &&
      t.estimate===ref.native.triangles),"Geometry drift at "+frame);
    return {...common,...fpsLimits(times)};
  });
  return observed?{rows,stable:rows.every(r=>r.stable)}:{observed:rows};
}
