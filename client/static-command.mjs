// One adjacent opaque run in one native render pass. Never retain camera,
// lighting or mesh uniforms to use in another pass.
const runs=new WeakMap();

export function beginRun(scene,engine,camera) {
  let run=runs.get(scene);
  if (!engine.isWebGPU || !engine.compatibilityMode || engine.snapshotRendering || !engine.getColorWrite() ||
      !camera || engine.currentRenderPassId!==camera.renderPassId ||
      scene._isInIntermediateRendering() || scene.forceWireframe || scene.forcePointsCloud) {
    if (run) run.head=null;
    return null;
  }
  if (!run) {
    run={head:null,attributes:[],resources:[]};
    runs.set(scene,run);
    scene.onAfterDrawPhaseObservable.add(()=>clearRun(run));
    scene.onDisposeObservable.addOnce(()=>runs.delete(scene));
  }
  return run;
}

function clearRun(run) {
  run.head=run.pass=run.effect=run.material=run.context=run.draw=run.world=run.lights=null;
  run.resources.length=0;
}

export function sameWorld(a,b) {
  if (a===b) return true;
  const x=a.m,y=b.m;
  for(let i=0;i<16;i++) if (x[i]!==y[i]) return false;
  return true;
}

function eligible(mesh,sub,material,wrapper) {
  const tag=mesh.metadata, info=mesh._internalMeshDataInfo;
  if (!tag || !(tag.cadBuilding || tag.sourcePack==="architecture-reality" || tag.sourcePack==="campus-exterior" ||
      tag.sourcePack==="landmark-reality" || tag.sourcePack==="outdoor-artifacts" || tag.vegetation==="mapped-surface")) return false;
  return !!material && !tag.cadDoorBatch && !tag.cadEntrySlice && !tag.windDeformed &&
    sub.getMesh()===mesh && sub.getRenderingMesh()===mesh && !sub._drawWrapperOverride &&
    wrapper?._wasPreviouslyReady && !wrapper._wasPreviouslyUsingInstances && !wrapper._forceRebindOnNextCall &&
    wrapper.defines?.isDirty===false && wrapper.effect?.shaderLanguage===1 && wrapper.effect.isReady() &&
    material._storeEffectOnSubMeshes && material.fillMode===0 && material.alpha===1 &&
    !material.separateCullingPass && !material.disableDepthWrite && !material.disableColorWrite && !material.needDepthPrePass &&
    !material.depthFunction && !material.stencil?.enabled && !material._onBindObservable?.hasObservers() &&
    !material._onUnBindObservable?.hasObservers() && !material._vertexPullingMetadata &&
    !mesh._internalAbstractMeshDataInfo._onlyForInstances && !mesh.isUnIndexed && !mesh.hasInstances &&
    !mesh.hasThinInstances && !mesh.forcedInstanceCount && !mesh._instanceDataStorage.overridenInstanceCount &&
    !mesh._userInstancedBuffersStorage && !mesh.skeleton && !mesh.morphTargetManager && !mesh.bakedVertexAnimationManager &&
    !mesh.occlusionType && !mesh.ignoreCameraMaxZ && !mesh.renderOutline && !mesh.renderOverlay &&
    !mesh.billboardMode && mesh.overrideRenderingFillMode==null && mesh.visibility===1 &&
    mesh.isVisible && mesh.isEnabled() && !mesh.isDisposed() &&
    !info._onBeforeRenderObservable?.hasObservers() && !info._onBeforeBindObservable?.hasObservers() &&
    !info._onBeforeDrawObservable?.hasObservers() && !info._onAfterRenderObservable?.hasObservers() &&
    !Object.hasOwn(mesh,"render") && !Object.hasOwn(mesh,"_draw");
}

export function rememberDraw(run,scene,engine,mesh,sub,material,wrapper) {
  if (!eligible(mesh,sub,material,wrapper) || material.getClassName()!=="PBRMaterial" || !engine.getColorWrite() ||
      engine._currentEffect!==wrapper.effect || engine._currentDrawContext!==wrapper.drawContext ||
      engine._currentMaterialContext!==wrapper.materialContext || !engine._currentRenderPass ||
      wrapper.materialContext.useVertexPulling || wrapper.drawContext.useInstancing ||
      wrapper.drawContext._enableIndirectDrawInCompatMode || mesh.getMaterialForRenderPass(engine.currentRenderPassId)) return;
  const attributes=wrapper.effect._pipelineContext.shaderProcessingContext.attributeNamesFromEffect;
  const buffers=engine._cacheRenderPipeline.vertexBuffers;
  if (!attributes.length || attributes.length!==buffers.length) return;
  const geometry=mesh.geometry?.getVertexBuffers();
  if (!geometry) return;
  for(let i=0;i<attributes.length;i++) {
    if (geometry[attributes[i]]!==buffers[i] || !buffers[i]._validOffsetRange ||
        buffers[i].getIsInstanced()) return;
  }
  run.attributes=attributes;
  run.head=mesh;
  run.pass=engine._currentRenderPass;
  run.effect=wrapper.effect;
  run.context=wrapper.materialContext;
  run.revision=run.context.updateId;
  run.draw=wrapper.drawContext;
  run.material=material;
  run.world=mesh.worldMatrixFromCache;
  run.stamp=run.world.updateFlag;
  run.id=scene.getRenderId();
  run.lights=mesh.lightSources;
}

// A standard outdoor surface stores world and visibility in its own Mesh
// UBO. The remaining buffers belong to the immediately preceding draw with
// the same material, shader, lights and pass. Never borrow another Mesh UBO.
function bindTranslated(run,scene,engine,head,mesh,wrapper) {
  const effect=run.effect, draw=wrapper.drawContext, world=mesh.worldMatrixFromCache;
  if (mesh.metadata.sourcePack!=="outdoor-artifacts" || head.metadata.sourcePack!=="outdoor-artifacts" ||
      run.material.metadata?.sourcePack!=="outdoor-artifacts" || scene.needsPreviousWorldMatrices ||
      wrapper.defines.PREPASS || wrapper.defines.OBJECTSPACE_NORMALMAP ||
      effect.onBind || effect._onBindObservable?.hasObservers() || !draw || draw===run.draw ||
      draw.useInstancing || draw._enableIndirectDrawInCompatMode || draw._vertexPullingEnabled ||
      !run.draw.buffers.Mesh || !mesh.getMeshUniformBuffer().useUbo) return false;
  const a=run.world.m,b=world.m;
  if (a[15]!==b[15]) return false;
  for(let i=0;i<12;i++)if(a[i]!==b[i])return false;
  const pipeline=effect._pipelineContext;
  const names=pipeline.shaderProcessingContext.bufferNames;
  if (!names.includes("Mesh")) return false;
  engine.enableEffect(wrapper);
  mesh.getMeshUniformBuffer().bindToEffect(effect,"Mesh");
  mesh.transferToEffect(world);
  // Use the live backing buffer even when the per-frame UBO slot rotated.
  for(let i=0;i<names.length;i++) {
    const name=names[i];
    const source=name==="Mesh"?mesh.getMeshUniformBuffer().getBuffer():run.draw.buffers[name];
    if (source!==draw.buffers[name]) draw.setBuffer(name,source);
  }
  const groups=engine._cacheBindGroups.getBindGroups(pipeline,draw,run.context);
  for(let i=0;i<groups.length;i++)run.pass.setBindGroup(i,groups[i]);
  run.draw=draw;
  run.world=world;
  run.stamp=world.updateFlag;
  return true;
}

export function tryDraw(run,scene,engine,mesh,sub,range,translate=false) {
  const head=run.head;
  run.head=null;
  if (!head || scene.getRenderId()!==run.id || run.pass!==engine._currentRenderPass ||
      engine._currentMaterialContext!==run.context || run.revision!==run.context.updateId ||
      engine._currentDrawContext!==run.draw || engine._currentEffect!==run.effect ||
      mesh.material!==run.material || run.world.updateFlag!==run.stamp ||
      mesh.sideOrientation!==head.sideOrientation || mesh.receiveShadows!==head.receiveShadows ||
      mesh.applyFog!==head.applyFog || mesh.renderingGroupId!==head.renderingGroupId ||
      mesh.getMaterialForRenderPass(engine.currentRenderPassId)) return false;
  const moved=!sameWorld(mesh.worldMatrixFromCache,run.world);
  if (moved && !translate) return false;
  const wrapper=sub._drawWrapper;
  if (wrapper?.effect!==run.effect || wrapper.materialContext!==run.context ||
      !eligible(mesh,sub,run.material,wrapper) || scene.isCachedMaterialInvalid(run.material,run.effect,1)) return false;
  const lights=mesh.lightSources;
  if (lights.length!==run.lights.length) return false;
  for(let i=0;i<lights.length;i++) if(lights[i]!==run.lights[i]) return false;
  const geometry=mesh.geometry, index=geometry?.getIndexBuffer(), vertex=geometry?.getVertexBuffers();
  if (!index?.underlyingResource || !vertex || !sub.indexCount) return false;
  const bound=engine._cacheRenderPipeline.vertexBuffers;
  if (bound.length!==run.attributes.length) return false;
  for(let i=0;i<bound.length;i++) {
    const vb=vertex[run.attributes[i]], prior=bound[i];
    if (!vb || !vb._validOffsetRange || vb.hashCode!==prior.hashCode || vb.getIsInstanced() ||
        vb.effectiveByteOffset!==prior.effectiveByteOffset || vb.effectiveByteStride!==prior.effectiveByteStride ||
        !vb.effectiveBuffer?.underlyingResource) return false;
    run.resources[i]=vb.effectiveBuffer.underlyingResource;
  }
  if (moved && !bindTranslated(run,scene,engine,head,mesh,wrapper)) return false;
  const pass=run.pass;
  pass.setIndexBuffer(index.underlyingResource,index.is32Bits?"uint32":"uint16",0);
  for(let i=0;i<bound.length;i++) pass.setVertexBuffer(i,run.resources[i],0);
  // Preserve native range submission, diagnostics and the current mesh owner.
  engine._scsPass=pass;
  try { mesh._draw(sub,0,undefined,range); }
  finally { engine._scsPass=null; }
  mesh._internalMeshDataInfo._effectiveMaterial=run.material;
  scene._activeIndices.addCount(range??sub.indexCount,false);
  run.head=moved?mesh:head;
  return true;
}
