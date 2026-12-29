import {stageCar,canReuseWorlds} from "../../client/parking-instances.mjs";
import {RENDER_ORIGIN} from "../../client/render-options.mjs";
import { createHash } from "node:crypto";

const hash="a6c6bac0cf23dba84f1445f3e976b631808f5080e16bc2a0f9f464793301618f";
const method="    _evaluateActiveMeshes() {";
const count="this._totalVertices.addCount(mesh.metadata?.staticPackedRange?.vertexCount ?? mesh.metadata?.cadPackedRange?.vertexCount ?? mesh.getTotalVertices(), false);";
const ready="if (!mesh.isReady() || !mesh.isEnabled() || mesh.scaling.hasAZeroComponent) {";

// Keep the installed version's matrix, intersection, instance and LOD code.
// Only activation is delayed, within this one evaluation. Pin all source bytes,
// not just the splice points, before relying on native internal fields.
export function selectionSource(source,diagnostic=false,cars=false) {
  const digest=createHash("sha256").update(source).digest("hex");
  const archive=diagnostic===true && digest==="51d4050e1d0547f63c89507a26a51dc5560fedb36add4fed0d07b6f4b2806afe";
  if (!archive && digest!==hash) throw Error("Unexpected Babylon Scene implementation");
  const code=source.replaceAll("\r\n","\n");
  const start=code.indexOf("        const meshes = this.getActiveMeshCandidates();",code.indexOf(method));
  const body=code.indexOf("        // Check each mesh",start);
  const activate=code.indexOf("                this._activeMeshes.push(mesh);",body);
  const stop=code.indexOf("                mesh._postActivate();",activate)+"                mesh._postActivate();".length;
  const end=code.indexOf("        this.onAfterActiveMeshesEvaluationObservable.notifyObservers(this);",stop);
  if (!(start>0 && start<body && body<activate && activate<stop && stop<end)) throw Error("Unexpected selection structure");
  const dispatch=code.slice(activate,stop);
  const loop=code.slice(body,end);
  const collect=loop.replace(dispatch,"                budget.stageVisible(mesh, meshToRender);")
    .replace(count,"vertices += mesh.metadata?.staticPackedRange?.vertexCount ?? mesh.metadata?.cadPackedRange?.vertexCount ?? mesh.getTotalVertices();")
    .replace(ready,ready+"\n                budget.stageUnready(mesh);");
  const recovery=loop.replace(dispatch,"                this._scsActivate(mesh, meshToRender);")
    .replace("const mesh = meshes.data[i];",`const mesh = meshes.data[i];
            if (prepared.has(mesh)) {
                if (!mesh.isBlocked) ${count}
                const selected = prepared.get(mesh);
                if (selected) this._scsActivate(mesh, selected);
                continue;
            }`);
  const methods=`
    _scsActivate(mesh, meshToRender) {
${archive?"":`        const internalAbstractMeshDataInfo = mesh._internalAbstractMeshDataInfo;
        const recordsEvaluation = this._renderingManager._recordsEvaluation;
`}${dispatch}
    }
    _scsRecover({filtered: meshes, prepared}) {
${recovery}
    }
    _scsCollect(budget, meshes) {
        let vertices = 0;
${collect}
        const overflow = budget.finishSelection(meshes);
        if (overflow) {
            this._scsRecover(overflow);
        } else {
            this._totalVertices.addCount(vertices, false);
            const list = budget.pendingMeshes, targets = budget.pendingLods;
            for (let i=0; i<list.length; i++) this._scsActivate(list[i], targets[i]);
        }
        ${diagnostic ? "globalThis.selectionHit = overflow ? -1 : budget.pendingMeshes.length;" : ""}
    }
`;
  const live='scsSelectionEnabled && this._engine.isWebGPU && this._engine.compatibilityMode && !this._engine.snapshotRendering && this.activeCamera.name==="follow"';
  const gate=diagnostic==="unit" ? 'globalThis.selectionTrial===true' :
    diagnostic ? 'globalThis.selectionTrial===true && '+live : live;
  // Frozen queues in 9.40 record activation order during the original loop.
  const branch=`        const budget = (${gate}) && ${archive?"":"!this._renderingManager._recordsEvaluation && "}this.getActiveMeshCandidates.scsBudget;
        const inputs = budget && budget.beginSelection();
        if (inputs) {
            try { this._scsCollect(budget, inputs); }
            finally { budget.releaseSelection(); }
        } else {
${code.slice(start,end)}
        }
`;
  const optIn=diagnostic==="unit" ? "" : `const scsSelectionEnabled=${renderGate("fastSelection")};\n`;
  const compiled=optIn+code.slice(0,start).replace(method,methods+method)+branch+code.slice(end);
  return cars?parkingSelection(compiled,diagnostic):compiled;
}

export function sceneFastPlugin(cars=false) {
  let transformed=false;
  return {name:"strahov-scene-fast",apply:"build",enforce:"pre",
    transform(source,id) {
      if (!id.replaceAll("\\","/").endsWith("/@babylonjs/core/scene.pure.js")) return;
      const code=selectionSource(source,false,cars);
      transformed=true;
      return code;
    },
    buildEnd(error) {
      if (!error && !transformed) throw Error("Scene selection adapter was not installed");
    },
  };
}

// The release and local A/B paths share the same source-pinned adapters.
export function renderGate(name) {
  return `typeof location!=="undefined" && (location.origin===${JSON.stringify(RENDER_ORIGIN)} ||
    (["localhost","127.0.0.1","[::1]"].includes(location.hostname) &&
      new URLSearchParams(location.search).getAll(${JSON.stringify(name)}).join(",")==="1"))`;
}

function carGate(diagnostic) {
  if(diagnostic==="unit")return "globalThis.carArm";
  return "scsParkEnabled"+(diagnostic?" && globalThis.carArm":"");
}
const parkFlag=`const scsParkEnabled=${renderGate("fastCars")};\n`;
function splice(source,anchor,replacement) {
  if(source.split(anchor).length!==2)throw Error("Unexpected parking anchor "+anchor);
  return source.replace(anchor,()=>replacement);
}

function parkingSelection(code,diagnostic) {
  const start=code.indexOf("    _scsCollect(budget, meshes) {");
  const end=code.indexOf("    _evaluateActiveMeshes() {",start);
  if(start<0 || end<=start)throw Error("Missing parking selection body");
  let collect=code.slice(start,end);
  collect=splice(collect,"let vertices = 0;",`
    let vertices = 0;
    const park=${carGate(diagnostic)} && !this._preActiveMeshStage.length ? new Map():null;`);
  collect=splice(collect,"const mesh = meshes.data[i];",`
    const mesh = meshes.data[i];
    if(park) {
      const car=mesh._sourceMesh;
      if(car?.metadata?.lod==="budget" && car.metadata.assetId==="campus-hatchback") {
        const n=stageCar(this,budget,mesh,car,park);
        if(n>=0) {
          vertices+=n;
          ${diagnostic?"globalThis.carHits++;":""}
          continue;
        }
      }
    }`);
  collect=splice(collect,"for (let i=0; i<list.length; i++) this._scsActivate(list[i], targets[i]);",`
    for(let i=0;i<list.length;i++) {
      const m=list[i], source=targets[i];
      const slot=park && m._sourceMesh===source && park.get(source);
      if(slot && m._currentLOD===source && source._internalAbstractMeshDataInfo._isActive &&
          !m._edgesRenderer && !source._edgesRenderer && !Object.hasOwn(m,"_activate") && !Object.hasOwn(m,"_postActivate") &&
          (m._getWorldMatrixDeterminant()>=0)===(source._getWorldMatrixDeterminant()>=0)) {
        const visible=slot.instances ??=source._getInstanceDataStorage().visibleInstances?.[this._renderId];
        if(!visible){this._scsActivate(m,source); continue;}
        this._activeMeshes.push(m);
        this.activeCamera._activeMeshes.push(m);
        m._renderId=source._renderId=this._renderId;
        m._internalAbstractMeshDataInfo._actAsRegularMesh=false;
        visible.push(m);
      } else this._scsActivate(m,source);
    }`);
  return parkFlag+"const stageCar=("+stageCar+");\n"+code.slice(0,start)+collect+code.slice(end);
}

export function parkingBuffers(code,diagnostic) {
  const fill="if (!this._instanceDataStorage.manualUpdate && (!instanceDataStorage.isFrozen || needUpdateBuffer)) {";
  const send="instancesBuffer.updateDirectly(instanceStorage.instancesData, 0, instancesCount);";
  code=splice(code,fill,`
    const resource=${carGate(diagnostic)} && this.metadata?.lod==="budget" && this.metadata.assetId==="campus-hatchback" &&
        instancesBuffer?.getBuffer()?.underlyingResource;
    const tracked=resource &&
        engine.isWebGPU && engine.compatibilityMode && !engine.snapshotRendering && !needUpdateBuffer &&
        !instanceDataStorage.isFrozen && !instanceDataStorage.manualUpdate && !this._scene.needsPreviousWorldMatrices &&
        !renderSelf && visibleInstanceCount>0 && !Mesh.INSTANCEDMESH_SORT_TRANSPARENT &&
        !this._scene._isInIntermediateRendering() && engine.currentRenderPassId===this._scene.activeCamera?.renderPassId &&
        floatingOriginOffset.x===0 && floatingOriginOffset.y===0 && floatingOriginOffset.z===0;
    const cached=tracked && parkUploads.get(resource);
    const frame=tracked && this._scene.getFrameId();
    const reuse=cached && cached.frame===frame-1 && cached.count===visibleInstanceCount &&
      canReuseWorlds(visibleInstances,instanceStorage.instancesData,this);
    if(resource && !tracked)parkUploads.delete(resource);
    if(reuse) {
      ${diagnostic?"globalThis.parkReuse++;":""}
      cached.frame=frame;
      instancesCount=visibleInstanceCount;
    } else ${fill}`);
  code=splice(code,send,`if(!reuse) {
      ${send}
      if(tracked) {
        if(cached) {cached.frame=frame;cached.count=instancesCount;}
        else parkUploads.set(resource,{frame,count:instancesCount});
      }
    }`);
  return parkFlag+"const parkUploads=new WeakMap();\nconst canReuseWorlds=("+canReuseWorlds+");\n"+code;
}
