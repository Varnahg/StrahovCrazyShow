import test from "node:test";
import assert from "node:assert/strict";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { AssetContainer } from "@babylonjs/core/assetContainer";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { osmAssetIdentity } from "../shared/world-asset-identity";
import { defaultCadExteriorLods, loadCadBuildings, parseCadExteriorLods, type CadBuildingAsset } from "../client/cad-buildings";
import { Script } from "node:vm";
import ts from "typescript";
import { readGameSource } from "./helpers/game-source";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader";
import { CAD_BUILDINGS } from "../shared/cad-buildings";
import repairs from "../shared/data/assets/cad-surface-repair-20261114.json";

const asset: CadBuildingAsset = {
  id: "b01", identity: osmAssetIdentity("building", "way", "53929063"),
  url: "/models/cad-buildings/b01.glb?v=fixture", glbSha256: "fixture",
  sourceRecipeSha256: "fixture-recipe",
  placement: { translation: { x: 11, y: 4.2, z: -7 }, yaw: Math.PI / 2 },
};
const exteriorPin = { sha256: "a".repeat(64), bytes: 1_024, triangles: 12, minimumDistanceMetres: 40 };
const exteriorLods = parseCadExteriorLods(JSON.stringify({ b01: exteriorPin }));
const exteriorUrl = `/cad-budget/v1/b01.glb?v=${exteriorPin.sha256}`;
function sceneFixture(t: import("node:test").TestContext) {
  const engine = new NullEngine();
  const scene = new Scene(engine); scene.useRightHandedSystem = true;
  t.after(() => { scene.dispose(); engine.dispose(); });
  return scene;
}
function containerFixture(scene: Scene, descriptor = asset) {
  const container = new AssetContainer(scene);
  const nativeRoot = new TransformNode(descriptor.identity.key, scene);
  nativeRoot.metadata = { gltf: { extras: {
    buildingId: descriptor.id, sourceRecipeSha256: descriptor.sourceRecipeSha256,
  } } };
  const mesh = MeshBuilder.CreateBox("native-piece", {}, scene);
  mesh.position.set(2, 1, 3); mesh.parent = nativeRoot;
  mesh.metadata = { gltf: { extras: { floorId: "n01", role: "wall" } } };
  const material = new StandardMaterial("native-material", scene);
  material.diffuseColor.set(0.23, 0.41, 0.52); mesh.material = material;
  container.transformNodes.push(nativeRoot); container.meshes.push(mesh);
  container.materials.push(material); container.rootNodes.push(nativeRoot);
  container.removeAllFromScene();
  let disposals = 0;
  const originalDispose = container.dispose.bind(container);
  container.dispose = () => { disposals++; originalDispose(); };
  return { container, nativeRoot, mesh, material, disposals: () => disposals };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

test("actual CAD repair GLBs keep their loader identity and byte pins", async (t) => {
  const scene = sceneFixture(t);
  const controller = await loadCadBuildings(scene, CAD_BUILDINGS, {
    async loadContainer(url) {
      const repair = Object.values(repairs).find((value) => url === `${value.url}?v=${value.sha256}`)!;
      assert.ok(repair, url);
      const bytes = await readFile("public" + repair.url);
      assert.equal(bytes.length, repair.bytes);
      assert.equal(createHash("sha256").update(bytes).digest("hex"), repair.sha256);
      return LoadAssetContainerAsync(new Uint8Array(bytes), scene, { pluginExtension: ".glb" });
    },
  });
  assert.equal(controller.stats.buildings, 2);
  for (const [id, pin] of Object.entries(repairs))
    assert.ok(scene.meshes.some((mesh) => mesh.metadata?.cadBuilding === id && mesh.metadata.renderGlbSha256 === pin.sha256));
  controller.dispose();
});

test("the shipped exterior pins load both original and low buildings before the hidden frame", async t => {
  const scene = sceneFixture(t);
  const camera = new FreeCamera("campus", new Vector3(210, 8, 8), scene);
  scene.activeCamera = camera;
  const requests = new Set<string>();
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const [path] = url.split("?");
    assert.match(path, /^\/(?:models\/cad-buildings\/key79|cad-budget\/v1)\/[^/]+\.glb$/);
    requests.add(path);
    return new Response(new Uint8Array(await readFile("public" + path)));
  });
  const buildings = await loadCadBuildings(scene, CAD_BUILDINGS, {
    exteriorLods: defaultCadExteriorLods, compactCad: true, partitionB6Interior: true,
  });
  assert.equal(requests.size, 4);
  buildings.updateVisibility(camera.position, true);
  for (const [id, pin] of defaultCadExteriorLods) {
    const visible = scene.meshes.filter(mesh => mesh.isEnabled() && mesh.metadata?.cadBuilding === id);
    assert.ok(visible.every(mesh => mesh.metadata.renderGlbSha256 === pin.sha256));
    assert.equal(visible.reduce((sum, mesh) => sum + mesh.getTotalIndices() / 3, 0), pin.triangles);
    assert.ok(requests.has(`/cad-budget/v1/${id}.glb`));
  }
  buildings.updateVisibility({x: 6.63536, y: 5.33733, z: -70.74886});
  assert.ok(scene.meshes.some(mesh => mesh.metadata?.cadDoorBatch && mesh.isEnabled()));
  buildings.dispose();
  assert.equal(scene.meshes.length, 0);
});

test("CAD loader zachová native geometrii, materiál a jediný world transform", async (t) => {
  const scene = sceneFixture(t), native = containerFixture(scene);
  const controller = await loadCadBuildings(scene, [asset], {
    loadContainer: async (url, receivedScene) => {
      assert.equal(url, asset.url); assert.equal(receivedScene, scene);
      return native.container;
    },
  });
  const actual = Vector3.TransformCoordinates(Vector3.Zero(), native.mesh.computeWorldMatrix(true));
  assert.ok(Vector3.Distance(actual, new Vector3(14, 5.2, -9)) < 1e-5, JSON.stringify({ actual,
    nativeParent: native.nativeRoot.parent?.name,
    pivot: scene.getTransformNodeByName("cad-building:b01")?.position,
    root: scene.getTransformNodeByName("world-asset:" + asset.identity.key)?.position }));
  assert.deepEqual(controller.stats, { buildings: 1, meshes: 1, materials: 1 });
  assert.equal(native.mesh.metadata.gltf.extras.role, "wall");
  assert.equal(native.mesh.metadata.assetKey, asset.identity.key);
  assert.equal(native.mesh.receiveShadows, true);
  assert.equal(native.material.diffuseColor.r, 0.23);
  controller.dispose(); controller.dispose();
  assert.equal(native.disposals(), 1);
  assert.equal(scene.meshes.length, 0); assert.equal(scene.transformNodes.length, 0);
  assert.equal(scene.materials.includes(native.material), false);
});

test("chybná identita nebo původ modelu se odmítne a uklidí", async (t) => {
  for (const field of ["buildingId", "sourceRecipeSha256"]) {
    const scene = sceneFixture(t), native = containerFixture(scene);
    native.nativeRoot.metadata.gltf.extras[field] = "wrong";
    await assert.rejects(loadCadBuildings(scene, [asset], {
      loadContainer: async () => native.container,
    }), /identitu a původ/);
    assert.equal(native.disposals(), 1); assert.equal(scene.meshes.length, 0);
    assert.equal(scene.transformNodes.length, 0);
  }
});

test("selhání dalšího modelu uklidí i již připojený první model", async (t) => {
  const scene = sceneFixture(t), native = containerFixture(scene);
  await assert.rejects(loadCadBuildings(scene, [asset, { ...asset, id: "b02" }], {
    loadContainer: async (url) => {
      if (scene.getTransformNodeByName("cad-building:b01")) throw new Error("download failed");
      assert.equal(url, asset.url); return native.container;
    },
  }), /download failed/);
  assert.equal(native.disposals(), 1); assert.equal(scene.transformNodes.length, 0);
});

test("zrušené načítání zlikviduje pozdní container bez připojení ke scéně", async (t) => {
  const scene = sceneFixture(t), native = containerFixture(scene), pending = deferred<AssetContainer>();
  const abort = new AbortController();
  const operation = loadCadBuildings(scene, [asset], { signal: abort.signal, loadContainer: () => pending.promise });
  abort.abort(); pending.resolve(native.container);
  await assert.rejects(operation, /zrušeno/);
  assert.equal(native.disposals(), 1); assert.equal(scene.meshes.length, 0);
  assert.equal(scene.transformNodes.length, 0);
});

test("dispose scény během čekání i po dokončení nezanechá vlastněný container", async (t) => {
  const scene = sceneFixture(t), pending = deferred<AssetContainer>();
  const operation = loadCadBuildings(scene, [asset], { loadContainer: () => pending.promise });
  // Separate scene models the late IO result without adding anything to an
  // already disposed Babylon scene while constructing this fixture.
  const lateScene = sceneFixture(t), late = containerFixture(lateScene);
  scene.dispose(); pending.resolve(late.container);
  await assert.rejects(operation, /zrušeno/); assert.equal(late.disposals(), 1);
  const liveScene = sceneFixture(t), live = containerFixture(liveScene);
  const controller = await loadCadBuildings(liveScene, [asset], { loadContainer: async () => live.container });
  liveScene.dispose(); controller.dispose(); assert.equal(live.disposals(), 1);
});

test("už zrušený vstup nezahájí IO a levotočivá scéna se nepřijme", async (t) => {
  const scene = sceneFixture(t), abort = new AbortController(); abort.abort();
  let calls = 0;
  await assert.rejects(loadCadBuildings(scene, [asset], {
    signal: abort.signal, loadContainer: async () => { calls++; throw new Error("unexpected IO"); },
  }), /zrušeno/);
  assert.equal(calls, 0);
  scene.useRightHandedSystem = false;
  await assert.rejects(loadCadBuildings(scene, [asset]), /pravotočivou/);
});

test("piny exteriérů přijmou pouze známé stavby, digest a kladné rozměry", () => {
  assert.equal(parseCadExteriorLods().size, 0);
  assert.deepEqual(exteriorLods.get("b01"), exteriorPin);
  for (const json of [
    "[]", "false", JSON.stringify({ b02: exteriorPin }),
    ...[["sha256", "bad"], ["bytes", 0], ["triangles", 0.5], ["minimumDistanceMetres", -1]]
      .map(([key, value]) => JSON.stringify({ b01: { ...exteriorPin, [key as string]: value } })),
  ]) assert.throws(() => parseCadExteriorLods(json), /Neplatný/);
});

test("vzdálený exteriér přebírá jediný draw výběr se správným průchodem a společným kořenem", async (t) => {
  const scene = sceneFixture(t), native = containerFixture(scene), distant = containerFixture(scene);
  const camera = new FreeCamera("camera", Vector3.Zero(), scene);
  scene.activeCamera = camera;
  const engine = scene.getEngine();
  const passBeforeUpdate = engine.currentRenderPassId;
  const urls: string[] = [];
  const controller = await loadCadBuildings(scene, [asset], {
    exteriorLods,
    loadContainer: async url => {
      urls.push(url);
      return url === exteriorUrl ? distant.container : native.container;
    },
  });
  assert.deepEqual(urls, [asset.url, exteriorUrl]);
  assert.equal(distant.nativeRoot.parent?.parent, native.nativeRoot.parent?.parent);
  assert.equal(distant.mesh.metadata.cadRenderLod, "budget-exterior");
  assert.equal(distant.mesh.metadata.renderGlbSha256, exteriorPin.sha256);
  assert.ok(distant.mesh.computeWorldMatrix(true).equals(native.mesh.computeWorldMatrix(true)));

  const updateAt = (offset: number) => {
    const { maximumWorld } = native.mesh.getBoundingInfo().boundingBox;
    controller.updateVisibility({ x: maximumWorld.x + offset, y: 120, z: maximumWorld.z });
  };
  const assertBranch = (distantSelected: boolean) => {
    assert.equal(native.mesh.isEnabled(), !distantSelected);
    assert.equal(distant.mesh.isEnabled(), distantSelected);
    assert.equal(engine.currentRenderPassId, passBeforeUpdate);
  };
  let ready = false;
  distant.mesh.isReady = (completeCheck) => {
    assert.equal(completeCheck, true);
    assert.equal(engine.currentRenderPassId, camera.renderPassId);
    return ready;
  };
  updateAt(75); assertBranch(false);
  ready = true;
  updateAt(42); assertBranch(false);
  updateAt(46); assertBranch(true);
  updateAt(42); assertBranch(true);
  updateAt(39); assertBranch(false);
  updateAt(60); assertBranch(true);

  const root = distant.nativeRoot.parent?.parent as TransformNode;
  root.position.x += 1;
  updateAt(60); assertBranch(false);
  root.position.x -= 1;
  updateAt(60); assertBranch(true);
  controller.dispose();
  assert.equal(native.disposals(), 1);
  assert.equal(distant.disposals(), 1);
  assert.equal(scene.getTransformNodeByName("world-asset:" + asset.identity.key), null);
});

test("pinned exteriér s chybným počtem trojúhelníků se zlikviduje a CAD zůstane funkční", async (t) => {
  const scene = sceneFixture(t), native = containerFixture(scene), distant = containerFixture(scene);
  const controller = await loadCadBuildings(scene, [asset], {
    exteriorLods: parseCadExteriorLods(JSON.stringify({ b01: { ...exteriorPin, triangles: 11 } })),
    loadContainer: async url => url === exteriorUrl ? distant.container : native.container,
  });
  controller.updateVisibility({ x: 200, y: 4, z: 200 });
  assert.equal(native.mesh.isEnabled(), true);
  assert.equal(distant.disposals(), 1);
  controller.dispose();
  assert.equal(distant.disposals(), 1);
});

test("při zrušení bootu se zlikviduje i pozdě doručený vzdálený exteriér", async (t) => {
  const scene = sceneFixture(t), native = containerFixture(scene), distant = containerFixture(scene);
  const abort = new AbortController(), requested = deferred<void>(), pending = deferred<AssetContainer>();
  const operation = loadCadBuildings(scene, [asset], {
    exteriorLods, signal: abort.signal,
    loadContainer: async url => {
      if (url !== exteriorUrl) return native.container;
      requested.resolve();
      return pending.promise;
    },
  });
  await requested.promise;
  abort.abort();
  pending.resolve(distant.container);
  await assert.rejects(operation, /zrušeno/);
  assert.equal(native.disposals(), 1);
  assert.equal(distant.disposals(), 1);
  assert.equal(scene.meshes.length, 0);
  assert.equal(scene.transformNodes.length, 0);
});

const gameSource = readGameSource();
const startupMembers = gameSource.selectMembers([
  "assertStartupActive", "disposeStartupAsset", "disposeStartupAssets",
  "trackStartupAsset", "loadCadBuildingsForStartup",
]);
const startupCode = ts.transpileModule(
  `class CadStartup { ${startupMembers.map(node => node.getText(gameSource.source)).join("\n")} }`,
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
).outputText;
const StartupHarness = new Script(`(function(environment) {
  const {ALL_CAD_BUILDINGS, sessionDiagnostics} = environment;
  ${startupCode}; return CadStartup;
})`).runInThisContext()({ ALL_CAD_BUILDINGS: [asset], sessionDiagnostics: { event() {} } });
function startupFixture(scene: Scene) {
  return Object.assign(new StartupHarness(), {
    scene, canvas: { dataset: {} }, startupAssets: new Set(), startupAbort: new AbortController(),
    disposed: false, rendererFailed: false,
    renderHealth: { guard: (operation: Promise<unknown>) => operation,
      snapshot: () => ({ phase: "starting", errorCount: 0, firstErrors: [] }) },
  });
}

test("skutečný Game CAD startup propaguje chybu a nepředstírá připravenou budovu", async (t) => {
  const game = startupFixture(sceneFixture(t));
  await assert.rejects(game.loadCadBuildingsForStartup(async () => { throw new Error("unavailable model"); }), /unavailable model/);
  assert.equal(game.cadBuildings, undefined);
  assert.equal(game.canvas.dataset.cadStage, undefined);
  assert.equal(game.startupAssets.size, 0);
});

test("skutečný Game převezme vlastnictví jen za aktivního startupu", async (t) => {
  const scene = sceneFixture(t), game = startupFixture(scene), native = containerFixture(scene);
  await game.loadCadBuildingsForStartup((received: Scene, assets: CadBuildingAsset[], options: {signal: AbortSignal}) =>
    loadCadBuildings(received, assets, { ...options, loadContainer: async () => native.container }));
  assert.equal(game.canvas.dataset.cadStage, "ready");
  assert.equal(game.startupAssets.size, 0); assert.equal(game.cadBuildings.stats.meshes, 1);
  game.cadBuildings.dispose(); assert.equal(native.disposals(), 1);
  const lateGame = startupFixture(sceneFixture(t)), pending = deferred<import("../client/cad-buildings").CadBuildingsController>();
  let disposed = 0;
  const operation = lateGame.loadCadBuildingsForStartup(() => pending.promise);
  lateGame.disposed = true; lateGame.startupAbort.abort();
  pending.resolve({ stats: { buildings: 1, meshes: 1, materials: 1 }, visibility: [], updateVisibility() {}, setDoorStates() {}, dispose() { disposed++; } });
  await assert.rejects(operation, { name: "AbortError" });
  assert.equal(disposed, 1); assert.equal(lateGame.cadBuildings, undefined);
  assert.equal(lateGame.startupAssets.size, 0);
});

test("Game čeká na kritický CAD gate mimo catch volitelných náhrad", () => {
  const start = gameSource.selectMembers(["start"])[0];
  const calls: ts.CallExpression[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "loadCadBuildingsForStartup") calls.push(node);
    ts.forEachChild(node, visit);
  };
  visit(start); assert.equal(calls.length, 1);
  assert.ok(ts.isAwaitExpression(calls[0].parent), "Model musí být skutečně awaitovaný před hraním");
  for (let node: ts.Node | undefined = calls[0].parent; node && node !== start; node = node.parent)
    assert.ok(!ts.isTryStatement(node) || !node.catchClause, "Chybu modelu nesmí spolknout volitelná záloha");
});
