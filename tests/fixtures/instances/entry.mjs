// Non-game component only. No UI, simulation, connection or keyboard events.
import { createGameEngine } from "../../../client/render-engine";
import { BenchmarkRenderProfile } from "../../../client/benchmark-render-profile";
import { makeScene } from "../scene-budget/scene.mjs";

import { installNativeCounter } from "../scene-budget/native.mjs";
const digest=async data=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",data)),v=>v.toString(16).padStart(2,"0")).join("");
async function shadowHash(light,device) {
  const tex=light.getShadowGenerator()?.getShadowMapForRendering()?.depthStencilTexture?._hardwareTexture?.underlyingResource;
  check(tex?.format==="depth32float" && tex.width===256 && tex.height===256 &&
    tex.sampleCount===1 && (tex.usage&GPUTextureUsage.COPY_SRC),"unreadable headlight depth");
  const buffer=device.createBuffer({size:256*256*4,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
  try {
    const encoder=device.createCommandEncoder();
    encoder.copyTextureToBuffer({texture:tex,aspect:"depth-only"},{buffer,bytesPerRow:1024},[256,256,1]);
    device.queue.submit([encoder.finish()]);
    await buffer.mapAsync(GPUMapMode.READ);
    const data=new Float32Array(buffer.getMappedRange());
    check(data.every(Number.isFinite)&&data.some(x=>x!==data[0]),"empty shadow target");
    return await digest(new Uint8Array(data.buffer).slice());
  } finally {buffer.destroy();}
}

const next = () => new Promise(resolve => requestAnimationFrame(resolve));
const now = () => performance.now();
const check = (v, reason) => { if (!v) throw Error(reason); };

// Count the same colour submissions by owner. Native WebGPU independently
// verifies their complete sum, including draws with many instances.
function observeOwners(metrics,draw) {
  const meter=metrics.colorTriangles,original=meter.add;
  const layers={};
  meter.add=function(mode,count,instances,indexed,mesh) {
    const from=this.triangles;
    original.call(this,mode,count,instances,indexed,mesh);
    const m=mesh?.metadata;
    const type=m?.sourceTreeModel?"trees":m?.templateBlock===6?"dorms":
      m?.assetId==="campus-hatchback"&&m.lod==="budget"?"parking":
      m?.sourcePack==="architecture-reality"?"architecture":"other";
    const g=layers[type]??={draws:0,triangles:0,instances:0,multi:0};
    g.draws++;
    g.triangles+=this.triangles-from;
    g.instances+=instances;
    if(instances>1)g.multi++;
  };
  try {
    const sample=draw();
    const counts=Object.values(layers);
    check(counts.reduce((sum,g)=>sum+g.draws,0)===sample.native.draws &&
      counts.reduce((sum,g)=>sum+g.triangles,0)===sample.native.triangles,"Incomplete layer attribution");
    return {sample,groups:layers};
  } finally {delete meter.add;}
}

globalThis.benchInstances = async (views, variant, proof, samples) => {
  const resources = [], errors = [], result = [];
  let stopped = false;
  const own = obj => {
    if (stopped) { obj.dispose(); throw Error("Component closed"); }
    resources.push(obj);
    return obj;
  };
  const started = now();
  try {
    const counter = proof ? own(installNativeCounter("webgpu")) : null;
    globalThis.treeInstances = variant!=="base";
    globalThis.blockInstances = variant==="both";
    const engine = own(await createGameEngine(document.querySelector("canvas")));
    const info = engine._adapter?.info;
    check(engine.isWebGPU && engine.compatibilityMode && info?.vendor==="nvidia" &&
      info.architecture==="pascal" && !info.isFallbackAdapter,"Unexpected graphics device");
    const device = engine._device;
    device.addEventListener("uncapturederror",e=>errors.push(e.error.message));
    device.lost.then(e=>{ if (!stopped) errors.push(e.message || "Device lost"); });
    device.pushErrorScope("validation");
    const fence = async () => {
      const validation = device.popErrorScope();
      await device.queue.onSubmittedWorkDone();
      const error = await validation;
      if (error) errors.push(error.message);
      check(!errors.length,errors.join("\n"));
      device.pushErrorScope("validation");
    };
    const campus = await makeScene(engine,own,views[0]);
    const { scene, metrics, population, dormitories } = campus;
    const templates=population.uniqueTreeModels;
    check(population.treeInstances===110 && templates===(variant==="base"?110:30),"Unexpected tree population: "+JSON.stringify([population.treeInstances,templates]));
    check(variant==="both" ? dormitories?.buildings===8 : !dormitories,"Incorrect dormitory setup: "+JSON.stringify(dormitories));
    const roots=new Set(scene.meshes.filter(m=>m.isAnInstance && m.metadata?.sourceTreeModel).map(m=>m.metadata.osmId));
    if(variant!=="base")check(roots.size===110,"Missing tree owners "+roots.size);
    await globalThis.recordInstance({type:"loaded",variant,trees:population.treeInstances,templates,dormitories,
      loadMs:now()-started,meshes:scene.meshes.length});
    const profile = own(new BenchmarkRenderProfile(scene));
    check(campus.quality==="medium","Unexpected quality");
    const startupMs = now()-started;
    for (const view of views) {
      await globalThis.recordInstance({type:"start-view",variant,id:view.id});
      const begin = now(), tick = campus.select(view);
      let stable = 0;
      while (now()-begin<60000 && stable<5) {
        await next();
        tick();
        campus.settleGround();
        campus.draw();
        const s=campus.stats();
        stable = s.trees===110 && !s.pendingGround && !s.treeLoads && scene.isReady() ? stable+1 : 0;
      }
      check(stable===5,"Readiness: "+JSON.stringify(campus.stats()));
      await fence();

      const readyMs = now()-begin;
      const camera=scene.activeCamera;
      const checkFrame=()=>{
        const s=campus.stats();
        check(!document.hidden && s.trees===110 && !s.treeLoads && !s.pendingGround && s.actors.driving && s.actors.beamShadows,
          "Missing active layers or foreground");
        check(engine.getRenderWidth()===view.size[0] && engine.getRenderHeight()===view.size[1],"Resolution changed");
        const frame=metrics.snapshot(scene.getFrameId(),now());
        check(frame.geometry.valid && frame.geometry.mainCameraPasses===1 && frame.geometry.drawCallsMainCamera>0,"Invalid camera");
        check(frame.camera.viewMatrix.every((x,i)=>Math.abs(view.matrix[i]-x)<0.001),"Camera changed");
        return frame.geometry;
      };
      const stats=campus.stats();
      check(stats.actors.parking===24,"Unexpected parking");
      const row={frame:view.id,readyMs,trees:stats.trees,templates,meshes:population.loadedTreeMeshes,
        active:population.activeTreeTriangles,levels:[...population.treeDetailCounts],
        instances:dormitories?.instances??0,parking:stats.actors.parking};
      if (proof) {
        const captures=[];
        for (let n=0;n<2;n++){
          await next();
          campus.prepare();
          const {sample,groups}=observeOwners(metrics,()=>campus.draw(counter));
          const pixels=await sample.pixels;
          await fence();
          const {native,color}=sample;
          const g=checkFrame();
          check(native.valid && color.valid && native.draws===color.draws && native.triangles===color.triangles &&
            native.triangles>0 && native.triangles<=500000 && !color.unresolvedDraws,
            "Incomplete geometry: "+JSON.stringify({native,count:color.draws,triangles:color.triangles}));
          check(sample.layers.b06>0 || view.frameId!==2189,"Missing B6");
          const light=scene.lights.find(l=>l.name==="shared car · simulated low beam");
          const depth=await shadowHash(light,device);
          check(pixels.length===view.size[0]*view.size[1]*4 &&
            new Set(new Uint32Array(pixels.buffer,pixels.byteOffset,pixels.byteLength/4)).size>64,"Empty frame");
          await fence();
          captures.push({native,depth,groups,rgba:await digest(pixels),layers:sample.layers,triangles:color.trianglesByGroup,
            allDraws:g.drawCallsAllPasses,activeMeshes:scene.getActiveMeshes().length});
        }
        row.captures=captures;
      } else {
        const times=[];
        let previous;
        for(let i=-20;i<samples;i++){
          await next();
          const start=now();
          if(times.length)times.at(-1).interval=start-previous;
          check(!document.hidden,"Hidden view");
          engine.beginFrame();
          tick();
          const before=now();
          profile.beginFrame();
          campus.prepare();
          scene.render();
          const rendered=now();
          const phases=profile.endFrame();
          engine.endFrame();
          if (i>=0)times.push({update:before-start,render:rendered-before,total:now()-start,...phases,
            draws:metrics.mainDrawCalls,triangles:metrics.mainIndices/3});
          previous=start;
        }
        await next();
        times.at(-1).interval=now()-previous;
        const g=checkFrame();
        check(!g.colorSubmission.coverage.attemptedFrames && times.every(t=>t.draws>0 && t.interval>0),
          "Incomplete timing");
        await fence();
        row.times=times;
      }
      result.push(row);
      await globalThis.recordInstance({type:"done-view",variant,id:view.id,
        draws:row.captures?.[0].native.draws??row.times[0].draws});
    }
    check(!await device.popErrorScope() && !errors.length,"Final validation");
    return {variant,proof,startupMs,result,templates,dormitories,gpu:[info.vendor,info.architecture],agent:navigator.userAgent};
  } finally {
    stopped=true;
    for(const obj of resources.reverse())obj.dispose();
  }
};
