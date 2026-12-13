import assert from "node:assert/strict";
import { classify, workerProgram, workerStudy } from "./workers.mjs";
import { bindIfChanged, bindingTrial } from "./bindings.mjs";

// Adapt the pinned, already verified scene in memory only. Fail on any drift.
function splice(source, from, to) {
  assert.equal(source.split(from).length, 2, "Unexpected fixture at " + from);
  return source.replace(from, () => to);
}

export function sceneSource(source,_trial,_workers,_beam,_bindings,_pbr,guarded=false) {
  let code = source.replaceAll("\r\n","\n");
  if (guarded) code=splice(code,'new UniversalCamera("component"','new UniversalCamera("follow"');
  for (const [from,to] of [
    ['createRenderPreferences("high")','createRenderPreferences("medium",60)'],
    ["let layers;", "let layers, pixels;"],
    ["scene.render();\n      done = true;", "scene.render();\n      if(counter)pixels=engine.readPixels(0,0,engine.getRenderWidth(),engine.getRenderHeight());\n      done = true;"],
    ["return { native, layers, camera:", "return { native, pixels, layers, camera:"],
    ["buildWorld(ctx,{compactGround:true})","buildWorld(ctx,{compactGround:true,instanceDormBlocks:true})"],
    ["treeCatalog:quarterTrees,treeTriangleLimit:95_000,", "treeCatalog:quarterTrees,treeTriangleLimit:95_000,treePrototypeLimit:30,"],
    ["return { scene, select,", "return { scene, budget, metrics, population:vegetation.stats, dormitories:world.architecture.metrics.dormitoryInstances, select,"],
    ["world.architecture.setTriangleLimit(60_000);",
      "world.architecture.setTriangleLimit(60_000); globalThis.groups=installStaticDrawBatches(scene).stats;"],
  ]) code = splice(code,from,to);
  return 'import {installStaticDrawBatches} from "../../../client/static-draw-batches";\n'+code;
}

export function entrySource(source,trial=false,workers=false,beam=false,bindings=false,pbr=false,guarded=false) {
  let code = source.replaceAll("\r\n","\n");
  code = splice(code, "const times=[];", "const times=[];\n        await globalThis.boundary('warm');");
  code = splice(code, "for(let i=-20;i<samples;i++){",
    "for(let i=-64;i<samples;i++){\n          if(i===0) { await fence(); checkFrame(); await globalThis.boundary('start'); }");
  code = splice(code, "times.push({update:", "times.push({start,frameId:scene.getFrameId(),update:");
  code = splice(code, "times.at(-1).interval=now()-previous;",
    "times.at(-1).interval=now()-previous;\n        await globalThis.boundary('stop');");
  code = splice(code, "result.push(row);", "row.inventory=inventory(campus); result.push(row);");
  code = splice(code, "row.times=times;", "row.times=times; if (samples===240) row.gpuFrames=await gpuFrames(engine,campus,tick,fence,metrics);");
  if (trial) {
    const reset="globalThis.activation={attempts:0,applied:0,maxBound:0,rebuilds:0};";
    code = splice(code,"const captures=[];","const captures=[]; campus.budget.fixedPlan=undefined; "+reset);
    code = splice(code,"await globalThis.boundary('warm');",
      reset+" await globalThis.boundary('warm');");
    code = splice(code,"await globalThis.boundary('start');",
      "campus.budget.fixedPlan?.audit(); "+reset+" await globalThis.boundary('start');");
    code = splice(code,"for (let n=0;n<2;n++){",
      'for (let n=0;n<4;n++){ globalThis.arm="ABBA"[n];');
    code = splice(code,"captures.push({native,depth,groups,rgba:",
      "captures.push({signature:await signature(scene,digest),budget:sample.estimate,arm:globalThis.arm,native,depth,groups,rgba:");
    code = splice(code,"const start=now();",
      'const start=now(); globalThis.arm="ABBABAAB"[Math.floor((i+64)/8)%8];');
    code = splice(code,"times.push({start,","times.push({start,arm:globalThis.arm,estimate:campus.budget.stats.estimatedTriangles,");
    code = splice(code,"row.inventory=inventory(campus);","campus.budget.fixedPlan?.audit(); row.inventory=inventory(campus); row.activation=globalThis.activation;");
  }
  if (beam) {
    code = splice(code,"const resources = [],", "globalThis.beamProof=proof; const resources = [],");
    code = splice(code,"const captures=[];", "globalThis.beamPlan=undefined; const captures=[];");
    code = splice(code,'globalThis.arm="ABBA"[n];','globalThis.arm="ABBA"[n]; const casters=globalThis.refreshBeam();');
    code = splice(code,"captures.push({signature:", "captures.push({casters,signature:");
    code = splice(code,"const start=now();", "const start=now(); globalThis.selectionMs=null;");
    code = splice(code,"times.push({start,", "times.push({start,selection:globalThis.selectionMs,");
    code = code.replaceAll("campus.budget.fixedPlan?.audit();","globalThis.beamPlan?.audit();");
    code = splice(code,"stopped=true;","stopped=true; globalThis.beamPlan=globalThis.refreshBeam=undefined;");
  }
  if (bindings) {
    code=splice(code,"const startupMs = now()-started;",
      "const startupMs = now()-started; const binding=own(bindingTrial(engine,proof));");
    code=splice(code,'globalThis.arm="ABBA"[n];',
      'globalThis.arm="ABBA"[n]; binding.select(globalThis.arm,globalThis.activation);');
    code=splice(code,'globalThis.arm="ABBABAAB"[Math.floor((i+64)/8)%8];',
      'globalThis.arm="ABBABAAB"[Math.floor((i+64)/8)%8]; binding.select(globalThis.arm,globalThis.activation);');
    code=[bindIfChanged,bindingTrial,code].join("\n");
  }
  if (pbr) {
    if (guarded) code=splice(code,"const resources = [],", "globalThis.pbrCheck=proof; const resources = [],");
    if (guarded) code='import {localPbrState} from "/client/pbr-reuse.mjs";\n'+code;
    const start=guarded ?
      'globalThis.pbrFrame=globalThis.arm==="B"?localPbrState(scene):null; if(globalThis.arm==="B")globalThis.pbrFrame.hits=0;' :
      'globalThis.pbrFrame=globalThis.arm==="B"?{hits:0}:null;';
    const end='if (globalThis.pbrFrame) {const a=globalThis.activation; a.attempts++; if(globalThis.pbrFrame.hits) a.applied++; a.pbr=(a.pbr??0)+globalThis.pbrFrame.hits;} globalThis.pbrFrame=null;';
    code=splice(code,'globalThis.arm="ABBA"[n];','globalThis.arm="ABBA"[n]; '+start);
    code=splice(code,"const pixels=await sample.pixels;",end+" const pixels=await sample.pixels;");
    code=splice(code,'globalThis.arm="ABBABAAB"[Math.floor((i+64)/8)%8];',
      'globalThis.arm="ABBABAAB"[Math.floor((i+64)/8)%8]; '+start);
    code=splice(code,"previous=start;",end+" previous=start;");
    code=splice(code,"stopped=true;","stopped=true; globalThis.pbrFrame=null;");
  }
  if (workers) {
    code=splice(code,"row.times=times;", "row.times=times; row.workers=await workerStudy(scene);");
    code=[classify,workerProgram,workerStudy,code].join("\n");
  }
  return [inventory,gpuFrames,trial?signature:"",code].join("\n");
}

async function signature(scene,digest) {
  const active=scene.getActiveMeshes();
  const camera=scene.activeCamera;
  const meshes=active.data.slice(0,active.length).map(m=>{
    const lod=m._internalAbstractMeshDataInfo._currentLOD.get(camera);
    return [m.uniqueId,lod?.[0]?.uniqueId,lod?.[1]===scene.getFrameId(),m.lightSources.map(l=>l.uniqueId)];
  });
  return digest(new TextEncoder().encode(JSON.stringify(meshes)));
}

// Separate from V8 and timings. Keep the existing asynchronous ticket pairs
// without adding a copy, a submission, or a fence per frame.
async function gpuFrames(engine,campus,tick,fence,metrics) {
  const timer=engine._timestampQuery;
  if (!timer?.enabled || timer.retired) return {available:false};
  const {submitted,epoch}=timer;
  const original=Object.getOwnPropertyDescriptor(timer,"submitted");
  const start={...timer.stats}, frames=[];
  let current;
  function observe(ticket) {
    if (ticket && current) ticket.hitchFrameId=engine.frameId;
    submitted.call(timer,ticket);
    if (current) current.tickets.push([timer.submission,ticket]);
  }
  timer.submitted=observe;
  try {
    for (let i=0;i<120;i++) {
      await new Promise(resolve=>requestAnimationFrame(resolve));
      current={id:engine.frameId,tickets:[]};
      const startMs=performance.now();
      engine.beginFrame();
      tick();
      campus.prepare();
      campus.scene.render();
      engine.endFrame();
      current.callback=performance.now()-startMs;
      current.draws=metrics.mainDrawCalls;
      current.triangles=metrics.mainIndices/3;
      frames.push(current);
      current=null;
    }
    await fence();
    const records=frames.map(({tickets,...frame})=>({...frame,submits:tickets.map(([id,ticket])=>({
      id,epoch:ticket?.epoch,observed:ticket?.hitchSubmitId,frameId:ticket?.hitchFrameId,
      passes:ticket?.records.map(r=>[r.frameId,r.passIndex,r.scope,r.hitchBeginNs?.toString(),r.hitchEndNs?.toString()])
    }))}));
    return {available:timer===engine._timestampQuery && epoch===timer.epoch && !timer.retired && timer.enabled &&
      timer.submitted===observe,epoch,start,end:{...timer.stats},records};
  } finally {
    if (timer.submitted===observe) {
      if (original) Object.defineProperty(timer,"submitted",original);
      else delete timer.submitted;
    }
  }
}

// Run after the interval. Use the same planes and the current matrices, without
// touching LOD, recomputing world transforms or mutating the provider.
function inventory({scene,budget}) {
  const candidates = scene.getActiveMeshCandidates();
  const actual = scene.getActiveMeshes();
  const active = new Set(actual.data.slice(0,actual.length));
  const rows = {};
  for (let i=0;i<candidates.length;i++) {
    const m = candidates.data[i], tag = m.metadata;
    const source = tag?.cadBuilding ? "CAD" : tag?.sourceTreeModel ? "tree" :
      tag?.sourcePack ?? tag?.assetId ?? "other";
    const counters = rows[source] ??= {count:0,active:0,frozen:0,blocked:0,outside:0,instances:0,lod:0};
    counters.count++;
    if (active.has(m)) counters.active++;
    if (m.isWorldMatrixFrozen) counters.frozen++;
    if (m.isBlocked) counters.blocked++;
    else if (!scene.skipFrustumClipping && !m.alwaysSelectAsActiveMesh && m.isVisible && m.visibility>0 &&
      (m.layerMask & scene.activeCamera.layerMask) && !m.scaling.hasAZeroComponent &&
      !m.getBoundingInfo().isInFrustum(scene.frustumPlanes,m.cullingStrategy)) counters.outside++;
    if (m.isAnInstance) counters.instances++;
    if ((m.sourceMesh ?? m).hasLODLevels) counters.lod++;
  }
  return {registered:scene.meshes.length,enabled:candidates.length,active:actual.length,
    budget:{...budget.stats},rows,groups:globalThis.groups};
}
