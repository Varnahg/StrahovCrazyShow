import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { buildArchitectureReality as releasedBuild } from "../client/architecture-reality";
import type { PackedRegistration } from "../client/static-packed-ranges.mjs";
import type { Building } from "../shared/types";

type ArchiveBuilder = (context: Parameters<typeof releasedBuild>[0] & {sharedFarFacades?: boolean}) =>
  ReturnType<typeof releasedBuild> & {farFacadeRanges?: (PackedRegistration & {setEnabled(enabled: boolean): void}) | null};

// Import the real released builder above, then evaluate a second module with
// the identical source transform used by the isolated Vite GPU experiment.
const qa = await import(new URL("./fixtures/webgpu-campus/facade-world-hook.mjs",import.meta.url).href) as {
  transformFarFacadeModule(path: string, source: string): string | null;
};
const producerUrl = new URL("../client/architecture-reality.ts?archived-facades",import.meta.url);
const selectorUrl = new URL("../client/static-packed-ranges.mjs",import.meta.url);
const targets = new Set([fileURLToPath(producerUrl),fileURLToPath(selectorUrl)]);
const loaded = new Set<string>();
const hook = registerHooks({ load(url,context,next) {
  if (!url.startsWith("file:")) return next(url,context);
  const path=fileURLToPath(url);
  if (!targets.has(path)) return next(url,context);
  const transformed=qa.transformFarFacadeModule(path,readFileSync(path,"utf8"));
  assert.ok(transformed,"the archived GPU transform must cover both original source modules");
  loaded.add(path);
  const source=path.endsWith(".ts") ? ts.transpileModule(transformed,{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,useDefineForClassFields:false},
  }).outputText : transformed;
  return {format:"module",source,shortCircuit:true};
}});
let archivedBuild: ArchiveBuilder;
let ranges: typeof import("../client/static-packed-ranges.mjs");
let cad: typeof import("../client/cad-shared-geometry.mjs");
try {
  archivedBuild=(await import(producerUrl.href)).buildArchitectureReality;
  ranges=await import("../client/static-packed-ranges.mjs");
  cad=await import("../client/cad-shared-geometry.mjs");
  assert.deepEqual(loaded,targets);
} finally { hook.deregister(); }
const {logicalPackedSource,packedRangeSelectors}=ranges;
const {logicalCadSource}=cad;

const buildings: Building[] = [0,1,2].map(i => {
  const x = 200 * i + 0.123456789;
  return {id: "far-fixture-" + i,name: "test building",source: "test",height: 7,
    points: [[x,0],[x+12,0],[x+12,11],[x,11],[x,0]]};
});
class Driver extends NullEngine {
  gpu = true;
  override get isWebGPU() { return this.gpu; }
}
function setup(t: TestContext, archived: boolean,
  options: {gpu?: boolean; cm?: boolean; snapshot?: boolean; authoredDetail?: "near"} = {}) {
  const engine = new Driver();
  engine.gpu = options.gpu ?? true;
  Object.defineProperties(engine,{compatibilityMode:{value:options.cm ?? true},snapshotRendering:{value:options.snapshot ?? false}});
  const scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const camera = new FreeCamera("camera",new Vector3(1,1,12),scene);
  const build: ArchiveBuilder = archived ? archivedBuild : releasedBuild;
  // Even if an untyped caller supplies the former flag, the real client's
  // ordinary Mesh and Geometry remain independent on compatible WebGPU.
  const architecture = build({scene,buildings,sharedFarFacades:true,authoredDetail:options.authoredDetail});
  t.after(()=>{architecture.dispose();scene.dispose();engine.dispose();});
  return {engine,scene,camera,architecture,meshes:scene.meshes.filter((m):m is Mesh=>m instanceof Mesh)};
}

test("distant palette pack keeps original mesh IDs, local source bytes, bounds, pivots and native near/far switch", t => {
  const original = setup(t,false), packed = setup(t,true), reg = packed.architecture.farFacadeRanges;
  assert.ok(reg);
  assert.ok(!original.architecture.farFacadeRanges);
  const signature = (meshes: Mesh[]) => meshes.map(mesh=>[mesh.name, mesh.uniqueId-meshes[0].uniqueId]);
  assert.deepEqual(signature(packed.meshes),signature(original.meshes));
  assert.deepEqual(packed.architecture.metrics,original.architecture.metrics);
  assert.equal(reg.sources.size,buildings.length * 3);
  assert.equal(reg.packed.size,3);
  assert.equal(reg.stats.additionalGeometryBytes,0);
  assert.equal(reg.stats.holders,0);
  assert.equal(original.scene.geometries.length - packed.scene.geometries.length,reg.sources.size-3);
  let vertexBytes=0,indexBytes=0;
  for (let i=0; i<packed.meshes.length; i++) {
    const mesh=packed.meshes[i], ref=original.meshes[i], src=logicalPackedSource(mesh);
    assert.equal(mesh.metadata.sourceId,ref.metadata.sourceId);
    assert.equal(mesh.parent?.name,ref.parent?.name);
    assert.equal(mesh.material?.name,ref.material?.name);
    assert.equal(mesh.isEnabled(),ref.isEnabled());
    assert.deepEqual(Array.from(mesh.getWorldMatrix().m),Array.from(ref.getWorldMatrix().m));
    assert.deepEqual(mesh.getBoundingInfo().minimum.asArray(),ref.getBoundingInfo().minimum.asArray());
    assert.deepEqual(mesh.getBoundingInfo().maximum.asArray(),ref.getBoundingInfo().maximum.asArray());
    if (!src) {
      assert.equal(mesh.geometry!.meshes.length,1);
      assert.equal(mesh.getTotalIndices(),ref.getTotalIndices());
      continue;
    }
    assert.equal(src.family,"far-facade");
    assert.ok(src.role && ["plaster","base","sill"].includes(src.role));
    assert.equal(mesh.metadata.lod,"far");
    assert.equal(mesh.metadata.cadPackedRange,undefined);
    assert.ok(!logicalCadSource(mesh));
    assert.deepEqual(src.sub.getBoundingInfo().minimum.asArray(),ref.getBoundingInfo().minimum.asArray());
    for (const kind of ref.getVerticesDataKinds()) {
      const expected=new Float32Array(ref.getVerticesData(kind)!);
      assert.deepEqual(src.vertexData(kind),expected);
      vertexBytes += expected.byteLength;
    }
    assert.deepEqual(Array.from(src.groupIndices,n=>n-src.baseVertex),Array.from(ref.getIndices()!));
    indexBytes+=src.count*2;
    assert.equal(mesh.metadata.staticPackedRange.indexCount,ref.getTotalIndices());
  }
  assert.equal(reg.stats.sourceVertexBytes,vertexBytes);
  assert.equal(reg.stats.sourceIndexBytes,indexBytes);
  const update=(x:number)=>{for(const v of [original,packed])v.architecture.update({x,z:0},"low");};
  for (const x of [0,400,10000]) {
    update(x);
    assert.deepEqual(packed.meshes.map(m=>m.isEnabled()),original.meshes.map(m=>m.isEnabled()));
  }
  const siblings=[...reg.packed.values()][0];
  const mesh=siblings[0].source, sibling=siblings[1].source, unaffected=sibling.getBoundingInfo().boundingBox.minimumWorld.clone();
  const root=packed.architecture.assetRoots[0];
  root.position.y+=3;root.computeWorldMatrix(true);mesh.computeWorldMatrix(true);
  const old=original.meshes.find(m=>m.name===mesh.name)!;
  assert.equal(mesh.getBoundingInfo().boundingBox.minimumWorld.y,old.getBoundingInfo().boundingBox.minimumWorld.y+3);
  assert.deepEqual(sibling.getBoundingInfo().boundingBox.minimumWorld,unaffected);
  const before=mesh.getBoundingInfo();
  const exactMin=before.minimum.asArray(), exactMax=before.maximum.asArray();
  const worldMin=before.boundingBox.minimumWorld.asArray();
  assert.notEqual(exactMin[0],Math.fround(exactMin[0]),"this building exercises original double precision");
  const expectOriginalBounds=()=>{
    assert.deepEqual(mesh.geometry!.extend!.minimum.asArray(),exactMin);
    assert.deepEqual(mesh.geometry!.extend!.maximum.asArray(),exactMax);
    assert.deepEqual(mesh.getBoundingInfo().minimum.asArray(),exactMin);
    assert.deepEqual(mesh.getBoundingInfo().boundingBox.minimumWorld.asArray(),worldMin);
    assert.deepEqual(mesh.subMeshes[0].getBoundingInfo().maximum.asArray(),exactMax);
  };
  mesh.makeGeometryUnique();
  expectOriginalBounds();
  const uvs=mesh.getVerticesData("uv")!.slice();
  uvs[0]+=0.25;mesh.updateVerticesData("uv",uvs,true);
  expectOriginalBounds();
  const moved=Float32Array.from(mesh.getVerticesData("position")!);
  for (let j=0;j<moved.length;j+=3) moved[j]+=16;
  mesh.updateVerticesData("position",moved,true);
  assert.equal(mesh.getBoundingInfo().minimum.x,Math.min(...moved.filter((_,j)=>j%3===0)));
  assert.equal(mesh.subMeshes[0].getBoundingInfo().maximum.x,Math.max(...moved.filter((_,j)=>j%3===0)));
  assert.deepEqual(sibling.getBoundingInfo().boundingBox.minimumWorld,unaffected);
  assert.ok(!logicalPackedSource(mesh));
  assert.equal(mesh.metadata.staticPackedRange,undefined);
  assert.equal(reg.sources.size,8);
  assert.deepEqual(Array.from(mesh.getIndices()!),Array.from(old.getIndices()!));
  assert.ok(logicalPackedSource(sibling));
  packed.architecture.dispose();
  assert.equal(reg.sources.size,0);
  assert.equal(packed.scene.geometries.length,0);
});

test("public subdivision and vertex welding operate on the owner's original index interval",t=>{
  const original=setup(t,false), packed=setup(t,true), reg=packed.architecture.farFacadeRanges!;
  const group=[...reg.packed.values()][0];
  const [first, middle, third]=group.map(part=>part.source);
  const sibling=logicalPackedSource(third)!;
  const siblingIndices=sibling.groupIndices.slice(), siblingPositions=sibling.vertexData("position")!.slice();
  const siblingBounds=third.getBoundingInfo().minimum.asArray();
  const reference=(mesh:Mesh)=>original.meshes.find(ref=>ref.name===mesh.name)!;
  const ref=reference(middle);
  const localCount=ref.getTotalIndices();
  middle.subdivide(2);
  ref.subdivide(2);
  assert.equal(middle.getTotalIndices(),localCount);
  assert.ok(!logicalPackedSource(middle));
  assert.equal(middle.subMeshes.reduce((count,sub)=>count+sub.indexCount,0),localCount);
  assert.deepEqual(middle.subMeshes.map(s=>[s.indexStart,s.indexCount]),ref.subMeshes.map(s=>[s.indexStart,s.indexCount]));
  assert.deepEqual(Array.from(middle.getIndices()!),Array.from(ref.getIndices()!));
  const welded=reference(first);
  // Welding keys use the exact JS coordinate strings. Its native local
  // reference must see the same float32 positions that this owner stores.
  welded.setVerticesData("position",new Float32Array(welded.getVerticesData("position")!),true);
  first.forceSharedVertices();
  welded.forceSharedVertices();
  assert.ok(!logicalPackedSource(first));
  assert.equal(first.getTotalVertices(),welded.getTotalVertices());
  assert.deepEqual(Array.from(first.getIndices()!),Array.from(welded.getIndices()!));
  assert.deepEqual(new Float32Array(first.getVerticesData("position")!),new Float32Array(welded.getVerticesData("position")!));
  assert.equal(reg.sources.size,reg.stats.packedSources-2);
  assert.ok(third.geometry===sibling.geometry);
  assert.deepEqual(sibling.groupIndices,siblingIndices);
  assert.deepEqual(sibling.vertexData("position"),siblingPositions);
  assert.deepEqual(third.getBoundingInfo().minimum.asArray(),siblingBounds);
});

test("only hot visible neighbours of the same original Standard material and compatible lights join",t=>{
  const {engine,scene,camera,architecture} = setup(t,true);
  const reg=architecture.farFacadeRanges!;
  const group=[...reg.packed.values()].find(parts=>logicalPackedSource(parts[0].source)?.role==="sill")!;
  const list=group.map(part=>part.sub);
  const ground=(_list:Readonly<typeof list>,first:number)=>first;
  const {select}=packedRangeSelectors(scene,Object.assign(()=>0,{getIndexedRangeEnd:ground}));
  scene.activeCamera=camera;
  engine.currentRenderPassId=camera.renderPassId;
  assert.equal(select(list,0),0);
  let dirty=false;
  const effect={shaderLanguage:ShaderLanguage.WGSL,isReady:()=>true};
  const wrappers=list.map((sub,i)=>{
    const defines={get isDirty(){return i===1 && dirty;}};
    const wrapper={_wasPreviouslyReady:true,effect,setEffect() {},defines};
    t.mock.method(sub,"_getDrawWrapper",()=>wrapper);
    return ()=>{wrapper.defines=defines;};
  });
  const warm=()=>wrappers.forEach(restore=>restore());
  assert.equal(select(list,0),2);
  assert.equal(select([list[0],list[2]],0),0);
  dirty=true;assert.equal(select(list,0),0);dirty=false;
  const middle=group[1].source, material=middle.material;
  middle.material=new StandardMaterial("foreign Standard",scene);warm();
  assert.equal(select(list,0),0);
  const alternate=middle.material;
  for (const p of group) p.source.material=alternate;
  warm();
  assert.equal(select(list,0),0);
  for (const p of group) p.source.material=material;
  warm();assert.equal(select(list,0),2);
  middle.receiveShadows=!middle.receiveShadows;assert.equal(select(list,0),0);middle.receiveShadows=!middle.receiveShadows;
  const otherLight=t.mock.getter(middle,"lightSources",()=>[{}]);
  assert.equal(select(list,0),0);otherLight.mock.restore();
  const callback=middle.onBeforeRenderObservable.add(()=>{});
  assert.equal(select(list,0),0);middle.onBeforeRenderObservable.remove(callback);
  const root=architecture.assetRoots[1];
  root.position.y+=3;root.computeWorldMatrix(true);middle.computeWorldMatrix(true);
  assert.equal(select(list,0),0);
  root.position.y-=3;root.computeWorldMatrix(true);middle.computeWorldMatrix(true);
  assert.equal(select(list,0),2);
  engine.currentRenderPassId++;assert.equal(select(list,0),0);engine.currentRenderPassId=camera.renderPassId;
  reg.setEnabled(false);assert.equal(select(list,0),0);reg.setEnabled(true);assert.equal(select(list,0),2);
  middle.setEnabled(false);assert.equal(select(list,0),0);
});

test("ordinary authoring, WebGL, fast WebGPU and snapshot keep separate physical facade geometry",t=>{
  for(const options of [{gpu:false},{cm:false},{snapshot:true},{authoredDetail:"near" as const}]) {
    const {architecture,meshes}=setup(t,true,options);
    assert.ok(!architecture.farFacadeRanges);
    assert.ok(meshes.every(m=>!logicalPackedSource(m) && m.geometry!.meshes.length===1));
  }
});
