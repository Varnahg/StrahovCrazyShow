// Pin WebGPU 9.30's bindUniformBufferBase: the original implementation does
// only currentDrawContext.setBuffer(name, buffer). Effect still updates its
// binding tracker, owner slots and uniform uploads stay in their normal path.
export function bindIfChanged(buffer, _location, name) {
  const context=this._currentDrawContext;
  if (buffer && context.buffers[name]===buffer) return true;
  context.setBuffer(name,buffer);
  return false;
}

export function bindingTrial(engine,proof) {
  if (!engine.isWebGPU || !engine.compatibilityMode || engine.snapshotRendering)
    throw Error("Unexpected engine for binding trial");
  const key="bindUniformBufferBase";
  const original=engine[key], descriptor=Object.getOwnPropertyDescriptor(engine,key);
  let installed=original, evidence, optimized=false, hit=false;
  function fast(buffer,location,name) {
    if (bindIfChanged.call(this,buffer,location,name) && !hit) {
      hit=true;
      evidence.applied++;
    }
  }
  function observe(buffer,location,name) {
    const context=this._currentDrawContext, prior=context.buffers[name], dirty=context._isDirty;
    const repeated=!!buffer && prior===buffer;
    const byName=evidence.slots??={};
    const slot=byName[name]??={writes:0,skipped:0};
    if (optimized) {
      fast.call(this,buffer,location,name);
      if (repeated) slot.skipped++;
      else slot.writes++;
      // The pinned WGSL PBR material redirects its uniforms through LeftOver.
      // Verify the live pipeline owner, not just the string identifying a slot.
      if (repeated && name==="LeftOver") {
        const pipeline=this._currentEffect?._pipelineContext;
        const names=pipeline?._leftOverUniformsByName;
        if (names?.vAlbedoColor && names.vReflectivityColor && pipeline.uniformBuffer?.getBuffer()===buffer)
          evidence.pbr=(evidence.pbr??0)+1;
      }
    } else original.call(this,buffer,location,name);
    if (context.buffers[name]!==buffer || (repeated && context._isDirty!==dirty))
      throw Error("Corrupt WebGPU buffer slot "+name);
  }
  return {
    select(arm,stats) {
      if (engine[key]!==installed) throw Error("Lost WebGPU binding owner");
      evidence=stats;
      optimized=arm==="B";
      const chosen=proof ? observe : optimized ? fast : original;
      if (installed!==chosen) engine[key]=installed=chosen;
      hit=false;
      if (optimized) stats.attempts++;
    },
    dispose() {
      if (engine[key]!==installed) return;
      if (descriptor) Object.defineProperty(engine,key,descriptor);
      else delete engine[key];
    },
  };
}
