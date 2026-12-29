import { createHash } from "node:crypto";

const target = "/@babylonjs/core/Materials/PBR/pbrBaseMaterial.pure.js";
const pipeline = "/@babylonjs/core/Engines/WebGPU/webgpuPipelineContext.js";
// Nativní 9.40.0 a tentýž modul po ověřeném adaptéru světel a mlhy.
const allowed = new Set([
  "dd2eb06afb9e16767fa752d4dcd667c90dd7f6f1342dc7ee68e97c4a06ebb453",
  "222e27f4c4e24cc9028904d8470a90b8d899b066770b97738601f871de11d2e1",
]);

// Pouze čerstvé vlastní tabulky z WebGPUPipelineContext.buildUniformLayout.
// Zachováme pořadí klíčů, data a možnost editace.
export function publishSurfaceLayout(context) {
  const buffer=context.uniformBuffer;
  const names=context._leftOverUniformsByName;
  if (!buffer || names.vAlbedoColor!=="vec4f" || names.vMetallicReflectanceFactors!=="vec4f" ||
      names.vReflectivityColor!=="vec4f" || names.vLightingIntensity!=="vec4f") return false;
  buffer._uniformLocations=Object.fromEntries(Object.entries(buffer._uniformLocations));
  buffer._uniformSizes=Object.fromEntries(Object.entries(buffer._uniformSizes));
  context._leftOverUniformsByName=Object.fromEntries(Object.entries(names));
  return true;
}

export function pipelineSource(source) {
  const anchor="this.uniformBuffer.create();";
  if (createHash("sha256").update(source).digest("hex")!=="2ecce82bca5f21104031c47a410db3ce5822539dc5ec3fd37bad3d95a084ffa1" ||
      source.split(anchor).length!==2) throw Error("Unexpected Babylon WebGPU layout implementation");
  return "const scsPublish="+publishSurfaceLayout.toString()+";\n"+
    source.replace(anchor,anchor+"\n        scsPublish(this);");
}

export function surfaceSource(source, diagnostic = false) {
  if (!allowed.has(createHash("sha256").update(source).digest("hex")))
    throw Error("Unexpected Babylon PBR surface implementation");
  const bind = source.indexOf("bindForSubMesh(world, mesh, subMesh) {");
  const start = source.indexOf("// Colors", bind);
  const last = 'ubo.updateFloat2("vDebugMode", this.debugLimit, this.debugFactor);';
  const end = source.indexOf(last, start) + last.length;
  if (bind < 0 || start < bind || end <= start || !source.slice(start,end).includes("vReflectivityColor"))
    throw Error("Missing PBR surface block");
  // Dynamické průchody mimo hlavní kameru a WebGL používají původní kód.
  const gate = `engine.isWebGPU && engine.compatibilityMode && !engine.snapshotRendering &&
      camera?.name==="follow" && engine.currentRenderPassId===camera.renderPassId &&
      !scene._isInIntermediateRendering()`;
  const call = `bindSurface(this,scene,defines,effect,
      MaterialFlags.EmissiveTextureEnabled ? this._emissiveColor : Color3.BlackReadOnly,TmpColors.Color4[0])`;
  const condition = diagnostic ? `const probe=globalThis.scsSurface;
      const eligible=probe && ${gate};
      const applied=eligible && probe.trial && ${call};
      if(eligible){probe.calls++;if(applied)probe.hits++;}
      if(!applied)` : `if(!(${gate} && ${call}))`;
  return 'import {bindSurface} from "/client/pbr-surface.mjs";\n' +
    source.slice(0,start) + condition + "{\n" + source.slice(start,end) + "\n}" + source.slice(end);
}

export function pbrSurfacePlugin() {
  const transformed=new Set();
  return {
    name:"strahov-pbr-surface", apply:"build", enforce:"pre",
    buildStart() { transformed.clear(); },
    transform(source,id) {
      const file=id.replaceAll("\\","/");
      const hook=file.endsWith(target)?surfaceSource:file.endsWith(pipeline)?pipelineSource:null;
      if (!hook) return;
      const code=hook(source);
      transformed.add(hook);
      return code;
    },
    buildEnd(error) {
      if (!error && transformed.size!==2) throw Error("Missing Babylon PBR surface or pipeline module");
    },
  };
}
