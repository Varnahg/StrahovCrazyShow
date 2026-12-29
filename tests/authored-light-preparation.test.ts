import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder";
import "@babylonjs/core/Meshes/instancedMesh";
import "@babylonjs/core/Meshes/thinInstanceMesh";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial";
import type { Material } from "@babylonjs/core/Materials/material";
import { Skeleton } from "@babylonjs/core/Bones/skeleton";
import { MorphTargetManager } from "@babylonjs/core/Morph/morphTargetManager";
import { BakedVertexAnimationManager } from "@babylonjs/core/BakedVertexAnimation/bakedVertexAnimationManager";
import { PointLight } from "@babylonjs/core/Lights/pointLight";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer";
import { AuthoredLightPreparation } from "../client/authored-light-preparation";

function fixture(t: TestContext) {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const camera = new FreeCamera("camera", new Vector3(0, 1, -5), scene);
  scene.activeCamera = camera;
  const helpers: AuthoredLightPreparation[] = [];
  const glass = new StandardMaterial("arbitrary label", scene);
  glass.metadata = { exteriorOnlyGlass: true };
  const outdoor = new PBRMaterial("unrelated label", scene);
  outdoor.metadata = { sourcePack: "outdoor-artifacts" };
  const box = (material: Material = glass, pack = "architecture-reality") => {
    const mesh = CreateBox("unrelated mesh label", {}, scene);
    mesh.material = material;
    mesh.metadata = { sourcePack: pack };
    mesh.computeWorldMatrix(true);
    return mesh;
  };
  const helper = () => {
    const value = new AuthoredLightPreparation(scene);
    helpers.push(value);
    return value;
  };
  t.after(() => {
    try { for (const value of helpers) value.dispose(); }
    finally { scene.dispose(); engine.dispose(); }
  });
  return { engine, scene, camera, glass, outdoor, box, helper };
}

test("spawn covers the orbit and real nearby instances, releases only its own flags", t => {
  const { box, camera, helper } = fixture(t);
  camera.maxZ = 54;
  const paint = box(), tree = box(), facade = box(), old = box();
  paint.metadata = { roadPaint: true };
  paint.position.x = 59.4; // edge of a one-metre box, orbit radius 5
  tree.metadata = { sourceTreeModel: "real" };
  tree.position.x = 63;
  const instance = tree.createInstance("nearby");
  instance.metadata = tree.metadata;
  instance.position.set(1, 0, 0);
  facade.metadata = { templateBlock: 6 };
  old.alwaysSelectAsActiveMesh = true;
  const disabled = box(), hidden = box(), masked = box(), corner = box(), unknown = box();
  disabled.setEnabled(false);
  hidden.isVisible = false;
  masked.layerMask = 0;
  corner.position.set(50, 0, 45);
  unknown.metadata = {};
  const owner = helper();
  const release = owner.beginSpawn({ x: 0, z: 0 });
  for (const mesh of [paint, instance, facade, old]) assert.equal(mesh.alwaysSelectAsActiveMesh, true);
  for (const mesh of [tree, disabled, hidden, masked, corner, unknown]) assert.equal(mesh.alwaysSelectAsActiveMesh, false);
  facade.dispose();
  const retry = owner.beginSpawn({ x: 0, z: 0 });
  release();
  assert.equal(paint.alwaysSelectAsActiveMesh, true);
  retry();
  assert.equal(paint.alwaysSelectAsActiveMesh, false);
  assert.equal(instance.alwaysSelectAsActiveMesh, false);
  assert.equal(old.alwaysSelectAsActiveMesh, true);
});

test("a failed CAD sample restores prior selection and releases temporary drawing resources", t => {
  const {scene,box,helper}=fixture(t);
  t.mock.method(AuthoredLightPreparation,"supportsSpawn",()=>true);
  const beam=new PointLight("vehicle",Vector3.Zero(),scene);
  beam.metadata={simulatedVehicleLight:true};
  beam.shadowEnabled=false;
  const nearby=box();
  const surface=(name:string)=>{
    const material=new PBRMaterial("B6 / "+name,scene);
    material.metadata={buildingId:"b06"};
    const mesh=box(material);
    mesh.metadata={cadBuilding:"b06"};
    mesh.setEnabled(false);
    return mesh;
  };
  const facade=surface("b6_facade_ivory"),ceramic=surface("b6_ceramic");
  const count=scene.meshes.length;
  const owner=helper();
  const fault=t.mock.method(ceramic.geometry!,"applyToMesh",()=>{throw Error("released buffer");});
  assert.throws(()=>owner.beginSpawn({x:0,z:0}),/released buffer/);
  assert.equal(nearby.alwaysSelectAsActiveMesh,false);
  assert.equal(scene.meshes.length,count);
  assert.equal(facade.geometry?.meshes.length,1);
  assert(!facade.isEnabled() && !ceramic.isEnabled());
  fault.mock.restore();
  owner.beginSpawn({x:0,z:0});
  assert.equal(owner.selection.nightSamples,2);
  owner.dispose();
  assert.equal(scene.meshes.length,count);
});

test("night samples never enable the hidden CAD owner or modify its index range", t => {
  const {scene,box,helper}=fixture(t);
  const beam=new PointLight("vehicle",Vector3.Zero(),scene);
  beam.metadata={simulatedVehicleLight:true};
  beam.shadowEnabled=false;
  const mat=new PBRMaterial("B6 / b6_ceramic",scene);
  mat.metadata={buildingId:"b06"};
  const source=box(mat);
  source.metadata={cadBuilding:"b06"};
  source.setEnabled(false);
  const count=scene.meshes.length, indices=source.subMeshes[0].indexCount;
  const owner=helper();
  const begin=()=>owner.beginSpawn({x:0,z:0});
  begin()();
  assert.equal(owner.selection.nightSamples,0);
  t.mock.method(AuthoredLightPreparation,"supportsSpawn",()=>true);
  beam.setEnabled(false);
  begin()();
  assert.equal(owner.selection.nightSamples,0);
  beam.setEnabled(true);
  const stop=begin();
  assert.equal(owner.selection.nightSamples,1);
  const sample=scene.meshes.find(m=>m.metadata?.nightPreparation) as Mesh;
  assert.equal(sample.material,mat);
  assert.equal(sample.geometry,source.geometry);
  assert.equal(sample.subMeshes[0].indexCount,3);
  assert.equal(source.subMeshes[0].indexCount,indices);
  assert(!source.isEnabled() && sample.alwaysSelectAsActiveMesh);
  const next=begin();
  assert(sample.isDisposed());
  stop();
  assert.equal(scene.meshes.length,count+1);
  next();
  assert.equal(scene.meshes.length,count);
  assert.equal(source.geometry?.meshes.length,1);
  assert(!source.isEnabled());
  assert.equal(source.subMeshes[0].indexCount,indices);
  assert(scene.materials.includes(mat));
});

test("vehicle preparation borrows only the enabled near shop frame in the speed view", t => {
  const {scene, box, helper} = fixture(t);
  const metal = new StandardMaterial("reality entrance galvanized frame", scene);
  const painted = new StandardMaterial("reality Potraviny painted east wall", scene);
  const frame = box(metal), duplicate = box(metal), other = box(metal), far = box(metal);
  const disabled = box(metal), wall = box(painted), owner = helper();
  const all = [frame, duplicate, other, far, disabled, wall];
  for (const mesh of all) {
    mesh.metadata.assetKey = "building:osm:way:7645350";
    mesh.metadata.lod = "near";
  }
  other.metadata.assetKey = "building:osm:way:8111356";
  far.metadata.lod = "far";
  disabled.setEnabled(false);
  const selected = () => all.filter(m => m.alwaysSelectAsActiveMesh);
  owner.begin(true);
  assert.deepEqual(selected(), []);
  t.mock.method(AuthoredLightPreparation, "supportsSpawn", () => true);
  owner.begin();
  assert.deepEqual(selected(), []);
  const previous = owner.begin(true);
  assert.deepEqual(selected(), [frame]);
  const release = owner.begin(true);
  previous();
  assert.deepEqual(selected(), [frame]);
  release();
  assert.deepEqual(selected(), []);
  assert(!disabled.isEnabled() && scene.materials.includes(metal));
});

test("fir preparation uses an actual instance with a bounded lifetime", t=>{
  const {scene,box,helper}=fixture(t);
  t.mock.method(AuthoredLightPreparation,"supportsSpawn",()=>true);
  const beam=new PointLight("vehicle",Vector3.Zero(),scene);
  beam.metadata={simulatedVehicleLight:true};
  beam.shadowEnabled=false;
  const needles=new PBRMaterial("fir",scene);
  needles.metadata={materialKey:"fir_tree_01"};
  const tree=box(needles);
  tree.isVisible=false;
  const held=tree.createInstance("dormant");
  held.metadata={sourceTreeModel:"fir",treeRole:"foliage"};
  held.setEnabled(false);
  const owner=helper();
  owner.beginSpawn({x:0,z:0});
  assert.equal(owner.selection.nightSamples,1);
  assert.equal(tree.instances.length,2);
  assert(!held.isEnabled());
  owner.dispose();
  assert.deepEqual(tree.instances,[held]);
  assert(!held.isEnabled());
});

test("only untextured mapped lines can warm beyond the ordinary orbit", t => {
  const { box, scene, camera, helper } = fixture(t);
  camera.maxZ = 54;
  const line = box(new PBRMaterial("unrelated line", scene));
  const stencil = new PBRMaterial("bike", scene);
  stencil.albedoTexture = new Texture(null, scene);
  const bike = box(stencil), other = box();
  for (const mesh of [line, bike, other]) {
    mesh.metadata = { roadPaint: true };
    mesh.position.x = 228;
  }
  const stop = helper().beginSpawn({ x: 0, z: 0 });
  assert.equal(line.alwaysSelectAsActiveMesh, true);
  assert.equal(bike.alwaysSelectAsActiveMesh, false);
  assert.equal(other.alwaysSelectAsActiveMesh, false);
  stop();
  assert.equal(line.alwaysSelectAsActiveMesh, false);
});

test("spawn rolls back partial selection when a world transform fails", t => {
  const { box, helper } = fixture(t);
  const good = box(), bad = box();
  const owner = helper();
  const mock = t.mock.method(bad, "computeWorldMatrix", () => { throw Error("transform"); });
  assert.throws(() => owner.beginSpawn({ x: 0, z: 0 }), /transform/);
  mock.mock.restore();
  assert.equal(good.alwaysSelectAsActiveMesh, false);
});

test("selection uses real source/material metadata and leaves resources and unrelated flags intact", t => {
  const f = fixture(t), glass = f.box(), outdoor = f.box(f.outdoor, "outdoor-artifacts");
  const unrelated = f.box(); unrelated.metadata = { sourcePack: "elsewhere" };
  const transparent = new StandardMaterial("reality glass 0 0", f.scene);
  transparent.metadata = { block: 6, exteriorOnlyGlass: false };
  const roomGlass = f.box(transparent);
  const wrongOutdoor = f.box(f.glass, "outdoor-artifacts");
  const resources = [f.scene.meshes.length, f.scene.materials.length, f.scene.geometries.length];
  const helper = f.helper(), stop = helper.begin();
  assert.equal(helper.selection.selected, 2);
  assert.equal(glass.alwaysSelectAsActiveMesh, true);
  assert.equal(outdoor.alwaysSelectAsActiveMesh, true);
  for (const mesh of [unrelated, roomGlass, wrongOutdoor]) assert.equal(mesh.alwaysSelectAsActiveMesh, false);
  assert.deepEqual([f.scene.meshes.length, f.scene.materials.length, f.scene.geometries.length], resources);
  stop();
  assert.equal(glass.alwaysSelectAsActiveMesh, false);
  assert.equal(outdoor.alwaysSelectAsActiveMesh, false);
});

test("camera-masked and degenerate candidates cannot hide a drawable representative", t => {
  const f = fixture(t);
  const masked = f.box(); masked.layerMask = 0;
  const zero = f.box(); zero.scaling.x = 0; zero.computeWorldMatrix(true);
  const drawable = f.box();
  const helper = f.helper(), stop = helper.begin();
  assert.equal(drawable.alwaysSelectAsActiveMesh, true);
  assert.equal(masked.alwaysSelectAsActiveMesh, false);
  assert.equal(zero.alwaysSelectAsActiveMesh, false);
  assert.equal(helper.selection.selected, 1);
  stop();
});

test("disabled, invisible and parent-disabled objects are never activated", t => {
  const f = fixture(t), disabled = f.box(), hidden = f.box(), transparent = f.box(), child = f.box();
  disabled.setEnabled(false); hidden.isVisible = false; transparent.visibility = 0;
  child.parent = disabled;
  const helper = f.helper(); helper.begin();
  assert.equal(helper.selection.selected, 0);
  for (const mesh of [disabled, hidden, transparent, child]) assert.equal(mesh.alwaysSelectAsActiveMesh, false);
  assert.equal(disabled.isEnabled(), false);
});

test("deduplication keeps material identities, vertex attributes and shadow inputs distinct", t => {
  const f = fixture(t), first = f.box(), duplicate = f.box(), colors = f.box(), shadow = f.box(), other = f.box();
  colors.setVerticesData("color", new Float32Array(colors.getTotalVertices() * 4).fill(1), false, 4);
  shadow.receiveShadows = true;
  other.material = f.glass.clone("same response, independent owner");
  const helper = f.helper(), stop = helper.begin();
  assert.equal(helper.selection.selected, 4);
  for (const mesh of [first, colors, shadow, other]) assert.equal(mesh.alwaysSelectAsActiveMesh, true);
  assert.equal(duplicate.alwaysSelectAsActiveMesh, false);
  stop();
});

test("same material/layout with distinct actual light membership is not collapsed", t => {
  const f = fixture(t), first = f.box(), second = f.box();
  const point = new PointLight("one receiver only", new Vector3(0, 3, 0), f.scene);
  point.includedOnlyMeshes = [first];
  assert.ok(first.lightSources.includes(point));
  assert.ok(!second.lightSources.includes(point));
  const helper = f.helper(), stop = helper.begin();
  assert.equal(helper.selection.selected, 2);
  assert.equal(first.alwaysSelectAsActiveMesh, true);
  assert.equal(second.alwaysSelectAsActiveMesh, true);
  stop();
});

test("real regular/thin instances and instanced vertex attributes are explicitly unsupported", t => {
  const f = fixture(t), source = f.box(), thin = f.box(), attribute = f.box();
  f.engine.getCaps().instancedArrays = true;
  const instance = source.createInstance("instance"); instance.metadata = { sourcePack: "architecture-reality" };
  thin.thinInstanceAddSelf(false);
  attribute.setVerticesBuffer(new VertexBuffer(f.engine, new Float32Array([1, 2, 3, 4]), "customInstance", false, false, 4, true));
  const helper = f.helper(); helper.begin();
  assert.equal(helper.selection.selected, 0);
  assert.ok(helper.selection.unsupported >= 3);
  for (const mesh of [source, thin, attribute, instance]) assert.equal(mesh.alwaysSelectAsActiveMesh, false);
});

test("skinned, morph and baked-animation meshes remain explicitly outside the scope", t => {
  const f = fixture(t), skinned = f.box(), morph = f.box(), baked = f.box();
  skinned.skeleton = new Skeleton("skeleton", "skeleton", f.scene);
  morph.morphTargetManager = new MorphTargetManager(f.scene);
  baked.bakedVertexAnimationManager = new BakedVertexAnimationManager(f.scene);
  const helper = f.helper(); helper.begin();
  assert.equal(helper.selection.selected, 0);
  assert.equal(helper.selection.unsupported, 3);
});

test("the active camera render-pass material controls eligibility", t => {
  const f = fixture(t), excluded = f.box(), included = f.box();
  const unrelated = new StandardMaterial("unrelated", f.scene);
  excluded.setMaterialForRenderPass(f.camera.renderPassId, unrelated);
  included.material = unrelated;
  included.setMaterialForRenderPass(f.camera.renderPassId, f.glass);
  const helper = f.helper(), release = helper.begin();
  assert.equal(helper.selection.selected, 1);
  assert.equal(excluded.alwaysSelectAsActiveMesh, false);
  assert.equal(included.alwaysSelectAsActiveMesh, true);
  release();
});

test("missing geometry and MultiMaterial are not advertised as covered", t => {
  const f = fixture(t), empty = new Mesh("empty", f.scene), multi = f.box();
  empty.material = f.glass; empty.metadata = { sourcePack: "architecture-reality" };
  multi.material = new MultiMaterial("container", f.scene);
  const helper = f.helper(); helper.begin();
  assert.equal(helper.selection.selected, 0);
  assert.equal(helper.selection.unsupported, 1);
  assert.equal(empty.alwaysSelectAsActiveMesh, false);
});

test("prior true flags and external false writes survive release and repeated disposal", t => {
  const f = fixture(t), prior = f.box(), owned = f.box(); owned.receiveShadows = true;
  prior.alwaysSelectAsActiveMesh = true;
  const helper = f.helper(), stop = helper.begin();
  owned.alwaysSelectAsActiveMesh = false;
  stop(); stop(); helper.dispose(); helper.dispose();
  assert.equal(prior.alwaysSelectAsActiveMesh, true);
  assert.equal(owned.alwaysSelectAsActiveMesh, false);
  helper.begin();
  assert.equal(owned.alwaysSelectAsActiveMesh, false);
});

test("a stale release cannot disable a newer activation of the same helper", t => {
  const f = fixture(t), mesh = f.box(), helper = f.helper();
  const old = helper.begin(), latest = helper.begin();
  old(); assert.equal(mesh.alwaysSelectAsActiveMesh, true);
  latest(); assert.equal(mesh.alwaysSelectAsActiveMesh, false);
});

test("LOD and same-count replacement are selected anew without touching disposed predecessors", t => {
  const f = fixture(t), oldMesh = f.box(), next = f.box(), helper = f.helper();
  next.setEnabled(false);
  const first = helper.begin(); assert.equal(oldMesh.alwaysSelectAsActiveMesh, true);
  oldMesh.setEnabled(false); next.setEnabled(true);
  const second = helper.begin();
  assert.equal(oldMesh.alwaysSelectAsActiveMesh, false);
  assert.equal(next.alwaysSelectAsActiveMesh, true);
  oldMesh.dispose(); const replacement = f.box(); replacement.receiveShadows = true;
  first(); assert.equal(next.alwaysSelectAsActiveMesh, true); assert.equal(replacement.alwaysSelectAsActiveMesh, false);
  second(); const third = helper.begin();
  assert.equal(replacement.alwaysSelectAsActiveMesh, true);
  third(); assert.equal(replacement.alwaysSelectAsActiveMesh, false);
});

test("partial selection failure rolls back earlier flags and preserves the original exception", t => {
  const f = fixture(t), first = f.box(), failing = f.box(), helper = f.helper();
  const failure = new Error("inspection failed");
  const getKinds = failing.getVerticesDataKinds;
  failing.getVerticesDataKinds = () => { throw failure; };
  assert.throws(() => helper.begin(), error => error === failure);
  assert.equal(first.alwaysSelectAsActiveMesh, false);
  failing.getVerticesDataKinds = getKinds;
  const release = helper.begin(); assert.equal(first.alwaysSelectAsActiveMesh, true); release();
});

test("cleanup continues after one flag setter fails and retains its exact exception", t => {
  const f = fixture(t), first = f.box(), second = f.box(); second.receiveShadows = true;
  const helper = f.helper(), release = helper.begin(), failure = new Error("restore failed");
  Object.defineProperty(first, "alwaysSelectAsActiveMesh", { configurable: true, get: () => true, set() { throw failure; } });
  assert.throws(release, error => error === failure);
  assert.equal(second.alwaysSelectAsActiveMesh, false);
  Object.defineProperty(first, "alwaysSelectAsActiveMesh", { configurable: true, writable: true, value: false });
  helper.dispose();
});

test("scene disposal during a lease is safe and releases the helper lifecycle", t => {
  const f = fixture(t), mesh = f.box(), helper = f.helper(), release = helper.begin();
  f.scene.dispose();
  assert.equal(mesh.isDisposed(), true);
  assert.doesNotThrow(release);
  assert.doesNotThrow(() => helper.dispose());
});
