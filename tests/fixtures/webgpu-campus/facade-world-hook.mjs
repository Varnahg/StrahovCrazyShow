// Reproduce the isolated FAR experiment against the actual released producer
// and selector. No game entry, B6 verification or Vite project config uses it.
const producer="/client/architecture-reality.ts",selector="/client/static-packed-ranges.mjs";
function replaceOnce(code,from,to){
  if(code.split(from).length!==2)throw Error("Released FAR experiment source changed: "+from.slice(0,90));
  return code.replace(from,()=>to);
}
export function transformFarFacadeModule(id,source,packed=true){
  const path=id.split("?")[0].replaceAll("\\","/");
  if(path.endsWith(producer)&&packed){
    let code=source.replaceAll("\r\n","\n");
    const vertexImport='import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";';
    code=replaceOnce(code,vertexImport,vertexImport+'\nimport { createFarFacadePacker } from "../tests/fixtures/webgpu-far-facades/geometry.mjs";');
    code=replaceOnce(code,"  mesh(scene: Scene) {","  mesh(scene: Scene, farPacker?: ReturnType<typeof createFarFacadePacker>) {");
    code=replaceOnce(code,"    vd.applyToMesh(mesh);","    if (!farPacker?.defer(mesh, this.material, vd)) vd.applyToMesh(mesh);");
    code=replaceOnce(code,"  buildings?: Building[];","  buildings?: Building[];\n  sharedFarFacades?: boolean;");
    code=replaceOnce(code,"    palette = createMaterials(scene),",
      "    palette = createMaterials(scene),\n    farPacker = context.sharedFarFacades !== false && !context.authoredDetail ? createFarFacadePacker(scene, palette) : null,");
    const far="    const far = [...distant.values()].flatMap((b) => {\n      const mesh = b.mesh(scene);";
    code=replaceOnce(code,far,far.replace("b.mesh(scene)","b.mesh(scene, farPacker)"));
    code=replaceOnce(code,"  windowModels.clear();\n  return {\n    assetRoots,",
      "  windowModels.clear();\n  const farFacadeRanges=farPacker?.finish()??null;\n  return {\n    farFacadeRanges,\n    assetRoots,");
    return replaceOnce(code,"    dispose() {\n      for (const lod of lods)",
      "    dispose() {\n      farFacadeRanges?.dispose();\n      for (const lod of lods)");
  }
  if(!path.endsWith(selector))return null;
  let code=source.replaceAll("\r\n","\n");
  const pbr='import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";';
  code=replaceOnce(code,pbr,pbr+'\nimport { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";');
  const owner="  const m=part.source, ref=head.source, sub=part.sub;";
  code=replaceOnce(code,owner,owner+`
  if (part.family === "far-facade") {
    const info=m._internalMeshDataInfo;
    if(info._onBeforeRenderObservable?.hasObservers() || info._onBeforeBindObservable?.hasObservers() ||
       info._onBeforeDrawObservable?.hasObservers() || info._onAfterRenderObservable?.hasObservers() ||
       info._onBetweenPassObservable?.hasObservers()) return false;
  }`);
  const material="    m.material===ref.material && !m.getMaterialForRenderPass(pass) && m.parent===part.parent &&";
  code=replaceOnce(code,material,material+"\n    m.useVertexColors===ref.useVertexColors && m.hasVertexAlpha===ref.hasVertexAlpha &&");
  const registration="  return { sources, packed, dispose, stats: { packedSources: sources.size, groups: byGeometry.size,";
  code=replaceOnce(code,registration,`  function setEnabled(enabled) {
    for(const part of sources.values()) {
      if(enabled)part.sub[state.mark]=part.geometry; else delete part.sub[state.mark];
    }
  }
`+registration.replace("dispose, stats:","dispose, setEnabled, stats:"));
  return replaceOnce(code,"    if (!effect || !(material instanceof PBRMaterial) || material.useVertexPulling ||",
    `    const nativeMaterial=material instanceof PBRMaterial || (head?.family==="far-facade" &&
      material===head.paletteMaterial && Object.getPrototypeOf(material)===StandardMaterial.prototype);
    if (!effect || !nativeMaterial || material.useVertexPulling ||`);
}

export function facadeWorldPlugin(packed){
  const modules=packed?[producer,selector]:[selector],seen=new Set();
  return {name:"campus-archived-facades-"+(packed?"packed":"source"),enforce:"pre",
    buildStart(){seen.clear();},
    transform(source,id){
      const code=transformFarFacadeModule(id,source,packed);
      if(code===null)return null;
      const path=id.split("?")[0].replaceAll("\\","/"),key=modules.find(x=>path.endsWith(x));
      if(!key||seen.has(key))throw Error("Unexpected repeated facade transform: "+path);
      seen.add(key);return {code,map:null};
    },
    buildEnd(error){if(!error&&seen.size!==modules.length)throw Error("Missing archived facade transform: "+modules.filter(x=>!seen.has(x)).join(", "));},
    api:{transformedModules:()=>[...seen].sort().map(path=>path.slice(1))},
  };
}
