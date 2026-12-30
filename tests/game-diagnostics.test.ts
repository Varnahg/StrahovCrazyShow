import { graphicsLifecycleFixture, graphicsFixtureEnvironment, graphicsFixtureMembers } from "./helpers/weather-door-render-fixture";
import test from "node:test";
import { doorLifecycleFixture } from "./helpers/weather-door-render-fixture";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { resolve, relative, join } from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import ts from "typescript";
import { Vector3, Quaternion } from "@babylonjs/core/Maths/math.vector";
import { Observable } from "@babylonjs/core/Misc/observable";
import { WebGpuFrameLifecycleProfile } from "../client/webgpu-frame-lifecycle-profile";
import { RaceTelemetry } from "../client/race/telemetry";
import {
  SessionDiagnostics,
  type DiagnosticsEnvironment,
} from "../client/session-diagnostics";
import { MAX_AUTHORITY_AGE_MS, NetworkTimeline } from "../client/network-timeline";
import { driverIndicators } from "../client/game-signals";
import { VEHICLES } from "../shared/vehicle-models";
import { vehicleExitAllowed } from "../shared/vehicle";
import type { AudioFrame } from "../client/audio/frame";
import { readWebGpuMainPassTiming } from "../client/gpu-diagnostics";
import { createEnvironmentProfile, type EnvironmentProfileSnapshot } from "../client/environment-profile";
import { getTreeSeasonState } from "../shared/tree-season";
import { sunState, moonState } from "../shared/weather";
import type { VegetationInput } from "../client/vegetation";
import { writeQuaternion, writeVector3 } from "../client/transform-updates";
import {
  snapshotTransportDiagnostics,
  snapshotTimelineDiagnostics,
  snapshotAcceptedAuthorityDiagnostics,
} from "../client/game-diagnostics";
import {
  validateDiagnosticsBatch,
  type DiagnosticsBatch,
} from "../shared/session-diagnostics";
import { createSessionDiagnosticsHandler } from "../server/session-diagnostics";
// @ts-expect-error Plain Node CLI has no declaration file.
import { summarizeDiagnosticFiles } from "../scripts/diagnostics-report.mjs";

// Execute the complete production frame method; replace only scene/IO dependencies.
// No copied producer implementation or actual browser/GPU is involved.
const source = ts.createSourceFile(
  "game.ts",
  readFileSync(new URL("../client/game.ts", import.meta.url), "utf8"),
  ts.ScriptTarget.Latest,
  true,
);
const declaration = source.statements.find(
  (node): node is ts.ClassDeclaration =>
    ts.isClassDeclaration(node) && node.name?.text === "Game",
)!;
const members = declaration.members.filter(
  (node) =>
    node.name &&
    [
      ...graphicsFixtureMembers,
      "renderingSnapshot",
      "updateFramePresentation",
      "setDriveSuspended",
      "suspendDrivePresentation",
      "finishDiagnosticCallback",
      "switchMinigame",
      "returnFromActivity",
      "frameSignal",
      "lastSignalFrame",
      "canServiceNetworkGap",
      "frame",
      "updateWorldPresentation",
      "updateRenderEnvironment",
      "effectiveWeather",
      "environmentProfileMetadata",
      "diagnosticContext",
      "diagnosticNetworkContext",
      "resetDiagnosticContext",
      "dispose",
      "disposeStartupAssets",
      "disposeStartupAsset",
    ].includes(node.name.getText(source)),
);
assert.ok(members.some((node) => node.name?.getText(source) === "frame"));
const compiled = ts.transpileModule(
  `class FrameGame { ${members.map((node) => node.getText(source)).join("\n")} };`,
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
    transformers: {
      before: [
        (context) => (input) => {
          const visit: ts.Visitor = (node) =>
            ts.isMetaProperty(node) &&
            node.keywordToken === ts.SyntaxKind.ImportKeyword
              ? ts.factory.createIdentifier("testImportMeta")
              : ts.visitEachChild(node, visit, context);
          return ts.visitNode(input, visit) as ts.SourceFile;
        },
      ],
    },
  },
).outputText;
// Same-realm object literals exercise the real sanitizer's plain-object policy.
const script = new Script(`(function(environment) {
  const { RaceTelemetry } = environment;
  const { createRenderPreferences, resolveVisualSettings, renderBudget, exports, Vector3, Quaternion, writeQuaternion, writeVector3, performance, document, window,
    fixedLightTrial, lightLayoutSnapshot, driverIndicators, vehicleExitAllowed, CAD_DOOR_DEFINITIONS, MAX_AUTHORITY_AGE_MS,
    testImportMeta, sessionDiagnostics, vehicleCameraCanFollow, zoneAt, applyArtLighting, getTreeSeasonState, snapshotTransportDiagnostics, snapshotTimelineDiagnostics, readWebGpuMainPassTiming, HUNT_POINTS, localizeText } = environment;
  ${compiled}
  return FrameGame;
})`);

function fixture(hostname = "localhost", fixedLightTrial = false, zoneAt = (_p: { x: number }) => "outside") {
  let clock = 100,
    renders = 0,
    contexts = 0;
  let tick: (() => void) | undefined;
  const posts: DiagnosticsBatch[] = [];
  const environment: DiagnosticsEnvironment = {
    hostname,
    now: () => clock,
    wallNow: () => 1_800_000_000_000 + clock,
    makeSessionId: () => "17971b5b-1df5-4d23-942f-dd560d8b4952",
    setInterval: (callback) => {
      tick = callback;
      return 1;
    },
    clearInterval() {},
    fetch: (async (url, init) => {
      if (String(url).endsWith("/status"))
        return new Response(
          JSON.stringify({
            enabled: true,
            schemaVersion: 1,
            sourceId: "fixture",
          }),
        );
      const batch = JSON.parse(String(init?.body)) as DiagnosticsBatch;
      posts.push(batch);
      return new Response(
        JSON.stringify({
          saved: true,
          sessionId: batch.sessionId,
          batchId: batch.batchId,
          savedAt: new Date().toISOString(),
        }),
      );
    }) as typeof fetch,
  };
  const recorder = new SessionDiagnostics(environment);
  const FrameGame = script.runInThisContext()({
    ...graphicsFixtureEnvironment,
    driverIndicators,
    vehicleExitAllowed,
    MAX_AUTHORITY_AGE_MS,
    CAD_DOOR_DEFINITIONS: [],
    fixedLightTrial,
    lightLayoutSnapshot: () => fixedLightTrial ? { active: true, reason: "fixed", keyIntensity: 0 } : undefined,
    exports: {},
    Vector3,
    Quaternion,
    writeQuaternion,
    writeVector3,
    snapshotTransportDiagnostics,
    snapshotTimelineDiagnostics,
    readWebGpuMainPassTiming,
    getTreeSeasonState,
    performance: { now: () => clock++ },
    document: { hidden: false, hasFocus: () => true, removeEventListener() {} },
    window: { devicePixelRatio: 1, removeEventListener() {} },
    testImportMeta: { env: { DEV: false } },
    sessionDiagnostics: recorder,
    RaceTelemetry,
    vehicleCameraCanFollow: () => false,
    zoneAt,
    HUNT_POINTS: [],
    localizeText: (text: string) => text,
    applyArtLighting: () => ({ night: 0, keySource: "sun" }),
  });
  const counter = { count: 1, current: 2_000_000 };
  const car = () => ({
    position: Vector3.Zero(),
    rotation: Vector3.Zero(),
    rotationQuaternion: Quaternion.Identity(),
    setEnabled() {},
    isEnabled: () => false,
  });
  const game = Object.assign(new FrameGame(), {
    ...doorLifecycleFixture(),
    ...graphicsLifecycleFixture(),
    ready: true,
    disposed: false,
    driveSuspended: false,
    startupAbort: new AbortController(),
    startupAssets: new Set(),
    renderHealth: { dispose() {} },
    network: false,
    localId: "private-local-id",
    localPlayer: {},
    actor: { position: { x: 0, y: 1, z: 2 }, speed: 0, yaw: 0, vehicle: false },
    engine: {
      getDeltaTime: () => 16,
      getRenderWidth: () => 800,
      getRenderHeight: () => 600,
      stopRenderLoop() {},
      dispose() {},
    },
    engineInstrumentation: {
      captureGPUFrameTime: true,
      gpuFrameTimeCounter: counter,
      dispose() {},
    },
    adaptive: {
      state: {
        mode: "medium",
        quality: "medium",
        targetFps: 60,
        hardwareScaling: 1,
      },
      update: () => ({}),
    },
    quality: "medium",
    timeOverride: null,
    applyAdaptiveQuality() {},
    stableLights: { update() {}, dispose() {} },
    gltfLightBudget: { prepareFrame() {}, dispose() {} },
    advanceSimulation() {},
    visualOffset: Vector3.Zero(),
    interpolateLocalPosition: () => new Vector3(0, 1, 2),
    avatars: new Map(),
    car: car(),
    parkedCar: car(),
    carSnapshots: [],
    sim: {
      dispose() {},
      car: {
        capture: () => ({
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        }),
      },
    },
    contactShadows: { set() {}, dispose() {} },
    updateCameraFollow() {},
    camera: { position: Vector3.Zero(), minZ: 0.1 },
    localAvatarPresentation: {
      update: () => ({ visible: true, resetAnimation: false }),
    },
    huntMeshes: [],
    skyWeather: {
      update: () => ({ sun: { daylight: 1 }, moon: {}, wind: { x: 0, z: 0 } }),
      dispose() {},
    },
    scene: {
      render: () => {
        renders++;
        clock += 4;
      },
      dispose() {},
    },
    labels: { render() {}, dispose() {} },
    frames: [],
    canvas: {
      dataset: { networkStage: "offline" },
      clientWidth: 800,
      clientHeight: 600,
      removeEventListener() {},
    },
    enabledMeshCandidates: { dispose() {} },
    instrumentation: { dispose() {} },
    avatarPool: { dispose() {} },
    lastStats: Infinity,
    lastGpuCounterCount: 0,
    lastGpuCounterAt: -Infinity,
    networkTimeline: new NetworkTimeline(),
    prediction: { inputs: [] },
    lastAuthorityNetwork: null,
    lastAuthorityAtMs: null,
    lastAuthorityTick: -1,
    diagnosticNetwork: {
      motionPackets: 0,
      authorityPackets: 0,
      corrections: 0,
      resyncs: 0,
      lastCorrectionMetres: null,
      lastMotionAtMs: 0,
    },
  });
  if (game.diagnosticContext) {
    const realContext = game.diagnosticContext;
    game.diagnosticContext = () => {
      contexts++;
      return realContext();
    };
  }
  return {
    game,
    recorder,
    posts,
    counter,
    environment,
    tick: () => tick?.(),
    time: (now: number) => {
      clock = now;
    },
    renders: () => renders,
    contexts: () => contexts,
    records: () => posts.flatMap((batch) => batch.records),
  };
}

test("actual environment update attributes synchronous work and reports metadata outside its interval", (t) => {
  const f = fixture();
  t.after(() => f.recorder.dispose());
  let clock = 0;
  const reports: EnvironmentProfileSnapshot[] = [];
  Object.assign(f.game.scene, {
    imageProcessingConfiguration: { exposure: 0.75 },
    meshes: [{}, {}], materials: [{}],
  });
  const skyUpdate = f.game.skyWeather.update;
  f.game.skyWeather.update = () => { clock += 2; return skyUpdate(); };
  f.game.surfacePack = { update: () => { clock += 3; } };
  f.game.cinematic = { update: () => {
    clock += 40;
    f.game.scene.imageProcessingConfiguration.exposure = 0.8;
  } };
  f.game.environmentProfile = createEnvironmentProfile(
    { hostname: "localhost", search: "?profileEnvironment=1" },
    { now: () => clock, onSlowFrame: (report) => { reports.push(report); clock += 100; } },
  );
  f.game.updateRenderEnvironment({ x: 0, y: 1, z: 2 }, undefined, false, 0.016, 12, 1234);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].totalMs, 45);
  assert.equal(reports[0].phasesMs.skyWeather, 2);
  assert.equal(reports[0].phasesMs.surfaces, 3);
  assert.equal(reports[0].phasesMs.cinematic, 40);
  assert.equal(Object.values(reports[0].phasesMs).reduce((sum, value) => sum + value, 0), 45);
  assert.deepEqual({ ...reports[0].metadata }, {
    quality: "medium", lightingInstant: 1234, daylight: 1,
    previousExposure: 0.75, exposure: 0.8, meshCount: 2, materialCount: 1,
  });
});

test("actual Game shares one UTC instant across sky and vegetation for real, demo, preparation and restored real time", t => {
  const f=fixture();t.after(()=>f.recorder.dispose());
  let now=Date.UTC(2028,1,29,23,59,45,321),clockCalls=0;
  t.mock.method(Date,"now",()=>{clockCalls++;return now;});
  const skySamples:number[]=[],vegetationInputs:VegetationInput[]=[];
  f.game.skyWeather.update=({instant}:{instant:number})=>{
    skySamples.push(instant);return {sun:sunState(instant),moon:moonState(instant),wind:{x:2,z:-1}};
  };
  f.game.vegetation={update:(input:VegetationInput)=>vegetationInputs.push(input)};
  const pos={x:0,y:1,z:2};
  const check=(instant:number,source:"regional-model"|"demo")=>{
    assert.equal(skySamples.at(-1),instant);
    const input=vegetationInputs.at(-1)!;
    assert.equal(input.season,getTreeSeasonState(instant,source),"real immutable shared model, not a copied/stub season");
    assert.equal(input.season!.source,source);assert.equal(input.season!.sampledAt,Math.floor(instant/60000)*60000);
    assert.equal(input.daylight,sunState(instant).daylight);assert.equal(input.player,pos);
    assert.deepEqual(input.wind,{x:2,z:-1,speed:Math.sqrt(5)});
  };
  assert.equal(f.game.timeOverride,null,"fixture mirrors the actual constructor default");
  f.game.updateRenderEnvironment(pos,undefined,false,.016,12);check(now,"regional-model");assert.equal(clockCalls,1);
  const leapSample=vegetationInputs.at(-1)!.season;
  now=Date.UTC(2028,2,1,0,0,15,777);
  f.game.updateRenderEnvironment(pos,undefined,false,.016,13);check(now,"regional-model");assert.notEqual(vegetationInputs.at(-1)!.season,leapSample);
  const demo=Date.UTC(2026,9,20,10,0,18,456);f.game.timeOverride=demo;
  const beforeDemoClockCalls=clockCalls;
  f.game.updateRenderEnvironment(pos,undefined,false,.016,14);check(demo,"demo");assert.equal(clockCalls,beforeDemoClockCalls,"fixed preview never consults the wall clock");
  const preparing=Date.UTC(2026,9,20,22,0,31,999);
  f.game.updateRenderEnvironment(pos,undefined,false,0,15,preparing);check(preparing,"demo");assert.equal(f.game.timeOverride,demo,"preparation samples cannot overwrite the user's selected preview");
  f.game.timeOverride=null;now=Date.UTC(2028,2,1,0,1,2,345);
  f.game.updateRenderEnvironment(pos,undefined,false,.016,16);check(now,"regional-model");
  assert.equal(skySamples.length,5);assert.equal(vegetationInputs.length,5);
});

test("one live zone sample drives the avatar, precipitation and HUD without persisting across frames", t => {
  const sampled: number[] = [];
  const f = fixture("localhost",false, p => {
    sampled.push(p.x);
    return p.x > 0 ? "b05:n02" : "outside";
  });
  t.after(() => f.recorder.dispose());
  const outside: boolean[] = [], hud: string[] = [];
  const {game} = f;
  game.precipitation = { update: (input: {outside: boolean}) => outside.push(input.outside) };
  game.engine.getFps = () => 60;
  game.scene.getActiveIndices = () => 3;
  game.instrumentation.drawCallsCounter = {current: 1};
  game.nearbyDoor = () => null;
  game.onStats = (s: {zone: string}) => hud.push(s.zone);
  game.lastStats = 0;
  for (const [i,x] of [-1,2,-1].entries()) {
    game.actor.position.x = x;
    f.time(1000+i*300);
    game.frame();
    assert.equal(game.localPlayer.zone,hud[i]);
  }
  assert.deepEqual(outside,[true,false,true]);
  assert.deepEqual(hud,["outside","b05:n02","outside"]);
  assert.deepEqual(sampled,[-1,2,-1]);
  // A standalone environment pass must not reuse the previous live frame.
  game.updateRenderEnvironment({x:3,y:1,z:0},undefined,false,.016,7);
  assert.deepEqual(outside,[true,false,true,false]);
  assert.deepEqual(sampled,[-1,2,-1,3]);
  // WebGL's drive light and precipitation use the same standalone pose.
  game.actor.vehicle = true;
  game.driveStreetSlot = true;
  game.engine.isWebGPU = false;
  game.updateRenderEnvironment({x:-2,y:1,z:0},undefined,false,.016,8);
  assert.equal(outside.at(-1),true);
  assert.deepEqual(sampled,[-1,2,-1,3,-2]);
  game.actor.vehicle = false;
  game.precipitation = undefined;
  game.lastStats = Infinity;
  game.frame();
  assert.deepEqual(sampled,[-1,2,-1,3,-2,-1]);
});

test("actual production Game.frame automatically records intervals, six phases and only fresh GPU samples", async (t) => {
  const f = fixture();
  t.after(() => f.recorder.dispose());
  f.recorder.start();
  await f.recorder.flush();
  f.game.frame();
  f.game.frame();
  f.counter.count++;
  f.counter.current = 3_000_000;
  f.game.frame();
  f.time(1200);
  f.tick();
  await f.recorder.flush();
  assert.equal(f.renders(), 3);
  const windows = f
    .records()
    .filter((record) => record.kind === "frame-window");
  assert.equal(
    windows.length,
    1,
    "real Game must feed the automatic recorder without a benchmark",
  );
  assert.deepEqual(windows[0].data.frameMs, [16, 16, 16]);
  assert.deepEqual(windows[0].data.gpuMs, [2, null, 3]);
  assert.deepEqual(
    Object.keys(windows[0].data.phaseTotals as object).sort(),
    [
      "simulation",
      "world",
      "avatarsAndCamera",
      "environment",
      "render",
      "labels",
    ].sort(),
  );
  assert.equal(
    Object.values(windows[0].data.phaseTotals as Record<string, number>).reduce(
      (a, b) => a + b,
      0,
    ),
    (windows[0].data.cpuMs as number[]).reduce((a, b) => a + b, 0),
  );
  assert.equal(
    f.contexts(),
    1,
    "context computation remains sampled rather than per-frame",
  );
});

test("actual Game pairs completed recorder and HUD work with the next frame without changing six-phase scope", async (t) => {
  const f = fixture();
  t.after(() => f.recorder.dispose());
  f.recorder.start(); await f.recorder.flush();
  f.game.engine.getDeltaTime = () => 100;
  f.game.engine.getFps = () => 10;
  f.game.scene.getActiveIndices = () => 3;
  f.game.instrumentation.drawCallsCounter = { current: 1 };
  f.game.nearbyDoor = () => null;
  f.game.lastStats = 0;
  const context = f.game.diagnosticContext;
  f.game.diagnosticContext = () => { f.time(f.environment.now() + 17); return context(); };
  let stats = 0;
  f.game.onStats = () => { stats++; f.time(f.environment.now() + 20); };
  f.time(1000); f.game.frame();
  assert.equal(stats, 1);
  const marker = f.game.completedDiagnosticCallback;
  const firstStart = marker.frameStartedAtMs, firstCpu = f.game.lastCpuFrameMs;
  assert.equal(marker.cpuMs, firstCpu);
  f.time(1100); f.game.frame();
  assert.equal(f.game.completedDiagnosticCallback, marker, "one reused marker, no new object each frame");
  assert.notEqual(marker.frameStartedAtMs, firstStart);
  f.time(2200); f.tick(); await f.recorder.flush();
  const hitch = f.records().filter(r => r.kind === "frame-hitch").find(r => r.data.previousFrame)!;
  const previous = hitch.data.previousFrame as any;
  assert.equal(previous.frameStartedAtMs, firstStart);
  assert.equal(previous.callbackCpuMs, firstCpu);
  assert.equal(previous.callbackTailMs, firstCpu - previous.cpuMs);
  assert.ok(previous.callbackTailMs >= 37, "recorder context and HUD tail are inside the completed callback");
  const windows = f.records().filter(r => r.kind === "frame-window");
  assert.ok(windows.some(r => Number(r.data.recorderMaxMs) >= 17));
  assert.deepEqual(windows.flatMap(r => r.data.previousCallbackCpuMs as any[]), [null, firstCpu]);
  for (const batch of f.posts) assert.ok(validateDiagnosticsBatch(batch));
  f.game.resetDiagnosticContext();
  assert.equal(f.game.completedDiagnosticCallback, undefined);
  f.time(2300); f.game.frame();
  f.recorder.resetFrameContext(); await f.recorder.flush();
  const lastHitch = f.records().filter(r => r.kind === "frame-hitch").at(-1)!;
  assert.equal(lastHitch.data.previousFrame, null);
});

test("the presented driver, HUD, audio and sampled diagnostics agree through thrust, coast and exit", (t) => {
  const f = fixture();
  const {game} = f;
  t.after(() => f.recorder.dispose());
  const hud: Array<ReturnType<typeof driverIndicators>> = [];
  const sounds: { seat: boolean; vehicle: boolean; thrust: number | undefined; cameraX: number }[] = [];
  let releases = 0;
  game.engine.getFps = () => 60;
  game.scene.getActiveIndices = () => 3;
  game.instrumentation.drawCallsCounter = {current: 1};
  game.nearbyDoor = () => null;
  game.onStats = (s: ReturnType<typeof driverIndicators>) => hud.push(s);
  game.lastStats = 0;
  game.driverView = true;
  game.actor.vehicle = true;
  game.actor.car = {
    model: VEHICLES.roadster, flying: true, jetCharge: 0.6, jetThrust: 1, exitSpeed: 10,
  };
  game.sim.trafficCache = [];
  game.sim.trafficVelocities = new Map();
  game.updateCameraFollow = () => { game.camera.position.x += 1; };
  game.audio = {
    update: (dt: number, frame: AudioFrame) => {
      assert(dt > 0);
      assert.equal(frame.traffic, game.sim.trafficCache);
      assert.equal(frame.velocities, game.sim.trafficVelocities);
      sounds.push({ seat: frame.cockpit, vehicle: !!frame.car, thrust: frame.car?.jetThrust, cameraX: frame.camera.position.x });
    },
    dispose: () => { releases++; },
  };
  f.time(1000);
  game.frame();
  const first = game.diagnosticContext();
  assert.equal(first.drive.driverView, true);
  assert.equal(first.drive.jetThrust, 1);
  assert.equal(first.drive.model, VEHICLES.roadster.name);
  assert(!JSON.stringify(first.drive).includes("private-local-id"));
  game.actor.car.jetThrust = 0;
  game.actor.car.jetCharge = 0;
  f.time(1300);
  game.frame();
  game.actor.vehicle = false;
  f.time(1600);
  game.frame();
  assert.equal(game.diagnosticContext().drive, undefined);
  assert.deepEqual(hud.map(s => [s.driverView, s.flightAvailable, s.flying, s.jetCharge, s.jetThrust]), [
    [true, true, true, 0.6, 1], [true, true, true, 0, 0], [false, false, false, 0, 0],
  ]);
  assert.deepEqual(sounds, [
    { seat: true, vehicle: true, thrust: 1, cameraX: 1 },
    { seat: true, vehicle: true, thrust: 0, cameraX: 2 },
    { seat: false, vehicle: false, thrust: undefined, cameraX: 3 },
  ]);
  game.dispose();
  game.dispose();
  assert.equal(releases, 1);
});

test("expired authority silences engine and jets, input on its own cannot resume them", (t) => {
  const f = fixture();
  t.after(() => f.recorder.dispose());
  const {game} = f;
  const audio: boolean[] = [], effects: boolean[] = [];
  let releases = 0, resets = 0;
  Object.assign(game, {
    network: true, driverView: true, lastAuthorityAtMs: 100,
    blur: () => { releases++; },
    carFleet: { render() {}, rootFor: () => game.car, setSuspended: (v:boolean) => effects.push(v) },
    audio: { update() {}, setSuspended: (v:boolean) => audio.push(v) },
  });
  game.sim.roadTraffic = { setRemote: (v:boolean) => { assert(v); resets++; } };
  game.actor.vehicle = true;
  game.actor.car = { model: VEHICLES.roadster, jetThrust: 1, jetCharge: 0.3, flying: true };
  game.frame();
  assert.deepEqual(effects, []);
  f.time(1000);
  game.frame();
  assert.deepEqual(effects, [true]);
  game.suspendDrivePresentation();
  assert.equal(releases, 1);
  assert.equal(resets, 1);
  game.keys = new Set(["ShiftLeft"]);
  f.time(1100);
  game.frame();
  assert.deepEqual(audio, [true]);
  assert.equal(game.actor.car.jetThrust, 1, "presentation must not rewrite authoritative physics");
  game.lastAuthorityAtMs = 1101;
  f.time(1110);
  game.frame();
  assert.deepEqual(audio, [true,false]);
  assert.deepEqual(effects, audio);
});

test("actual frame context isolates guest and dispose invalidates once without further rendering", async (t) => {
  const f = fixture();
  t.after(() => f.recorder.dispose());
  f.recorder.start();
  await f.recorder.flush();
  let transports = 0;
  f.game.onNetworkDiagnostics = () => {
    transports++;
    return { sender: { queued: 99 } };
  };
  f.game.frame();
  assert.equal(
    transports,
    0,
    "guest must not invoke multiplayer transport at all",
  );
  f.game.network = true;
  f.game.resetDiagnosticContext();
  f.game.frame();
  assert.equal(transports, 1);
  f.game.dispose();
  f.game.dispose();
  f.game.frame();
  await f.recorder.flush();
  assert.equal(f.renders(), 2);
  assert.equal(
    f.records().filter((record) => record.kind === "game-dispose").length,
    1,
  );
  assert.equal(f.game.diagnosticNetworkContext(), null);
  assert.equal(f.game.lastAuthorityNetwork, null);
});

test("actual Game lifecycle timing survives the real diagnostic privacy filter", async (t) => {
  const f = fixture();
  t.after(() => f.recorder.dispose());
  let clock = 0;
  const disposed = new Observable<unknown>();
  Object.assign(f.game.engine, {
    isWebGPU: true,
    onDisposeObservable: disposed,
    getHostWindow: () => null,
    beginFrame() { clock += 2; },
    endFrame() { clock += 4; },
    dispose() { disposed.notifyObservers(null); },
  });
  f.game.renderHealth.rendererId = 73;
  f.game.frameLifecycleProfile = new WebGpuFrameLifecycleProfile(f.game.engine, { now: () => clock });
  f.recorder.start();
  await f.recorder.flush();
  f.game.engine.beginFrame();
  f.game.engine.endFrame();
  f.game.dispose();
  await f.recorder.flush();
  const event = f.records().find((record) => record.kind === "engine-frame-profile");
  assert.ok(event);
  assert.equal(event.data.stage, "engine-disposed");
  assert.equal(event.data.rendererId, 73);
  const timing = event.data.timing as { phases: Record<string, { calls: number; cpuTotalMs: number; asyncCompletion: string }> } | undefined;
  assert.ok(timing, "technical timing must not be silently removed as a private user profile");
  assert.equal(timing.phases.beginFrame.calls, 1);
  assert.equal(timing.phases.endFrame.cpuTotalMs, 4);
  assert.equal(timing.phases.endFrame.asyncCompletion, "unobserved");
});

test("standalone lifecycle QA is loopback-only and does not enable shader inventories", () => {
  const constructor = declaration.members.find(ts.isConstructorDeclaration)!;
  const statements = constructor.body!.statements;
  const selected = statements.filter(node => {
    const code = node.getText(source);
    return code.startsWith("this.compilationProfile =") || code.startsWith("const lifecycleRequests =") ||
      code.startsWith("const lifecycleOnly =") || code.startsWith("if (this.environmentProfile || lifecycleOnly)");
  });
  assert.equal(selected.length, 4);
  const initialize = new Script(`(function(window, WebGpuCompilationProfile, WebGpuFrameLifecycleProfile, sessionDiagnostics, performance) {
    ${ts.transpileModule(selected.map(n => n.getText(source)).join("\n"), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText}
  })`).runInThisContext();
  for (const [hostname, search, expected] of [
    ["localhost", "?profileFrameLifecycle=1", true], ["LOCALHOST", "?profileFrameLifecycle=1", true],
    ["127.0.0.1", "?profileFrameLifecycle=1", true], ["[::1]", "?profileFrameLifecycle=1", true],
    ["example.com", "?profileFrameLifecycle=1", false], ["localhost", "", false],
    ["localhost", "?profileFrameLifecycle=0", false], ["localhost", "?profileFrameLifecycle=1&profileFrameLifecycle=1", false],
  ] as const) {
    let clock = 100, lifecycleCount = 0, slow: ((sample: object) => void) | undefined;
    const events: unknown[] = [], game = { engine: {}, environmentProfile: undefined, renderHealth: { rendererId: 1 } };
    initialize.call(game, { location: { hostname, search } }, class {
      constructor(_engine: object, options: { captureShaderInventory: boolean; captureUnusedDefineInventory: boolean }) {
        assert.equal(options.captureShaderInventory, false); assert.equal(options.captureUnusedDefineInventory, false);
      }
    }, class {
      constructor(_engine: object, options: { onSlowCall: (sample: object) => void }) { lifecycleCount++; slow = options.onSlowCall; }
    }, { event: (...args: unknown[]) => events.push(args) }, { now: () => clock });
    assert.equal(lifecycleCount, Number(expected));
    if (slow) {
      for (let i = 0; i < 20; i++) slow({ phase: "endFrame", cpuMs: 30 });
      assert.equal(events.length, 8);
      clock = 1100; slow({ phase: "endFrame", cpuMs: 30 }); assert.equal(events.length, 9);
    }
  }
});

test("production benchmark boundaries retain actual lifecycle counters through both privacy passes", async (t) => {
  const f = fixture(); t.after(() => f.recorder.dispose());
  let clock = 0;
  Object.assign(f.game.engine, { isWebGPU: true, getHostWindow: () => null,
    beginFrame() { clock += 2; }, endFrame() { clock += 4; } });
  f.game.renderHealth.rendererId = 73;
  f.game.frameLifecycleProfile = new WebGpuFrameLifecycleProfile(f.game.engine, { now: () => clock });
  t.after(() => f.game.frameLifecycleProfile.dispose());
  function boundary(methodName: string, stage: string) {
    const method = declaration.members.find(n => n.name?.getText(source) === methodName)!;
    let found: ts.IfStatement | undefined;
    function visit(node: ts.Node) {
      if (ts.isIfStatement(node) && node.expression.getText(source) === "this.frameLifecycleProfile" &&
          node.thenStatement.getText(source).includes(JSON.stringify(stage))) found = node;
      ts.forEachChild(node, visit);
    }
    visit(method); assert.ok(found, stage);
    return new Script(`(function(sessionDiagnostics) { ${found.getText(source)} })`).runInThisContext();
  }
  f.recorder.start(); await f.recorder.flush();
  boundary("startBenchmark", "benchmark-start").call(f.game, f.recorder);
  f.game.engine.beginFrame(); f.game.engine.endFrame();
  boundary("frame", "benchmark-end").call(f.game, f.recorder);
  await f.recorder.flush();
  const records = f.posts.flatMap(batch => validateDiagnosticsBatch(batch)!.records)
    .filter(r => r.kind === "engine-frame-profile");
  assert.deepEqual(records.map(r => r.data.stage), ["benchmark-start", "benchmark-end"]);
  assert.equal(records[1].data.slowEventLimitPerSecond, 8);
  const start = records[0].data.timing as any, end = records[1].data.timing as any;
  assert.equal(end.phases.endFrame.cpuTotalMs - start.phases.endFrame.cpuTotalMs, 4);
});

test("real Game frames survive recorder, validator, local collector and report with bounded own telemetry", async (t) => {
  const base = resolve(process.env.GAME_DIAGNOSTICS_TEST_CACHE ?? ".cache/game-frame-feature");
  await mkdir(base, { recursive: true });
  const directory = await mkdtemp(join(base, "collector-"));
  t.after(async () => {
    assert.ok(
      relative(base, directory).startsWith("collector-") &&
        !relative(base, directory).includes(".."),
    );
    await rm(directory, { recursive: true, force: true });
  });
  const f = fixture("localhost", true);
  f.game.hitchTiming = {
    gameStart() {}, gameEnd() {},
    pipelineLag: () => ({ frameId: 101, withSync: 2, withoutSync: 96, unknown: 2 }),
  };
  t.after(() => f.recorder.dispose());
  const handler = createSessionDiagnosticsHandler({
    directory,
    listenHost: "127.0.0.1",
    now: () => f.environment.now(),
    source: async () => ({
      kind: "working-tree",
      gitHead: "f".repeat(40),
      contentSha256: "b".repeat(64),
      dirty: true,
      buildSnapshotId: null,
      capturedAtUTC: "2026-10-14T20:00:00Z",
      scope: "deterministic in-process test",
      files: 1,
    }),
  });
  const batches: DiagnosticsBatch[] = [];
  f.environment.fetch = (async (url, init) => {
    const body = init?.body ? String(init.body) : "";
    if (body) {
      const batch = validateDiagnosticsBatch(JSON.parse(body));
      assert.ok(
        batch,
        "real recorder batch must meet the server wire contract",
      );
      batches.push(batch);
    }
    const request = Readable.from(
      body ? [Buffer.from(body)] : [],
    ) as IncomingMessage;
    Object.assign(request, {
      method: init?.method ?? "GET",
      url: String(url),
      headers: {
        host: "127.0.0.1:2567",
        origin: "http://127.0.0.1:2567",
        referer: "http://127.0.0.1:2567/",
        "content-type": "application/json",
      },
      socket: { localAddress: "127.0.0.1", remoteAddress: "127.0.0.1" },
    });
    let status = 0,
      content = "";
    const response = {
      setHeader() {},
      writeHead(code: number) {
        status = code;
        return this;
      },
      end(value: string) {
        content = value;
      },
    } as unknown as ServerResponse;
    assert.equal(await handler(request, response), true);
    assert.ok(
      status >= 200 && status < 300,
      `collector returned ${status}: ${content}`,
    );
    return new Response(content, { status });
  }) as typeof fetch;
  f.game.network = true;
  f.game.canvas.dataset.networkStage = "connected";
  f.game.onNetworkDiagnostics = () => ({
    sender: { queued: 3, token: "transport-private" },
    profile: "private-profile",
  });
  f.recorder.start();
  await f.recorder.flush();
  for (const [index, callbacks, droppedTotalMs] of [
    [0, 100, 4000],
    [1, 160, 4283.33],
    [2, 220, 4283.33],
  ]) {
    f.time(100 + index * 1100);
    f.game.lastAuthorityNetwork = snapshotAcceptedAuthorityDiagnostics({
      network: {
        clock: {
          callbacks,
          droppedTotalMs,
          elapsedMs: 16,
          cpuMs: 2,
          elapsedMaxMs: 1109,
          cpuMaxMs: 1108,
          token: "server-private",
        },
        queue: {
          resolution: "scheduled-tick",
          ack: index,
          depth: 2,
          rejected: { late: 1 },
          players: ["private-peer"],
        },
      },
    });
    f.game.frame();
  }
  f.time(3400);
  f.tick();
  await f.recorder.flush();
  const records = batches.flatMap((batch) => batch.records);
  const windows = records.filter((record) => record.kind === "frame-window");
  assert.equal(windows.length, 3);
  assert.deepEqual((windows[0].data.context as any).lightLayout, { active: true, reason: "fixed", keyIntensity: 0 });
  assert.deepEqual((windows[0].data.context as any).pipelineLag, { frameId: 101, withSync: 2, withoutSync: 96, unknown: 2 });
  assert.equal(
    (windows[0].data.context as any).network.server.queue.rejected.late,
    1,
    "nested scalar survives both sanitizer passes",
  );
  assert.equal(
    (windows[0].data.context as any).network.transport.sender.queued,
    3,
  );
  const path = join(directory, f.environment.makeSessionId() + ".jsonl");
  const stored = await readFile(path, "utf8");
  for (const value of [
    "transport-private",
    "private-profile",
    "server-private",
    "private-peer",
    "private-local-id",
  ])
    assert.equal(stored.includes(value), false);
  const report = await summarizeDiagnosticFiles([path]);
  assert.equal(report.performance.frames, 3);
  assert.equal(report.serverClock.observed.callbacks, 120);
  assert.ok(Math.abs(report.serverClock.observed.droppedMs - 283.33) < 1e-6);
  assert.equal(f.recorder.status().dropped, 0);
});

test("disabled recorder performs no context work and not-ready/disposed Game produces no frames", async () => {
  const f = fixture("example.com");
  f.recorder.start();
  f.game.frame();
  assert.equal(f.renders(), 1);
  assert.equal(f.contexts(), 0);
  f.game.ready = false;
  f.game.frame();
  f.game.ready = true;
  f.game.disposed = true;
  f.game.frame();
  assert.equal(f.renders(), 1);
  assert.equal(f.posts.length, 0);
});

test("Game.switchMinigame isolates the return interval and the first outstanding GPU reading", async t => {
  for (const applying of [false, true]) {
    const f = fixture();
    t.after(() => f.recorder.dispose());
    f.recorder.start();
    await f.recorder.flush();
    const g = f.game;
    Object.assign(g, {
      setUiModal() {}, selectTarget() {}, suspendDrivePresentation() {},
      race: { isActive: () => false, snapshot: () => null },
      canvas: { dataset: {} },
    });
    g.switchMinigame(true, "race");
    g.switchMinigame(false, "race");
    g.graphicsApplying = applying;
    g.engine.getDeltaTime = () => 171;
    g.frame();
    g.graphicsApplying = false;
    g.engine.getDeltaTime = () => 16;
    g.frame();
    f.recorder.resetFrameContext();
    await f.recorder.flush();
    const events = f.records();
    const returns = events.filter(r => r.kind === "action" && r.data.action === "race-return-frame");
    assert.equal(returns.length, 1);
    assert.equal(returns[0].data.frameMs, 171);
    const windows = events.filter(r => r.kind === "frame-window");
    assert.equal(windows.length, 1);
    assert.deepEqual(windows[0].data.frameMs, [16]);
    assert.deepEqual(windows[0].data.gpuMs, [null]);
  }
});

test("night dispatch records only a seeker's own position and returns once without advancing the main world", async t => {
  const f = fixture();
  t.after(() => f.recorder.dispose());
  f.recorder.start();
  await f.recorder.flush();
  const g = f.game;
  let active = true;
  let draws = 0;
  const frame = { phase: "lobby", mapIndex: 2, heat: 7, players: [{ name: "secret-peer" }], collected: 0 };
  const signal = {
    isActive: () => active,
    render() { draws++; },
    snapshot: () => ({ frame, loaded: true, light: true, menu: false, me: { x: 8, z: -7, alive: true } }),
  };
  Object.assign(g, { signal, setUiModal() {}, selectTarget() {}, suspendDrivePresentation() {}, canvas: { dataset: {} } });
  g.switchMinigame(true, "signal");
  f.time(120); g.frame();
  f.time(140); g.frame();
  frame.phase = "running";
  f.time(190); g.frame();
  f.time(214); g.frame();
  assert.equal(draws, 4);
  assert.equal(f.renders(), 0);
  active = false;
  g.switchMinigame(false, "signal");
  g.frame();
  g.frame();
  f.recorder.resetFrameContext();
  await f.recorder.flush();
  const records = f.records();
  assert.equal(records.filter(r => r.data.action === "signal-return-frame").length, 1);
  assert.doesNotMatch(JSON.stringify(records), /secret-peer/);
  const windows = records.filter(r => r.kind === "frame-window");
  assert.deepEqual(windows.map(r => r.data.frameMs), [[20], [24], [16]]);
  assert.equal((windows[1].data.context as { phase: string }).phase, "running");
  assert.equal(f.renders(), 2);
});
