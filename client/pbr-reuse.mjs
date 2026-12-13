import {renderOption} from "./render-options.mjs";

// A scene has at most one preceding PBR draw.
export function requested(location) {
  return renderOption(location,"pbrReuse");
}

const enabled=requested(globalThis.location);
const states=new WeakMap();

export function localPbrState(scene) {
  if (!enabled || scene.activeCamera?.name!=="follow") return null;
  let state=states.get(scene);
  if (!state) {
    state={hits:0};
    states.set(scene,state);
    scene.onDisposeObservable.addOnce(()=>states.delete(scene));
  }
  return state;
}

export function reusePbr(previous, material, mesh, effect, scene, engine, defines, mustRebind) {
  const sources=mesh.lightSources, n=Math.min(sources.length,material._maxSimultaneousLights);
  const camera=scene.activeCamera;
  if (!engine.isWebGPU || !engine.compatibilityMode || engine.snapshotRendering ||
      !camera || engine.currentRenderPassId!==camera.renderPassId || scene._isInIntermediateRendering() ||
      !scene.lightsEnabled || material._disableLighting || material.isFrozen || material._uniformBuffer.useUbo ||
      !(n>=1 && n<=4) || defines.NUM_MORPH_INFLUENCERS || defines.BAKED_VERTEX_ANIMATION_TEXTURE ||
      defines.PREPASS || defines.CLUSTLIGHT_BATCH || defines.OBJECTSPACE_NORMALMAP ||
      mesh.skeleton || material._vertexPullingMetadata || material.alpha!==1 ||
      material._onBindObservable?.hasObservers() || !mesh.applyFog || !scene.fogEnabled) {
    previous.material=null;
    return false;
  }
  const a=sources[0], b=n>1?sources[1]:null, c=n>2?sources[2]:null, d=n>3?sources[3]:null;
  const renderId=scene.getRenderId();
  const context=engine._currentMaterialContext;
  const eligible=!mustRebind && previous.material===material && previous.effect===effect &&
    previous.renderId===renderId && previous.pass===engine.currentRenderPassId &&
    previous.camera===camera && previous.context===context && previous.textures===context.updateId &&
    previous.a===a && previous.b===b && previous.c===c && previous.d===d &&
    previous.shadows===mesh.receiveShadows && previous.specular===defines.SPECULARTERM;
  previous.material=material;
  previous.effect=effect;
  previous.context=context;
  previous.textures=context.updateId;
  previous.camera=camera;
  previous.pass=engine.currentRenderPassId;
  previous.renderId=renderId;
  previous.a=a;
  previous.b=b;
  previous.c=c;
  previous.d=d;
  previous.shadows=mesh.receiveShadows;
  previous.specular=defines.SPECULARTERM;
  if (!eligible) return false;
  const buffers=engine._currentDrawContext.buffers;
  return matchesLight(a,buffers.Light0,renderId) &&
    (!b || matchesLight(b,buffers.Light1,renderId)) &&
    (!c || matchesLight(c,buffers.Light2,renderId)) &&
    (!d || matchesLight(d,buffers.Light3,renderId));
}

function matchesLight(light,buffer,renderId) {
  return !!buffer && light._renderId===renderId && buffer===light._uniformBuffer.getBuffer();
}
