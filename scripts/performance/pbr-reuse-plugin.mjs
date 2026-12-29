import { createHash } from "node:crypto";

const target="/@babylonjs/core/Materials/PBR/pbrBaseMaterial.pure.js";
const hash="dd2eb06afb9e16767fa752d4dcd667c90dd7f6f1342dc7ee68e97c4a06ebb453";
const lights="if ((mustRebind || !this.isFrozen || needToAlwaysBindUniformBuffers) && scene.lightsEnabled && !this._disableLighting) {";
const fog="BindFogParameters(scene, mesh, this._activeEffect, true);";

// Only two calls in the pinned PBR path can be suppressed. In particular,
// vertex data, projection, image processing and UBO ownership stay native.
export function pbrBindings(source, diagnostic=false, archive=false) {
  const digest=createHash("sha256").update(source).digest("hex");
  const historical=(diagnostic===true || archive===true) && digest==="fc3a71a18055e31c9e222a81294ad352d5d8a2088d97a65b04b208402302fbf5";
  if ((!historical && digest!==hash) ||
      source.split(lights).length!==2 || source.split(fog).length!==2)
    throw Error("Unexpected Babylon PBR source, verify the 9.40 binding contract");
  const block=[
    "const scsState="+(diagnostic?'globalThis.arm==="B" ? localPbrState(scene) : null':"localPbrState(scene)")+";",
    "const scsReuse=scsState && reusePbr(scsState,this,mesh,effect,scene,engine,defines,mustRebind);",
    ...(diagnostic ? [
      "if (scsState && globalThis.pbrCheck) {",
      "  const reasons=globalThis.activation.reasons??={};",
      "  const k=Math.min(mesh.lightSources.length,this._maxSimultaneousLights)+'-'+(scsReuse?'hit':mustRebind?'rebind':!scsState.material?'excluded':'state');",
      "  reasons[k]=(reasons[k]??0)+1;",
      "}"
    ] : []),
    "if (scsReuse) scsState.hits++;",
    "else "+lights
  ].join("\n");
  return 'import { localPbrState, reusePbr } from "/client/pbr-reuse.mjs";\n'+
    source.replace(lights,block).replace(fog,"if (!scsReuse) "+fog);
}

export function pbrReusePlugin() {
  let transformed=false;
  return {
    name:"strahov-local-pbr-reuse",
    apply:"build",
    enforce:"pre",
    transform(source,id) {
      if (!id.replaceAll("\\","/").endsWith(target)) return;
      const code=pbrBindings(source);
      transformed=true;
      return code;
    },
    buildEnd(error) {
      if (!error && !transformed) throw Error("The requested PBR path was not found");
    },
  };
}
