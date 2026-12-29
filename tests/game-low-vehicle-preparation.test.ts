import { graphicsLifecycleFixture, graphicsFixtureEnvironment, graphicsFixtureMembers } from "./helpers/weather-door-render-fixture";
import { AuthoredLightPreparation } from "../client/authored-light-preparation";
import { unoccludedAtmosphereFixture } from "./helpers/weather-door-render-fixture";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { setImmediate as turn } from "node:timers/promises";
import ts from "typescript";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene } from "@babylonjs/core/scene";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { PointLight } from "@babylonjs/core/Lights/pointLight";
import { Light } from "@babylonjs/core/Lights/light";
import { Texture } from "@babylonjs/core/Materials/Textures/texture";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { PlayerFlashlight } from "../client/flashlight";
import { VehicleLighting } from "../client/vehicle-lighting";
import { StableLightState } from "../client/stable-light-state";
import { GltfLightBudget } from "../client/gltf-light-budget";
import { prepareLightVariants } from "../client/light-preparation";
import { prepareRenderQualities } from "../client/render-quality-preparation";
import { MANUAL_HARDWARE_SCALING, createRenderPreferences, toCustomRenderPreferences } from "../shared/render-quality";
import { PhotographicGrass } from "../client/photographic-grass";
import { acquireGrassResources } from "../client/photo-grass-resources";
import { VegetationController, type VegetationInput } from "../client/vegetation";
import { arePreparationEffectsReady } from "../client/strict-material-preparation";
import { applyArtLighting } from "../client/art-lighting";
import { selectLightingPreview } from "../client/lighting-preview";
import { sunState, moonState } from "../shared/weather";
import { getTreeSeasonState } from "../shared/tree-season";
import "../client/render-shaders";
import "@babylonjs/core/Shaders/shadowMap.vertex";
import "@babylonjs/core/Shaders/shadowMap.fragment";

const source = ts.createSourceFile(
  "game.ts",
  readFileSync(
    process.env.GAME_VEHICLE_SOURCE ??
      new URL("../client/game.ts", import.meta.url),
    "utf8",
  ),
  ts.ScriptTarget.Latest,
  true,
);
const declaration = source.statements.find(
  (n): n is ts.ClassDeclaration =>
    ts.isClassDeclaration(n) && n.name?.text === "Game",
)!;
const methods = declaration.members.filter(
  (n) =>
    n.name &&
    [
      ...graphicsFixtureMembers,
      "prepareLighting",
      "prepareLightingVariants",
      "isMeshReadyForCamera",
      "updateRenderEnvironment",
      "effectiveWeather",
    ].includes(n.name.getText(source)),
);
assert.equal(methods.length, 5 + graphicsFixtureMembers.length);
const code = ts.transpileModule(
  `class TestGame {${methods.map((n) => n.getText(source)).join("\n")}}`,
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
).outputText;
const make = new Script(
  `(env)=>{const {createRenderPreferences,resolveVisualSettings,renderBudget,AuthoredLightPreparation,PlayerFlashlight,Vector3,MeshBuilder,prepareLightVariants,prepareRenderQualities,MANUAL_HARDWARE_SCALING,arePreparationEffectsReady,selectLightingPreview,getTreeSeasonState,applyArtLighting,performance,window,document}=env;${code};return TestGame;}`,
).runInThisContext();
const anchor = Date.parse("2026-10-18T12:45:00Z");
const select = (mode: Parameters<typeof selectLightingPreview>[0]) =>
  selectLightingPreview(mode, anchor);
const originalStages = [
  "current-off",
  "current-on",
  "night-0-off",
  "night-0-on",
  "night-1-off",
  "night-1-on",
  "night-2-off",
  "night-2-on",
  "day-0-off",
  "day-0-on",
  "day-1-off",
  "day-1-on",
  "restore",
];

function fixture(
  t: import("node:test").TestContext,
  quality = "low",
  webgpu = true,
  withGrass = false,
) {
  const engine = new NullEngine();
  if (withGrass) engine.getCaps().instancedArrays = true;
  const
    scene = new Scene(engine);
  scene.useRightHandedSystem = true;
  const camera = new FreeCamera(
    "real camera/pass",
    new Vector3(0, 3, -8),
    scene,
  );
  camera.setTarget(new Vector3(0, 1, 4));
  scene.activeCamera = camera;
  const drawn = new Set<number>();
  const subjects = ["Standard", "PBR"].map((kind, i) => {
    const material =
      kind === "PBR"
        ? new PBRMaterial(kind, scene)
        : new StandardMaterial(kind, scene);
    material.maxSimultaneousLights = 4;
    const mesh = MeshBuilder.CreateBox(kind, {}, scene);
    mesh.position.set(i * 2 - 1, 1, 4);
    mesh.material = material;
    mesh.receiveShadows = true;
    mesh.metadata = { depthCaster: "opaque" };
    const instance = mesh.createInstance(kind + " instance");
    instance.position = mesh.position.add(new Vector3(0, 0, 2));
    instance.receiveShadows = true;
    mesh.onAfterRenderObservable.add(() => {
      if (engine.currentRenderPassId === camera.renderPassId)
        drawn.add(mesh.uniqueId);
    });
    return { mesh, instance, material };
  });
  const sun = new DirectionalLight("sun", Vector3.Down(), scene),
    ambient = new HemisphericLight("ambient", Vector3.Up(), scene);
  const streets = [0, 1].map((i) => {
    const p = new PointLight(
      `mapped POINT ${i}`,
      new Vector3(i + 2, 3, 1),
      scene,
    );
    p.range = 22;
    p.falloffType = Light.FALLOFF_STANDARD;
    return p;
  });
  const root = new TransformNode("actual torch root", scene),
    elbow = new TransformNode("actual elbow", scene);
  elbow.parent = root;
  elbow.position.y = 1.3;
  elbow.rotation.x = -Math.PI / 2;
  const rig = {
    root,
    rightElbow: elbow,
    eyeHeight: 1.63,
    bodyHeight: 1.8,
    measurements: { legSpacing: 0.105 },
  };
  const car = new TransformNode("driving", scene),
    parked = new TransformNode("parked", scene);
  car.position.set(0, 0, 1);
  car.setEnabled(false);
  const beam = new VehicleLighting(scene),
    torch = new PlayerFlashlight(scene),
    stable = new StableLightState(scene),
    budget = new GltfLightBudget(scene);
  const skyMaterial = new StandardMaterial("sky IO", scene);
  skyMaterial.disableLighting = true;
  skyMaterial.disableDepthWrite = true;
  skyMaterial.backFaceCulling = false;
  let loop: (() => void) | undefined,
    stage = "",
    now = 0,
    draws = 0,
    programs = 0,
    visualWrites = 0;
  let afterDraw: (() => void) | undefined;
  const originalProgram = engine.createShaderProgram;
  engine.createShaderProgram = function (...args) {
    programs++;
    return Reflect.apply(originalProgram, this, args);
  };
  for (const node of [car, parked]) {
    const set = node.setEnabled;
    node.setEnabled = function (enabled) {
      visualWrites++;
      return set.call(this, enabled);
    };
  }
  const stages = new Map<
    string,
    {
      effects: unknown[];
      car: boolean;
      parked: boolean;
      beam: boolean;
      shadow: boolean;
      points: number;
      pointIds: number[];
      quality: string;
      instant: number;
      profile: unknown;
      draws: number;
    }
  >();
  const actor = Object.freeze({
    position: Object.freeze({ x: 0, y: 0.8, z: 0 }),
    vehicle: false,
  });
  const requested = { quality, revision: 17, hardwareScaling: 1 };
  const gameEngine = {
    isWebGPU: webgpu,
    get currentRenderPassId() {
      return engine.currentRenderPassId;
    },
    set currentRenderPassId(v) {
      engine.currentRenderPassId = v;
    },
    runRenderLoop(cb: () => void) {
      assert.equal(loop, undefined);
      loop = cb;
    },
    stopRenderLoop(cb: () => void) {
      if (loop === cb) loop = undefined;
    },
  };
  // The only engine adapter is Game's backend/scheduler routing. All material,
  // light, shadow, cache, readiness and actual draws use the real NullEngine.
  const Game = make({
    ...graphicsFixtureEnvironment,
    AuthoredLightPreparation,
    PlayerFlashlight,
    Vector3,
    MeshBuilder,
    prepareLightVariants,
    prepareRenderQualities,
    MANUAL_HARDWARE_SCALING,
    arePreparationEffectsReady: () => arePreparationEffectsReady(engine),
    selectLightingPreview: select,
    getTreeSeasonState,
    applyArtLighting,
    performance: { now: () => now },
    window: { setTimeout, clearTimeout },
    document: {
      hidden: false,
      addEventListener() {},
      removeEventListener() {},
    },
  });
  let skyInstant: number | undefined;
  const game: any = Object.assign(new Game(), {
    ...graphicsLifecycleFixture(),
    engine: gameEngine,
    scene,
    camera,
    sun,
    ambient,
    lights: streets,
    lamps: new StandardMaterial("lamp fixtures", scene),
    clouds: [],
    car,
    parkedCar: parked,
    vehicleLighting: beam,
    flashlight: torch,
    stableLights: stable,
    gltfLightBudget: budget,
    quality,
    actor,
    localId: "local",
    avatars: new Map([["local", rig]]),
    profile: Object.freeze({ preset: 0 }),
    weather: Object.freeze({ cloud: 0.99, rain: 0, wind: 0 }),
    timeOverride: select("night").instant,
    flashlightOn: false,
    disposed: false,
    rendererFailed: false,
    adaptive: { state: requested },
    applyRenderQuality(next: string, scale: number) {
      // Tests the actual quality scheduler + light pipeline activation, not
      // GPU target formats or the unrelated postprocess quality implementation.
      game.quality = next;
      game.hardwareScaling = scale;
    },
    keys: new Set(),
    inputSeq: 15,
    yaw: 0.2,
    pitch: 0.28,
    renderHealth: {
      snapshot: () => ({
        errorCount: 0,
        pendingPreparationOperations: 0,
        phase: "preparing",
      }),
    },
    compilationProfile: {
      setStage(value: string) {
        stage = value;
      },
    },
    skyWeather: {
      atmosphere: unoccludedAtmosphereFixture(skyMaterial),
      update({ instant }: { instant: number }) {
        skyInstant = instant;
        return {
          sun: sunState(instant),
          moon: moonState(instant),
          wind: { x: 0, z: 0 },
        };
      },
    },
    updateWorldPresentation(pos: unknown) {
      assert.equal(pos, actor.position);
    },
    updateCameraFollow(_p: unknown, _h: number, dt: number) {
      assert.equal(dt, 1);
      assert.ok(
        !stage.startsWith("vehicle-"),
        "vehicle stage cannot alter camera follow state",
      );
    },
    localAvatarPresentation: {
      update() {
        assert.ok(!stage.startsWith("vehicle-"));
        return { visible: true, cameraLight: false, resetAnimation: false };
      },
    },
    updateAvatarPresentation(
      _id: string,
      _rig: unknown,
      _feet: unknown,
      dt: number,
    ) {
      assert.equal(dt, 0);
      assert.ok(!stage.startsWith("vehicle-"));
    },
  });
  const grassPack = withGrass ? JSON.parse(readFileSync(new URL("../public/models/vegetation/grass/geometry.json", import.meta.url), "utf8")) : undefined;
  const grassRecipe = withGrass ? JSON.parse(readFileSync(new URL("../public/models/vegetation/grass/material.json", import.meta.url), "utf8")) : undefined;
  const acquireGrass = () => acquireGrassResources(scene, grassPack, grassRecipe, 1024, (channel,gamma) => {
    // Actual NullEngine Texture IO, no image decode or material readiness mock.
    const texture = new Texture("/textures/vegetation/grass/"+grassPack.textures.files[channel].file,scene,false,false);texture.gammaSpace=gamma;return {texture,ready:Promise.resolve()};
  });
  const grass = withGrass ? new PhotographicGrass(scene,grassPack,grassRecipe,acquireGrass()) : undefined;
  if (grass) {
    // Real forwarding methods/owner. Unrelated live world selection stays out
    // of this bounded Game wiring fixture, as do avatar/world presentation.
    const vegetation = Object.assign(Object.create(VegetationController.prototype), {scene,disposed:false,
      visualFeatures: { groundVegetation: true, trees: "normal" }, stats: { pendingTreeLoads: 0 },
      photographicGrass:grass,update(input:VegetationInput){
      assert.notEqual(skyInstant,undefined);
      assert.equal(input.season,getTreeSeasonState(skyInstant!,game.timeOverride===null?"regional-model":"demo"),"each actual quality/light stage gives sky and vegetation the same UTC sample");
    }});
    game.vegetation=vegetation;
  }
  const grassFrames: {stage:string;quality:string;enabled:boolean;drawn:boolean;ready:boolean;count:number}[]=[];
  let observedGrass: import("@babylonjs/core/Meshes/mesh").Mesh | undefined, grassDrawn=false;
  const grassMesh = () => scene.meshes.find(mesh=>mesh.metadata?.photoGrassPreparation) as import("@babylonjs/core/Meshes/mesh").Mesh | undefined;
  const invariant = () =>
    JSON.stringify({
      actor,
      camera: camera.position.asArray(),
      rotation: camera.rotation.asArray(),
      root: root.position.asArray(),
      elbow: elbow.rotation.asArray(),
      car: car.position.asArray(),
      parked: parked.position.asArray(),
      yaw: game.yaw,
      pitch: game.pitch,
      input: game.inputSeq,
      keys: [...game.keys],
      requested,
    });
  const initial = invariant();
  const draw = () => {
    assert.ok(
      !game.disposed && !game.rendererFailed && !scene.isDisposed,
      "retired scene must not render",
    );
    budget.prepareFrame();
    stable.update();
    drawn.clear();
    const preparation=grassMesh();
    if(preparation&&preparation!==observedGrass){observedGrass=preparation;preparation.onAfterRenderObservable.add(()=>{if(engine.currentRenderPassId===camera.renderPassId)grassDrawn=true;});}
    grassDrawn=false;
    scene.render();
    draws++;
    if(withGrass)grassFrames.push({stage,quality:game.quality,enabled:preparation?.isEnabled()??false,drawn:grassDrawn,ready:preparation?.subMeshes[0]._getDrawWrapper(camera.renderPassId)?.effect?.isReady()??false,count:preparation?.thinInstanceCount??0});
    if (
      subjects.every(
        (s) =>
          drawn.has(s.mesh.uniqueId) &&
          s.mesh.subMeshes[0]
            ._getDrawWrapper(camera.renderPassId)
            ?.effect?.isReady(),
      )
    ) {
      const old = stages.get(stage);
      stages.set(stage, {
        effects: subjects.map(
          (s) =>
            s.mesh.subMeshes[0]._getDrawWrapper(camera.renderPassId)!.effect,
        ),
        car: game.car.isEnabled(false),
        parked: game.parkedCar.isEnabled(false),
        beam: beam.light.isEnabled(),
        shadow: beam.light.shadowEnabled,
        points: streets.filter((l) => l.isEnabled()).length,
        pointIds: streets.filter((l) => l.isEnabled()).map(l => l.uniqueId),
        quality: game.quality,
        instant: game.timeOverride,
        profile: game.profile,
        draws: (old?.draws ?? 0) + 1,
      });
    }
    afterDraw?.();
  };
  t.after(() => {
    game.cancelLightPreparation?.();
    torch.dispose();
    beam.dispose();
    budget.dispose();
    stable.dispose();
    grass?.dispose();
    scene.dispose();
    engine.dispose();
    assert.equal(loop, undefined);
  });
  const tick = async () => {
    now++;
    loop?.();
    await turn();
  };
  return {
    game,
    engine,
    scene,
    car,
    parked,
    beam,
    torch,
    subjects,
    streets,
    stages,
    requested,
    invariant,
    initial,
    draw,
    tick,
    grass,
    grassMesh,
    grassFrames,
    replaceGrassResources() { assert.ok(grass); const next=acquireGrass();(grass as any).installResources(next);return next; },
    startAllQualities: () => game.prepareLighting(draw),
    start: (options?: { timeoutMs: number; restoreQuality?: () => void }) =>
      game.prepareLightingVariants(draw, undefined, options),
    stage: () => stage,
    counts: () => ({ draws, programs, visualWrites }),
    hook: (cb?: () => void) => {
      afterDraw = cb;
    },
    advanceClock: (ms: number) => {
      now += ms;
    },
    async until(wanted: string) {
      for (let n = 0; stage !== wanted && n < 400; n++) await tick();
      assert.equal(stage, wanted);
    },
    async finish(pending: Promise<any>) {
      let done = false;
      pending.finally(() => {
        done = true;
      });
      for (let n = 0; !done && n < 1000; n++) await tick();
      assert.ok(done);
      return pending;
    },
    async drive(points: number) {
      game.car.setEnabled(true);
      game.parkedCar.setEnabled(false);
      game.updateRenderEnvironment(
        actor.position,
        rig,
        false,
        0,
        0,
        game.timeOverride,
        false,
      );
      streets.forEach((l, i) => {
        l.setEnabled(i < points);
        l.intensity = i < points ? 0.7 : 0;
      });
      for (let i = 0; i < 4; i++) {
        draw();
        await turn();
      }
      return subjects.map(
        (s) => s.mesh.subMeshes[0]._getDrawWrapper(camera.renderPassId)!.effect,
      );
    },
  };
}

test("low WebGPU actual Game prepares two car variants before original13 and subsequent driving reuses Effects", async (t) => {
  const f = fixture(t),
    result = await f.finish(f.start());
  assert.equal(result.status, "complete");
  assert.deepEqual(
    result.stages.map((s: any) => s.stage),
    ["vehicle-0", "vehicle-1", ...originalStages],
  );
  assert.equal(f.invariant(), f.initial);
  for (const n of [0, 1]) {
    const s = f.stages.get(`vehicle-${n}`)!;
    assert.equal(s.car, true);
    assert.equal(s.parked, false);
    assert.equal(s.beam, true);
    assert.equal(s.shadow, false);
    assert.equal(s.points, n);
    assert.ok(s.draws >= 2, "two actual ready acceptance draws");
    assert.ok(result.stages.find((stage: any) => stage.stage === `vehicle-${n}`).renders >= 3, "progress plus two accepted draws");
  }
  for (const name of originalStages) {
    const s = f.stages.get(name)!;
    assert.equal(s.car, false);
    assert.equal(s.parked, true);
    assert.equal(s.beam, false);
  }
  // The unrestricted reference still runs both requests in Low. Check the
  // actual selected lamps and native Standard/PBR effects for both torch states.
  for (const torchState of ["off", "on"]) {
    const one = f.stages.get(`night-1-${torchState}`)!;
    const two = f.stages.get(`night-2-${torchState}`)!;
    assert.equal(one.pointIds.length, 1);
    assert.deepEqual(one.pointIds, two.pointIds);
    one.effects.forEach((effect, i) => assert.equal(effect, two.effects[i]));
  }
  const before = f.counts().programs;
  for (const n of [0, 1])
    assert.deepEqual(await f.drive(n), f.stages.get(`vehicle-${n}`)!.effects);
  assert.equal(f.counts().programs, before);
});

test("spawn visibility is confined to the final startup current-off stage, even on cancellation", async t => {
  t.mock.method(AuthoredLightPreparation, "supportsSpawn", () => true);
  for (const mode of ["manual", "auto", "cancel", "review", "settings"] as const) {
    const f = fixture(t, "medium", true);
    if (mode !== "auto") f.game.adaptive.preferences = createRenderPreferences("medium");
    f.game.terrainReview = mode === "review";
    const mesh = f.subjects[0].mesh;
    mesh.metadata.roadPaint = true;
    const stages = new Set<string>();
    f.hook(() => {
      if (mesh.alwaysSelectAsActiveMesh) stages.add(f.game.quality + "/" + f.stage());
    });
    const pending = mode === "settings"
      ? f.game.prepareLightingVariants(f.draw, undefined, { timeoutMs: 60000, signal: new AbortController().signal, restoreQuality() {} })
      : f.startAllQualities();
    if (mode === "cancel") {
      await f.until("current-off");
      assert.equal(mesh.alwaysSelectAsActiveMesh, true);
      f.game.cancelLightPreparation();
    }
    const result = await f.finish(pending);
    assert.equal(result.status, mode === "cancel" ? "disposed" : "complete");
    assert.equal(mesh.alwaysSelectAsActiveMesh, false);
    assert.deepEqual([...stages], mode === "review" || mode === "settings" ? [] : ["medium/current-off"]);
  }
});

test("Game hands a free vehicle slot to the torch and preserves the interior reservation",t=>{
  const f=fixture(t,"medium",true);
  const rig=f.game.avatars.get("local");
  const car=t.mock.method(f.beam,"update",(...args:unknown[])=>args[4]?f.beam:undefined);
  const torch=t.mock.method(f.torch,"update",()=>{});
  for(const interior of [false,true,false]){
    f.game.b6Reality={interiorLightEnabled:interior};
    f.game.updateRenderEnvironment(f.game.actor.position,rig,true,0,0,f.game.timeOverride,true);
    assert.equal(car.mock.calls.at(-1)?.arguments[4],!interior);
    assert.equal(torch.mock.calls.at(-1)?.arguments[5],interior?undefined:f.beam);
    assert.equal(torch.mock.calls.at(-1)?.arguments[2],true);
  }
});

test("manual Medium WebGPU warms the actual headlight receivers before the first drive", async t => {
  const f = fixture(t, "medium", true);
  f.game.adaptive.preferences = createRenderPreferences("medium");
  const result = await f.finish(f.startAllQualities());
  assert.equal(result.status, "complete");
  assert.equal(f.invariant(), f.initial);
  const oldPrograms = f.counts().programs;
  const before = f.beam.light.getShadowGenerator()?.getShadowMap();
  const actual = [];
  for (const n of [0, 1, 2]) {
    const effects = await f.drive(n);
    const prepared = f.stages.get(`vehicle-${n}`);
    actual.push({ n, newPrograms: f.counts().programs - oldPrograms, points: prepared?.points,
      reuse: effects.every((effect,i) => effect === prepared?.effects[i]) });
  }
  t.diagnostic(JSON.stringify({ actual, stages:result.stages.length, before:before?.getSize().width }));
  assert.ok(before, "headlight shadow map was not prepared");
  assert.equal(before.getSize().width, 256);
  assert.equal(before, f.beam.light.getShadowGenerator()?.getShadowMap());
  assert.ok(actual.every(r => r.reuse && r.points === r.n && r.newPrograms === 0));
  for (const n of [0, 1, 2]) {
    const s = f.stages.get(`vehicle-${n}`)!;
    assert.ok(s.car && !s.parked && s.beam && s.shadow && s.draws>=2);
  }
  assert.equal(f.game.preparingRenderQuality, false);
});

test("manual Medium cancels the real beam lease and keeps late quality changes on restore", async t => {
  for (const end of ["timeout", "cancel", "higher-quality"] as const) {
    const f = fixture(t, "medium", true);
    f.game.adaptive.preferences = createRenderPreferences("medium");
    const pending = f.startAllQualities();
    await f.until("vehicle-0");
    assert.ok(f.beam.light.isEnabled());
    if (end === "timeout") f.advanceClock(120001);
    else if (end === "cancel") f.game.cancelLightPreparation();
    else {
      f.requested.quality = "high";
      f.game.adaptive.preferences = createRenderPreferences("high");
    }
    const result = await f.finish(pending);
    assert.equal(result.status, end === "higher-quality" ? "complete" : end === "cancel" ? "disposed" : "timeout");
    assert.equal(f.car.isEnabled(false), false);
    assert.equal(f.parked.isEnabled(false), true);
    assert.equal(f.beam.light.isEnabled(), false);
    assert.equal(f.game.cancelLightPreparation, undefined);
    assert.equal(f.game.preparingRenderQuality, false);
    if (end === "higher-quality") {
      assert.equal(f.game.quality, "high");
      await f.drive(0);
      assert.equal(f.beam.light.getShadowGenerator()?.getShadowMap()?.getSize().width,512);
    }
  }
});

test("in-game Medium application and Custom settings never borrow the startup car", async t => {
  const f = fixture(t, "medium", true);
  f.game.adaptive.preferences = createRenderPreferences("medium");
  const change = await f.finish(f.start());
  assert.equal(change.status,"complete");
  assert.ok(change.stages.every((s: {stage:string})=>!s.stage.startsWith("vehicle-")));
  const manual = toCustomRenderPreferences(f.game.getEffectiveVisualSettings());
  f.game.adaptive.preferences = { ...manual, features: { ...manual.features, shadows: false } };
  f.beam.setShadowsEnabled(false);
  const custom = await f.finish(f.startAllQualities());
  assert.equal(custom.status, "complete");
  assert.ok(custom.stages.every((s: {stage:string})=>!s.stage.startsWith("vehicle-")));
  assert.equal(f.counts().visualWrites,0);
  assert.equal(f.invariant(),f.initial);
});

test("medium WebGPU and low WebGL retain original13/9 without leasing vehicle roots", async (t) => {
  for (const [quality, gpu, count] of [
    ["medium", true, 13],
    ["low", false, 9],
  ] as const) {
    const f = fixture(t, quality, gpu),
      result = await f.finish(f.start());
    assert.equal(result.status, "complete");
    assert.equal(result.stages.length, count);
    assert.ok(result.stages.every((s: any) => !s.stage.startsWith("vehicle-")));
    assert.equal(f.counts().visualWrites, 0);
    assert.equal(f.invariant(), f.initial);
  }
});

for (const ending of [
  "cancel",
  "disposed",
  "fault",
  "timeout",
  "throw",
] as const)
  test(`vehicle lease releases correctly on ${ending}`, async (t) => {
    const f = fixture(t),
      pending = f.start({ timeoutMs: 1000 });
    await f.until("vehicle-0");
    assert.equal(f.car.isEnabled(), true);
    assert.equal(f.parked.isEnabled(), false);
    const before = f.counts();
    if (ending === "cancel") f.game.cancelLightPreparation();
    if (ending === "disposed") {
      f.game.disposed = true;
      f.game.cancelLightPreparation();
    }
    if (ending === "fault") {
      f.game.rendererFailed = true;
      f.game.cancelLightPreparation();
    }
    if (ending === "timeout") f.advanceClock(1001);
    if (ending === "throw")
      f.hook(() => {
        f.hook();
        throw Error("render failure after real vehicle draw");
      });
    const result = await f.finish(pending);
    assert.equal(
      result.status,
      ending === "timeout"
        ? "timeout"
        : ending === "throw"
          ? "failed"
          : "disposed",
    );
    if (ending === "disposed" || ending === "fault") {
      assert.equal(f.counts().draws, before.draws);
      assert.equal(f.counts().visualWrites, before.visualWrites);
    } else {
      assert.equal(f.car.isEnabled(false), false);
      assert.equal(f.parked.isEnabled(false), true);
      assert.equal(f.beam.light.isEnabled(), false);
    }
    assert.equal(f.game.cancelLightPreparation, undefined);
    assert.equal(f.invariant(), f.initial);
  });

for (const disposedRoot of ["car", "parked"] as const)
  test(`single live-scene root disposal fails closed: ${disposedRoot}`, async (t) => {
    const f = fixture(t), pending = f.start();
    await f.until("vehicle-0");
    const dead = f[disposedRoot];
    dead.dispose();
    assert.equal(f.scene.isDisposed, false);
    assert.equal(f.game.disposed, false);
    assert.equal(f.game.car, f.car);
    assert.equal(f.game.parkedCar, f.parked);
    let disposedWrites = 0, disposedWorldReads = 0;
    const setEnabled = dead.setEnabled, world = dead.computeWorldMatrix;
    dead.setEnabled = function (enabled) { disposedWrites++; return setEnabled.call(this, enabled); };
    dead.computeWorldMatrix = function (...args) { disposedWorldReads++; return Reflect.apply(world, this, args); };
    const before = f.counts();
    const result = await f.finish(pending);
    assert.equal(result.status, "failed");
    assert.equal(result.stages.length, 1);
    assert.ok(result.stages[0].restartReasons[disposedRoot === "car" ? "carDisposed" : "parkedCarDisposed"] >= 1);
    assert.equal(disposedWrites, 0, "never setEnabled on the disposed leased node");
    assert.equal(disposedWorldReads, 0, "never compute a disposed root for beam pose");
    assert.equal(f.counts().draws, before.draws, "failed ownership cannot render another acceptance frame");
    assert.equal(f.beam.light.isEnabled(), false);
    assert.equal(f.game.cancelLightPreparation, undefined);
    if (disposedRoot === "car") assert.equal(f.parked.isEnabled(false), true);
    else assert.equal(f.car.isEnabled(false), false);
    assert.equal(f.invariant(), f.initial);
  });

test("replacement roots restart the vehicle stage and never receive the old lease flags", async (t) => {
  const f = fixture(t),
    pending = f.start();
  await f.until("vehicle-0");
  const replacementCar = new TransformNode("replacement driving", f.scene),
    replacementParked = new TransformNode("replacement parked", f.scene);
  replacementCar.setEnabled(true);
  replacementParked.setEnabled(false);
  f.game.car = replacementCar;
  f.game.parkedCar = replacementParked;
  const result = await f.finish(pending);
  assert.equal(result.status, "complete");
  assert.equal(f.car.isEnabled(false), false);
  assert.equal(f.parked.isEnabled(false), true);
  assert.equal(replacementCar.isEnabled(false), true);
  assert.equal(replacementParked.isEnabled(false), false);
  const first = result.stages[0];
  assert.ok(first.restartReasons.car >= 1);
  assert.ok(first.restartReasons.parkedCar >= 1);
});

test("cancel after replacement restores only captured roots and keeps replacement flags", async (t) => {
  const f = fixture(t),
    pending = f.start();
  await f.until("vehicle-0");
  const replacementCar = new TransformNode("new driving", f.scene),
    replacementParked = new TransformNode("new parked", f.scene);
  replacementCar.setEnabled(false);
  replacementParked.setEnabled(false);
  f.game.car = replacementCar;
  f.game.parkedCar = replacementParked;
  f.game.cancelLightPreparation();
  assert.equal((await pending).status, "disposed");
  assert.equal(f.car.isEnabled(false), false);
  assert.equal(f.parked.isEnabled(false), true);
  assert.equal(replacementCar.isEnabled(false), false);
  assert.equal(replacementParked.isEnabled(false), false);
});

test("final restore applies latest quality/time/profile before accepted readiness draws", async (t) => {
  const f = fixture(t);
  let restoreCalls = 0;
  const pending = f.start({
    timeoutMs: 1000,
    restoreQuality: () => {
      restoreCalls++;
      f.game.quality = f.requested.quality;
    },
  });
  await f.until("vehicle-0");
  f.requested.quality = "high";
  f.game.timeOverride = select("day").instant;
  const profile = Object.freeze({ preset: 3 });
  f.game.profile = profile;
  const result = await f.finish(pending);
  assert.equal(result.status, "complete");
  const restored = f.stages.get("restore")!;
  assert.equal(restored.quality, "high");
  assert.equal(restored.instant, f.game.timeOverride);
  assert.equal(restored.profile, profile);
  assert.ok(restored.draws >= 3);
  assert.equal(f.car.isEnabled(false), false);
  assert.equal(f.parked.isEnabled(false), true);
  assert.ok(restoreCalls >= 1);
  assert.equal(f.requested.quality, "high");
  assert.equal(
    new Set([
      ...result.stages.map((s: any) => s.stage),
      "construction",
      "assets",
      "submitted-frame",
      "ready",
    ]).size,
    19,
    "19 named opt-in inventory labels fit maxStages21 including overflow",
  );
});

test("locked WebGPU startup prepares every reachable light combination with the actual FAR helper", async t => {
  const f=fixture(t,"medium",true,true), requested={...f.requested};
  const result=await f.finish(f.startAllQualities());
  assert.equal(result.status,"complete");assert.equal(result.stages.length,39);
  assert.deepEqual(result.qualities.map((q:any)=>[q.quality,q.stageCount]),[["low",13],["high",13],["medium",13]]);
  for (const quality of ["low", "medium", "high"]) {
    const stages = result.stages.filter((s: any) => s.passQuality === quality).map((s: any) => s.stage);
    for (const torch of ["off", "on"]) {
      assert.ok(stages.includes(`night-1-${torch}`));
      assert.equal(stages.includes(`night-2-${torch}`), quality !== "low");
    }
    assert.equal(stages.at(-1), "restore");
  }
  for(const entry of result.stages){
    const frames=f.grassFrames.filter(frame=>frame.stage===entry.stage&&frame.quality===entry.passQuality&&frame.enabled&&frame.drawn&&frame.ready&&frame.count===1);
    assert.ok(frames.length>=2,`${entry.passQuality}/${entry.stage} has two actual ready FAR draws`);
    assert.ok(entry.renders>=3);
  }
  assert.deepEqual(f.requested,requested);assert.equal(f.game.quality,"medium");assert.equal(f.game.preparingRenderQuality,false);assert.equal(f.invariant(),f.initial);
  const mesh=f.grassMesh()!;assert.ok(mesh);assert.equal(mesh.isEnabled(),false);assert.equal(mesh.isDisposed(),false);assert.equal(f.grass!.stats.instances,0);
  f.draw();assert.equal(f.grassFrames.at(-1)!.enabled,false);assert.equal(f.grassFrames.at(-1)!.drawn,false,"helper is disabled before normal gameplay submission");
});

test("WebGL preparation never constructs or activates the FAR helper",async t=>{
  const f=fixture(t,"low",false,true),result=await f.finish(f.startAllQualities());assert.equal(result.status,"complete");assert.equal(result.stages.length,9);assert.equal(f.grassMesh(),undefined);assert.ok(f.grassFrames.every(frame=>!frame.enabled&&!frame.drawn));
});

test("same-count grass resource replacement restarts actual Game preparation and stale stop cannot disable the new activation",async t=>{
  const f=fixture(t,"medium",true,true),pending=f.start();await f.until("current-off");const old=f.grassMesh()!,count=f.scene.meshes.length,materials=f.scene.materials.length;
  f.replaceGrassResources();const stale=f.grass!.beginShaderPreparation()!;const next=f.grassMesh()!;
  assert.equal(old.isDisposed(),true);assert.notEqual(next,old);assert.equal(f.scene.meshes.length,count);assert.equal(f.scene.materials.length,materials);
  await f.tick();stale();assert.equal(next.isEnabled(),true);
  const result=await f.finish(pending);assert.equal(result.status,"complete");assert.ok(result.stages[0].restartReasons.grassResources>=1);assert.equal(next.isEnabled(),false);
});

for(const ending of ["cancel","disposed","fault","timeout","throw"] as const)test(`actual FAR activation is disabled on ${ending}`,async t=>{
  const f=fixture(t,"medium",true,true),pending=f.start({timeoutMs:1000});await f.until("current-off");const mesh=f.grassMesh()!;assert.equal(mesh.isEnabled(),true);
  if(ending==="cancel")f.game.cancelLightPreparation();
  if(ending==="disposed"){f.game.disposed=true;f.game.cancelLightPreparation();}
  if(ending==="fault"){f.game.rendererFailed=true;f.game.cancelLightPreparation();}
  if(ending==="timeout")f.advanceClock(1001);
  if(ending==="throw")f.hook(()=>{f.hook();throw Error("grass scope draw failure");});
  const result=await f.finish(pending);assert.equal(result.status,ending==="timeout"?"timeout":ending==="throw"?"failed":"disposed");assert.equal(mesh.isEnabled(),false);assert.equal(mesh.isDisposed(),false);assert.equal(f.game.cancelLightPreparation,undefined);
});

test("actual Game failed FAR initialization cannot leak a clone or report complete",async t=>{
  const f=fixture(t,"medium",true,true),resource=(f.grass as any).resources,clone=resource.clone.bind(resource),before=f.scene.meshes.length;
  resource.clone=(level:string,name:string)=>{const mesh=clone(level,name);mesh.makeGeometryUnique=()=>{throw Error("unique geometry failure");};return mesh;};
  const result=await f.finish(f.start());assert.equal(result.status,"failed");assert.equal(f.grassMesh(),undefined);assert.equal(f.scene.meshes.length,before);
  resource.clone=clone;
});
