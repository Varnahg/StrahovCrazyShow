import assert from "node:assert/strict";
import {entrySource} from "../frame-cpu/adapt.mjs";
import {paired,verifyCaptures} from "../frame-cpu/analyze.mjs";

export function splice(source,from,to) {
  assert.equal(source.split(from).length,2,"Unexpected scene fixture at "+from);
  return source.replace(from,()=>to);
}

// Only skip candidates whose last synchronized sphere is still current.
// Read the actual planes, never a result from a previous camera.
export function outsideView(mesh,scene) {
  if(scene._skipFrustumClipping || !mesh._boundingInfo || mesh._boundingInfoIsDirty ||
      mesh._boundingInfo.boundingSphere.isInFrustum(scene._frustumPlanes)) return false;
  const tag=mesh.metadata;
  if(!tag || !(tag.assetId==="campus-hatchback" || tag.sourcePack || tag.cadBuilding || tag.sourceTreeModel) ||
      mesh.alwaysSelectAsActiveMesh || mesh.isBlocked || mesh._masterMesh || mesh.actionManager ||
      mesh.cullingStrategy>1 || mesh._isDirty || !mesh.isSynchronized()) return false;
  const source=mesh.sourceMesh ?? mesh;
  return !source.hasLODLevels && !source.delayLoadState && !source.onLODLevelSelection &&
    (mesh!==source || !mesh.hasInstances) && !Object.hasOwn(mesh,"isInFrustum") &&
    !Object.hasOwn(mesh,"getLOD") && !Object.hasOwn(mesh,"computeWorldMatrix");
}

// Fixed experiment only. This set is never an input to a game build.
function upperBound(scene) {
  const outside = new Set(), owner = scene.getActiveMeshCandidates();
  for(let i=0;i<owner.length;i++) {
    const m=owner.data[i], tag=m.metadata;
    if(!tag || !(tag.assetId==="campus-hatchback" || tag.sourcePack ||
      tag.cadBuilding || tag.sourceTreeModel)) continue;
    if(!m.isBlocked && m.isEnabled() && m.isVisible && m.visibility>0 &&
      !m.alwaysSelectAsActiveMesh && !m.actionManager &&
      (m.layerMask & scene.activeCamera.layerMask) && !m.scaling.hasAZeroComponent &&
      !m.getBoundingInfo().isInFrustum(scene.frustumPlanes,m.cullingStrategy)) outside.add(m);
  }
  return outside;
}

export function prepareEntry(source,draw=false,profile=false,order=false,probe=false,full=false) {
  let code=entrySource(source,true);
  if (draw) {
    code=splice(code,"for (const view of views) {",`
      let edited;
      if (proof) globalThis.fastOwners=new Set();
      for (const view of views) {
        if (view.edited) {
          const mesh=[...globalThis.fastOwners].filter(m=>m.metadata?.cadBuilding==="b06")
            .sort((a,b)=>b.getTotalIndices()-a.getTotalIndices())[0];
          check(mesh,"No accelerated CAD owner available");
          edited={mesh,y:mesh.position.y};
          mesh.position.y+=2;
          mesh.computeWorldMatrix(true);
        } else if (edited) {
          edited.mesh.position.y=edited.y;
          edited.mesh.computeWorldMatrix(true);
          edited=null;
        }
        globalThis.fastOwners?.clear();`);
    code=splice(code,"row.captures=captures;",`
        if(edited) {
          check(!globalThis.fastOwners.has(edited.mesh),"Reused a moved CAD part");
          row.edited=edited.mesh.uniqueId;
        }
        row.captures=captures;`);
    code=splice(code,"const readyMs = now()-begin;",`
      if(view.edited) {
        const sky=scene.lights.find(l=>l.name==="sky");
        check(sky,"Missing sky light");
        sky.intensity*=0.4;
        scene.fogDensity*=1.6;
      }
      const readyMs = now()-begin;`);
    code=splice(code,"stopped=true;","stopped=true; globalThis.fastOwners=undefined;");
  }
  if (probe==="bound") {
    code=upperBound+"\n"+code;
    code=splice(code,"const readyMs = now()-begin;","globalThis.omitSet=upperBound(scene); const readyMs = now()-begin;");
    code=splice(code,"row.inventory=inventory(campus);",`
      const observed=upperBound(scene);
      check([...globalThis.omitSet].every(m=>observed.has(m)),"Offscreen set changed");
      globalThis.omitSet=null;
      globalThis.omitArm=false;
      row.inventory=inventory(campus);`);
  }
  const begin=full ? "globalThis.selectionTrial=globalThis.commandArm=globalThis.orderArm=globalThis.arm==='B'; globalThis.selectionHit=globalThis.commandHits=globalThis.orderHits=0;" :
    probe ? "globalThis.selectionTrial=globalThis.commandArm=globalThis.orderArm=true; globalThis.selectionHit=globalThis.commandHits=globalThis.orderHits=globalThis.omitHits=0; globalThis.omitArm=globalThis.arm==='B';" :
    order ? "globalThis.selectionTrial=true; globalThis.selectionHit=0; globalThis.commandHits=0; globalThis.commandArm=true; globalThis.orderHits=0; globalThis.orderArm="+(profile?"true":"globalThis.arm==='B'")+";" :
    profile ? "globalThis.selectionTrial=true; globalThis.selectionHit=0; globalThis.commandHits=0; globalThis.commandArm=true;" :
    draw ? "globalThis.selectionTrial=true; globalThis.selectionHit=0; globalThis.commandHits=0; globalThis.commandArm=globalThis.arm==='B';" :
    "globalThis.selectionTrial=globalThis.arm==='B'; globalThis.selectionHit=0;";
  const end=full ? `
    if(globalThis.arm==="B") {
      const a=globalThis.activation;
      a.attempts++;
      if(globalThis.selectionHit>0 && globalThis.commandHits>0 && globalThis.orderHits>0) a.applied++;
      a.draws=(a.draws??0)+globalThis.commandHits;
      a.sorts=(a.sorts??0)+globalThis.orderHits;
    } else check(!globalThis.selectionHit && !globalThis.commandHits && !globalThis.orderHits,"Unexpected change on baseline");` :
    probe ? `
    check(globalThis.selectionHit>0 && globalThis.commandHits>0 && globalThis.orderHits>0,"Incomplete controls");
    if(globalThis.omitArm){
      const a=globalThis.activation;
      a.attempts++;
      if(globalThis.omitHits>0 ${probe==="bound" ? "&& globalThis.omitHits===globalThis.omitSet.size":""}) a.applied++;
      a.omitted=(a.omitted??0)+globalThis.omitHits;
    }else check(!globalThis.omitHits,"Unexpected omission");` :
    order ? "if (!(globalThis.selectionHit>0 && globalThis.commandHits>0))throw Error('Missing selection or draw'); if(globalThis.orderArm){const a=globalThis.activation;a.attempts++; if(globalThis.orderHits>0)a.applied++; a.sorts=(a.sorts??0)+globalThis.orderHits;} else if(globalThis.orderHits)throw Error('Unexpected sort');" :
    draw ? "if (!(globalThis.selectionHit>0))throw Error('Missing selection'); if (globalThis.commandArm) { const a=globalThis.activation; a.attempts++; if(globalThis.commandHits>0)a.applied++; a.draws=(a.draws??0)+globalThis.commandHits; } else if(globalThis.commandHits) throw Error('Unexpected direct draw');" :
    "if (globalThis.selectionTrial) { const a=globalThis.activation; a.attempts++; if(globalThis.selectionHit>0)a.applied++; } else if(globalThis.selectionHit) throw Error('Unexpected fast selection');";
  for (const phase of ['globalThis.arm="ABBA"[n];','globalThis.arm="ABBABAAB"[Math.floor((i+64)/8)%8];'])
    code=splice(code,phase,phase+begin);
  code=splice(code,"const pixels=await sample.pixels;",end+"const pixels=await sample.pixels;");
  code=splice(code,"previous=start;",end+"previous=start;");
  code=splice(code,"captures.push({signature:","captures.push({vertices:scene.getTotalVertices(),signature:");
  return code;
}

export function assess(data,views,observed) {
  const {result}=data;
  assert(views.length>0,"No camera views");
  assert.equal(result.length,views.length);
  if (Array.isArray(observed)) {
    assert.equal(observed.length,views.length);
    const measurements=result.map((row,i)=>{
      assert.equal(row.frame,views[i].id);
      assert.equal(row.frame,observed[i].frame);
      return {frame:row.frame,...assess({result:[row]},[views[i]],observed[i].native)};
    });
    return {measurements,passed:measurements.every(m=>m.passed)};
  }
  for (const row of result) {
    const calls=row.times ? row.times.length/2 : 2;
    assert.equal(row.activation.attempts,calls);
    assert.equal(row.activation.applied,calls,"Inactive selection");
    assert.equal(row.inventory.groups.packedSources,578);
  }
  if (!observed) {
    const ref=verifyCaptures(result,views);
    for (const [i,view] of views.entries()) if (view.edited) {
      assert(Number.isInteger(result[i].edited));
      assert.notEqual(result[i-1].captures[0].rgba,result[i].captures[0].rgba);
      assert.notEqual(result[i+1].captures[0].rgba,result[i].captures[0].rgba);
    }
    // Both independent baseline captures on the 4334 snapshot, not the
    // older 4326 scene. Require the exact index and draw counts in timing.
    assert.equal(ref.draws,637);
    assert.equal(ref.triangles,285759);
    return {observed:ref,proof:result.map(({frame,activation,captures,inventory})=>{
      const {native,depth,rgba,signature,vertices,budget}=captures[0];
      return {frame,activation,native,depth,rgba,signature,vertices,budget,active:inventory.active,enabled:inventory.enabled};
    })};
  }
  assert.equal(result.length,1);
  const {times}=result[0];
  assert(times.every(t=>t.estimate===observed.triangles));
  assert([512,3072].includes(times.length));
  const orders=paired(times,8,times.length/64,observed);
  return {orders,passed:Object.values(orders).every(({A,B,savedTotal,savedInterval})=>
    savedTotal>=.5 && savedInterval>=.5 && B.fps>A.fps &&
    B.interval.p95<=A.interval.p95*1.05 && B.over100<=A.over100)};
}
