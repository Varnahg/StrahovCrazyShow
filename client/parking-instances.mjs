// One cost per car source during one synchronous camera evaluation. The
// world matrix belongs to each live part, including a moving wheel pivot.
export function stageCar(scene,budget,mesh,source,sources) {
  const parent=mesh.parent;
  if (!parent || !parent.computeWorldMatrix || mesh.actionManager || source.hasLODLevels || source.billboardMode ||
      mesh._isWorldMatrixFrozen || mesh.billboardMode || mesh._edgesRenderer || source._edgesRenderer ||
      mesh.metadata?.kind!=="vehicle-part" || !mesh.isEnabled() || mesh.scaling.hasAZeroComponent) return -1;
  const proto=Object.getPrototypeOf(mesh);
  if(mesh.getLOD!==proto.getLOD || mesh.computeWorldMatrix!==proto.computeWorldMatrix ||
     mesh._activate!==proto._activate || mesh._preActivate!==proto._preActivate ||
     mesh.isReady!==proto.isReady || mesh.getTotalVertices!==proto.getTotalVertices ||
     mesh._postActivate!==proto._postActivate) return -1;
  const lod=mesh._internalAbstractMeshDataInfo._currentLOD.get(scene.activeCamera);
  if (!lod || mesh.isBlocked) return -1;
  let slot=sources.get(source);
  if (!slot) {
    if (!mesh.isReady()) return -1;
    slot={vertices:mesh.getTotalVertices(),cost:undefined,instances:null};
    sources.set(source,slot);
  }
  const id=scene._renderId;
  if (parent._currentRenderId!==id || parent._isDirty) parent.computeWorldMatrix();
  if (mesh._parentUpdateId===parent._childUpdateId && !mesh._isDirty && mesh._isSynchronized())
    mesh._currentRenderId=id;
  else mesh.computeWorldMatrix();
  lod[0]=mesh._currentLOD=source;
  lod[1]=scene._frameId;
  if(source._internalMeshDataInfo._preActivateId!==id)source._preActivate();
  if (mesh.isVisible && mesh.visibility>0 && (mesh.layerMask & scene.activeCamera.layerMask)!==0 &&
      (scene._skipFrustumClipping || mesh.alwaysSelectAsActiveMesh || mesh.isInFrustum(scene._frustumPlanes))) {
    if(slot.cost===undefined) {
      const before=budget.pendingCost;
      budget.stageVisible(mesh,source);
      slot.cost=budget.pendingCost-before;
    } else {
      budget.pendingCost+=slot.cost;
      budget.pendingMeshes.push(mesh);
      budget.pendingLods.push(source);
    }
  }
  return slot.vertices;
}

// A buffer can be written by another pass. Only trust the prefix of this
// exact resource that was last filled by the standard matrix path.
export function canReuseWorlds(visible,data,owner) {
  for(let i=0;i<visible.length;i++) {
    const m=visible[i];
    if(m._sourceMesh!==owner || m._currentLOD!==owner)return false;
    const world=m.getWorldMatrix().m, offset=i*16;
    for(let j=0;j<16;j++)if(!Object.is(world[j],data[offset+j]))return false;
  }
  return true;
}
