import {parkingBuffers,renderGate} from "./scene-fast-plugin.mjs";
import {createHash} from "node:crypto";

// Immutable 9.30 captures are accepted only by explicit diagnostic calls.
const archivedSources={
  "Meshes/mesh.pure.js":"8728c9db99c8f2f0f3fab2e0c9a19dec284abbd8fad8e9102b6cd4781169a465",
  "Engines/webgpuEngine.pure.js":"28f11e27b165d58d6ffadce8de543f2470442d5b834cc41479ec9c448084523c",
};
const sources=[
  ["Meshes/mesh.pure.js","cd3ec229240cc80b726c8d61ec56b7384d8b2afdad644d203107675059e85133"],
  ["Engines/webgpuEngine.pure.js","4707be9b7a2b6716828aeaf089af85272a76812f2c95c474c2cbbbd470707fce"],
];

function one(source,anchor,replacement) {
  if(source.split(anchor).length!==2)throw Error("Unexpected draw anchor "+anchor);
  return source.replace(anchor,()=>replacement);
}

export function commandSource(source,id,diagnostic=false,worlds=false,cars=false) {
  const match=sources.find(([file])=>id.replaceAll("\\","/").endsWith("/@babylonjs/core/"+file));
  if(!match)return;
  const digest=createHash("sha256").update(source).digest("hex");
  const archive=diagnostic===true && digest===archivedSources[match[0]];
  if(!archive && digest!==match[1]) throw Error("Unexpected static draw source "+id);
  if(match[0].startsWith("Engines/")) {
    const start="drawElementsType(fillMode, indexStart, indexCount, instancesCount = 1) {";
    return one(source,start,start+`
        if (this._scsPass) {
            this._scsPass.drawIndexed(indexCount, instancesCount || 1, indexStart, 0, 0);
            this._reportDrawCall();
            ${diagnostic ? "globalThis.commandHits++;" : ""}
            return;
        }`);
  }
  const enabled=renderGate("fastDraw");
  const guard=archive?"":"!engine.asynchronousPipelineCreation && !engine._renderPassCommandRecorderProvider && !engine._recordsDraws && ";
  const insert="const numActiveCameras = scene.activeCameras?.length ?? 0;";
  const record="// Unbind\n        this._internalMeshDataInfo._effectiveMaterial.unbind();";
  let code=source.replaceAll("\r\n","\n");
  code=one(code,insert,`
        const scs = scsDrawEnabled && ${guard}${diagnostic?"globalThis.commandArm && ":""}scene.activeCamera?.name==="follow"
            ? beginRun(scene,engine,scene.activeCamera) : null;
        const scsCalls = scs ? engine._drawCalls.current : 0;
        if (scs) {
            ${diagnostic && worlds ? "const priorDraw=scs.draw;" : ""}
            if (enableAlphaMode || effectiveMeshReplacement) scs.head=null;
            else if (tryDraw(scs,scene,engine,this,subMesh,indexedRangeCount${worlds?",scsWorlds"+(diagnostic?" && globalThis.parkArm":""):""})) {
                ${diagnostic && worlds ? "if (scs.draw!==priorDraw && scsCalls+1===engine._drawCalls.current) {globalThis.parkHits++;globalThis.movedOwners?.add(this);}" : ""}
                ${diagnostic ? "globalThis.fastOwners?.add(this);" : ""}
                return this;
            }
        }
        ${insert}`);
  code=one(code,record,`
        if (scs && engine._drawCalls.current === scsCalls + 1 && !enableAlphaMode && !effectiveMeshReplacement &&
            !hardwareInstancedRendering && batch.renderSelf[subMesh._id])
            rememberDraw(scs,scene,engine,this,subMesh,effectiveMaterial,drawWrapper);
        ${record}`);
  if(cars)code=parkingBuffers(code,diagnostic);
  return 'import {beginRun, rememberDraw, tryDraw} from "/client/static-command.mjs";\nconst scsDrawEnabled='+enabled+';\n'+
    (worlds?'const scsWorlds='+renderGate("fastWorld")+';\n':'')+code;
}

export function orderSource(source,diagnostic=false) {
  const digest=createHash("sha256").update(source).digest("hex");
  if(digest!=="bd2461b66ee145ec4b6a057d21deff410006928238e1a4996132fec63f25a59a" &&
      !(diagnostic===true && digest==="9e8e4d9a361cc688510f352d1ca4fd21c11dd4e1ac7c2c07e8f020ce07acffb4"))
    throw Error("Unexpected opaque sorting source");
  return 'const scsOrderEnabled='+renderGate("fastOrder")+';\n'+
    one(source,"sortedArray.sort(sortCompareFn);",`
            if (scsOrderEnabled && ${diagnostic?"globalThis.orderArm && ":""}getIndexedRangeEnd && !transparent && sortCompareFn.scsOrder) {
                sortCompareFn.scsOrder(sortedArray);
                ${diagnostic?"globalThis.orderHits++;":""}
            } else sortedArray.sort(sortCompareFn);`);
}

export function sceneCommandPlugin(order=false,worlds=false,cars=false) {
  let targets=0;
  return {name:"strahov-static-command",apply:"build",enforce:"pre",
    transform(source,id) {
      const code=order && id.replaceAll("\\","/").endsWith("/@babylonjs/core/Rendering/renderingGroup.js")
        ? orderSource(source) : commandSource(source,id,false,worlds,cars);
      if (code) targets++;
      return code;
    },
    buildEnd(error) {
      if(!error && targets!==(order?3:2))throw Error("Incomplete static command transform");
    },
  };
}
