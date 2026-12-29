// Babylon 9.40.0, WGSL. Sdílený buffer efektu může mezi dvěma vazbami
// obsahovat jiný materiál. Pamatujeme jen vstupy povrchu a umístění polí,
// nikdy platnost dřívějšího obsahu GPU, osvětlení ani výsledek minulé kresby.
const surfaces = new WeakMap();
const layouts = new WeakMap();

const fields = [
  ["vReflectivityColor", 4], ["vMetallicReflectanceFactors", 4],
  ["vEmissiveColor", 3], ["vAlbedoColor", 4], ["baseWeight", 1],
  ["baseDiffuseRoughness", 1], ["vLightingIntensity", 4],
  ["vAmbientColor", 3], ["vDebugMode", 2],
];

function block(length) {
  const values = new Float32Array(length);
  return { values, words: new Uint32Array(values.buffer) };
}

// buildUniformLayout vytvoří nový UniformBuffer. Každé rozložení
// ověřit před prvním zápisem, včetně velikostí a mezer za vec3.
function prepareLayout(context, buffer) {
  const locations = buffer._uniformLocations, sizes = buffer._uniformSizes;
  const types = context._leftOverUniformsByName, data = buffer._bufferDataUInt32;
  if (!locations || !sizes || !types || !(data instanceof Uint32Array)) return null;
  const offsets = [], taken = new Set();
  for (const [name, size] of fields) {
    const offset = locations[name];
    const type = size === 1 ? "f32" : "vec" + size + "f";
    if (types[name] !== type || sizes[name] !== size || !Number.isSafeInteger(offset) ||
        offset < 0 || offset + size > data.length || buffer._uniformArraySizes?.[name]) return null;
    for (let i = offset; i < offset + size; i++) {
      if (taken.has(i)) return null;
      taken.add(i);
    }
    offsets.push(offset);
  }
  return { locations, sizes, types, data, offsets, arrays: buffer._uniformArraySizes, live: block(9) };
}

// V normálním Babylonu se při změně rozložení vymění celý buffer.
// Při úpravě za běhu nesmí stará pozice zapsat do sousedního pole.
function matchesLayout(layout) {
  const {locations:l, sizes:s, types:t, offsets:o, arrays:a}=layout;
  return l.vReflectivityColor===o[0] && s.vReflectivityColor===4 && t.vReflectivityColor==="vec4f" &&
    l.vMetallicReflectanceFactors===o[1] && s.vMetallicReflectanceFactors===4 && t.vMetallicReflectanceFactors==="vec4f" &&
    l.vEmissiveColor===o[2] && s.vEmissiveColor===3 && t.vEmissiveColor==="vec3f" &&
    l.vAlbedoColor===o[3] && s.vAlbedoColor===4 && t.vAlbedoColor==="vec4f" &&
    l.baseWeight===o[4] && s.baseWeight===1 && t.baseWeight==="f32" &&
    l.baseDiffuseRoughness===o[5] && s.baseDiffuseRoughness===1 && t.baseDiffuseRoughness==="f32" &&
    l.vLightingIntensity===o[6] && s.vLightingIntensity===4 && t.vLightingIntensity==="vec4f" &&
    l.vAmbientColor===o[7] && s.vAmbientColor===3 && t.vAmbientColor==="vec3f" &&
    l.vDebugMode===o[8] && s.vDebugMode===2 && t.vDebugMode==="vec2f" &&
    !(a && (a.vReflectivityColor || a.vMetallicReflectanceFactors || a.vEmissiveColor ||
      a.vAlbedoColor || a.baseWeight || a.baseDiffuseRoughness || a.vLightingIntensity ||
      a.vAmbientColor || a.vDebugMode));
}

// Na vstupu jsou čísla JS. Object.is zachová i změnu znaménka nuly.
// Při editaci existující Color3 se proto nespoléháme na identitu objektu.
function surfaceData(m, defines, emissive, tmp) {
  let s = surfaces.get(m);
  if (!s) {
    s = { ...block(17), previous: new Float64Array(17), ready: false };
    surfaces.set(m, s);
  }
  const metal = !!defines.METALLICWORKFLOW;
  const r = metal ? m._metallic ?? 1 : m._reflectivityColor.r;
  const g = metal ? m._roughness ?? 1 : m._reflectivityColor.g;
  const b = metal ? m.subSurface?._indexOfRefraction ?? 1.5 : m._reflectivityColor.b;
  const f = metal ? m._metallicReflectanceColor : null;
  const a = m._albedoColor;
  const alpha = !defines.SS_REFRACTION && m.subSurface?._linkRefractionWithTransparency ? 1 : m.alpha;
  const roughness = m._baseDiffuseRoughness || 0;
  const p = s.previous;
  if (!s.ready || s.metal !== metal ||
      !Object.is(p[0],r) || !Object.is(p[1],g) || !Object.is(p[2],b) ||
      (metal ? !Object.is(p[4],f.r) || !Object.is(p[5],f.g) || !Object.is(p[6],f.b) ||
        !Object.is(p[7],m._metallicF0Factor) : !Object.is(p[3],m._microSurface)) ||
      !Object.is(p[8],emissive.r) || !Object.is(p[9],emissive.g) || !Object.is(p[10],emissive.b) ||
      !Object.is(p[11],a.r) || !Object.is(p[12],a.g) || !Object.is(p[13],a.b) ||
      !Object.is(p[14],alpha) || !Object.is(p[15],m._baseWeight) || !Object.is(p[16],roughness)) {
    p[0]=r; p[1]=g; p[2]=b;
    p[3]=metal ? Math.pow((b-1)/(b+1),2) : m._microSurface;
    if (metal) {
      p[4]=f.r; p[5]=f.g; p[6]=f.b; p[7]=m._metallicF0Factor;
    }
    p[8]=emissive.r; p[9]=emissive.g; p[10]=emissive.b;
    p[11]=a.r; p[12]=a.g; p[13]=a.b; p[14]=alpha;
    p[15]=m._baseWeight; p[16]=roughness;
    s.values.set(p);
    s.metal=metal;
    s.ready=true;
  }
  if (metal) {
    tmp.r=r; tmp.g=g; tmp.b=b; tmp.a=p[3];
  }
  return s;
}

function sceneData(m, scene, live) {
  const light=m._lightingInfos, ambient=m._globalAmbientColor;
  light.x=m._directIntensity;
  light.y=m._emissiveIntensity;
  light.z=m._environmentIntensity * scene.environmentIntensity;
  light.w=m._specularIntensity;
  scene.ambientColor.multiplyToRef(m._ambientColor,ambient);
  const a=live.values;
  a[0]=light.x; a[1]=light.y; a[2]=light.z; a[3]=light.w;
  a[4]=ambient.r; a[5]=ambient.g; a[6]=ambient.b;
  a[7]=m.debugLimit; a[8]=m.debugFactor;
  return live.words;
}

function write(dst, at, src, start, size) {
  let changed=0;
  for (let i=0; i<size; i++) {
    if (dst[at+i] !== src[start+i]) {
      dst[at+i]=src[start+i];
      changed=1;
    }
  }
  return changed;
}

export function bindSurface(m, scene, defines, effect, emissive, tmp) {
  const context=effect._pipelineContext;
  const target=context?.uniformBuffer;
  if (!target || effect.shaderLanguage!==1 || !context.engine?.isWebGPU ||
      context._isDisposed || m._uniformBuffer.useUbo || m._uniformBuffer._currentEffect!==effect ||
      target._noUBO || target._dynamic || !target._trackUBOsInFrame || !target._buffer ||
      !Number.isSafeInteger(target._dataGeneration)) return false;

  let layout=layouts.get(target);
  if (!layout || layout.data!==target._bufferDataUInt32 || layout.types!==context._leftOverUniformsByName ||
      layout.locations!==target._uniformLocations || layout.sizes!==target._uniformSizes ||
      layout.arrays!==target._uniformArraySizes) {
    layout=prepareLayout(context,target);
    if (!layout) return false;
    layouts.set(target,layout);
  } else if (!matchesLayout(layout)) return false;
  target._checkNewFrame();
  if (target._createBufferOnWrite) return false;
  const s=surfaceData(m,defines,emissive,tmp);
  const live=sceneData(m,scene,layout.live);
  const w=s.words, d=layout.data, o=layout.offsets;
  // Stejná generace za změněné pole jako v UniformBuffer.updateUniform.
  // O přidělení fyzického slotu a uploadu dál rozhoduje _updateOwnerKeyed.
  const changed=write(d,o[0],w,0,4) + (s.metal ? write(d,o[1],w,4,4) : 0) +
    write(d,o[2],w,8,3) + write(d,o[3],w,11,4) + write(d,o[4],w,15,1) +
    write(d,o[5],w,16,1) + write(d,o[6],live,0,4) + write(d,o[7],live,4,3) +
    write(d,o[8],live,7,2);
  if (changed) {
    target._dataGeneration+=changed;
    target._needSync=true;
  }
  return true;
}
