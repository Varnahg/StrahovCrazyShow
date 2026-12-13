import assert from "node:assert/strict";
import {entrySource} from "../frame-cpu/adapt.mjs";
import {verifyCaptures} from "../frame-cpu/analyze.mjs";
import {splice,assess} from "./adapt.mjs";

// Count by actual owner at submission. This is diagnostic only, never timed.
function recordSource(mesh, instances) {
  const tag=mesh?.metadata;
  const layer=tag?.cadBuilding ?? tag?.sourcePack ?? tag?.assetId ??
    (tag?.sourceTreeModel?"tree":mesh?.name.split(":")[0].slice(0,16));
  const mat=mesh?.material;
  const family=layer+"/"+mat?.getClassName();
  const entry=globalThis.demand[family]??={draws:0,instances:0,direct:0,materials:{}};
  entry.draws++;
  entry.instances+=instances;
  if (mesh?.getEngine()._scsPass) entry.direct++;
  entry.materials[mat?.uniqueId]=(entry.materials[mat?.uniqueId]??0)+1;
}

// The engine creates storage-capable VBOs without COPY_SRC. In proof only,
// read those exact VBOs via a storage binding. Never patch allocation flags.
async function matrixReadback(device,parts,writes,expected) {
  const size=24*16*4, bytes=size*26;
  if(parts.size!==26)throw Error("Missing parking VBOs");
  const output=device.createBuffer({size:bytes,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
  const read=device.createBuffer({size:bytes,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
  try {
    const module=device.createShaderModule({code:`
      @group(0) @binding(0) var<storage,read> positions:array<u32>;
      @group(0) @binding(1) var<storage,read_write> copied:array<u32>;
      @compute @workgroup_size(64)
      fn main(@builtin(global_invocation_id) id:vec3<u32>){copied[id.x]=positions[id.x];}`});
    const pipeline=device.createComputePipeline({layout:"auto",compute:{module,entryPoint:"main"}});
    const encoder=device.createCommandEncoder();
    const pass=encoder.beginComputePass();
    pass.setPipeline(pipeline);
    let offset=0;
    for (const [buffer] of parts) {
      if((writes.get(buffer)??0)!==expected)throw Error("Unexpected native matrix write count");
      pass.setBindGroup(0,device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
        {binding:0,resource:{buffer,size}},{binding:1,resource:{buffer:output,size,offset}},
      ]}));
      pass.dispatchWorkgroups(6);
      offset+=size;
    }
    pass.end();
    encoder.copyBufferToBuffer(output,0,read,0,bytes);
    device.queue.submit([encoder.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    const words=new Uint32Array(read.getMappedRange());
    let i=0;
    for(const [,data] of parts) {
      const source=new Uint32Array(data.buffer,data.byteOffset,size/4);
      for (const word of source) if(words[i++]!==word)throw Error("GPU matrix differs from CPU");
    }
    return {checked:i,bytes,writes:parts.size*expected};
  } finally {read.destroy();output.destroy();}
}

export function parkingEntry(source,profile,candidate,cars=false,buffers=false,combo=false) {
  let code=entrySource(source,true);
  // Recreate the two selections preceding 2396 in the original sequence.
  // The buildings retain LOD state, so loading 2396 first changes geometry.
  code=splice(code,"for (const view of views) {",`
    globalThis.selectionTrial=globalThis.commandArm=globalThis.orderArm=true;
    for (const [viewIndex,view] of views.entries()) {`);
  code=splice(code,"const readyMs = now()-begin;",`
    if (viewIndex<2) {
      await globalThis.recordInstance({type:"prior-selection",id:view.id,draws:metrics.mainDrawCalls});
      continue;
    }
    const readyMs = now()-begin;`);
  code=recordSource+"\n"+code;
  code=splice(code,"const m=mesh?.metadata;","recordSource(mesh,instances); const m=mesh?.metadata;");
  code=splice(code,"const {sample,groups}=observeOwners","globalThis.demand={}; const {sample,groups}=observeOwners");
  code=splice(code,"row.captures=captures;","row.captures=captures; row.demand=globalThis.demand;");
  if(candidate) {
    code=splice(code,"for (const [viewIndex,view] of views.entries()) {",`
      let shifted;
      if(proof)globalThis.movedOwners=new Set();
      for (const [viewIndex,view] of views.entries()) {
        if(view.shift) {
          const parts=[...globalThis.movedOwners];
          const distance=m=>m.getBoundingInfo().boundingSphere.centerWorld.subtract(scene.activeCamera.position).length();
          const part=parts.sort((a,b)=>distance(a)-distance(b))[0];
          check(part,"No translated outdoor draws");
          shifted={part,prev:part.parent.position.y};
          part.parent.position.y+=1.25;
          part.computeWorldMatrix(true);
        } else if(shifted) {
          shifted.part.parent.position.y=shifted.prev;
          shifted.part.computeWorldMatrix(true);
          shifted=null;
        }
        globalThis.movedOwners?.clear();`);
    code=splice(code,"row.demand=globalThis.demand;",`
      if (shifted) {
        check(globalThis.movedOwners.has(shifted.part),"Edited part did not use translation");
        row.edited=shifted.part.uniqueId;
      }
      row.demand=globalThis.demand;`);
    code=splice(code,"stopped=true;","stopped=true; globalThis.movedOwners=undefined;");
  }
  code=splice(code,"captures.push({signature:","captures.push({vertices:scene.getTotalVertices(),signature:");
  const begin=`
    globalThis.selectionTrial=globalThis.commandArm=globalThis.orderArm=true;
    globalThis.selectionHit=globalThis.commandHits=globalThis.orderHits=globalThis.parkHits=0;
    globalThis.parkArm=${profile?"true":"globalThis.arm==='B'"};`+
    (combo?"globalThis.carArm=globalThis.parkArm; globalThis.carHits=0;":
      cars?"globalThis.carArm=globalThis.parkArm; globalThis.parkArm=true; globalThis.carHits=0;":"")+
    (buffers?"globalThis.parkReuse=0;":"");
  if(candidate) code=splice(code,"const readyMs = now()-begin;",`
    if(viewIndex===2) {
      const pilot=[], transition=[];
      let prev=now();
      for (const arm of "AABB".repeat(12)) {
        await next();
        const start=now();
        globalThis.arm=arm;
        ${profile ? begin.replace("parkArm=true;","parkArm=arm==='B';") : begin}
        engine.beginFrame();
        tick();
        profile.beginFrame();
        campus.prepare();
        let dirty=0;
        if(transition.length<36) {
          for(const m of scene.meshes) if(m.metadata?.sourcePack==="outdoor-artifacts" && m.isEnabled())
            for(const s of m.subMeshes) if(s._drawWrappers?.[scene.activeCamera.renderPassId]?.defines?.isDirty) dirty++;
        }
        scene.render();
        profile.endFrame();
        engine.endFrame();
        const step=[arm,globalThis.selectionHit,globalThis.orderHits,globalThis.commandHits,${cars?"globalThis.carHits":"globalThis.parkHits"},
          metrics.mainDrawCalls,dirty,start-prev,now()-start${buffers?',globalThis.parkReuse,scene.lights.filter(l=>l.isEnabled()).map(l=>[l.uniqueId,l.name]),globalThis.parkPipelines.splice(0)':""}];
        (transition.length<36?transition:pilot).push(step);
        prev=start;
      }
      await fence();
      await globalThis.recordInstance({type:"pilot",transition,pilot});
      check(pilot.length===12 && pilot.every(([arm,active,order,direct,hits,draws])=>
        active>0 && order>0 && direct>0 && (arm==="B"?hits>0:hits===0) && draws===751),"Parking pilot inactive");
      globalThis.movedOwners?.clear();
    }
    const readyMs = now()-begin;`);
  const end=`
    if(!(globalThis.selectionHit>0 && globalThis.commandHits>0 && globalThis.orderHits>0))
      throw Error("4335 inactive "+[scene.getFrameId(),globalThis.arm,globalThis.selectionHit,globalThis.commandHits,globalThis.orderHits,globalThis.parkHits,metrics.mainDrawCalls]);
    ${combo?"check(globalThis.carArm ? globalThis.parkHits>0 : !globalThis.parkHits && !globalThis.parkReuse,'Unexpected world or matrix state'); globalThis.parkHits=globalThis.carHits;":
      cars?"check(globalThis.parkHits>0,'Missing new translations'); globalThis.parkArm=globalThis.carArm; globalThis.parkHits=globalThis.carHits;":""}
    if (globalThis.parkArm) {
      const a=globalThis.activation;
      a.attempts++;
      ${candidate?"if(globalThis.parkHits>0) ":""}a.applied++;
      a.direct=(a.direct??0)+globalThis.commandHits;
      a.hits=(a.hits??0)+globalThis.parkHits;
      ${buffers?'a.skipped=(a.skipped??0)+globalThis.parkReuse; if(globalThis.parkReuse)a.reused=(a.reused??0)+1;':""}
    } else check(!globalThis.parkHits,"Inactive variant changed");`;
  for (const phase of ['globalThis.arm="ABBA"[n];','globalThis.arm="ABBABAAB"[Math.floor((i+64)/8)%8];'])
    code=splice(code,phase,phase+begin);
  if(candidate) {
    code=splice(code,"const pixels=await sample.pixels;",`
      if (shifted && globalThis.parkArm) check(globalThis.movedOwners.has(shifted.part),"Missing edited part on B");
      const pixels=await sample.pixels;`);
    code=splice(code,'globalThis.arm="ABBA"[n];','globalThis.arm="ABBA"[n]; if(shifted && globalThis.arm==="B")globalThis.movedOwners.clear();');
  }
  for(const anchor of ["const pixels=await sample.pixels;","previous=start;"])
    code=splice(code,anchor,end+anchor);
  if(cars) {
    code=splice(code,"let shifted;",`
      let shifted, vehicle;`);
    code=splice(code,"if(view.shift) {",`
      if(view.moveCar) {
        const distance=n=>n.position.subtract(scene.activeCamera.position).length();
        const car=scene.transformNodes.filter(m=>m.metadata?.representation==="parking-bay")
          .sort((a,b)=>distance(a)-distance(b))[0];
        const wheel=car.getChildren().find(m=>m.metadata?.kind==="vehicle-wheel");
        vehicle={car,wheel,pos:car.position.clone(),q:car.rotationQuaternion.clone(),rotation:wheel.rotation.clone()};
        car.position.x+=1.2;
        car.position.y+=0.5;
        const q=car.rotationQuaternion;
        q.copyFrom(q.constructor.RotationYawPitchRoll(0.7,0,0));
        wheel.rotation.x+=1.25;
      } else if(vehicle) {
        vehicle.car.position.copyFrom(vehicle.pos);
        vehicle.car.rotationQuaternion.copyFrom(vehicle.q);
        vehicle.wheel.rotation.copyFrom(vehicle.rotation);
        vehicle=null;
      }
      if(view.shift) {`);
    code=splice(code,"row.demand=globalThis.demand;",`
      if (vehicle) row.vehicle=[vehicle.car.uniqueId,vehicle.wheel.uniqueId];
      row.demand=globalThis.demand;`);
  }
  if(buffers) {
    code=matrixReadback+"\n"+code;
    code=splice(code,'globalThis.arm="ABBA"[n];',`
      globalThis.arm="ABBA"[n];
      if (vehicle && n===1) {
        vehicle.car.position.x-=1;
        vehicle.wheel.rotation.x-=0.5;
        globalThis.carArm=true;
        campus.draw();
        await fence();
        vehicle.car.position.x+=1;
        vehicle.wheel.rotation.x+=0.5;
      }
      const writes=new Map(), queue=device.queue, original=queue.writeBuffer;
      if (vehicle) queue.writeBuffer=function(buffer,...args) {
        const result=original.call(this,buffer,...args);
        writes.set(buffer,(writes.get(buffer)??0)+1);
        return result;
      };`);
    code=splice(code,"const pixels=await sample.pixels;",`
      if(vehicle) delete queue.writeBuffer;
      if(vehicle && n===1) check(globalThis.parkReuse===0,"A changed car must update all 26 part buffers");
      if(vehicle && n===2) check(globalThis.parkReuse===26,"Stable car matrices were not reused");
      const pixels=await sample.pixels;`);
    code=splice(code,"const pilot=[], transition=[];",`
      const pilot=[], transition=[];
      globalThis.parkPipelines=[];
      const raw=device.createRenderPipeline;
      device.createRenderPipeline=function(descriptor) {
        const from=now();
        try { return raw.call(this,descriptor); }
        finally { globalThis.parkPipelines.push([descriptor.label,now()-from]); }
      };`);
    code=splice(code,'await globalThis.recordInstance({type:"pilot",transition,pilot});',`
      delete device.createRenderPipeline;
      await globalThis.recordInstance({type:"pilot",transition,pilot});`);
    code=splice(code,"captures.push({vertices:",`
      const active=scene.getActiveMeshes();
      const worlds=[], parts=new Map();
      for (let j=0;j<active.length;j++){
        const part=active.data[j];
        if(part._sourceMesh?.metadata?.lod!=="budget")continue;
        const gpu=part._sourceMesh._instanceDataStorage.renderPasses?.[scene.activeCamera.renderPassId];
        const batch=gpu?.previousBatch;
        const index=batch?.visibleInstances?.[0]?.indexOf(part)??-1;
        check(index>=0,"No active car matrix");
        const copy=gpu.instancesData.subarray(index*16,index*16+16);
        if(vehicle) parts.set(gpu.instancesBuffer.getBuffer().underlyingResource,gpu.instancesData);
        const m=part.getWorldMatrix().m;
        check(copy.every((x,k)=>x===m[k]),"Wrong car matrix");
        worlds.push([part.uniqueId,...copy]);
      }
      if(vehicle) {
        (row.vbo??=[]).push(await matrixReadback(device,parts,writes,n===2?0:1));
        await fence();
      }
      captures.push({worlds:await digest(new TextEncoder().encode(JSON.stringify(worlds))),vertices:`);
  }
  return code;
}

// An isolated transition of the two observed street lamps. Only the diagnostic
// bundle substitutes the scheduling of this pair. Do not mix with FPS timing.
export function lampSource(source) {
  const anchor="  let useDriveSlot = false;";
  return splice(source,anchor,`
  if (globalThis.lampPhase) {
    if (!headlightActive || streetCapacity!==2) throw Error("Unexpected street capacity");
    const pair=context.lights.filter(light=>["mapped-lamp:12012581921","mapped-lamp:12012581922"].includes(light.name));
    if (pair.length!==2) throw Error("Missing parking light");
    globalThis.lampSelection=state.nearest.map(l=>l.name).sort();
    globalThis.chooseLightPhase=(phase)=>{
      for (const light of context.lights) {
        const enabled=phase!=="off" && pair.includes(light);
        if(light.isEnabled(false)!==enabled) light.setEnabled(enabled);
        light.intensity=enabled && phase==="on" ? sample.night*0.7 : 0;
      }
    };
    globalThis.chooseLightPhase(globalThis.lampPhase);
    return sample;
  }
  ${anchor}`);
}

export function lampEntry(source,initial) {
  assert(["idle","off"].includes(initial));
  let code=splice(source,"const begin = now(), tick = campus.select(view);",`
    globalThis.lampPhase=viewIndex<2?"off":"${initial}";
    const begin = now(), tick = campus.select(view);`);
  code=splice(code,"const pilot=[], transition=[];",`
    const readyBeforeLamp=now()-begin;
    const pilot=[], transition=[];`);
  code=splice(code,"globalThis.arm=arm;",`
    globalThis.arm=arm;
    if(transition.length===8)globalThis.lampPhase="on";`);
  code=splice(code,'await globalThis.recordInstance({type:"pilot",transition,pilot});',`
    await globalThis.recordInstance({type:"pilot",transition,pilot,readyBeforeLamp,initial:"${initial}",
      lamps:globalThis.lampSelection});
    check(globalThis.lampSelection.join(",")==="mapped-lamp:12012581921,mapped-lamp:12012581922","Not the selected lights");`);
  code=splice(code,"row.captures=captures;",`
    row.captures=captures;
    row.lampChecks=[];
    globalThis.parkArm=globalThis.carArm=true;
    for (const phase of ["off","idle","idle","off","on"]) {
      globalThis.chooseLightPhase(phase);
      let ready=0;
      const start=now();
      while(ready<5 && now()-start<60000) {
        await next();
        campus.draw();
        ready=scene.isReady()?ready+1:0;
      }
      check(ready===5,"Lamp validation not ready");
      campus.prepare();
      const shot=campus.draw(counter);
      const bytes=await shot.pixels;
      await fence();
      const beam=scene.lights.find(l=>l.name==="shared car · simulated low beam");
      const street=scene.lights.filter(l=>l.metadata?.artLamp && l.isEnabled());
      const depth=await shadowHash(beam,device);
      const rgba=await digest(bytes);
      check(shot.native.valid && shot.native.triangles===294085 && shot.native.draws===751,"Lamp geometry drift");
      check(street.length===(phase==="off"?0:2) && street.every(l=>phase==="on"?l.intensity>0:l.intensity===0),"Lamp state drift");
      row.lampChecks.push({phase,rgba,depth,lights:street.map(l=>[l.name,l.intensity])});
    }
    await globalThis.recordInstance({type:"lamp-check",checks:row.lampChecks});`);
  return code;
}

export function verifyLamps(checks) {
  assert.deepEqual(checks.map(s=>s.phase),["off","idle","idle","off","on"]);
  for(const s of checks) {
    assert.match(s.rgba,/^[a-f0-9]{64}$/);
    assert.equal(s.depth,checks[0].depth,"Beam changed");
    if(s.phase==="on")assert.notEqual(s.rgba,checks[0].rgba,"No visible light");
    else assert.equal(s.rgba,checks[0].rgba,"Zero light changed the picture");
  }
}

export function parkingReport(data,views,observed) {
  const rows=data.result;
  assert.equal(views[0]?.id,"2396-parking");
  assert.equal(rows[0]?.frame,views[0].id);
  if(observed) {
    for (const row of rows) assert(row.activation.hits>=row.activation.applied && row.activation.hits>0,"No parking candidate");
    return assess(data,views,observed);
  }
  const ref=verifyCaptures(rows,views);
  if(rows[0].lampChecks)verifyLamps(rows[0].lampChecks);
  assert.equal(ref.draws,751);
  assert.equal(ref.triangles,294085);
  assert.equal(rows[0].captures[0].groups.parking?.instances,624);
  for (const [i,v] of views.entries()) if (v.shift || v.moveCar) {
    if(v.shift)assert(Number.isInteger(rows[i].edited));
    if(v.moveCar)assert(rows[i].vehicle?.length===2 && rows[i].vehicle.every(Number.isInteger));
    for (const other of [i-1,i+1])assert.notEqual(rows[i].captures[0].rgba,rows[other].captures[0].rgba);
  }
  return {observed:ref,proof:rows.map(({frame,activation,captures,inventory,demand})=>{
    assert.equal(activation.attempts,2);
    assert.equal(activation.applied,2);
    const {native,depth,rgba,signature,vertices,budget}=captures[0];
    assert.equal(budget.estimatedTriangles,native.triangles);
    assert.equal(Object.values(demand).reduce((sum,r)=>sum+r.draws,0),native.draws);
    assert.equal(inventory.groups.packedSources,578);
    return {frame,activation,native,depth,rgba,signature,vertices,budget,active:inventory.active,enabled:inventory.enabled};
  })};
}
