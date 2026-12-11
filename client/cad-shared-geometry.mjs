import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader.js";
import { Geometry } from "@babylonjs/core/Meshes/geometry.js";
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import "@babylonjs/loaders/glTF/index.js";
import { registeredGLTFExtensions, registerGLTFExtension, unregisterGLTFExtension } from "@babylonjs/loaders/glTF/2.0/glTFLoaderExtensionRegistry.js";
import { assetSha256 } from "./asset-sha256.ts";
import { attachLogicalPackedSource, detachPackedSource, logicalPackedSource, registerStaticPackedParts, staticPackedPart } from "./static-packed-ranges.mjs";

const name = "STRAHOV_shared_cad_ranges";
const requests = new Map();
const attributes = { POSITION: ["position","VEC3",3], NORMAL: ["normal","VEC3",3], TEXCOORD_0: ["uv","VEC2",2] };
let serial = 0;
const check = (ok, why) => { if (!ok) throw Error("Packed CAD: " + why); };
const natural = n => Number.isSafeInteger(n) && n >= 0;
const vector = a => Array.isArray(a) && a.length === 3 && a.every(Number.isFinite);

function plan(loader, request) {
  const doc = loader.gltf, layout = doc.extensions?.[name];
  check(layout?.version === 1 && layout.sourceSha256 === request.sourceSha256 &&
    Array.isArray(layout.groups) && layout.groups.length > 0, "missing or mismatched source layout");
  const tagged = new Map();
  const groups = layout.groups.map((spec, ordinal) => {
    check(spec && Object.keys(spec.attributes).sort().join() === "NORMAL,POSITION,TEXCOORD_0", "unsupported vertex attributes");
    const access = Object.entries(attributes).map(([semantic,[kind,type,size]]) => {
      const a = doc.accessors[spec.attributes[semantic]], view = doc.bufferViews[a?.bufferView];
      check(a && view && a.type === type && a.componentType === 5126 && !a.normalized && !a.sparse &&
        natural(a.count) && a.count > 0 && (!view.byteStride || view.byteStride === size * 4), "unsupported vertex layout");
      return { kind, a, size };
    });
    const pos = access[0].a, index = doc.accessors[spec.indices];
    check(vector(pos.min) && vector(pos.max) && access.every(x=>x.a.count===pos.count) &&
      index?.type === "SCALAR" && [5123,5125].includes(index.componentType) && !index.sparse &&
      !index.normalized && natural(index.count) && index.count > 0 && index.count % 3 === 0, "invalid group geometry");
    return { ordinal, spec, access, pos, index, material: undefined, records: [], promise: null };
  });
  for (const node of doc.nodes) {
    if (node.mesh == null) continue;
    const mesh = doc.meshes[node.mesh];
    for (const prim of mesh.primitives) {
      const r = prim.extensions?.[name];
      if (!r) continue;
      const group = groups[r.group], index = doc.accessors[prim.indices];
      for (let parent = node; parent; parent = parent.parent) {
        check(!parent.extras?.doorId && !parent.extras?.role?.startsWith("interior-"), "interactive or interior source");
      }
      check(!tagged.has(prim) && natural(r.group) && group && node.skin == null && !prim.targets &&
        (prim.mode ?? 4) === 4 && natural(prim.material), "incompatible logical primitive");
      check(Object.keys(prim.attributes).length === group.access.length &&
        Object.keys(attributes).every(key=>prim.attributes[key]===group.spec.attributes[key]), "different vertex accessors");
      check(natural(r.vertexStart) && natural(r.vertexCount) && r.vertexCount > 0 &&
        r.vertexStart + r.vertexCount <= group.pos.count && natural(r.indexStart) && natural(r.indexCount) &&
        r.indexCount > 0 && r.indexCount % 3 === 0 && r.indexStart + r.indexCount <= group.index.count &&
        vector(r.min) && vector(r.max) && r.min.every((x,i)=>x<=r.max[i]), "invalid logical range or bounds");
      const stride = group.index.componentType === 5123 ? 2 : 4;
      check(index && index.type === "SCALAR" && !index.sparse && !index.normalized && index.bufferView === group.index.bufferView &&
        index.componentType === group.index.componentType && index.count === r.indexCount &&
        (index.byteOffset ?? 0) === (group.index.byteOffset ?? 0) + r.indexStart * stride,
        "logical accessor does not reference its packed interval");
      group.material ??= prim.material;
      check(group.material === prim.material, "different materials in group");
      const entry = { r, group, source: null };
      tagged.set(prim, entry);
      group.records.push(entry);
    }
  }
  for (const g of groups) {
    g.records.sort((a,b)=>a.r.indexStart-b.r.indexStart);
    let indices = 0, vertices = 0;
    for (const { r } of g.records) {
      check(r.indexStart === indices && r.vertexStart === vertices, "overlapping or missing ranges");
      indices += r.indexCount; vertices += r.vertexCount;
    }
    check(indices === g.index.count && vertices === g.pos.count, "group was not fully described");
  }
  return { groups, tagged };
}

async function createGeometry(loader, group, request) {
  const { pos, index, access } = group;
  const jobs = access.map(async ({ a, kind })=>loader._loadVertexAccessorAsync("/accessors/"+a.index,a,kind));
  const results = await Promise.allSettled([...jobs, Promise.resolve().then(() =>
    loader._loadIndicesAccessorAsync("/accessors/"+index.index, index))]);
  const indexResult = results.pop();
  const failure = [...results, indexResult].find(r => r.status === "rejected");
  if (failure || request.failed) {
    for (const result of results) if (result.status === "fulfilled") result.value.dispose();
    throw failure?.reason ?? Error("Packed CAD: inactive loader");
  }
  const geo = new Geometry("shared-cad-"+group.ordinal, request.scene);
  request.geometries.add(geo);
  geo._boundingInfo = new BoundingInfo(Vector3.FromArray(pos.min),Vector3.FromArray(pos.max));
  geo.useBoundingInfoFromGeometry = true;
  // Setting position first with the exported bounds bypasses Babylon's full
  // vertex scan. Native accessor loads retain the original typed buffer views.
  let i = 0;
  try {
    for (; i < results.length; i++) geo.setVerticesBuffer(results[i].value, access[i].a.count);
    geo.setIndices(indexResult.value, pos.count, false);
  } catch (error) {
    for (; i < results.length; i++) {
      const vb = results[i].value;
      if (geo.getVertexBuffer(vb.getKind()) !== vb) vb.dispose();
    }
    throw error;
  }
  return geo;
}

function factory(loader) {
  const request = requests.get(loader.parent.extensionOptions[name]?.request);
  if (!request || request.scene !== loader.babylonScene) return { name, enabled: false };
  const { groups, tagged } = plan(loader,request);
  return { name, enabled: true,
    _loadVertexDataAsync(_context, primitive, mesh) {
      const entry = tagged.get(primitive);
      if (!entry) return null;
      check(!entry.source,"unexpected instanced logical source");
      entry.source = mesh;
      const group = entry.group;
      if (!group.promise) {
        group.promise = createGeometry(loader,group,request);
        request.jobs.push(group.promise);
      }
      return group.promise;
    },
    onReady() {
      // Stock glTF has now applied the shared Geometry to every original Mesh.
      // Its automatically created global submesh and bounds are not per-owner.
      for (const group of groups) {
        let shared;
        for (const { source, r } of group.records) {
          check(source && source.geometry && !source.isDisposed(), "missing loaded source");
          shared ??= source.geometry;
          check(source.geometry === shared,"duplicated group geometry");
          attachLogicalPackedSource(source,r,{family:"cad",group:group.ordinal});
          request.count++;
        }
      }
      check(request.count === tagged.size && request.count > 0,"incomplete logical mesh restore");
    },
  };
}

export function canLoadPackedCad(scene) {
  const engine = scene.getEngine(), registered = registeredGLTFExtensions.get(name);
  return engine.isWebGPU === true && typeof engine.compatibilityMode === "boolean" && engine.snapshotRendering === false &&
    (!registered || registered.factory === factory);
}

export async function loadPackedCadContainer(scene, bytes, { packedSha256, sourceSha256, signal }) {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  check(/^[a-f0-9]{64}$/.test(packedSha256) && /^[a-f0-9]{64}$/.test(sourceSha256) &&
    await assetSha256(input, signal) === packedSha256, "asset pin failed");
  check(!signal?.aborted && !scene.isDisposed, "inactive loader");
  const previous = registeredGLTFExtensions.get(name);
  check(!previous || previous.factory === factory,"another loader owns the extension");
  if (!previous) registerGLTFExtension(name,true,factory);
  const id = ++serial, request = { scene, sourceSha256, count: 0, failed: false, jobs: [], geometries: new Set() };
  requests.set(id,request);
  let container;
  try {
    container = await LoadAssetContainerAsync(input,scene,{ pluginExtension: ".glb",
      pluginOptions: { gltf: { extensionOptions: { [name]: { enabled:true,request:id } } } } });
    // The native glTF loader owns untagged doors, materials and textures too.
    // Once import starts, let it finish assembling their AssetContainer before
    // rejecting cancellation. Nothing is added to the scene before this check.
    check(!signal?.aborted && !scene.isDisposed, "inactive loader");
    check(request.count && request.geometries.size > 0 && [...request.geometries].every(geo=>
      container.geometries.filter(x=>x===geo).length===1), "missing or duplicated physical allocation in container");
    for (const target of [...container.meshes,...container.materials])
      target.metadata = { ...target.metadata, cadPackedAssetSha256:packedSha256, cadPackedSourceSha256:sourceSha256 };
    return container;
  } catch (error) {
    request.failed = true;
    await Promise.allSettled(request.jobs);
    container?.dispose();
    for (const geo of request.geometries) {
      if (geo.isDisposed()) continue;
      for (const mesh of geo.meshes.slice()) if (!mesh.isDisposed()) mesh.dispose(false,false);
      if (!geo.isDisposed()) geo.dispose();
    }
    throw error;
  } finally {
    requests.delete(id);
    if (!requests.size && registeredGLTFExtensions.get(name)?.factory === factory) unregisterGLTFExtension(name);
  }
}

export function logicalCadSource(mesh) {
  return staticPackedPart(mesh)?.family === "cad" ? logicalPackedSource(mesh) : null;
}
export function detachPackedCadSource(mesh) {
  return staticPackedPart(mesh)?.family === "cad" && detachPackedSource(mesh);
}

/** Called only after the CAD loader has validated, placed and classified the
 * sources and installed its door and interior visibility controllers. */
export function registerPackedCadSources(scene, meshes, state) {
  const records = [];
  for (const mesh of meshes) {
    const part = staticPackedPart(mesh);
    if (part?.family !== "cad") continue;
    check(mesh.metadata?.cadBuilding === "b06" && !mesh.metadata.cadDoorBatch && !mesh.metadata.cadEntrySlice,
      "ineligible CAD source in packed groups");
    records.push(part);
  }
  return registerStaticPackedParts(scene, records, state);
}
