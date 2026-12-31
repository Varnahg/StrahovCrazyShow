import { AuthoredLightPreparation } from "./authored-light-preparation";
import { TouchControls } from "./touch/controls";
import type { RaceSession } from "./race/session";
import { RaceTelemetry } from "./race/telemetry";
import type { SignalSession } from "./signal/session";
import type { RaceWorld } from "./race/world-visit";
import { applyCircuitFill } from "./race/night";
import { racePortal } from "./race/portal";
import "./render-shaders";
import { sessionDiagnostics } from "./session-diagnostics";
import { authorityDeliveryTiming, type ReceivedAuthority } from "./authority-buffer";
import { GameplayHitchTiming } from "./gameplay-hitch-timing";
import { GAMEPLAY_MAX_FPS, limitGameplay } from "./frame-rate-limit";
import type { ProductionPlayback } from "./production-playback";
import { DriveRenderProfile } from "./drive-render-profile";
import { SceneFrameMetrics } from "./scene-frame-metrics";
import { RenderedFrameCapture } from "./rendered-frame-capture";
import type { FeedbackFrame } from "../shared/feedback";
import { createEnvironmentProfile } from "./environment-profile";
import { WebGpuFrameLifecycleProfile } from "./webgpu-frame-lifecycle-profile";
import { WebGpuStartupCpuProfile } from "./webgpu-startup-cpu-profile";
import { ShaderSyntaxCache } from "./shader-syntax-cache";
import { CreateShaderSyntaxCache } from "@babylonjs/core/Engines/Processors/shaderProcessor";
import {
  snapshotAcceptedAuthorityDiagnostics,
  snapshotTransportDiagnostics,
  snapshotTimelineDiagnostics,
  type AcceptedAuthorityDiagnostics,
} from "./game-diagnostics";
import { MAX_AUTHORITY_AGE_MS, NetworkTimeline, type TimelinePresentation } from "./network-timeline";
import { INPUT_SEND_INTERVAL_MS } from "./network-input-buffer";
import type { TimelineInput } from "../shared/input-timeline";
import { SceneTextureDiagnostics } from "./texture-diagnostics";
import { StableLightState } from "./stable-light-state";
import { GltfLightBudget } from "./gltf-light-budget";
import { SceneObjectBudget } from "./scene-object-budget";
import { prepareLightVariants } from "./light-preparation";
import { prepareRenderQualities } from "./render-quality-preparation";
import { WebGpuPipelinePreparation } from "./webgpu-pipeline-preparation";
import { WebGpuShaderPreparation } from "./webgpu-shader-preparation";
import { StartupMaterialReadiness } from "./startup-material-readiness";
import { arePreparationEffectsReady } from "./strict-material-preparation";
import { selectLightingPreview } from "./lighting-preview";
import { getTreeSeasonState } from "../shared/tree-season";
import geometryRelease from "../shared/data/assets/geometry-release-20261111.json";
import quarterTreeCatalog from "../shared/data/assets/tree-quarter-rollout-20261113.json";
import {
  AvatarPrimitivePool,
  createAvatarRig,
  type AvatarRig,
} from "./avatar-renderer";
import { buildWorld } from "./world-renderer";
import { captureModelReview } from "./model-review";
import { resolveTerrainReview, resolveTreePilot, terrainReviewPose, terrainReviewIdentity, type TerrainReviewPreset } from "./terrain-review";
import { captureRenderCostInventory } from "./render-cost";
import { MeshDrawProfile } from "./mesh-draw-profile";
import { ProductionMeshTrace } from "./production-mesh-trace";
import { snapshotBenchmarkDiagnostics } from "./benchmark-snapshot";
import { EnabledMeshCandidates } from "./active-mesh-candidates";
import { installStaticDrawBatches } from "./static-draw-batches";
import { publicRenderer } from "./render-options.mjs";
import { writeQuaternion, writeVector3 } from "./transform-updates";
import {
  BenchmarkRenderProfile,
  BENCHMARK_RENDER_CPU_SCOPE,
} from "./benchmark-render-profile";
import { AvatarAnimator } from "./animation";
import { AvatarLodController, enableAvatarTriangleBudget } from "./avatar-lod";
import { LocalAvatarPresentation } from "./local-avatar-presentation";
import { ContactShadows } from "./contact-shadows";
import { SceneInstrumentation } from "@babylonjs/core/Instrumentation/sceneInstrumentation";
import { EngineInstrumentation } from "@babylonjs/core/Instrumentation/engineInstrumentation";
import "@babylonjs/core/Engines/Extensions/engine.query";
import "@babylonjs/core/Engines/AbstractEngine/abstractEngine.timeQuery";
import {
  AdaptiveQualityController,
  type AdaptiveQualitySnapshot,
} from "./adaptive-quality";
import {
  isRenderQualityMode,
  isRenderTargetFps,
  MANUAL_HARDWARE_SCALING,
  type RenderQuality,
  type RenderQualityMode,
  renderBudget,
  createRenderPreferences,
  parseRenderPreferences,
  resolveVisualSettings,
  sameRenderPreferences,
  type RenderPreferences,
  type EffectiveVisualSettings,
  type GraphicsApplicationState,
  type VisualFeatures,
} from "../shared/render-quality";
import { GraphicsTransition, graphicsOperation } from "./graphics-transition";
import { paintStartupStage } from "./startup-progress";
import {
  readGpuDiagnostics,
  readWebGpuMainPassTiming,
  type GpuDiagnostics,
} from "./gpu-diagnostics";
import {
  measurePresentationRate,
  type PresentationRateMeasurement,
} from "./presentation-rate";
import { CinematicAtmosphere } from "./cinematic";
import { clampOrbitPitch, FirstPersonLook, nextCameraPitch, YAW_RADIANS_PER_UNIT } from "./camera-look";
import { MouseLookLock } from "./cockpit-look";
import { SurfacePack } from "./surface-pack";
import { B6_LAYOUT } from "../shared/b6-interior";
import { groundHeight, PARKING_SLOTS } from "../shared/terrain";
import type { B6RealityController } from "./b6-reality";
import type { CadBuildingsController, CadExteriorLods } from "./cad-buildings";
import { ALL_CAD_BUILDINGS, CAD_DOOR_DEFINITIONS, CAD_DOOR_DEFINITION_HASH, hasCadBuilding, cadLevelHeight, cadDoorCandidatesAt } from "../shared/cad-buildings";
import { CadDoorStateStore, cadDoorPose, CAD_DOOR_INTERACTION_RANGE, type CadDoorSnapshot, type CadDoorState } from "../shared/cad-doors";
import type { CadDoorTimeline } from "../shared/cad-door-timeline";
import { changedDoorStates } from "./door-snapshot";
import { applyArtLighting } from "./art-lighting";
import { fixedLightTrial, lightLayoutSnapshot } from "./light-layout";
import { VehicleLighting } from "./vehicle-lighting";
import { DriverCockpit } from "./vehicle-cockpit";
import { GameAudio } from "./audio";
import { driverIndicators, sameJetState } from "./game-signals";
import { CarFleet } from "./car-fleet";
import { PlayerFlashlight } from "./flashlight";
import { localizeText, t } from "./i18n";
import { MapNavigator, type PlanMapRoute } from "./map-navigation";
import { createNavigationClearance } from "./navigation-physics";
import { PrecipitationRenderer } from "./precipitation-renderer";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";
import { getRendererInfo } from "./gpu-diagnostics";
import { RenderHealth, type RenderHealthSnapshot } from "./render-health";
import { waitForRenderStartup } from "./render-startup";
import { WebGpuCompilationProfile } from "./webgpu-compilation-profile";
import { installPipelineOwners } from "./pipeline-owner";
import { Scene } from "@babylonjs/core/scene";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Vector3, Matrix, Quaternion } from "@babylonjs/core/Maths/math.vector";
import { VEHICLE_TUNING, vehicleExitAllowed, type VehicleState } from "../shared/vehicle";
import {
  movementFromKeys,
  vehicleChaseYaw,
  vehicleCameraCanFollow,
} from "../shared/controls";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { PointLight } from "@babylonjs/core/Lights/pointLight";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { VertexData } from "@babylonjs/core/Meshes/mesh.vertexData";
import { Ray } from "@babylonjs/core/Culling/ray";
import { ScreenLabels } from "./labels";
import {
  pickWorldTarget,
  pointerOrbits,
  POINTER_CLICK_SLOP,
  textEntryTarget,
  worldKeyboardAllowed,
  type PickTarget,
  type WorldSelection,
} from "./interaction";
import earcut from "earcut";
import { Simulation, initPhysics, CHARACTER_RADIUS, CHARACTER_HALF_HEIGHT, type Actor } from "../shared/simulation";
import {
  PLACES,
  SPAWN,
  CAR_SPAWN,
  B6_ENTRY,
  HUNT_POINTS,
  zoneAt,
} from "../shared/world";
import { type Weather } from "../shared/weather";
import { createWeatherScenario, type WeatherScenarioId } from "../shared/weather-scenarios";
import { SkyWeatherController } from "./sky-weather";
import type { VegetationController } from "./vegetation";
import type { TransitRenderer } from "./transit-renderer";
import {
  getPreviewArrival,
  TRANSIT_NAVIGATION,
  sampleTransit,
} from "../shared/transit";
import type {
  Player,
  Profile,
  Input,
  Vec3,
} from "../shared/types";
import {
  canonicalInput,
  FIXED_DT,
  PredictionHistory,
  SnapshotBuffer,
  type MotionPacket,
  type Authority,
} from "../shared/netcode";

const treeCatalog = geometryRelease.trees;
const defaultTreeCatalog = quarterTreeCatalog;
const MAX_MESH_DRAW_SAMPLES = 64;
const vectorNear = (a: Vec3, b: Vec3, tolerance: number) =>
  Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < tolerance;
const quaternionNear = (
  a: VehicleState["rotation"],
  b: VehicleState["rotation"],
) =>
  Math.min(
    Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z, a.w - b.w),
    Math.hypot(a.x + b.x, a.y + b.y, a.z + b.z, a.w + b.w),
  ) < 0.0001;
const arrayNear = (a: number[], b: number[], tolerance: number) =>
  a.length === b.length &&
  a.every((value, index) => Math.abs(value - b[index]) < tolerance);

/** Equal translation alone is not equal vehicle dynamics: steering, forces and
 * roll/rotation can diverge before position does. Driver identity is local in
 * the prediction world and intentionally compared only as occupied/vacant. */
function vehiclePredictionMatches(
  a: VehicleState | undefined,
  b: VehicleState | undefined,
) {
  return (
    !!a &&
    !!b &&
    a.id === b.id &&
    !!a.driverId === !!b.driverId &&
    a.parked === b.parked &&
    sameJetState(a, b) &&
    a.sleeping === b.sleeping &&
    vectorNear(a.position, b.position, 0.003) &&
    quaternionNear(a.rotation, b.rotation) &&
    vectorNear(a.linvel, b.linvel, 0.015) &&
    vectorNear(a.angvel, b.angvel, 0.001) &&
    vectorNear(a.force, b.force, 0.001) &&
    vectorNear(a.torque, b.torque, 0.001) &&
    vectorNear(a.parking.position, b.parking.position, 0.003) &&
    quaternionNear(a.parking.rotation, b.parking.rotation) &&
    Math.abs(a.steering - b.steering) < 0.0001 &&
    arrayNear(a.wheelSpin, b.wheelSpin, 0.001) &&
    arrayNear(a.wheelSuspension, b.wheelSuspension, 0.0001) &&
    a.wheelContact.length === b.wheelContact.length &&
    a.wheelContact.every((value, i) => value === b.wheelContact[i])
  );
}

type LightingReadiness = {
  isReady(): boolean;
  canWaitForPipeline?(): boolean;
};

type GraphicsConfiguration = {
  preferences: RenderPreferences;
  effective: EffectiveVisualSettings;
  /** Previous material grading is renderer state, never a stored player setting. */
  imageProcessingEnabled?: boolean;
};

export type GameStats = {
  fps: number;
  triangles: number;
  mainTriangles?: { current: number | null; maximum: number | null };
  drawCalls: number;
  x: number;
  y: number;
  z: number;
  speed: number;
  yaw: number;
  vehicle: boolean;
  vehicleName?: string;
  flightAvailable?: boolean;
  driverView?: boolean;
  driveSuspended?: boolean;
  flying?: boolean;
  jetCharge?: number;
  jetThrust?: number;
  flashlight: boolean;
  zone: string;
  hint: string;
  rendering: AdaptiveQualitySnapshot;
  gpu: GpuDiagnostics;
  cpuFrameMs: number | null;
  gpuFrameMs: number | null;
};
export type Benchmark = {
  date: string;
  sourceSnapshotId: string | null;
  terrainReview?: ReturnType<typeof terrainReviewIdentity>;
  treePilot?: "own" | "mtree";
  treeSeason?: { sampledAt: number; source: "regional-model" | "demo"; phaseDay: number };
  durationSeconds: number;
  frames: number;
  averageFps: number;
  p95FrameMs: number;
  p99FrameMs: number;
  renderErrorCount: number;
  assetLoadErrorCount: number;
  renderHealth?: {
    start: RenderHealthSnapshot;
    end: RenderHealthSnapshot;
    valid: boolean;
  };
  compilation?: {
    start: ReturnType<WebGpuCompilationProfile["snapshot"]>;
    end: ReturnType<WebGpuCompilationProfile["snapshot"]>;
  };
  avatars: number;
  viewport: { width: number; height: number };
  renderResolution: { width: number; height: number };
  quality: string;
  renderer: unknown;
  triangles: number;
  triangleCountScope: "all-render-passes";
  drawCalls: number;
  ambient: { buses: number; passengers: number; cars: number };
  avatarLod: Record<string, number>;
  grassClumps: number;
  sceneView: {
    position: { x: number; y: number; z: number };
    yaw: number;
    pitch: number;
    lightingInstant: number;
    camera: {
      position: Vec3;
      fov: number;
      minZ: number;
      maxZ: number;
      viewMatrix: number[];
      projectionMatrix: number[];
    };
  };
  realityPack: {
    architecture: unknown;
    landmarks: unknown;
    referenceOnly: true;
    campusExterior: unknown;
    outdoorArtifacts: unknown;
    b6: unknown;
    cadBuildings: unknown;
    cadInteriorVisibility: unknown;
    parkedCars: number;
  };
  modelReview: ReturnType<typeof captureModelReview>;
  renderCost: {
    inventory: ReturnType<typeof captureRenderCostInventory>;
    shadows: unknown;
    surfaces: unknown;
    vegetation: unknown;
  };
  rendering: AdaptiveQualitySnapshot;
  gpu: GpuDiagnostics;
  frameWork: {
    cpuMs: number | null;
    gpuMs: number | null;
    webgpuMainPassMs?: number | null;
    webgpuMainPassScope?: "main-render-pass-only";
  };
  frameBreakdownMs: Record<string, number>;
  /** Nested Babylon CPU timings, not additive and never GPU timings. */
  engineCpuBreakdownMs: Record<string, number>;
  engineCpuBreakdownScope: typeof BENCHMARK_RENDER_CPU_SCOPE;
  frameIntervalsMs: number[];
  weatherAtStart: Weather | null;
  weatherAtEnd: Weather | null;
  presentationRate: PresentationRateMeasurement | null;
};
type Avatar = AvatarRig & {
  profile: string;
  target: Player;
  animation: AvatarAnimator;
  lod: AvatarLodController;
  floorQuery?: (x: number, z: number) => number | undefined;
};

/** While airborne the pedal only controls thrust. The handbrake still brakes. */
export function driverBrakeLight(speed: number, pedal: number, handbrake: boolean, flying: boolean) {
  return handbrake || (!flying && speed * pedal < -VEHICLE_TUNING.directionChangeSpeed);
}

export class Game {
  race?: RaceSession;
  signal?: SignalSession;
  private raceWorld?: RaceWorld;
  private raceTelemetry?: RaceTelemetry;
  private returnFromActivity?: "race" | "signal";
  private lastSignalFrame?: { start: number; phase: string; map: number; heat: number };
  attachRace(session: RaceSession) {
    if (!this.network || this.race) return;
    this.race = session;
    racePortal(this.scene);
    this.raceWorld = {
      camera: this.camera,
      canLook: () => {
        const view = session.snapshot();
        return !!view && !view.confirmExit && !view.leaving &&
          (view.frame.phase === "running" || view.frame.phase === "countdown");
      },
      isolate: hide => {
        hide(this.car);
        hide(this.parkedCar);
        hide(this.selectionMarker);
        for (const bay of PARKING_SLOTS) hide(this.carFleet?.rootFor(bay.id));
        for (const avatar of this.avatars.values()) hide(avatar.root);
        for (const token of this.huntMeshes) hide(token);
        this.transit?.hideForRace(hide);
        this.contactShadows.hideForRace(hide);
      },
      prepare: (car, dt) => {
        const pos = car.position;
        this.updateWorldPresentation(pos);
        this.cadBuildings?.updateVisibility(this.camera.position);
        const { night } = this.updateRenderEnvironment(pos, undefined, false, dt, performance.now() / 1000,
          undefined, false, "outside", car);
        applyCircuitFill(this.ambient, night);
        return night;
      },
      draw: () => {
        this.raceTelemetry?.beforeDraw();
        this.gltfLightBudget.prepareFrame();
        this.stableLights.update();
        this.scene.render();
        this.raceTelemetry?.afterDraw();
      },
    };
  }
  switchMinigame(active: boolean, kind: "race" | "signal") {
    this.completedDiagnosticCallback = undefined;
    this.returnFromActivity = !active && sessionDiagnostics.isRecording ? kind : undefined;
    this.lastSignalFrame = undefined;
    this.raceTelemetry?.close();
    this.raceTelemetry = active && kind === "race" && this.race && sessionDiagnostics.isRecording
      ? new RaceTelemetry(sessionDiagnostics, this.race) : undefined;
    if (kind === "signal" && sessionDiagnostics.isRecording) {
      sessionDiagnostics.resetFrameContext();
      sessionDiagnostics.event("action", { action: active ? "signal-enter" : "signal-leave" });
    }
    // A respawn requested after join but before its acknowledgement was
    // deliberately ignored by the server, so no respawn reply can follow.
    if (active && this.respawnPending) {
      this.respawnPending = false;
      delete this.canvas.dataset.recoveryStage;
    }
    this.setUiModal(active);
    this.selectTarget(null);
    this.suspendDrivePresentation();
    this.audio?.setSuspended(true);
    this.hitchTiming?.visibilityChanged();
    this.productionPlayback?.reset();
    this.lastNetworkFrameEndMs = undefined;
    if (active && document.pointerLockElement === this.canvas) document.exitPointerLock();
  }
  engine: AbstractEngine;
  scene: Scene;
  camera: UniversalCamera;
  labels: ScreenLabels;
  contactShadows: ContactShadows;
  instrumentation: SceneInstrumentation;
  engineInstrumentation: EngineInstrumentation;
  gpu: GpuDiagnostics;
  adaptive = new AdaptiveQualityController({ maxRenderFps: GAMEPLAY_MAX_FPS });
  graphicsApplying = false;
  onGraphicsState?: (state: GraphicsApplicationState) => void;
  private graphicsState: GraphicsApplicationState = { applying: false, phase: null, error: null, restartRequired: false };
  private graphicsTransition?: GraphicsTransition<GraphicsConfiguration>;
  private appliedVisualSettings?: EffectiveVisualSettings;
  private graphicsSettingsRevision = 0;
  private graphicsPreparationPreferences?: RenderPreferences;
  private visualLoadRevision = 0;
  private pendingVisualLoad = false;
  private visualLoadError: unknown;
  private vegetationPolicy?: Pick<VisualFeatures, "groundVegetation" | "trees">;
  appliedQualityRevision = -1;
  lastCpuFrameMs: number | undefined;
  private completedDiagnosticCallback?: { frameStartedAtMs: number; cpuMs: number };
  private lastNetworkFrameEndMs?: number;
  private hitchTiming?: GameplayHitchTiming;
  lastGpuFrameMs: number | undefined;
  lastGpuCounterCount = 0;
  private lastMainPassCounterCount = 0;
  lastGpuCounterAt = -Infinity;
  presentationRate: PresentationRateMeasurement | null = null;
  worldControllers?: ReturnType<typeof buildWorld>;
  cinematic?: CinematicAtmosphere;
  surfacePack?: SurfacePack;
  b6Reality?: B6RealityController;
  cadBuildings?: CadBuildingsController;
  cameraArm = 8;
  private readonly localAvatarPresentation = new LocalAvatarPresentation();
  private readonly audio?: GameAudio;
  sim!: Simulation;
  actor!: Actor;
  localId = "guest";
  onInput?: (input: TimelineInput) => void;
  onPredictionReset?: (priority?: boolean) => void;
  onAction?: (action: string, data?: unknown) => void | boolean;
  onStats?: (stats: GameStats) => void;
  onRendererFailure?: (message: string) => void;
  onNotice?: (message: string) => void;
  onBenchmark?: (result: Benchmark) => void;
  private localPreparationDiagnostics = false;
  private lightingReadiness?: {
    quality: string; stage: string; lastGate: string | null;
    mesh: string | null; material: string | null;
    waits: { mesh: number; precipitation: number; pipeline: number; health: number; effects: number };
  };
  onSelection?: (selection: WorldSelection | null) => void;
  selectedTarget: WorldSelection | null = null;
  selectionMarker?: Mesh;
  uiModal = false;
  orbiting = false;
  pointerPress?: {
    id: number;
    x: number;
    y: number;
    lastX: number;
    lastY: number;
    button: number;
    moved: boolean;
  };
  setUiModal(blocked: boolean) {
    this.uiModal = blocked;
    if (blocked) this.blur();
    this.touch?.refresh();
  }
  selectTarget(selection: WorldSelection | null) {
    this.selectedTarget = selection;
    this.onSelection?.(selection);
  }
  /** Capture has no render/camera mutation or transport; the engine owns submission. */
  captureFeedback(signal?: AbortSignal) {
    if (!this.ready || this.disposed || this.rendererFailed)
      return Promise.resolve({ capture: { state: "unavailable" as const, reason: "no-frame" }, image: null });
    this.feedbackCapture ??= new RenderedFrameCapture({
      engine: this.engine,
      frame: (): FeedbackFrame | null => {
        if (!this.ready || this.disposed || this.rendererFailed || !this.feedbackFrameId) return null;
        const position = this.avatars.get(this.localId)?.root.position ?? this.actor.position;
        const camera = this.camera.globalPosition;
        const rotation = this.camera.rotationQuaternion?.toEulerAngles() ?? this.camera.rotation;
        return {
          frameId: this.feedbackFrameId,
          renderedAtUTC: new Date(performance.timeOrigin + this.feedbackRenderCompletedAtMs).toISOString(),
          renderCompletedAtMs: this.feedbackRenderCompletedAtMs,
          position: { x: position.x, y: position.y, z: position.z },
          camera: { x: camera.x, y: camera.y, z: camera.z, yaw: rotation.y, pitch: rotation.x },
          renderWidth: this.engine.getRenderWidth(), renderHeight: this.engine.getRenderHeight(),
          cssWidth: this.canvas.clientWidth, cssHeight: this.canvas.clientHeight,
          quality: this.quality,
          backend: this.engine.isWebGPU ? this.engine.compatibilityMode ? "webgpu" : "webgpu-fast" : "webgl2",
        };
      },
    });
    return this.feedbackCapture.capture(signal);
  }
  benchmark?: {
    start: number;
    frames: number[];
    minAvatars: number;
    work: Record<string, number>;
    engineWork: Record<string, number>;
    profile: BenchmarkRenderProfile;
    weatherAtStart: Weather | null;
    healthAtStart: RenderHealthSnapshot;
    compilationAtStart: ReturnType<WebGpuCompilationProfile["snapshot"]>;
  };
  network = false;
  terrainReview: TerrainReviewPreset | null = null;
  ready = false;
  get footFirstPerson() {
    return !this.actor?.vehicle;
  }
  private cockpit?: DriverCockpit;
  private driverView = false;
  private driveSuspended = false;
  private glanceYaw = 0;
  private glancePitch = 0;
  private mouseLook?: MouseLookLock;

  toggleCarView() {
    if (!this.actor.vehicle || this.uiModal || this.terrainReview || this.respawnPending) return;
    this.alignVehicleCamera(!this.driverView);
  }
  lastCameraInput = 0;
  private eyeLook?: FirstPersonLook;
  vehicleCameraSnap = false;
  alignVehicleCamera(driverView = false) {
    this.touch?.refresh();
    if (this.pointerPress || this.orbiting) this.cancelDrag();
    if (this.mouseLook) this.mouseLook.release();
    else if (this.canvas && globalThis.document?.pointerLockElement === this.canvas) document.exitPointerLock();
    this.driverView = this.actor.vehicle && driverView;
    this.glanceYaw = this.glancePitch = 0;
    this.eyeLook?.reset();
    if (this.actor.vehicle) {
      this.yaw = this.actor.yaw;
      this.pitch = 0.28;
      this.cameraArm = this.distance;
      this.lastCameraInput = -Infinity;
    } else {
      // The displayed heading includes chassis interpolation, the driver's
      // glance or the collision-limited chase arm. Retain the previous yaw
      // if no vehicle view was shown or its direction is nearly vertical.
      const forward = !this.vehicleCameraSnap && this.camera?.getForwardRay().direction;
      if (forward && Math.hypot(forward.x, forward.z) > 0.1)
        this.yaw = Math.atan2(forward.x, forward.z);
      this.pitch = Math.tan(0.065); // upright, same slight downward gaze as the driver
    }
    this.vehicleCameraSnap = this.actor.vehicle;
  }
  quality: RenderQuality = "medium";
  keys = new Set<string>();
  private touch?: TouchControls;
  avatars = new Map<string, Avatar>();
  yaw = Math.PI;
  pitch = 0.28;
  distance = 8;
  seq = 0;
  onInputFrame?: () => void;
  onBeforeInputFrame?: (startedAt: number) => void;
  productionPlayback?: ProductionPlayback;
  onNetworkDiagnostics?: () => unknown;
  networkTimeline = new NetworkTimeline();
  private networkPresentation?: TimelinePresentation & {
    timeline: NetworkTimeline;
  };
  private lastTimelineRecoveryAt = -Infinity;
  private lastAuthorityNetwork: AcceptedAuthorityDiagnostics | null = null;
  private lastAuthorityAtMs: number | null = null;
  private readonly diagnosticNetwork = {
    motionPackets: 0,
    authorityPackets: 0,
    corrections: 0,
    resyncs: 0,
    lastCorrectionMetres: null as number | null,
    lastMotionAtMs: 0,
  };
  accumulator = 0;
  lastStats = 0;
  profile: Profile;
  localPlayer: Player;
  weather?: Weather;
  private weatherPreview?: Weather;
  private doorTimeline: CadDoorTimeline | null = null;
  private readonly guestDoors = new CadDoorStateStore(CAD_DOOR_DEFINITIONS, {
    worldEpoch: "guest-local", definitionHash: CAD_DOOR_DEFINITION_HASH,
  });
  private doorSnapshot: CadDoorSnapshot | null = null;
  private readonly doorStates = new Map<string, CadDoorState>();
  private readonly predictionDoorRevisions = new Map<number, number>();
  private doorRequestId = 0;
  private doorInputTickBase = 0;
  private lastDoorResync = -Infinity;
  private skyDiagnosticPanel?: HTMLElement;
  sun: DirectionalLight;
  ambient: HemisphericLight;
  clouds: Mesh[] = [];
  lamps: StandardMaterial;
  private precipitation?: PrecipitationRenderer;
  car: TransformNode;
  parkedCar: TransformNode;
  found = new Set<string>();
  localEmoteUntil = 0;
  setEmote(id: string, emote: string) {
    const avatar = this.avatars.get(id);
    if (avatar) avatar.target.emote = emote;
    if (id === this.localId) {
      this.localPlayer.emote = emote;
      if (!this.network) this.localEmoteUntil = performance.now() + 3500;
    }
  }
  huntMeshes: Mesh[] = [];
  soloDelivery = 0;
  rewarded = false;
  materials = new Map<string, StandardMaterial>();
  staticMeshes = new Map<StandardMaterial, Mesh[]>();
  lights: PointLight[] = [];
  disposed = false;
  renderErrorCount = 0;
  private feedbackCapture?: RenderedFrameCapture;
  private feedbackFrameId = 0;
  private feedbackRenderCompletedAtMs = 0;
  readonly renderHealth: RenderHealth;
  private readonly startupAbort = new AbortController();
  private rendererFailed = false;
  private readonly startupAssets = new Set<{ dispose(): void }>();
  private readonly compilationProfile: WebGpuCompilationProfile;
  private readonly environmentProfile: ReturnType<typeof createEnvironmentProfile>;
  private readonly frameLifecycleProfile?: WebGpuFrameLifecycleProfile;
  private readonly productionMeshTrace?: ProductionMeshTrace;
  private readonly meshDrawMode: "moving" | "stationary" | null;
  private readonly meshDrawTarget?: { x: number; z: number };
  private meshDrawProfile?: MeshDrawProfile;
  private meshDrawSamples = 0;
  private lastMeshDrawAt = -Infinity;
  private driveRenderProfile?: DriveRenderProfile;
  private sceneFrameMetrics?: SceneFrameMetrics;
  private sceneObjectBudget?: SceneObjectBudget;
  private lastDriveRenderSampleAtMs = -Infinity;
  private readonly driveStreetSlot = import.meta.env.VITE_DRIVE_STREET_SLOT === "1" &&
    new URLSearchParams(window.location.search).get("driveStreetSlot") === "1";
  private readonly startupCpuProfile?: WebGpuStartupCpuProfile;
  private readonly syntaxCache?: ShaderSyntaxCache;
  private profiledLightingInstant = 0;
  private profiledDaylight = 0;
  private profiledPreviousExposure = 1;
  private readonly environmentProfileMetadata = () => ({
    quality: this.quality,
    lightingInstant: this.profiledLightingInstant,
    daylight: this.profiledDaylight,
    previousExposure: this.profiledPreviousExposure,
    exposure: this.scene.imageProcessingConfiguration.exposure,
    meshCount: this.scene.meshes.length,
    materialCount: this.scene.materials.length,
  });
  private startupAssetErrors = 0;
  private textureDiagnostics?: SceneTextureDiagnostics;
  private readonly stableLights: StableLightState;
  private cancelLightPreparation?: () => void;
  private readonly gltfLightBudget: GltfLightBudget;
  private enabledMeshCandidates: EnabledMeshCandidates;
  get assetLoadErrorCount() {
    return (
      this.startupAssetErrors +
      (this.textureDiagnostics?.count ?? 0) +
      (this.vegetation?.stats.loadError ? 1 : 0) +
      (this.transit?.error ? 1 : 0)
    );
  }
  timeOverride: number | null = null;
  frames: number[] = [];
  avatarPool: AvatarPrimitivePool;
  prediction = new PredictionHistory();
  snapshots = new SnapshotBuffer();
  lastAuthorityTick = -1;
  visualOffset = Vector3.Zero();
  previousPosition = new Vector3(SPAWN.x, SPAWN.y, SPAWN.z);
  jumpWasDown = false;
  private keyboardJumpPending = false;
  skyWeather: SkyWeatherController;
  environment?: { update(player: { x: number; y: number; z: number }): void };
  carSnapshots: { time: number; state: VehicleState }[] = [];
  private readonly carFleet = new CarFleet();
  private primaryOccupant: string | null = null;
  private instanceTrees = true;
  private instanceDormBlocks = true;
  private readonly interpolateFleetCar = (position: Vector3, rotation: Quaternion) => {
    if (this.previousCarPose) this.interpolateDrivenCarPose(position, rotation);
  };
  respawnPending = false;
  private minimumMotionTick = -1;
  previousCarPose?: { position: Vector3; rotation: Quaternion };
  updateCarWheels?: (state: VehicleState) => void;
  disposeCarAssets?: () => void;
  setCarQuality?: (quality: string) => void;
  updateCarLighting?: (night: number) => void;
  vehicleLighting?: VehicleLighting;
  flashlightOn = false;
  private flashlight?: PlayerFlashlight;
  private mapNavigator?: MapNavigator;
  planMapRoute: PlanMapRoute = (start, target) => {
    if (!this.ready)
      return {
        status: "unavailable",
        points: [],
        distance: 0,
        endpoint: target,
        toEntrance: false,
      };
    this.mapNavigator ??= new MapNavigator(createNavigationClearance(this.sim));
    return this.mapNavigator.planAsync(start, target);
  };
  cancelMapRoute() {
    this.mapNavigator?.cancel();
  }
  vegetation?: VegetationController;
  transit?: TransitRenderer;
  trafficPreview?: { instant: number; started: number };
  trafficInstant() {
    return this.trafficPreview && !this.network
      ? this.trafficPreview.instant +
          performance.now() -
          this.trafficPreview.started
      : Date.now() + (this.snapshots.offset ?? 0);
  }
  previewTransit() {
    if (this.terrainReview) return null;
    if (this.network) {
      this.notice("Ukázka dopravy je dostupná v samostatné prohlídce.");
      return null;
    }
    const arrival = getPreviewArrival(Date.now());
    if (!arrival) {
      this.notice("Pro ukázku nemáme platný podklad.");
      return null;
    }
    this.trafficPreview = {
      instant: arrival.at - 5000,
      started: performance.now(),
    };
    const path = TRANSIT_NAVIGATION.journeys.find(
      (j) => j.stopId === arrival.stopId,
    );
    const bus = sampleTransit(arrival.at).buses.find(
      (b) => b.sourceTripId === arrival.sourceTripId,
    );
    if (path && bus) {
      const [x, z] = path.points[Math.min(1, path.points.length - 1)];
      if (this.actor.vehicle) {
        this.actor.setVehicle(false);
        this.alignVehicleCamera();
      }
      const y = groundHeight(x, z) + 1;
      this.actor.setPosition({ x, y, z });
      this.yaw = Math.atan2(bus.position.x - x, bus.position.z - z);
      this.previousPosition.set(x, y, z);
      this.visualOffset.setAll(0);
      this.blur();
    }
    return arrival;
  }
  constructor(
    public canvas: HTMLCanvasElement,
    profile: Profile,
    preparedEngine: AbstractEngine,
    preferences?: RenderPreferences,
  ) {
    this.profile = profile;
    this.engine = preparedEngine;
    if (preferences) this.adaptive = new AdaptiveQualityController({
      preferences: parseRenderPreferences(preferences), maxRenderFps: GAMEPLAY_MAX_FPS,
    });
    this.canvas.dataset.renderErrorCount = "0";
    this.renderHealth = new RenderHealth(this.engine, "game", (fault, health) => {
      if (this.disposed) return;
      this.renderErrorCount = health.errorCount;
      this.canvas.dataset.renderErrorCount = String(this.renderErrorCount);
      this.canvas.dataset.renderHealth = health.phase;
      try {
        if (this.renderErrorCount <= 5)
          sessionDiagnostics.event("render-fault", {
            ...fault,
            rendererId: health.rendererId,
            purpose: health.purpose,
            count: health.errorCount,
          });
      } finally {
        if (health.phase === "invalid" || health.phase === "restart-required")
          this.handleRendererFailure(fault.channel === "device"
            ? "Grafické zařízení se odpojilo. Opusť demo a spusť scénu znovu."
            : "Vykreslování se zastavilo. Opusť demo a spusť scénu znovu.");
      }
    });
    this.environmentProfile = createEnvironmentProfile(window.location, {
      onSlowFrame: (sample) => sessionDiagnostics.event("environment-work", {
        ...sample, rendererId: this.renderHealth.rendererId,
      }),
    });
    this.compilationProfile = new WebGpuCompilationProfile(this.engine, {
      captureShaderInventory: this.environmentProfile !== undefined,
      captureUnusedDefineInventory: this.environmentProfile !== undefined,
      shaderInventoryLimits: this.environmentProfile ? { maxStages: 21 } : undefined,
      onError: (channel, error, label) => this.renderHealth.report(
        channel, `${label}: ${error instanceof Error ? error.message : String(error)}`,
      ),
      track: (promise, channel, label, kind) =>
        this.renderHealth.track(promise, channel, label, kind),
      onSlowCall: (sample) => sessionDiagnostics.event("webgpu-work", {
        ...sample, rendererId: this.renderHealth.rendererId, purpose: "game",
      }),
    });
    this.compilationProfile.setStage("construction");
    this.syntaxCache = new ShaderSyntaxCache(this.engine, {
      createCache: CreateShaderSyntaxCache,
      allowWebGL2: import.meta.env.VITE_DRIVE_GLSL_CACHE === "1",
      // Controlled comparison first; the experimental cache is not a new preset.
      enabled: ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname) &&
        new URLSearchParams(window.location.search).get("shaderSyntaxCache") === "1",
      // C7 reached the entry/text budgets repeatedly; one bounded final trial.
      maxEntries: 32, maxTextUnits: 4_194_304, maxNodes: 65_536, maxOperators: 16_384,
    });
    if (["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname) &&
        new URLSearchParams(window.location.search).get("profileStartupCpu") === "1") {
      this.startupCpuProfile = new WebGpuStartupCpuProfile(this.engine);
    }
    if (this.environmentProfile) {
      sessionDiagnostics.event("environment-profiling", {
        rendererId: this.renderHealth.rendererId,
        scope: this.environmentProfile.scope,
      });
    }
    const lifecycleRequests = new URLSearchParams(window.location.search).getAll("profileFrameLifecycle");
    const lifecycleOnly = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(window.location.hostname.toLowerCase()) &&
      lifecycleRequests.length === 1 && lifecycleRequests[0] === "1";
    const meshDrawParams = new URLSearchParams(window.location.search);
    const loopback = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(window.location.hostname.toLowerCase());
    // Controlled same-build comparisons, without changing production presets.
    const instances = loopback ? meshDrawParams.get("sceneInstances") : null;
    this.instanceTrees = instances !== "off" && instances !== "blocks";
    this.instanceDormBlocks = instances !== "off" && instances !== "trees";
    const meshDrawRequests = meshDrawParams.getAll("profileMeshDraw");
    const canProfileMeshDraw = this.engine.isWebGPU && this.engine.compatibilityMode && loopback &&
      meshDrawRequests.length === 1;
    const meshDrawRequest = canProfileMeshDraw ? meshDrawRequests[0] : null;
    this.meshDrawMode = meshDrawRequest === "1" ? "moving" : meshDrawRequest === "stationary" ? "stationary" : null;
    const target = meshDrawParams.get("meshDrawAt")?.match(/^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/);
    if (this.meshDrawMode === "stationary" && target) {
      const x = Number(target[1]), z = Number(target[2]);
      if (Number.isFinite(x) && Number.isFinite(z)) this.meshDrawTarget = { x, z };
    }
    if (this.environmentProfile || lifecycleOnly) {
      let slowWindowAt = -Infinity, slowEvents = 0;
      this.frameLifecycleProfile = new WebGpuFrameLifecycleProfile(this.engine, {
        onSlowCall: (sample) => {
          const now = performance.now();
          if (now - slowWindowAt >= 1000) { slowWindowAt = now; slowEvents = 0; }
          // Helper counters remain complete; only verbose event delivery is capped.
          if (slowEvents++ < 8) sessionDiagnostics.event("engine-frame-work", {
            ...sample, rendererId: this.renderHealth.rendererId,
          });
        },
      });
    }
    this.applyAdaptiveQuality(this.adaptive.state);
    this.gpu = readGpuDiagnostics(this.engine);
    this.engine.onContextRestoredObservable.add(() => {
      this.gpu = readGpuDiagnostics(this.engine);
      this.lastGpuCounterCount = 0;
      this.lastMainPassCounterCount = 0;
      this.lastGpuCounterAt = -Infinity;
    });
    this.engineInstrumentation = new EngineInstrumentation(this.engine);
    if (
      !this.engine.isWebGPU &&
      this.engine.getCaps().timerQuery &&
      typeof this.engine.getGPUFrameTimeCounter === "function"
    ) {
      try {
        this.engineInstrumentation.captureGPUFrameTime = true;
      } catch {
        this.engineInstrumentation.captureGPUFrameTime = false;
      }
    }
    this.scene = new Scene(this.engine);
    enableAvatarTriangleBudget(this.scene, 30_000);
    this.productionMeshTrace = ProductionMeshTrace.create(this.scene);
    // Capture material budgets before any world/asset loader can inflate them.
    this.gltfLightBudget = new GltfLightBudget(this.scene);
    this.stableLights = new StableLightState(this.scene);
    this.enabledMeshCandidates = new EnabledMeshCandidates(
      this.scene,
      this.scene.getActiveMeshCandidates,
    );
    this.textureDiagnostics = new SceneTextureDiagnostics(
      this.scene,
      (count) => {
        this.renderHealth.report("texture", `Nepodařilo se načíst texturu scény (${count}).`);
        this.canvas.dataset.assetLoadErrorCount = String(
          this.assetLoadErrorCount,
        );
        if (count === 1)
          this.notice(
            "Část textur prostředí se nepodařilo načíst. Obnov stránku.",
          );
      },
    );
    this.scene.useRightHandedSystem = true;
    this.contactShadows = new ContactShadows(this.scene);
    this.instrumentation = new SceneInstrumentation(this.scene);
    this.avatarPool = new AvatarPrimitivePool(this.scene);
    this.scene.clearColor = new Color4(0.58, 0.72, 0.73, 1);
    this.scene.fogMode = Scene.FOGMODE_EXP;
    this.scene.fogDensity = 0.0018;
    this.camera = new UniversalCamera(
      "follow",
      new Vector3(SPAWN.x, SPAWN.y + 3, SPAWN.z + 8),
      this.scene,
    );
    this.camera.minZ = 0.08;
    // The Petřín skyline is nearly 1 km from the southwest playable corner.
    this.camera.maxZ = 1100;
    this.camera.fov = 0.85;
    this.sceneObjectBudget = new SceneObjectBudget(this.scene, this.camera, () => this.vegetation);
    if (sessionDiagnostics.isRecording) {
      const measureColorTriangles = loopback &&
        meshDrawParams.getAll("profileSceneTriangles").join(",") === "1";
      this.sceneFrameMetrics = new SceneFrameMetrics(this.scene, this.camera, this.instrumentation.drawCallsCounter, measureColorTriangles);
    }
    this.labels = new ScreenLabels(
      canvas.parentElement!.querySelector("[data-label-layer]")!,
      this.scene,
      this.camera,
      this.engine,
    );
    // Permanent landmark captions belong to the map. Keep only a handful of
    // nearby names in the scene; distant players remain represented by avatars.
    this.labels.placeLimit = 0;
    this.labels.playerLimit = 6;
    this.labels.playerRange = 18;
    this.ambient = new HemisphericLight(
      "sky",
      new Vector3(0, 1, 0),
      this.scene,
    );
    this.ambient.intensity = 0.85;
    this.ambient.groundColor = new Color3(0.27, 0.32, 0.24);
    this.sun = new DirectionalLight(
      "sun",
      new Vector3(-1, -1, 0.2),
      this.scene,
    );
    this.sun.intensity = 1.2;
    this.lamps = this.mat("#f7d590");
    this.lamps.emissiveColor = Color3.FromHexString("#f7d590").scale(0.4);
    this.buildWorld();
    if ((loopback && meshDrawParams.getAll("drawBatches").join(",") === "1") ||
        (typeof location!=="undefined" && publicRenderer(location) && this.engine.isWebGPU)) {
      // A joined draw cannot be charged to just its first owner. The mesh
      // profiler also attaches render callbacks, which prohibit joining.
      const perMesh = !!this.meshDrawMode || !!this.productionMeshTrace ||
        (loopback && meshDrawParams.getAll("profileSceneTriangles").join(",") === "1");
      const groups = perMesh ? null : installStaticDrawBatches(this.scene);
      sessionDiagnostics.event("building-draw-batches", {
        enabled: !!groups, perMesh, ...groups?.stats,
      });
    }
    this.car = this.makeCar();
    this.car.setEnabled(false);
    this.parkedCar = this.makeCar();
    this.parkedCar.position.set(
      CAR_SPAWN.x,
      groundHeight(CAR_SPAWN.x, CAR_SPAWN.z),
      CAR_SPAWN.z,
    );
    this.skyWeather = new SkyWeatherController(this.scene, { cloudsEnabled: this.getEffectiveVisualSettings().features.clouds });
    this.precipitation = new PrecipitationRenderer(this.scene);
    this.localPlayer = {
      ...profile,
      ...SPAWN,
      id: "guest",
      yaw: 0,
      emote: "",
      vehicle: false,
      speed: 0,
      ack: 0,
      zone: "outside",
    };
    window.addEventListener("keydown", this.keyDown);
    window.addEventListener("keyup", this.keyUp);
    window.addEventListener("blur", this.blur);
    document.addEventListener("mousemove", this.mouse);
    document.addEventListener("visibilitychange", this.visibility);
    document.addEventListener("focusin", this.focusChanged);
    canvas.addEventListener("mousedown", this.cockpitMouseDown);
    canvas.addEventListener("pointerdown", this.pointerDown);
    canvas.addEventListener("pointermove", this.pointerMove);
    canvas.addEventListener("pointerup", this.pointerUp);
    canvas.addEventListener("pointercancel", this.pointerCancel);
    canvas.addEventListener("lostpointercapture", this.pointerCancel);
    canvas.addEventListener("contextmenu", this.contextMenu);
    document.addEventListener("mouseup", this.mouseUp);
    canvas.addEventListener("wheel", this.wheel, { passive: false });
    window.addEventListener("resize", this.resize);
    if (typeof window.AudioContext === "function") this.audio = new GameAudio();
  }
  private handleRendererFailure(message: string) {
    if (this.disposed || this.rendererFailed) return;
    this.rendererFailed = true;
    this.ready = false;
    const attempt = (stage: string, cleanup: () => void) => {
      try { cleanup(); }
      catch (error) {
        try {
          sessionDiagnostics.event("renderer-failure-cleanup-error", {
            stage, rendererId: this.renderHealth?.rendererId, message: String(error),
          });
        } catch { /* Failure reporting must not prevent remaining teardown/UI work. */ }
      }
    };
    const benchmark = this.benchmark;
    this.benchmark = undefined;
    attempt("abort", () => this.startupAbort.abort());
    attempt("startup-assets", () => this.disposeStartupAssets());
    attempt("light-preparation", () => this.cancelLightPreparation?.());
    attempt("graphics-application", () => this.graphicsTransition?.dispose());
    attempt("hitch-timing", () => this.hitchTiming?.dispose());
    attempt("audio", () => this.audio?.dispose());
    attempt("render-loop", () => this.engine.stopRenderLoop());
    attempt("production-mesh-trace", () => this.productionMeshTrace?.dispose());
    attempt("mesh-draw-measurement", () => this.meshDrawProfile?.dispose());
    attempt("benchmark", () => benchmark?.profile.dispose());
    attempt("held-input", () => this.blur());
    attempt("touch-controls", () => this.touch?.dispose());
    this.touch = undefined;
    attempt("ui", () => this.onRendererFailure?.(message));
    attempt("notice", () => this.notice(message));
  }
  private assertStartupActive() {
    const health = this.renderHealth.snapshot();
    if (this.rendererFailed || health.errorCount || health.phase === "restart-required")
      throw new Error(health.firstErrors[0]?.message ?? "Renderer vyžaduje nové spuštění.");
    if (this.disposed || this.startupAbort.signal.aborted || health.phase === "disposed") {
      const error = new Error("Spuštění 3D scény bylo zrušeno.");
      error.name = "AbortError";
      throw error;
    }
  }
  private disposeStartupAsset(asset: { dispose(): void }) {
    try { asset.dispose(); }
    catch (error) {
      sessionDiagnostics.event("late-startup-cleanup-error", {
        rendererId: this.renderHealth.rendererId, message: String(error),
      });
    }
  }
  private disposeStartupAssets() {
    const abandoned = [...this.startupAssets];
    this.startupAssets.clear();
    for (const asset of abandoned) this.disposeStartupAsset(asset);
  }
  private trackStartupAsset<T extends { dispose(): void }>(operation: Promise<T>): Promise<T> {
    return operation.then((asset) => {
      try {
        this.assertStartupActive();
        this.startupAssets.add(asset);
      } catch { this.disposeStartupAsset(asset); }
      return asset;
    });
  }
  private async loadCadBuildingsForStartup(
    load: typeof import("./cad-buildings").loadCadBuildings,
    exteriorLods?: CadExteriorLods,
  ) {
    this.assertStartupActive();
    const controller = await this.renderHealth.guard(this.trackStartupAsset(
      load(this.scene, ALL_CAD_BUILDINGS, {
        signal: this.startupAbort.signal,
        partitionB6Interior: true,
        compactCad: true,
        exteriorLods,
      }),
    ));
    this.assertStartupActive();
    this.cadBuildings = controller;
    this.startupAssets.delete(controller);
    this.canvas.dataset.cadStage = "ready";
  }
  private isMeshReadyForCamera(mesh: { isReady(check: boolean): boolean }) {
    const previousPass = this.engine.currentRenderPassId;
    this.engine.currentRenderPassId = this.camera.renderPassId;
    try { return mesh.isReady(true); }
    finally { this.engine.currentRenderPassId = previousPass; }
  }
  private createStartupActor() {
    this.terrainReview = resolveTerrainReview(window.location, this.network);
    delete this.canvas.dataset.terrainReview;
    if (!this.terrainReview) {
      this.actor = this.sim.add("local");
      return;
    }
    const pose = terrainReviewPose(this.terrainReview, (x, z) => this.sim.surfaceHeight(x, z));
    this.actor = this.sim.add("local", pose.position);
    this.actor.yaw = this.yaw = pose.yaw;
    this.pitch = pose.pitch;
    this.keys.clear();
    this.previousPosition.copyFromFloats(pose.position.x, pose.position.y, pose.position.z);
    this.visualOffset.setAll(0);
    Object.assign(this.localPlayer, pose.position, { yaw: pose.yaw, speed: 0, vehicle: false });
    this.canvas.dataset.terrainReview = this.terrainReview.id;
    sessionDiagnostics.event("terrain-review-start", terrainReviewIdentity(this.terrainReview));
  }
  private prepareTerrainReviewCamera() {
    if (!this.terrainReview) return;
    const eyeHeight = this.avatars.get(this.localId)?.eyeHeight ?? 1.63;
    const eyeAboveGround = CHARACTER_RADIUS + CHARACTER_HALF_HEIGHT + this.actor.controller.offset() - 0.8 + eyeHeight;
    this.pitch = terrainReviewPose(this.terrainReview, (x, z) => this.sim.surfaceHeight(x, z), eyeAboveGround).pitch;
    const position = this.actor.position;
    this.updateCameraFollow(new Vector3(position.x, position.y, position.z), eyeHeight, 0);
  }
  async start() {
    this.assertStartupActive();
    this.localPreparationDiagnostics = ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
    this.canvas.dataset.bootStage = "presentation";
    this.presentationRate = await this.renderHealth.guard(measurePresentationRate());
    this.assertStartupActive();
    sessionDiagnostics.event("presentation-rate", {
      ...this.presentationRate,
      rendererId: this.renderHealth.rendererId,
      scope: "idle browser cadence before the Game render loop; not gameplay FPS or a certified display limit",
    });
    this.applyAdaptiveQuality(
      this.adaptive.setPresentationHz(
        this.presentationRate.reliable
          ? this.presentationRate.observedBrowserHz
          : null,
      ),
    );
    this.canvas.dataset.bootStage = "physics-library";
    await this.renderHealth.guard(initPhysics());
    this.assertStartupActive();
    // Survey/photogrammetry is an offline spatial reference. Gameplay uses
    // separately authored assets on the same DMR terrain as its colliders.
    this.canvas.dataset.worldMode = "authored-separate-assets";
    this.canvas.dataset.scanStage = "reference-only";
    this.canvas.dataset.bootStage = "static-collisions";
    this.sim = new Simulation();
    this.sim.roadTraffic.setRemote(this.network);
    this.canvas.dataset.physicsStage = "ready";
    this.canvas.dataset.bootStage = "avatar-and-props";
    this.compilationProfile.setStage("assets");
    this.createStartupActor();
    // Hidden asset draws and LOD selection must use the same authored view as
    // the later game frame. Refresh again after the actual avatar eye is known.
    this.prepareTerrainReviewCamera();
    // Streamed materials must be rendered while glTF assets finish their
    // scene-readiness checks. A non-rendering preload can otherwise deadlock.
    let pipelinePreparation: WebGpuPipelinePreparation | undefined;
    let shaderPreparation: WebGpuShaderPreparation | undefined;
    let materialPreparation: StartupMaterialReadiness | undefined;
    let renderedShaderCompletions = 0;
    const retryPreparationTargets = () => {
      for (const renderer of this.scene.objectRenderers) renderer.resetRefreshCounter();
    };
    const renderPreloadScene = () => {
      if (!this.disposed) {
        this.gltfLightBudget.prepareFrame();
        this.stableLights.update();
        this.scene.render();
      }
    };
    const preloadRender = () => {
      if (this.disposed) return;
      this.cadBuildings?.updateVisibility(this.camera.position, true);
      materialPreparation?.prepareFrame();
      const completed = shaderPreparation ? this.compilationProfile.shaderPreparationCompletions : 0;
      if (completed !== renderedShaderCompletions) {
        renderedShaderCompletions = completed;
        // A shader-pending material may skip an RTT before the pipeline
        // adapter sees a draw. Retry once-only targets after real completion.
        retryPreparationTargets();
      }
      return pipelinePreparation ? pipelinePreparation.render(renderPreloadScene) : renderPreloadScene();
    };
    this.engine.runRenderLoop(preloadRender);
    try {
      const [
        { loadCar },
        { loadVegetation },
        { TransitRenderer },
        { loadB6Reality },
      ] = await this.renderHealth.guard(Promise.all([
        import("./assets"),
        import("./vegetation"),
        import("./transit-renderer"),
        import("./b6-reality"),
      ]));
      this.assertStartupActive();
      this.transit = new TransitRenderer(
        this.scene, (x, z) => this.sim.surfaceHeight(x, z), true, this.sim.roadTraffic,
      );
      const treePilot = resolveTreePilot(window.location, this.network);
      const [interior, vegetation, car] = await this.renderHealth.guard(Promise.allSettled([
        hasCadBuilding("53929071") ? Promise.resolve(undefined) : this.trackStartupAsset(loadB6Reality(this.scene, {
          foundationY: B6_LAYOUT.foundationOffset,
        }).then(
          (value) => {
            if (!this.disposed && !this.rendererFailed) this.canvas.dataset.b6Stage = "ready";
            return value;
          },
          (error) => {
            if (!this.disposed && !this.rendererFailed) this.canvas.dataset.b6Stage = String(error);
            throw error;
          },
        )),
        this.trackStartupAsset(loadVegetation(this.scene, {
          ...(treePilot ? { treePilot } : {
            treeCatalog: import.meta.env.VITE_GEOMETRY_TREE_OVERRIDE === "1" ? treeCatalog : defaultTreeCatalog,
            treeTriangleLimit: 95_000,
            ...(this.instanceTrees ? {treePrototypeLimit: 30} : {}),
          }),
          groundVegetationTriangleLimit: 12_000,
          visualFeatures: this.getEffectiveVisualSettings().features,
        })),
        this.trackStartupAsset(loadCar(this.scene, {
          fleet: true,
          sourceParking: !this.sim.photogrammetry,
        }).then(
          (value) => {
            if (!this.disposed && !this.rendererFailed) this.canvas.dataset.carStage = "ready";
            return value;
          },
          (error) => {
            if (!this.disposed && !this.rendererFailed) this.canvas.dataset.carStage = String(error);
            throw error;
          },
        )),
      ]));
      this.assertStartupActive();
      if (interior.status === "fulfilled") {
        if (interior.value) {
          this.b6Reality = interior.value;
          this.startupAssets.delete(interior.value);
          if (this.worldControllers)
            this.b6Reality.attachToBuilding(this.worldControllers.b6Root);
          this.worldControllers?.b6Fallback.dispose();
        }
      } else {
        this.startupAssetErrors++;
        console.error("B6 interior models", interior.reason);
      }
      if (vegetation.status === "fulfilled") {
        this.vegetation = vegetation.value;
        await this.setVegetationFeatures(this.getEffectiveVisualSettings().features);
        this.startupAssets.delete(vegetation.value);
      }
      else {
        this.startupAssetErrors++;
        console.error("Vegetation models", vegetation.reason);
      }
      if (car.status === "fulfilled") {
        this.car.dispose(false, false);
        this.parkedCar.dispose(false, false);
        this.car = car.value.car;
        this.parkedCar = car.value.parked;
        this.carFleet.attach(car.value);
        this.updateCarWheels = car.value.updateWheels;
        this.disposeCarAssets = car.value.dispose;
        this.startupAssets.delete(car.value);
        this.setCarQuality = car.value.setQuality;
        this.setCarQuality(this.quality);
        this.updateCarLighting = car.value.updateLighting;
      } else {
        this.startupAssetErrors++;
        this.carFleet.attachFallback(this.parkedCar, this.sim);
        console.error("Car model", car.reason);
      }
      this.car.setEnabled(false);
    } catch (error) {
      this.disposeStartupAssets();
      if (this.disposed) return;
      if (this.rendererFailed || this.renderHealth.snapshot().errorCount) throw error;
      this.startupAssetErrors++;
      console.warn("Používám geometrickou zálohu auta.", error);
    }
    this.assertStartupActive();
    // This model has structural colliders and no legacy facade fallback.
    // Its failure must escape the optional car/vegetation fallback above.
    this.canvas.dataset.bootStage = "cad-buildings";
    const { loadCadBuildings, defaultCadExteriorLods } = await this.renderHealth.guard(import("./cad-buildings"));
    await this.loadCadBuildingsForStartup(loadCadBuildings, defaultCadExteriorLods);
    this.surfacePack = new SurfacePack(this.scene);
    this.surfacePack.update(1, this.quality, this.effectiveWeather?.rain ?? 0);
    this.cinematic = new CinematicAtmosphere(this.scene, this.camera, this.sun, this.getEffectiveVisualSettings().features);
    this.vehicleLighting = new VehicleLighting(this.scene, "vehicle", this.getEffectiveVisualSettings().features.shadows);
    this.updatePlayers([this.localPlayer]);
    this.prepareTerrainReviewCamera();
    this.engine.stopRenderLoop(preloadRender);
    // Only hidden startup draws may wait for a pipeline without drawing it.
    // Keep the scope through restore and the final submitted-frame gate.
    pipelinePreparation = new WebGpuPipelinePreparation(this.engine, {
      signal: this.startupAbort.signal,
      diagnostics: this.localPreparationDiagnostics,
      retryIncompleteFrame: () => {
        // A skipped once-only/periodic target must receive a real retry. This
        // registry also covers shared/standalone ObjectRenderer owners; normal
        // postprocess scratch targets are redrawn on every scene pass already.
        retryPreparationTargets();
      },
    });
    try {
      materialPreparation = new StartupMaterialReadiness(this.scene, { signal: this.startupAbort.signal });
      shaderPreparation = new WebGpuShaderPreparation(this.engine, {
        signal: this.startupAbort.signal,
        // Blanket admission regressed startup in the controlled comparison.
        // Retain it only as an explicit local experiment with all gates intact.
        enabled: this.localPreparationDiagnostics &&
          new URLSearchParams(window.location.search).get("startupShaderScheduling") === "queued",
        onError: (error) => {
          if (!this.disposed && !this.startupAbort.signal.aborted && this.renderHealth.snapshot().errorCount === 0)
            this.renderHealth.report("shader", error);
        },
      });
      renderedShaderCompletions = this.compilationProfile.shaderPreparationCompletions;
      const preparationReady = () => shaderPreparation!.isReady() && pipelinePreparation!.isReady();
      this.canvas.dataset.bootStage = "light-preparation";
      if (this.syntaxCache) sessionDiagnostics.event("shader-syntax-cache", {
        stage: "preparation-start", rendererId: this.renderHealth.rendererId,
        syntaxCache: this.syntaxCache.snapshot(),
      });
      if (this.startupCpuProfile) sessionDiagnostics.event("startup-cpu-profile", {
        stage: "preparation-start", rendererId: this.renderHealth.rendererId,
        timing: this.startupCpuProfile.snapshot(),
      });
      if (this.frameLifecycleProfile)
        sessionDiagnostics.event("engine-frame-profile", {
          stage: "preparation-start", rendererId: this.renderHealth.rendererId,
          timing: this.frameLifecycleProfile.snapshot(),
        });
      const preparation = {
        ...(await this.renderHealth.guard(this.prepareLighting(preloadRender, {
          isReady: preparationReady,
          canWaitForPipeline: () => renderedShaderCompletions === this.compilationProfile.shaderPreparationCompletions &&
            shaderPreparation!.isReady() && pipelinePreparation!.canWaitForPipeline(),
        }))),
        shaderScheduling: shaderPreparation.snapshot(),
        ...(this.lightingReadiness ? {
          readiness: this.lightingReadiness,
          pipeline: pipelinePreparation.snapshot(),
          pipelineScope: "Snapshot after restoration; readiness and lastState describe the last attempted stage.",
        } : {}),
      };
      this.assertStartupActive();
      sessionDiagnostics.event("lighting-preparation", preparation);
      sessionDiagnostics.event("webgpu-preparation-profile", this.compilationProfile.snapshot());
      if (this.frameLifecycleProfile)
        sessionDiagnostics.event("engine-frame-profile", {
          stage: "preparation-end", rendererId: this.renderHealth.rendererId,
          timing: this.frameLifecycleProfile.snapshot(),
        });
      this.canvas.dataset.lightPreparation = preparation.status;
      if (preparation.status !== "complete") {
        this.renderHealth.report("pipeline", `Příprava světel: ${preparation.status}`);
        throw new Error(`Přípravu 3D scény se nepodařilo dokončit (${preparation.status}).`);
      }
      this.canvas.dataset.bootStage = "submitted-frame";
      this.compilationProfile.setStage("submitted-frame");
      await waitForRenderStartup({
        engine: this.engine,
        health: this.renderHealth,
        render: preloadRender,
        isReady: () => {
          if (this.precipitation && !this.precipitation.prepare()) return false;
          if (!preparationReady()) return false;
          const meshes = this.scene.getActiveMeshes();
          for (let index = 0; index < meshes.length; index++)
            if (!this.isMeshReadyForCamera(meshes.data[index])) return false;
          return arePreparationEffectsReady(this.engine);
        },
        signal: this.startupAbort.signal,
      });
      this.assertStartupActive();
    } finally {
      try {
        if (this.syntaxCache) sessionDiagnostics.event("shader-syntax-cache", {
          stage: "startup-end", rendererId: this.renderHealth.rendererId,
          syntaxCache: this.syntaxCache.snapshot(),
        });
        if (shaderPreparation) sessionDiagnostics.event("shader-preparation-scheduling", {
          rendererId: this.renderHealth.rendererId, ...shaderPreparation.snapshot(),
        });
      } finally {
        try {
          this.startupCpuProfile?.dispose();
          if (this.startupCpuProfile) sessionDiagnostics.event("startup-cpu-profile", {
            stage: "startup-end", rendererId: this.renderHealth.rendererId,
            timing: this.startupCpuProfile.snapshot(),
          });
        }
        finally {
          try { shaderPreparation?.dispose(); }
          finally {
            try { materialPreparation?.dispose(); materialPreparation?.assertHealthy(); }
            finally {
              pipelinePreparation.dispose();
              pipelinePreparation = undefined;
            }
          }
        }
      }
    }
    // Restoring an owned scheduling hook can itself retire the renderer.
    this.assertStartupActive();
    this.canvas.dataset.renderHealth = "ready";
    this.compilationProfile.setStage("ready");
    this.ready = true;
    this.applyDoorSnapshot(this.network ? this.doorTimeline?.currentSnapshot() ?? null : this.guestDoors.snapshot());
    const pipelineOwners = sessionDiagnostics.isRecording && fixedLightTrial && this.engine.isWebGPU &&
      typeof location !== "undefined" ? installPipelineOwners(this.engine, this.scene, this.compilationProfile, location) : undefined;
    sessionDiagnostics.event("scene-instances", {
      ...(pipelineOwners ? { pipelineOwners: true } : {}),
      trees: this.vegetation?.stats.treeInstances,
      prototypes: this.vegetation?.stats.uniqueTreeModels,
      blocks: this.worldControllers?.architecture?.metrics.dormitoryInstances ?? null,
      vehicles: this.sim.cars?.size,
    });
    this.canvas.dataset.bootStage = "ready";
    this.installSkyDiagnostics();
    if (sessionDiagnostics.isRecording) {
      this.hitchTiming = new GameplayHitchTiming(this.engine, this.renderHealth.rendererId,
        data => sessionDiagnostics.event("hitch-engine", data), () => sessionDiagnostics.isRecording,
        undefined, this.engine.isWebGPU ? this.compilationProfile : undefined, fixedLightTrial, pipelineOwners);
    }
    limitGameplay(this.engine);
    if (this.canvas.parentElement) this.touch = TouchControls.attach(this);
    this.engine.runRenderLoop(() => this.frame());
  }
  /** Visible controls for reproducible render isolation in a separate local QA
   * tab. Normal games have no panel, persisted override or hidden debug state. */
  private installSkyDiagnostics() {
    if (!["127.0.0.1", "localhost", "[::1]"].includes(location.hostname) ||
      new URLSearchParams(location.search).get("skyDiagnostics") !== "1") return;
    const panel = document.createElement("details"), summary = document.createElement("summary");
    panel.style.cssText = "position:fixed;right:12px;top:100px;z-index:10000;background:#101d26;color:white;padding:12px;max-width:480px;max-height:65vh;overflow:auto;font:12px monospace";
    summary.textContent = "QA · izolace oblohy"; panel.append(summary);
    const report = document.createElement("pre"); report.style.whiteSpace = "pre-wrap";
    let pipelineReport: unknown = null, precipitationReport: unknown = null;
    const capturePrecipitation = () => new Promise<unknown>(resolve => {
      const mesh=this.precipitation?.mesh;
      if(!mesh){resolve({status:"missing"});return;}
      const state=()=>({activeCount:this.precipitation?.activeCount,enabled:mesh.isEnabled(),visible:mesh.isVisible,
        position:mesh.position.asArray(),indexCount:mesh.subMeshes[0]?.indexCount,
        active:this.scene.getActiveMeshes().data.slice(0,this.scene.getActiveMeshes().length).includes(mesh),
        bounds:mesh.getBoundingInfo().boundingBox.vectorsWorld.map(p=>p.asArray())});
      if(!mesh.isEnabled()){resolve({status:"inactive",...state()});return;}
      let settled=false, observer:ReturnType<typeof mesh.onAfterRenderObservable.add>, timer:ReturnType<typeof setTimeout>;
      const finish=(value:unknown)=>{
        if(settled)return;settled=true;
        mesh.onAfterRenderObservable.remove(observer);clearTimeout(timer);
        this.startupAbort.signal.removeEventListener("abort",abort);resolve(value);
      };
      const abort=()=>finish({status:"disposed"});
      observer=mesh.onAfterRenderObservable.add(()=>{
        try {
          const gl=(this.engine as AbstractEngine & {_gl?:WebGL2RenderingContext})._gl;
          if(!gl){finish({status:"draw-observed",...state(),backend:"non-WebGL"});return;}
          const program=gl.getParameter(gl.CURRENT_PROGRAM) as WebGLProgram|null;
          if(!program){finish({status:"no-program",...state()});return;}
          const values=(value:unknown)=>ArrayBuffer.isView(value)?Array.from(value as Float32Array):value;
          const uniforms=Object.fromEntries(["worldView","view","projection","wind","motionTime","illumination","extinction"].map(name=>{
            const location=gl.getUniformLocation(program,name);return [name,location===null?null:values(gl.getUniform(program,location))];
          }));
          const gpuData:Record<string,Float32Array>={};
          const attributes=["position","uv","shape"].map(name=>{
            const location=gl.getAttribLocation(program,name);
            if(location<0)return {name,location};
            const buffer=gl.getVertexAttrib(location,gl.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING),
              bound=buffer===gl.getParameter(gl.ARRAY_BUFFER_BINDING);
            let sample:number[]|undefined;
            if(buffer&&gl.getVertexAttrib(location,gl.VERTEX_ATTRIB_ARRAY_TYPE)===gl.FLOAT){
              // Explicit one-frame QA read. Restore the exact binding; no VAO,
              // attribute, element buffer or engine cache is changed.
              const previous=gl.getParameter(gl.ARRAY_BUFFER_BINDING);
              try {
                gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
                const bytes=gl.getBufferParameter(gl.ARRAY_BUFFER,gl.BUFFER_SIZE),
                  count=name==="position"?(this.precipitation?.activeCount??0)*12:name==="shape"?(this.precipitation?.activeCount??0)*16:16;
                if(bytes>=64){const data=new Float32Array(Math.min(count,bytes/4));gl.getBufferSubData(gl.ARRAY_BUFFER,0,data);sample=Array.from(data.slice(0,16));gpuData[name]=data;}
              } finally {gl.bindBuffer(gl.ARRAY_BUFFER,previous);}
            }
            return {name,location,enabled:gl.getVertexAttrib(location,gl.VERTEX_ATTRIB_ARRAY_ENABLED),
              size:gl.getVertexAttrib(location,gl.VERTEX_ATTRIB_ARRAY_SIZE),stride:gl.getVertexAttrib(location,gl.VERTEX_ATTRIB_ARRAY_STRIDE),
              type:gl.getVertexAttrib(location,gl.VERTEX_ATTRIB_ARRAY_TYPE),offset:gl.getVertexAttribOffset(location,gl.VERTEX_ATTRIB_ARRAY_POINTER),
              divisor:gl.getVertexAttrib(location,gl.VERTEX_ATTRIB_ARRAY_DIVISOR),constant:values(gl.getVertexAttrib(location,gl.CURRENT_VERTEX_ATTRIB)),
              currentArrayBuffer:bound,sample};
          });
          const widths:number[]=[],heights:number[]=[],wv=uniforms.worldView as number[],projection=uniforms.projection as number[];
          for(let i=0;i<(this.precipitation?.activeCount??0)&&gpuData.position&&gpuData.shape;i++){
            const p=i*12,s=i*16,x=gpuData.position[p],y=gpuData.position[p+1],z=gpuData.position[p+2],
              vx=wv[0]*x+wv[4]*y+wv[8]*z+wv[12],vy=wv[1]*x+wv[5]*y+wv[9]*z+wv[13],vz=wv[2]*x+wv[6]*y+wv[10]*z+wv[14],
              cx=projection[0]*vx+projection[4]*vy+projection[8]*vz+projection[12],
              cy=projection[1]*vx+projection[5]*vy+projection[9]*vz+projection[13],
              cz=projection[2]*vx+projection[6]*vy+projection[10]*vz+projection[14],
              w=projection[3]*vx+projection[7]*vy+projection[11]*vz+projection[15];
            if(w<=.0001||Math.abs(cx)>w||Math.abs(cy)>w||Math.abs(cz)>w)continue;
            widths.push(Math.abs(gpuData.shape[s]*projection[0]/w*this.engine.getRenderWidth()));
            heights.push(Math.abs(gpuData.shape[s+1]*projection[5]/w*this.engine.getRenderHeight()));
          }
          const quantiles=(a:number[])=>{a.sort((x,y)=>x-y);return [.05,.5,.95].map(q=>a[Math.floor((a.length-1)*q)]??null);};
          finish({status:"draw-observed",phase:"after actual draw",...state(),passId:this.engine.currentRenderPassId,uniforms,attributes,
            baseQuadBeforeMotionAndWorldOcclusion:{centersInFrustum:widths.length,widthPixelsP05P50P95:quantiles(widths),heightPixelsP05P50P95:quantiles(heights)},
            viewport:Array.from(gl.getParameter(gl.VIEWPORT)),depthTest:gl.isEnabled(gl.DEPTH_TEST),depthFunction:gl.getParameter(gl.DEPTH_FUNC),
            depthWrite:gl.getParameter(gl.DEPTH_WRITEMASK),blend:gl.isEnabled(gl.BLEND),cull:gl.isEnabled(gl.CULL_FACE)});
        }catch(error){finish({status:"capture-error",message:String(error),...state()});}
      });
      timer=setTimeout(()=>finish({status:"no-draw-within-5s",...state()}),5000);
      this.startupAbort.signal.addEventListener("abort",abort,{once:true});
    });
    const updateReport = () => {
      const viewport = this.camera.viewport.toGlobal(this.engine.getRenderWidth(), this.engine.getRenderHeight());
      const meshes = ["atmosphere backdrop", "astronomical sun", "astronomical moon"].map(name => {
        const mesh = this.scene.getMeshByName(name);
        if (!mesh) return { name, missing: true };
        mesh.computeWorldMatrix(true);
        const bounds = mesh.getBoundingInfo().boundingBox.vectorsWorld.map(p => Vector3.Project(p,Matrix.Identity(),this.scene.getTransformMatrix(),viewport));
        return { name, enabled:mesh.isEnabled(), visible:mesh.isVisible,
          pixels:[Math.max(...bounds.map(p=>p.x))-Math.min(...bounds.map(p=>p.x)),Math.max(...bounds.map(p=>p.y))-Math.min(...bounds.map(p=>p.y))],
          alphaMode:mesh.material?.alphaMode, depthWriteDisabled:mesh.material?.disableDepthWrite,
          renderingGroup:mesh.renderingGroupId };
      });
      report.textContent = JSON.stringify({ backend:this.engine.isWebGPU?"WebGPU":"WebGL2",
        css:[this.canvas.clientWidth,this.canvas.clientHeight],render:[this.engine.getRenderWidth(),this.engine.getRenderHeight()],
        postprocess:this.scene.postProcessesEnabled, instant:this.timeOverride??Date.now(),
        camera:{position:this.camera.position.asArray(),yaw:this.yaw,pitch:this.pitch},
        weather:this.effectiveWeather?.preview??"live", cloudTransmission:this.skyWeather.atmosphere.lightTransmission, meshes,
        precipitation:precipitationReport,pipeline:pipelineReport },null,2);
    };
    const controls: [string,(enabled:boolean)=>void][] = [
      ["Bloom",enabled=>this.cinematic?.setDiagnosticBloom(enabled)],
      ["Celý postprocessing",enabled=>{this.scene.postProcessesEnabled=enabled;}],
      ...["atmosphere backdrop", "astronomical sun", "astronomical moon"].map(name =>
        [name,(enabled:boolean)=>{const mesh=this.scene.getMeshByName(name);if(mesh)mesh.isVisible=enabled;}] as [string,(enabled:boolean)=>void]),
    ];
    for (const [name,apply] of controls) {
      const label=document.createElement("label"), input=document.createElement("input");
      label.style.display="block"; input.type="checkbox";input.checked=true;
      input.addEventListener("change",()=>{apply(input.checked);pipelineReport=null;updateReport();},{signal:this.startupAbort.signal});
      label.append(input,document.createTextNode(" "+name));panel.append(label);
    }
    const button=document.createElement("button");button.textContent="Zaznamenat stav vykreslení";
    const download=document.createElement("button");download.textContent="Stáhnout záznam";download.disabled=true;
    button.addEventListener("click",async()=>{
      button.disabled=true;
      try { [pipelineReport,precipitationReport]=await Promise.all([this.cinematic?.captureDiagnostics(),capturePrecipitation()]); }
      finally { if(!this.disposed&&report.isConnected){button.disabled=false;download.disabled=!pipelineReport;updateReport();} }
    },{signal:this.startupAbort.signal});
    download.addEventListener("click",()=>{
      const url=URL.createObjectURL(new Blob([report.textContent??""],{type:"application/json"}));
      const link=document.createElement("a");link.href=url;link.download=`strahov-sky-${Date.now()}.json`;link.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
    },{signal:this.startupAbort.signal});panel.append(button,download,report);
    document.body.append(panel);this.skyDiagnosticPanel=panel;updateReport();
  }
  mat(hex: string) {
    if (this.materials.has(hex)) return this.materials.get(hex)!;
    const m = new StandardMaterial("m" + hex, this.scene);
    m.diffuseColor = Color3.FromHexString(hex);
    m.specularColor = new Color3(0.08, 0.08, 0.08);
    this.materials.set(hex, m);
    return m;
  }
  box(
    name: string,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    color: string,
    staticGroup = true,
    yaw = 0,
  ) {
    const m = MeshBuilder.CreateBox(
      name,
      { width: w, height: h, depth: d },
      this.scene,
    );
    m.position.set(x, y, z);
    m.rotation.y = yaw;
    m.material = this.mat(color);
    if (staticGroup) {
      const material = m.material as StandardMaterial;
      const group = this.staticMeshes.get(material) || [];
      group.push(m);
      this.staticMeshes.set(material, group);
    }
    return m;
  }
  sphere(
    name: string,
    x: number,
    y: number,
    z: number,
    size: number,
    color: string,
  ) {
    const m = MeshBuilder.CreateSphere(
      name,
      { diameter: size, segments: 6 },
      this.scene,
    );
    m.position.set(x, y, z);
    m.material = this.mat(color);
    return m;
  }
  label(text: string, x: number, y: number, z: number, _width = 4) {
    this.labels.set(`place:${text}:${x}:${y}:${z}`, text, { x, y, z });
  }
  polygonBuilding(points: [number, number][], height: number, color: string) {
    const positions: number[] = [],
      indices: number[] = [],
      uvs: number[] = [];
    for (let i = 1; i < points.length; i++) {
      const [x, z] = points[i - 1],
        [nx, nz] = points[i],
        start = positions.length / 3;
      positions.push(x, 0, z, nx, 0, nz, nx, height, nz, x, height, z);
      indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
      uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
    }
    const flat = points.slice(0, -1).flat(),
      roofStart = positions.length / 3;
    for (let i = 0; i < flat.length; i += 2) {
      positions.push(flat[i], height, flat[i + 1]);
      uvs.push(flat[i] / 15, flat[i + 1] / 15);
    }
    indices.push(...earcut(flat).map((i) => i + roofStart));
    const data = new VertexData();
    data.positions = positions;
    data.indices = indices;
    data.uvs = uvs;
    const normals: number[] = [];
    VertexData.ComputeNormals(positions, indices, normals);
    data.normals = normals;
    const mesh = new Mesh("building", this.scene);
    data.applyToMesh(mesh);
    const material = this.mat(color);
    material.backFaceCulling = false;
    mesh.material = material;
    mesh.metadata = { solid: true };
    mesh.freezeWorldMatrix();
    return mesh;
  }
  buildWorld() {
    this.worldControllers = buildWorld(this, { compactGround: true, instanceDormBlocks: this.instanceDormBlocks });
    this.worldControllers.architecture?.setTriangleLimit(60_000);
  }
  makeCar() {
    const root = new TransformNode("car", this.scene);
    const parts = [
      this.box("body", 0, 0.65, 0, 1.7, 0.65, 3.5, "#d9e997", false),
      this.box("cabin", 0, 1.15, -0.15, 1.45, 0.7, 1.8, "#345557", false),
      this.box("roof", 0, 1.55, -0.15, 1.55, 0.12, 1.9, "#d9e997", false),
      this.box("front", 0, 0.8, 1.76, 1.3, 0.16, 0.04, "#fff1c5", false),
      this.box("tail", 0, 0.8, -1.76, 1.3, 0.16, 0.04, "#dd7b62", false),
    ];
    for (const x of [-0.85, 0.85])
      for (const z of [-1.1, 1.1]) {
        const wheel = MeshBuilder.CreateCylinder(
          "wheel",
          { diameter: 0.65, height: 0.2, tessellation: 10 },
          this.scene,
        );
        wheel.position.set(x, 0.35, z);
        wheel.rotation.z = Math.PI / 2;
        wheel.material = this.mat("#293b37");
        parts.push(wheel);
      }
    for (const p of parts) p.parent = root;
    return root;
  }
  makeAvatar(p: Player): Avatar {
    const rig = createAvatarRig(
      this.scene,
      p.avatar,
      this.avatarPool,
      "avatar " + p.id,
    );
    return {
      ...rig,
      lod: new AvatarLodController(this.scene, this.avatarPool, rig, p.avatar),
      animation: new AvatarAnimator(rig),
      profile: JSON.stringify(p.avatar),
      target: p,
    };
  }
  updatePlayers(players: Player[]) {
    if (this.disposed || this.rendererFailed) return;
    const ids = new Set(players.map((p) => p.id));
    for (const [id, a] of this.avatars)
      if (!ids.has(id)) {
        a.root.dispose(false, false);
        this.avatars.delete(id);
        this.snapshots.remove(id);
        this.labels.remove("player:" + id);
        this.contactShadows.remove(id);
      }
    for (const p of players) {
      let a = this.avatars.get(p.id);
      if (a && a.profile !== JSON.stringify(p.avatar)) {
        a.root.dispose(false, false);
        this.avatars.delete(p.id);
        a = undefined;
      }
      if (!a) {
        a = this.makeAvatar(p);
        this.avatars.set(p.id, a);
        a.root.position.set(p.x, p.y - 0.8, p.z);
      }
      a.target = { ...p };
    }
    this.avatarPool.pruneUnused();
  }
  setProfile(profile: Profile) {
    if (this.disposed || this.rendererFailed) return;
    this.profile = profile;
    this.localPlayer = { ...this.localPlayer, ...profile };
    const a = this.avatars.get(this.localId);
    if (a)
      this.updatePlayers(
        [...this.avatars.values()].map((a) =>
          a.target.id === this.localId ? { ...a.target, ...profile } : a.target,
        ),
      );
  }
  /** Full route samples arrive from the current room only. During startup
   * the next sample replaces any that arrived before the physics world. */
  receiveTraffic(data: unknown): boolean {
    if (!this.network || this.disposed || !this.sim) return false;
    return this.sim.roadTraffic.receive(data);
  }
  private setDriveSuspended(value: boolean) {
    // The final graphics submission renders a zero-time frame. Only a
    // subsequent live presentation can restore sound and thrust.
    value = this.graphicsApplying || value;
    if (this.driveSuspended === value) return;
    this.driveSuspended = value;
    this.carFleet?.setSuspended(value);
    this.audio?.setSuspended(value);
  }
  /** A closed link cannot leave a playing motor or a jet plume frozen at full
   * thrust. Only a fresh authority can resume presentation after a drop. */
  suspendDrivePresentation() {
    if (!this.network || this.disposed) return;
    this.lastAuthorityAtMs = null;
    this.blur();
    this.sim?.roadTraffic?.setRemote(true);
    this.setDriveSuspended(true);
  }
  resetRoomCars() {
    this.sim?.roadTraffic?.setRemote(this.network);
    if (this.actor?.vehicle) {
      this.actor.setVehicle(false);
      this.alignVehicleCamera();
    }
    this.carFleet?.clear(this.sim);
    this.primaryOccupant=null;
    this.carSnapshots.length=0;
    this.previousCarPose=undefined;
  }
  private clearPredictionEpoch() {
    this.resetPredictionHistory();
    this.networkTimeline = new NetworkTimeline();
    this.networkPresentation = undefined;
    this.lastAuthorityTick = this.minimumMotionTick = -1;
    this.lastTimelineRecoveryAt = -Infinity;
    this.lastNetworkFrameEndMs = undefined;
    this.seq = 0;
    this.respawnPending = false;
    this.visualOffset.setAll(0);
    this.snapshots.entities.clear();
    this.snapshots.offset = undefined;
  }
  /** Called by bind only after retiring the old room callbacks and before
   * subscribing to the replacement. Its clock can restart even for the same
   * account. A transient drop or a repeated welcome is not such a boundary. */
  resetRoomPrediction() {
    if (!this.network || this.disposed) return;
    this.clearHeldInput();
    this.jumpWasDown = false;
    this.attachDoorTimeline(null);
    this.doorInputTickBase = 0;
    this.lastDoorResync = -Infinity;
    this.clearPredictionEpoch();
  }
  setLocalId(id: string) {
    const old = this.localId;
    if (old === id) return;
    if (this.network)
      sessionDiagnostics.event("network-left", { reason: "identity-change" });
    this.resetDiagnosticContext();
    this.clearPredictionEpoch();
    this.resetRoomCars();
    this.contactShadows.remove(old);
    this.localId = id;
    const a = this.avatars.get(old);
    if (a) {
      a.root.dispose();
      this.avatars.delete(old);
    }
    this.localPlayer.id = id;
  }
  syncMotion(packet: MotionPacket) {
    if (packet.tick < this.minimumMotionTick) return;
    this.diagnosticNetwork.motionPackets++;
    this.diagnosticNetwork.lastMotionAtMs = performance.now();
    this.snapshots.push(packet);
    if (packet.fleet) this.carFleet.receive(packet.fleet, packet.time, this.ready ? this.sim : undefined);
    if (packet.car) {
      this.primaryOccupant = packet.car.driverId;
      this.carSnapshots.push({ time: packet.time, state: packet.car });
      if (this.carSnapshots.length > 30) this.carSnapshots.shift();
      if (this.ready && (!this.actor.vehicle || this.actor.car !== this.sim.car))
        this.sim.restorePublicCar(packet.car);
    }
    for (const row of packet.rows) {
      const [id, x, y, z, yaw, speed, ack, vehicle, zone] = row;
      const a = this.avatars.get(id);
      if (a)
        Object.assign(a.target, {
          x,
          y,
          z,
          yaw,
          speed,
          ack,
          vehicle: !!vehicle,
          zone,
        });
    }
  }
  reconcile(packet: Authority, receivedAt = performance.now(), delivery?: ReceivedAuthority): boolean {
    const applyStartedAt = delivery && sessionDiagnostics.isRecording ? performance.now() : undefined;
    if (this.disposed || !this.ready || packet.tick < this.lastAuthorityTick) return false;
    const authoritativeDoors = this.network && CAD_DOOR_DEFINITIONS.length
      ? packet.doorWorldEpoch === this.doorTimeline?.identity.worldEpoch && Number.isSafeInteger(packet.doorRevision)
        ? this.doorTimeline!.snapshotAt(packet.tick, packet.doorRevision) : null
      : null;
    if (this.network && CAD_DOOR_DEFINITIONS.length && !authoritativeDoors) {
      this.requestDoorResync();
      return false;
    }
    // Respawn is completed by a forced authority, not by replaying a packet
    // already in flight when the user asked to return to the start.
    const respawnReply = packet.resync === true && packet.respawn === true;
    if (this.respawnPending && !respawnReply) return false;
    const explicitRespawn = this.respawnPending && respawnReply;
    const acceptance = this.networkTimeline.acceptAuthority(
      // The timeline retains its anchor; do not retain/spread optional packet
      // telemetry or physics state while validating the command frontier.
      {
        inputEpoch: packet.inputEpoch,
        inputTickBase: packet.inputTickBase,
        tick: packet.tick,
        ack: packet.ack,
        receivedSeq: packet.receivedSeq,
        time: packet.time,
      },
      receivedAt,
      {
        vehicle: packet.state.vehicle,
        yaw: packet.state.yaw,
      },
    );
    if (!acceptance.accepted) return false;
    // The server changes doors after Actor.step(T), before world.step(T).
    // Validate the whole replay range before mutating the local actor.
    if (authoritativeDoors && !packet.resync && acceptance.replay.some(({input}) =>
      this.doorTimeline!.revisionAt(packet.inputTickBase + input.seq - 1) === null ||
      this.doorTimeline!.revisionAt(packet.inputTickBase + input.seq) === null)) {
      this.requestDoorResync();
      return false;
    }
    this.doorInputTickBase = packet.inputTickBase;
    this.lastAuthorityNetwork = snapshotAcceptedAuthorityDiagnostics(packet);
    this.lastAuthorityAtMs = receivedAt;
    this.diagnosticNetwork.authorityPackets++;
    this.lastAuthorityTick = packet.tick;
    const expected = this.prediction.states.get(packet.ack);
    const exact =
      expected &&
      (!authoritativeDoors || this.predictionDoorRevisions.get(packet.ack) === authoritativeDoors.revision) &&
      expected.vehicle === packet.state.vehicle &&
      expected.grounded === packet.state.grounded &&
      Math.abs(expected.speed - packet.state.speed) < 0.01 &&
      Math.hypot(
        expected.position.x - packet.state.position.x,
        expected.position.y - packet.state.position.y,
        expected.position.z - packet.state.position.z,
      ) < 0.003 &&
      Math.abs(expected.vertical - packet.state.vertical) < 0.01 &&
      Math.abs(
        Math.atan2(
          Math.sin(expected.yaw - packet.state.yaw),
          Math.cos(expected.yaw - packet.state.yaw),
        ),
      ) < 0.003 &&
      (!packet.state.vehicle ||
        vehiclePredictionMatches(
          expected.vehicleState,
          packet.state.vehicleState,
        ));
    if (
      exact &&
      !packet.resync &&
      !acceptance.rebase &&
      (!authoritativeDoors || acceptance.replay.every(({input}) =>
        this.predictionDoorRevisions.get(input.seq) === this.doorTimeline!.revisionAt(packet.inputTickBase + input.seq))) &&
      acceptance.replay.every((step) => step.source === "input")
    ) {
      this.prediction.acknowledge(packet.ack);
      this.pruneDoorPrediction(packet.ack);
      this.seq = Math.max(this.seq, packet.ack);
      return true;
    }
    const old = packet.resync
        ? packet.state.position
        : { ...this.actor.position },
      modeChanged = this.actor.vehicle !== packet.state.vehicle ||
        (packet.state.vehicle && !!packet.state.vehicleState && !!this.actor.car &&
          this.actor.car.id !== packet.state.vehicleState.id);
    // Recovery can arrive with an invalid old physics pose. Keep presentation's
    // hard reset independent of optional diagnostics; authority against itself
    // is not a measured zero displacement.
    let beforeCorrection: Vec3 | null = packet.resync ? null : old;
    if (packet.resync && !packet.respawn) {
      try {
        const position = this.actor.position;
        if ([position.x, position.y, position.z].every(Number.isFinite))
          beforeCorrection = { x: position.x, y: position.y, z: position.z };
      } catch {
        // Forced recovery can legitimately replace an unreadable old body.
      }
    }
    const pendingInputs = this.prediction.inputs.length;
    const localSequence = this.seq;
    if (modeChanged || packet.resync || acceptance.rebase) {
      this.keyboardJumpPending = false;
      this.eyeLook?.reset();
    }
    if (packet.resync || acceptance.rebase) {
      if (explicitRespawn) this.clearPendingMovement();
      else this.resetPredictionHistory(true);
      this.seq = packet.ack;
      this.respawnPending = false;
      this.minimumMotionTick = packet.tick;
      this.carSnapshots.length = 0;
      this.snapshots.remove(this.localId);
    } else this.seq = Math.max(this.seq, packet.ack);
    this.prediction.acknowledge(packet.ack);
    this.pruneDoorPrediction(packet.ack);
    const replay = acceptance.replay;
    if (authoritativeDoors) this.applyDoorSnapshot(authoritativeDoors);
    this.actor.restore(packet.state, packet.respawn === true);
    if (packet.resync && !packet.state.vehicle && packet.state.vehicleState) {
      const state=packet.state.vehicleState;
      if (state.id==="campus-car") {
        this.primaryOccupant=state.driverId;
        this.sim.restorePublicCar(state);
      }
      else this.carFleet.receive([state],packet.time,this.sim);
    }
    if (!packet.resync) {
      for (const { input, time } of replay) {
        const tick = packet.inputTickBase + input.seq;
        if (authoritativeDoors) this.restoreDoorTick(tick - 1);
        this.actor.step(input, FIXED_DT);
        if (authoritativeDoors) this.restoreDoorTick(tick);
        // Anchor replay to the authority's server time, independent of local
        // clock skew and mode-filtered sequence gaps. Dynamic contacts still
        // do not have a full world rollback.
        this.sim.tick(time);
        this.prediction.states.set(input.seq, this.actor.capture());
        if (this.doorSnapshot) this.predictionDoorRevisions.set(input.seq, this.doorSnapshot.revision);
      }
    }
    if (authoritativeDoors) this.applyDoorSnapshot(this.doorTimeline!.currentSnapshot());
    const corrected = this.actor.position,
      error = Math.hypot(
        old.x - corrected.x,
        old.y - corrected.y,
        old.z - corrected.z,
      );
    this.diagnosticNetwork.corrections++;
    const measuredCorrection = beforeCorrection
      ? Math.hypot(
          beforeCorrection.x - corrected.x,
          beforeCorrection.y - corrected.y,
          beforeCorrection.z - corrected.z,
        )
      : null;
    this.diagnosticNetwork.lastCorrectionMetres = measuredCorrection;
    if (packet.resync) this.diagnosticNetwork.resyncs++;
    if (packet.resync || error >= 0.35)
      sessionDiagnostics.event("network-correction", {
        ...(delivery?.packet === packet && applyStartedAt !== undefined
          ? { delivery: authorityDeliveryTiming(delivery, applyStartedAt) } : {}),
        resync: !!packet.resync,
        respawn: !!packet.respawn,
        correctionMetres: measuredCorrection,
        correctionAvailable: measuredCorrection !== null,
        modeChanged,
        resyncReason: packet.resyncReason ?? null,
        authorityAck: packet.ack,
        authorityTime: packet.time,
        localSequence,
        pendingInputs,
        replayInputs: replay.length,
        authorityTick: packet.tick,
        inputEpoch: packet.inputEpoch,
        timelineRebase: acceptance.rebase,
      });
    this.visualOffset.set(
      !modeChanged && !packet.resync && error < 0.35 ? old.x - corrected.x : 0,
      !modeChanged && !packet.resync && error < 0.35 ? old.y - corrected.y : 0,
      !modeChanged && !packet.resync && error < 0.35 ? old.z - corrected.z : 0,
    );
    this.previousPosition.set(corrected.x, corrected.y, corrected.z);
    this.capturePreviousCarPose();
    // Reconciliation has replaced both endpoints. Do not bind a new segment to
    // the old phase; the current-pose fallback is exact for this collapsed pair.
    this.networkPresentation = undefined;
    if (explicitRespawn) this.snapRecoveryPresentation();
    // An unsolicited hard recovery preserves a manual exterior camera.
    else if (modeChanged && (!packet.respawn || this.driverView || this.actor.vehicle))
      this.alignVehicleCamera();
    return true;
  }
  private capturePreviousCarPose() {
    // On foot Actor.car points at the primary car. Neither interpolation
    // path consumes this endpoint unless this actor is driving.
    if (!this.actor.vehicle) {
      this.previousCarPose = undefined;
      return;
    }
    const carPose = (this.actor.car ?? this.sim.car).getVisualPose();
    this.previousCarPose = {
      position: new Vector3(
        carPose.position.x,
        carPose.position.y,
        carPose.position.z,
      ),
      rotation: new Quaternion(
        carPose.rotation.x,
        carPose.rotation.y,
        carPose.rotation.z,
        carPose.rotation.w,
      ),
    };
  }
  private resetPredictionHistory(priority = false) {
    this.accumulator = 0;
    this.prediction.clear();
    this.predictionDoorRevisions.clear();
    this.onPredictionReset?.(priority);
  }
  private clearPendingMovement() {
    this.clearHeldInput();
    this.jumpWasDown = false;
    this.resetPredictionHistory(true);
  }
  private snapLocalPosition() {
    const position = this.actor.position;
    this.visualOffset.setAll(0);
    this.previousPosition.copyFromFloats(position.x, position.y, position.z);
    this.previousCarPose = undefined;
  }
  private snapRecoveryPresentation() {
    this.eyeLook?.reset();
    this.snapLocalPosition();
    this.cameraArm = this.distance;
    this.yaw = this.actor.yaw;
    this.pitch = 0.28;
    this.driverView = false;
    this.vehicleCameraSnap = true;
    this.avatars.get(this.localId)?.animation.reset();
    this.canvas.dataset.recoveryStage = "restored";
  }
  /** One path for R and the GUI. Ordered transport sees old inputs before the
   * request; no fresh input is predicted or queued until the forced reply. */
  requestRespawn() {
    if (this.terrainReview || this.race?.isActive() || this.signal?.isActive()) return false;
    sessionDiagnostics.event("action", { action: "respawn" });
    if (!this.ready || this.respawnPending) return false;
    this.clearPendingMovement();
    if (this.network) {
      this.respawnPending = true;
      this.canvas.dataset.recoveryStage = "waiting-for-authority";
      if (!this.onAction || this.onAction("respawn") === false) {
        this.cancelRespawn();
        this.notice(
          "Návrat vyžaduje spojení se serverem. Použij Obnovit spojení.",
        );
        return false;
      }
      return true;
    }
    if (!this.sim.respawnActor(this.actor.id)) {
      this.notice("Pro návrat auta teď není volné místo. Zkus to znovu později.");
      return false;
    }
    this.carSnapshots.length = 0;
    this.previousCarPose = undefined;
    this.snapshots.remove(this.localId);
    this.snapRecoveryPresentation();
    return true;
  }
  cancelRespawn() {
    this.respawnPending = false;
    this.keys.clear();
    this.canvas.dataset.recoveryStage = "disconnected";
  }
  toggleFlashlight() {
    if (!this.ready || this.actor.vehicle || this.respawnPending)
      return this.flashlightOn;
    this.flashlight ??= new PlayerFlashlight(this.scene, this.getEffectiveVisualSettings().features.shadows);
    this.flashlightOn = !this.flashlightOn;
    this.canvas.dataset.flashlight = String(this.flashlightOn);
    return this.flashlightOn;
  }
  private notice(message: string) {
    this.onNotice?.(localizeText(message));
  }
  setWeather(weather: Weather) {
    this.weather = weather;
  }
  setWeatherPreview(id: WeatherScenarioId | null) {
    this.weatherPreview = id === null ? undefined : createWeatherScenario(id);
  }
  get effectiveWeather() { return this.weatherPreview ?? this.weather; }

  /** The current UI connection owns/disposes this timeline; guests never share it. */
  attachDoorTimeline(timeline: CadDoorTimeline | null) {
    if (!this.network || this.disposed) return;
    if (this.doorTimeline !== timeline) {
      this.doorSnapshot = null;
      this.doorStates.clear();
      this.predictionDoorRevisions.clear();
    }
    this.doorTimeline = timeline;
    if (this.ready) this.applyDoorSnapshot(timeline?.currentSnapshot() ?? null);
  }
  private applyDoorSnapshot(snapshot: CadDoorSnapshot | null) {
    if (!snapshot || !this.sim || !this.cadBuildings) return;
    if (this.doorSnapshot?.worldEpoch === snapshot.worldEpoch && this.doorSnapshot.revision === snapshot.revision) return;
    const changes = this.network && this.doorTimeline && this.doorSnapshot
      ? changedDoorStates(this.doorSnapshot, snapshot, this.doorStates) : null;
    const states = changes ?? snapshot.states;
    try {
      if (changes) {
        for (const state of changes) this.sim.doorPhysics.apply(state.id, state.open);
      } else {
        this.sim.doorPhysics.applyStates(states);
      }
      this.cadBuildings.setDoorStates(states);
    } catch (error) {
      // Do not reuse the previous revision after an interrupted application.
      this.doorSnapshot = null;
      this.doorStates.clear();
      throw error;
    }
    this.doorSnapshot = snapshot;
    if (!changes) this.doorStates.clear();
    for (const state of states) this.doorStates.set(state.id, state);
  }
  private restoreDoorTick(tick: number) {
    const revision = this.doorTimeline?.revisionAt(tick);
    if (revision == null) return false;
    if (revision !== this.doorSnapshot?.revision)
      this.applyDoorSnapshot(this.doorTimeline!.snapshotAt(tick, revision));
    return true;
  }
  private requestDoorResync() {
    const now = performance.now();
    if (now - this.lastDoorResync < 1000) return;
    this.lastDoorResync = now;
    this.onAction?.("doorResync");
  }
  private pruneDoorPrediction(ack: number) {
    for (const seq of this.predictionDoorRevisions.keys()) if (seq <= ack) this.predictionDoorRevisions.delete(seq);
  }
  private nearbyDoor() {
    if (!this.ready || this.actor.vehicle || (this.network && (!this.doorTimeline?.initialized || this.doorTimeline.needsResync))) return null;
    const position = this.actor.position, eye = { ...position, y: position.y + .6 };
    let nearest: { id: string; state: CadDoorState } | null = null, range = CAD_DOOR_INTERACTION_RANGE;
    for (const door of cadDoorCandidatesAt(position)) {
      const state = this.doorStates.get(door.id);
      if (!state) continue;
      const handle = cadDoorPose(door, state.open).handle;
      const distance = Math.hypot(position.x-handle.x, position.y-handle.y, position.z-handle.z);
      if (distance >= range || !this.sim.doorPhysics.lineOfSight(eye, door.id, state.open, this.actor.collider)) continue;
      nearest = { id: door.id, state }; range = distance;
    }
    return nearest;
  }
  private interactDoor(): boolean {
    const door = this.nearbyDoor();
    if (!door) return false;
    const identity = this.network ? this.doorTimeline!.identity : this.guestDoors.identity;
    const request = { ...identity, requestId: ++this.doorRequestId, doorId: door.id,
      expectedRevision: door.state.revision, open: !door.state.open };
    if (this.network) { this.onAction?.("doorRequest", request); return true; }
    const position = this.actor.position;
    const result = this.guestDoors.request(request, {
      actor: { id: this.actor.id, position, eye: {...position, y:position.y+.6}, vehicle:false },
      tick: this.seq, nowMs: performance.now(),
      canSee: (definition,state,eye) => this.sim.doorPhysics.lineOfSight(eye, definition.id, state.open, this.actor.collider),
      canChange: (definition,_from,open) => this.sim.doorPhysics.guardChange(definition.id,open,this.sim.doorCapsules(),this.sim.doorObstacles()).allowed,
      apply: (id,open) => this.sim.doorPhysics.apply(id,open),
    });
    if (result.status === "changed") this.applyDoorSnapshot(this.guestDoors.snapshot(this.seq));
    else if (result.status === "rejected" && result.reason === "occupied") this.notice("Ustup z prostoru dveří, aby se mohly pohnout.");
    return true;
  }
  applyAdaptiveQuality(next: AdaptiveQualitySnapshot) {
    if (this.disposed || this.rendererFailed) return;
    if (this.preparingRenderQuality || this.graphicsApplying) return;
    if (next.revision === this.appliedQualityRevision) return;
    this.appliedQualityRevision = next.revision;
    this.applyRenderQuality(next.quality, next.hardwareScaling);
  }
  private preparingRenderQuality = false;
  /** Render-only overrides never write the user's adaptive controller state. */
  private applyRenderQuality(quality: RenderQuality, hardwareScaling: number, features?: VisualFeatures, mode?: RenderQualityMode, deferOwners = false) {
    if (this.disposed || this.rendererFailed || this.scene?.isDisposed) return;
    const preferences = this.graphicsPreparationPreferences ?? this.adaptive.preferences ?? createRenderPreferences(this.adaptive.state.mode ?? "auto", this.adaptive.state.targetFps);
    const resolved = resolveVisualSettings(preferences, { quality, hardwareScaling });
    const flags = features ?? resolved.features;
    const budget = renderBudget(quality);
    this.appliedVisualSettings = Object.freeze({ ...resolved, mode: mode ?? resolved.mode, quality, hardwareScaling,
      renderScale: 1 / hardwareScaling, features: flags,
      budgets: flags.postProcesses === budget.postProcesses ? budget : Object.freeze({ ...budget, postProcesses: flags.postProcesses }) });
    // Disable-down precedes resize so the retained pipeline cannot rebuild a blur
    // for a configuration that the player has just turned off.
    if (!deferOwners) this.publishVisualFeatures(flags);
    if (!deferOwners && this.vegetation && (this.vegetationPolicy?.groundVegetation !== flags.groundVegetation || this.vegetationPolicy?.trees !== flags.trees))
      void this.setVegetationFeatures(flags).catch(() => {}); // Readiness consumes the current failure.
    this.quality = quality;
    this.setCarQuality?.(this.quality);
    if (
      Math.abs(this.engine.getHardwareScalingLevel() - hardwareScaling) >
      0.0001
    )
      this.engine.setHardwareScalingLevel(hardwareScaling);
  }
  private publishVisualFeatures(features: VisualFeatures) {
    this.cinematic?.setVisualFeatures(features);
    this.vehicleLighting?.setShadowsEnabled(features.shadows);
    this.flashlight?.setShadowsEnabled(features.shadows);
    this.skyWeather?.setCloudsEnabled(features.clouds);
  }
  private async setVegetationFeatures(features: VisualFeatures) {
    if (!this.vegetation) return;
    const revision = ++this.visualLoadRevision;
    this.vegetationPolicy = { groundVegetation: features.groundVegetation, trees: features.trees };
    this.pendingVisualLoad = true; this.visualLoadError = undefined;
    try { await this.vegetation.setVisualFeatures(features); }
    catch (error) { if (revision === this.visualLoadRevision) this.visualLoadError = error; throw error; }
    finally { if (revision === this.visualLoadRevision) this.pendingVisualLoad = false; }
  }
  getEffectiveVisualSettings(): EffectiveVisualSettings {
    return this.appliedVisualSettings ?? resolveVisualSettings(
      this.adaptive.preferences ?? createRenderPreferences(this.adaptive.state.mode ?? "auto", this.adaptive.state.targetFps), this.adaptive.state);
  }
  private get renderingSnapshot(): AdaptiveQualitySnapshot & { graphicsApplying: boolean; settingsRevision: number; transitionPhase: GraphicsApplicationState["phase"] } {
    return { ...this.adaptive.state, ...this.getEffectiveVisualSettings(), graphicsApplying: this.graphicsApplying,
      settingsRevision: this.graphicsSettingsRevision, transitionPhase: this.graphicsState.phase };
  }
  cancelGraphicsApply() { this.graphicsTransition?.cancel(); }
  async applyRenderPreferences(value: RenderPreferences): Promise<boolean> {
    if (this.disposed || this.rendererFailed || this.graphicsApplying || this.benchmark) return false;
    const preferences = parseRenderPreferences(value);
    if (sameRenderPreferences(preferences, this.adaptive.preferences)) return true;
    if (!this.ready) {
      this.applyAdaptiveQuality(this.adaptive.setPreferences(preferences));
      return true;
    }
    const previous: GraphicsConfiguration = { preferences: this.adaptive.preferences, effective: this.getEffectiveVisualSettings(),
      imageProcessingEnabled: this.scene.imageProcessingConfiguration.isEnabled };
    const next = { preferences, effective: resolveVisualSettings(preferences, this.adaptive.state) };
    const previousModal = this.uiModal;
    this.graphicsTransition ??= new GraphicsTransition({
      retired: () => this.disposed,
      canRestore: () => {
        const health = this.renderHealth.snapshot();
        return !this.rendererFailed && !health.errorCount && (health.phase === "ready" || health.phase === "preparing");
      },
      targetBudget: config => config.preferences.mode === "auto" ? 180_000 : 60_000,
      prepare: (config, signal, remaining, restoring) => this.prepareGraphicsConfiguration(config, signal, remaining, restoring),
      commit: config => {
        this.adaptive.setPreferences(config.preferences);
        this.appliedQualityRevision = this.adaptive.state.revision;
        this.graphicsSettingsRevision++;
      },
      publish: state => {
        if (this.rendererFailed && !state.applying && !this.disposed)
          state = { ...state, restartRequired: true, error: state.error ?? "Renderer vyžaduje nové spuštění." };
        if (this.graphicsApplying !== state.applying) this.productionPlayback?.reset();
        this.graphicsApplying = state.applying;
        if (state.applying) this.setDriveSuspended(true);
        this.graphicsState = state;
        this.onGraphicsState?.(state);
        sessionDiagnostics.event("visual-settings-transition", { ...state, revision: this.graphicsSettingsRevision,
          effective: this.getEffectiveVisualSettings() });
        if (state.restartRequired && !this.disposed && !this.rendererFailed)
          this.handleRendererFailure(state.error ?? "Grafiku se nepodařilo obnovit. Spusť scénu znovu.");
      },
    });
    this.setUiModal(true);
    sessionDiagnostics.event("visual-settings-request", { requested: preferences, effective: previous.effective, revision: this.graphicsSettingsRevision });
    try { return await this.graphicsTransition.apply(previous, next); }
    finally { if (!this.disposed) this.setUiModal(previousModal); }
  }
  private async prepareGraphicsConfiguration(
    config: GraphicsConfiguration,
    signal: AbortSignal, remaining: () => number, restoring: boolean,
  ) {
    signal.throwIfAborted();
    // Paint the preparation cover before any synchronous resource changes.
    await paintStartupStage(signal);
    signal.throwIfAborted();
    let pipelines: WebGpuPipelinePreparation | undefined;
    let shaders: WebGpuShaderPreparation | undefined;
    let materials: StartupMaterialReadiness | undefined;
    let renderedCompletions = this.compilationProfile.shaderPreparationCompletions;
    // Keep the original route as the control until a live transition has
    // verified both the pause distribution and the end-to-end deadline.
    const paced = this.engine.isWebGPU && this.localPreparationDiagnostics &&
      new URLSearchParams(window.location.search).getAll("qualitySteps").join(",") === "1";
    let waits = 0;
    const retryTargets = () => { for (const renderer of this.scene.objectRenderers) renderer.resetRefreshCounter(); };
    const draw = () => {
      signal.throwIfAborted();
      this.gltfLightBudget.prepareFrame(); this.stableLights.update(); this.scene.render();
    };
    const render = () => {
      if (signal.aborted || this.disposed || this.rendererFailed) return;
      this.cadBuildings?.updateVisibility(this.camera.position, true);
      materials?.prepareFrame();
      if (renderedCompletions !== this.compilationProfile.shaderPreparationCompletions) {
        renderedCompletions = this.compilationProfile.shaderPreparationCompletions; retryTargets();
      }
      return pipelines ? pipelines.render(draw) : draw();
    };
    const apply = async (effective: EffectiveVisualSettings) => {
      // No visual frame can run between this suspension and the final target.
      this.cinematic?.setVisualFeatures({ shadows: false, postProcesses: false });
      this.vehicleLighting?.setShadowsEnabled(false); this.flashlight?.setShadowsEnabled(false);
      if (restoring && config.imageProcessingEnabled !== undefined)
        this.scene.imageProcessingConfiguration.isEnabled = config.imageProcessingEnabled;
      this.applyRenderQuality(effective.quality, effective.hardwareScaling, effective.features, effective.mode, true);
      this.skyWeather?.setCloudsEnabled(effective.features.clouds);
      const vegetation = graphicsOperation(this.setVegetationFeatures(effective.features), signal);
      void vegetation.catch(() => {}); // Also observed if synchronous view setup fails before awaiting it.
      this.updateWorldPresentation(this.actor.position);
      this.updateRenderEnvironment(this.actor.position, this.avatars.get(this.localId), false, 0, performance.now() / 1000);
      // A legacy Medium/High transition can change grading inside environment
      // setup. Reassert the captured owner state before preparation draws it.
      if (restoring && config.imageProcessingEnabled !== undefined)
        this.scene.imageProcessingConfiguration.isEnabled = config.imageProcessingEnabled;
      this.publishVisualFeatures(effective.features);
      await vegetation;
    };
    this.graphicsPreparationPreferences = config.preferences;
    try {
      // Only a live settings change shares the loop with simulation and input.
      // Limit outstanding work before constructing another native descriptor.
      // The next covered draw revisits misses using the current scene state.
      pipelines = new WebGpuPipelinePreparation(this.engine, {
        signal, diagnostics: this.localPreparationDiagnostics, retryIncompleteFrame: retryTargets,
        maxEntries: paced ? 2 : undefined,
      });
      shaders = new WebGpuShaderPreparation(this.engine, { signal, enabled: false,
        onError: error => { if (!signal.aborted && !this.disposed) this.renderHealth.report("shader", error); } });
      materials = new StartupMaterialReadiness(this.scene, { signal });
      this.engine.runRenderLoop(render);
      await apply(config.effective);
      this.engine.stopRenderLoop(render);
      const readiness = {
        isReady: () => shaders!.isReady() && pipelines!.isReady(),
        // A newly completed shader must get a draw even if the old pipelines
        // are still pending. The scheduler retains its deadline and retry.
        canWaitForPipeline: paced ? () => {
          if (renderedCompletions !== this.compilationProfile.shaderPreparationCompletions ||
              !shaders!.isReady() || !pipelines!.canWaitForPipeline()) return false;
          waits++;
          return true;
        } : undefined,
      };
      const renderLighting = () => {
        try { render(); }
        catch (error) {
          // The lighting scheduler catches draw failures before the engine's frame monitor can see them.
          if (!signal.aborted && !this.disposed && !this.rendererFailed) this.renderHealth.report("render", error);
          throw error;
        }
      };
      let result;
      if (config.preferences.mode === "auto" && !restoring && this.engine.isWebGPU) {
        result = await prepareRenderQualities({
          initialQuality: config.effective.quality,
          applyQuality: quality => this.applyRenderQuality(quality, MANUAL_HARDWARE_SCALING[quality],
            resolveVisualSettings(config.preferences, { quality, hardwareScaling: MANUAL_HARDWARE_SCALING[quality] }).features, "auto"),
          prepare: pass => this.prepareLightingVariants(renderLighting, readiness, { timeoutMs: Math.min(pass.timeoutMs, remaining()), signal,
            restoreQuality: pass.finalPass ? () => this.applyRenderQuality(config.effective.quality, config.effective.hardwareScaling, config.effective.features, config.effective.mode) : undefined }),
          restore: () => this.applyRenderQuality(config.effective.quality, config.effective.hardwareScaling, config.effective.features, config.effective.mode),
          isDisposed: () => signal.aborted || this.disposed || this.rendererFailed,
          now: () => performance.now(),
        });
      } else result = await this.prepareLightingVariants(renderLighting, readiness, { timeoutMs: Math.min(60_000, remaining()), signal });
      signal.throwIfAborted();
      if (this.engine.isWebGPU && this.localPreparationDiagnostics && sessionDiagnostics.isRecording) {
        const stats = pipelines.snapshot();
        sessionDiagnostics.event("graphics-lighting-progress", {
          restoring, paced, active: stats?.active ?? false, inert: stats?.inert ?? null,
          waits, maxEntries: paced ? 2 : 64,
          capacitySkips: stats?.skips.capacity ?? null, completeDraws: stats?.renders.complete ?? null,
          incompleteDraws: stats?.renders.incomplete ?? null, status: result.status,
        });
      }
      if (result.status !== "complete") throw new Error("Příprava grafiky: " + result.status);
      const renderCurrent = () => {
        const view = this.updateFramePresentation(0);
        this.updateRenderEnvironment(view.pos, view.self, view.cameraLight, 0, view.time);
        return render();
      };
      const submissionTimeoutMs = Math.min(30_000, remaining());
      if (submissionTimeoutMs <= 0) throw new Error("Příprava grafiky překročila časový limit.");
      await waitForRenderStartup({ engine: this.engine, health: this.renderHealth, signal,
        timeoutMs: submissionTimeoutMs, recoverableTimeout: true, render: renderCurrent,
        isReady: () => {
          if (this.visualLoadError || this.vegetation?.stats.loadError) throw new Error("Načtení grafiky selhalo: " + String(this.visualLoadError ?? this.vegetation?.stats.loadError));
          if (!readiness.isReady() || this.pendingVisualLoad ||
              (this.getEffectiveVisualSettings().features.trees === "normal" && (this.vegetation?.stats.pendingTreeLoads ?? 0) > 0)) return false;
          if (this.precipitation && !this.precipitation.prepare()) return false;
          const active = this.scene.getActiveMeshes();
          for (let i = 0; i < active.length; i++) if (!this.isMeshReadyForCamera(active.data[i])) return false;
          return arePreparationEffectsReady(this.engine);
        },
      });
      signal.throwIfAborted();
    } finally {
      this.engine.stopRenderLoop(render);
      this.graphicsPreparationPreferences = undefined;
      try { shaders?.dispose(); }
      finally { try { materials?.dispose(); materials?.assertHealthy(); } finally { pipelines?.dispose(); } }
    }
    if (!this.renderHealth.snapshot().valid) throw new Error("Grafický snímek není po přípravě potvrzený.");
  }
  setQuality(mode: string) {
    if (this.disposed || this.rendererFailed) return;
    if (isRenderQualityMode(mode)) {
      if (this.ready) void this.applyRenderPreferences(mode === "custom"
        ? { version: 2, mode, targetFps: this.adaptive.state.targetFps, quality: this.quality,
          renderScale: this.getEffectiveVisualSettings().renderScale, features: this.getEffectiveVisualSettings().features }
        : createRenderPreferences(mode, this.adaptive.state.targetFps));
      else this.applyAdaptiveQuality(this.adaptive.setMode(mode));
    }
  }
  setTargetFps(fps: number) {
    if (this.disposed || this.rendererFailed) return;
    if (isRenderTargetFps(fps)) {
      if (this.ready) void this.applyRenderPreferences({ ...this.adaptive.preferences, targetFps: fps });
      else this.applyAdaptiveQuality(this.adaptive.setTargetFps(fps));
    }
  }
  startBenchmark() {
    if (!this.ready || this.disposed || this.rendererFailed || this.graphicsApplying) return false;
    // Faulted renderers retain automatic diagnostic records, but cannot start
    // another performance sample until a fresh Game has completed preparation.
    this.benchmark?.profile.dispose();
    if (this.frameLifecycleProfile) sessionDiagnostics.event("engine-frame-profile", {
      stage: "benchmark-start", rendererId: this.renderHealth.rendererId,
      slowEventLimitPerSecond: 8,
      timing: this.frameLifecycleProfile.snapshot(),
    });
    sessionDiagnostics.event("benchmark-start", {
      rendererId: this.renderHealth.rendererId,
      avatars: this.avatars.size,
      position: { x: this.actor.position.x, y: this.actor.position.y, z: this.actor.position.z },
      yaw: this.yaw,
      pitch: this.pitch,
      camera: {
        position: { x: this.camera.globalPosition.x, y: this.camera.globalPosition.y, z: this.camera.globalPosition.z },
        fov: this.camera.fov,
        minZ: this.camera.minZ,
        maxZ: this.camera.maxZ,
      },
      quality: this.quality,
      viewport: { width: innerWidth, height: innerHeight },
      renderResolution: { width: this.engine.getRenderWidth(), height: this.engine.getRenderHeight() },
    });
    this.benchmark = {
      start: performance.now(),
      frames: [],
      minAvatars: this.avatars.size,
      work: {},
      engineWork: {},
      profile: new BenchmarkRenderProfile(this.scene),
      weatherAtStart: this.effectiveWeather ? structuredClone(this.effectiveWeather) : null,
      healthAtStart: this.renderHealth.snapshot(),
      compilationAtStart: this.compilationProfile.snapshot(),
    };
    return true;
  }
  interact() {
    if (!this.ready || this.terrainReview) return;
    const p = this.actor.position;
    if (this.signal?.isActive() || this.race?.isActive() || (!this.actor.vehicle && this.race?.tryJoin(p, this.sim.surfaceHeight(p.x, p.z)))) return;
    sessionDiagnostics.event("action", {
      action: "interact",
      vehicle: this.actor.vehicle,
      position: { x: p.x, y: p.y, z: p.z },
    });
    // Driving takes priority over a collectible beside the road.
    if (this.actor.vehicle) {
      if (this.actor.car?.flying) {
        this.notice("Mezerník · přistát");
        return;
      }
      if (!vehicleExitAllowed(this.actor.car?.exitSpeed ?? this.actor.speed)) {
        this.notice("Nejdřív zastav auto: S brzdí, mezerník je ruční brzda.");
        return;
      }
      if (this.network) {
        this.onAction?.("vehicle");
        return;
      }
      const exit = this.sim.exitPosition(this.actor);
      if (!exit) {
        this.notice("Vedle auta není bezpečné místo k vystoupení.");
        return;
      }
      this.actor.setVehicle(false);
      this.actor.setPosition(exit);
      this.snapLocalPosition();
      this.alignVehicleCamera();
      return;
    }
    if (this.interactDoor()) return;
    const nearby = HUNT_POINTS.findIndex(
      (h, i) =>
        !this.found.has(String(i)) && Math.hypot(h.x - p.x, h.z - p.z) < 4,
    );
    if (nearby >= 0) {
      if (this.network) this.onAction?.("find", nearby);
      else {
        this.found.add(String(nearby));
        this.huntMeshes[nearby].setEnabled(false);
        this.notice(
          t("Nalezeno {count}/{total}", {
            count: this.found.size,
            total: HUNT_POINTS.length,
          }),
        );
        if (this.found.size === HUNT_POINTS.length)
          this.onAction?.("reward", "Průzkumník kopce");
      }
      return;
    }
    if (this.network) {
      this.onAction?.("vehicle");
      return;
    }
    const nearbyCar = this.sim.nearestCar(p);
    if (nearbyCar) {
      this.actor.setVehicle(true, nearbyCar.id);
      this.snapLocalPosition();
      this.alignVehicleCamera();
    } else if (
      this.soloDelivery === 0 &&
      Math.hypot(p.x - SPAWN.x, p.z - SPAWN.z) < 6
    ) {
      this.soloDelivery = 1;
      this.notice(
        "Balíček vyzvednutý. Dones jej ke vstupu B6 (značka na mapě).",
      );
    } else if (
      this.soloDelivery === 1 &&
      Math.hypot(p.x - B6_ENTRY.x, p.z - B6_ENTRY.z) < 5
    ) {
      this.soloDelivery = 2;
      this.notice("Doručeno! Odemčená kosmetická odměna.");
      this.onAction?.("reward", "Strahovský kurýr");
    } else this.notice("Přibliž se k autu, značce nebo místu úkolu.");
  }
  setFound(ids: string[]) {
    this.found = new Set(ids);
    this.huntMeshes.forEach((m, i) => m.setEnabled(!this.found.has(String(i))));
  }
  setCar(data: {
    x: number;
    y: number;
    z: number;
    yaw: number;
    parked: boolean;
    state?: VehicleState;
  }) {
    this.primaryOccupant=data.state?.driverId ?? null;
    this.parkedCar.position.set(data.x, data.state?.position.y ?? 0, data.z);
    this.parkedCar.rotation.y = data.yaw;
    if (this.sim && data.state && (!this.actor.vehicle || this.actor.car !== this.sim.car))
      this.sim.restorePublicCar(data.state);
    else if (this.sim && data.parked && !data.state && !this.actor.vehicle)
      this.sim.setParkedCar({ x: data.x, y: data.y, z: data.z }, data.yaw);
  }
  resize = () => {
    if (!this.disposed && !this.rendererFailed) this.engine.resize();
  };
  private clearHeldInput() {
    this.keyboardJumpPending = false;
    this.touch?.reset();
    this.eyeLook?.reset();
    this.mouseLook?.release();
    this.glanceYaw = this.glancePitch = 0;
    this.lastNetworkFrameEndMs = undefined;
    this.keys.clear();
    if (this.pointerPress || this.orbiting) this.cancelDrag();
  }
  blur = () => this.clearHeldInput();
  visibility = () => {
    this.blur();
    this.raceTelemetry?.visibilityChanged();
    this.lastSignalFrame = undefined;
    this.hitchTiming?.visibilityChanged();
    this.productionPlayback?.reset();
    if (!document.hidden && this.network && !this.race?.isActive() && !this.signal?.isActive()) {
      const inputEpoch = this.networkTimeline.snapshot().inputEpoch;
      if (inputEpoch !== null) this.onAction?.("resync", { inputEpoch });
    }
  };
  focusChanged = (e: FocusEvent) => {
    if (
      (e.target as HTMLElement)?.closest(
        "input,textarea,select,button,[contenteditable]",
      )
    )
      this.blur();
  };
  keyDown = (e: KeyboardEvent) => {
    if (e.code === "F11") return;
    if (this.race?.isActive() || this.signal?.isActive()) return;
    if (textEntryTarget(e.target) || e.defaultPrevented) return;
    if (this.uiModal && (e.target as Element | null)?.closest?.("[data-player-chat]")) return;
    if (!this.ready) return;
    if (!e.repeat && ["KeyM", "KeyJ", "KeyG", "Escape"].includes(e.code)) {
      e.preventDefault();
      this.blur();
      if (e.code === "Escape") {
        if (this.uiModal)
          window.dispatchEvent(new CustomEvent("close-world-ui"));
        else this.selectTarget(null);
      } else
        window.dispatchEvent(
          new CustomEvent(
            {
              KeyM: "toggle-map",
              KeyJ: "toggle-journal",
              KeyG: "toggle-emotes",
            }[e.code]!,
          ),
        );
      return;
    }
    if (
      !worldKeyboardAllowed({
        textEntry: false,
        modal: this.uiModal,
        mapFocused: !!(e.target as Element)?.closest?.(
          '[data-map-ui],input,textarea,select,button,a,[role="dialog"],[contenteditable]',
        ),
      })
    )
      return;
    if (this.respawnPending || this.terrainReview) return;
    if (
      ["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(
        e.code,
      )
    )
      e.preventDefault();
    // At the server's sequence limit a frame can produce no input at all.
    // Keep a foot jump until the next deliverable command, even after keyup.
    if (e.code === "Space" && this.network && !this.actor.vehicle && !this.graphicsApplying &&
        !e.repeat && !this.keys.has(e.code)) this.keyboardJumpPending = true;
    this.keys.add(e.code);
    if (!e.repeat) {
      if (e.code === "KeyE") this.interact();
      if (e.code === "KeyV" && this.actor.vehicle) this.toggleCarView();
      if (e.code === "KeyR") this.requestRespawn();
      if (e.code === "KeyF") this.toggleFlashlight();
    }
  };
  keyUp = (e: KeyboardEvent) => this.keys.delete(e.code);
  lock = () => {
    if (!this.ready || this.terrainReview || this.uiModal || this.respawnPending ||
        (!this.footFirstPerson && !this.driverView)) return;
    this.canvas.focus();
    this.mouseLook ??= new MouseLookLock(
      this.canvas,
      () => this.notice("Prohlížeč nepovolil zachycení myši. Rozhlížej se tažením pravého tlačítka."),
      this.blur,
    );
    this.mouseLook.acquire();
  };
  // Only pointerdown may acquire. Edge can emit a compatibility mousedown
  // after pointerdown has just released the lock on the same click.
  cockpitMouseDown = (e: MouseEvent) => {
    if (e.button !== 0 || !this.ready || !this.actor.vehicle || !this.driverView ||
        this.terrainReview || this.uiModal || this.respawnPending) return;
    if (e.type === "mousedown" &&
        (!this.mouseLook?.wanted || document.pointerLockElement !== this.canvas)) return;
    e.preventDefault();
    this.cancelDrag();
    if (this.mouseLook?.wanted) {
      this.mouseLook.release();
      this.glanceYaw = this.glancePitch = 0;
    } else {
      this.lock();
    }
  };
  contextMenu = (e: MouseEvent) => e.preventDefault();
  pointerDown = (e: PointerEvent) => {
    const finger = e.pointerType === "touch";
    if (!this.ready || this.terrainReview || this.uiModal || this.respawnPending ||
        (finger ? this.pointerPress : e.isPrimary === false) || (e.button !== 0 && e.button !== 2))
      return;
    // The primary contact can already be on the movement pad. Only the
    // first finger on the canvas owns the view, regardless of contact order.
    if (finger) {
      e.preventDefault();
      this.canvas.setPointerCapture(e.pointerId);
    }
    const mouse = e.pointerType === "mouse";
    if (this.actor.vehicle && this.driverView) {
      if (mouse && e.button === 0) return this.cockpitMouseDown(e);
      if (!mouse) e.preventDefault(); // suppress compatibility mousedown for touch/pen
      if (this.mouseLook?.wanted) return;
    }
    this.canvas.focus();
    this.pointerPress = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      button: e.button,
      moved: false,
    };
    if (e.button === 2) {
      e.preventDefault();
      this.orbiting = true;
      this.canvas.style.cursor = "grabbing";
      this.canvas.setPointerCapture(e.pointerId);
    } else if (mouse && this.footFirstPerson) this.lock();
  };
  pointerUp = (e: PointerEvent) => {
    const press = this.pointerPress;
    if (press?.id !== e.pointerId) return;
    if (
      press.button === 0 &&
      !press.moved &&
      !this.uiModal
    ) {
      if (document.pointerLockElement === this.canvas) {
        const rect = this.canvas.getBoundingClientRect();
        this.pickAt(rect.left + rect.width / 2, rect.top + rect.height / 2);
      } else this.pickAt(e.clientX, e.clientY);
    }
    this.cancelDrag();
  };
  private cancelDrag() {
    const id = this.pointerPress?.id;
    if (id !== undefined && this.canvas.hasPointerCapture(id))
      this.canvas.releasePointerCapture(id);
    this.orbiting = false;
    this.pointerPress = undefined;
    if (this.canvas) this.canvas.style.cursor = "";
  }
  pointerCancel = (e: PointerEvent) => {
    if (e.pointerId === this.pointerPress?.id) this.cancelDrag();
  };
  mouseUp = (e: MouseEvent) => {
    if (e.button === 2 || e.button === this.pointerPress?.button)
      this.cancelDrag();
  };
  pickAt(clientX: number, clientY: number) {
    const rect = this.canvas.getBoundingClientRect(),
      width = this.engine.getRenderWidth(),
      height = this.engine.getRenderHeight();
    if (!rect.width || !rect.height) return;
    const ray = Ray.CreateNew(
      ((clientX - rect.left) * width) / rect.width,
      ((clientY - rect.top) * height) / rect.height,
      width,
      height,
      Matrix.Identity(),
      this.camera.getViewMatrix(),
      this.camera.getProjectionMatrix(),
    );
    const targets: PickTarget[] = [];
    for (const [id, avatar] of this.avatars) {
      if (id !== this.localId && !avatar.target.vehicle)
        targets.push({
          kind: "player",
          id,
          feet: avatar.root.position,
          height: avatar.bodyHeight,
          radius: 0.38,
        });
    }
    this.huntMeshes.forEach((mesh, i) => {
      if (!this.found.has(String(i)))
        targets.push({
          kind: "hunt",
          id: String(i),
          feet: {
            x: mesh.position.x,
            y: mesh.position.y - 0.5,
            z: mesh.position.z,
          },
          height: 1,
          radius: 0.5,
        });
    });
    for (const place of PLACES.filter((p) => p.worldLabel !== false))
      targets.push({
        kind: "place",
        id: place.id,
        feet: {
          x: place.x,
          y:
            (place.id === "b6" ? cadLevelHeight("b06", "n01", "mezzanine")
              : place.id === "club6" ? cadLevelHeight("b06", "n05", "mezzanine") : undefined) ?? (place.floor == null
              ? groundHeight(place.x, place.z)
              : B6_LAYOUT.foundationOffset +
                place.floor * B6_LAYOUT.floorHeight),
          z: place.z,
        },
        height: 2.2,
        radius: 1.1,
      });
    this.selectTarget(
      pickWorldTarget(ray.origin, ray.direction, targets, (point) =>
        this.sim.hasLineOfSight(ray.origin, point, this.actor),
      ),
    );
  }
  pointerMove = (e: PointerEvent) => {
    if (this.pointerPress && this.pointerPress.id !== e.pointerId) return;
    if (document.pointerLockElement !== this.canvas) this.moveCamera(e);
  };
  mouse = (e: MouseEvent) => {
    if (document.pointerLockElement === this.canvas && this.mouseLook?.wanted !== false)
      this.moveCamera(e);
  };
  moveCamera = (e: MouseEvent) => {
    if (this.terrainReview || this.race?.isActive() || this.signal?.isActive()) return;
    const finger = "pointerType" in e && e.pointerType === "touch";
    let deltaX = e.movementX,
      deltaY = e.movementY;
    if (this.pointerPress) {
      if (document.pointerLockElement !== this.canvas) {
        deltaX = e.clientX - this.pointerPress.lastX;
        deltaY = e.clientY - this.pointerPress.lastY;
      }
      this.pointerPress.lastX = e.clientX;
      this.pointerPress.lastY = e.clientY;
      const distance = Math.hypot(
        e.clientX - this.pointerPress.x,
        e.clientY - this.pointerPress.y,
      );
      if (distance > POINTER_CLICK_SLOP) this.pointerPress.moved = true;
      if (
        (!this.footFirstPerson || finger) &&
        !this.uiModal &&
        pointerOrbits(this.pointerPress.button, distance)
      ) {
        this.orbiting = true;
        this.canvas.style.cursor = "grabbing";
        if (!this.canvas.hasPointerCapture(this.pointerPress.id))
          this.canvas.setPointerCapture(this.pointerPress.id);
      }
    }
    if (
      !this.uiModal &&
      (document.pointerLockElement === this.canvas || this.orbiting)
    ) {
      this.lastCameraInput = performance.now();
      if (finger && this.touch) {
        deltaX *= 2.5;
        deltaY *= 2.5;
      }
      if (this.footFirstPerson && this.ready && !this.graphicsApplying && !this.respawnPending &&
          document.pointerLockElement === this.canvas) {
        (this.eyeLook ??= new FirstPersonLook()).begin(this.yaw, this.pitch);
      }
      if (this.actor.vehicle && this.driverView) {
        this.glanceYaw = Math.max(-1.22, Math.min(1.22, this.glanceYaw - deltaX * YAW_RADIANS_PER_UNIT));
        this.glancePitch = Math.max(-0.3, Math.min(0.55, this.glancePitch + deltaY * 0.002));
        return;
      }
      this.yaw -= deltaX * YAW_RADIANS_PER_UNIT;
      this.pitch = nextCameraPitch(this.pitch, deltaY, this.footFirstPerson);
    }
  };
  wheel = (e: WheelEvent) => {
    if (this.uiModal || this.terrainReview || !this.actor.vehicle || this.driverView) return;
    e.preventDefault();
    this.lastCameraInput = performance.now();
    this.distance = Math.max(3, Math.min(15, this.distance + e.deltaY * 0.006));
  };
  private updateAvatarPresentation(
    id: string,
    avatar: Avatar,
    target: Vector3,
    dt: number,
    visible: boolean,
    resetAnimation = false,
  ) {
    const local = id === this.localId;
    const p = avatar.target;
    // Remote position and contact come from the same SnapshotBuffer sample.
    // Unknown legacy contact stays unknown; height motion is not a jump flag.
    const grounded = local ? this.actor.grounded : p.grounded;
    const distance = Vector3.Distance(this.camera.position, target);
    writeVector3(avatar.root.position, target.x, target.y, target.z);
    const lod = avatar.lod.update({
      distance,
      quality: this.quality,
      position: target,
      yaw: p.yaw,
      visible,
      forceNear: local,
    });
    if (lod.resetAnimation || resetAnimation) avatar.animation.reset();
    let animationDt = avatar.lod.animationDelta(dt);
    if (
      animationDt === 0 &&
      dt > 0 &&
      lod.visible &&
      (lod.level === "medium" || lod.level === "budget") &&
      grounded === true &&
      !p.vehicle &&
      avatar.animation.compensatePlantedFeet(avatar.root.position) ===
        "unreachable"
    ) {
      // A cached stance can end between cadence ticks. Use only elapsed time
      // already accrued, so the ordinary gait can release it without stretching.
      animationDt = avatar.lod.flushAnimationDelta();
    }
    if (animationDt > 0) {
      const floorQuery =
        local || grounded !== undefined
          ? (avatar.floorQuery ??= (x, z) =>
              this.sim.floorHeight(x, z, avatar.root.position.y, this.actor))
          : undefined;
      avatar.animation.update(
        {
          position: avatar.root.position,
          yaw: p.yaw,
          emote: p.emote,
          vehicle: p.vehicle,
          flashlight: local && this.flashlightOn,
          grounded,
          // Remote flight asks only for the real root floor on descent. Exact
          // foot queries run once on touchdown, not on every crowd gait frame.
          groundHeight: local || grounded === false ? floorQuery : undefined,
          touchdownGroundHeight:
            !local && grounded === true ? floorQuery : undefined,
        },
        animationDt,
      );
    }
    this.contactShadows.set(
      id,
      target,
      0.95,
      0.65,
      p.yaw,
      this.getEffectiveVisualSettings().features.shadows && !p.vehicle && lod.visible && distance < 45 && grounded === true,
    );
  }

  /** The cockpit follows the same interpolated root used by both local vehicle paths. */
  private updateCameraFollow(
    renderPosition: Vector3,
    eyeHeight: number,
    dt: number,
  ) {
    if (this.cockpit && (!this.actor.vehicle || !this.driverView)) {
      this.cockpit.hide(this.camera);
      // Babylon can rotate up once more while leaving quaternion mode.
      // A stale tilted up vector would bank even an ordinary horizontal turn.
      if (this.camera.upVector.y !== 1) this.camera.upVector.set(0, 1, 0);
    }
    if (!this.actor.vehicle) {
      this.driverView = false;
      const { yaw, pitch } = this.eyeLook?.consume(this.yaw, this.pitch, dt) ?? this;
      this.camera.position.set(renderPosition.x, renderPosition.y - 0.8 + eyeHeight, renderPosition.z);
      const target = new Vector3(renderPosition.x + Math.sin(yaw), this.camera.position.y - pitch, renderPosition.z + Math.cos(yaw));
      // At exact east/west Babylon's setTarget would move the eyes by 1 mm.
      if (target.z === renderPosition.z) target.z += Number.EPSILON * Math.max(1, Math.abs(target.z));
      this.camera.setTarget(target);
      return;
    }
    this.eyeLook?.reset();
    if (this.driverView) {
      const car = this.actor.car;
      const root = this.carFleet?.rootFor(car.id) ?? this.car;
      if (!this.cockpit || this.cockpit.vehicle !== root) {
        this.cockpit?.dispose(this.camera);
        this.cockpit = new DriverCockpit(root, car.model);
      }
      if (!this.orbiting && !this.mouseLook?.wanted && performance.now() - this.lastCameraInput > 850) {
        const decay = Math.exp(-dt * 5);
        this.glanceYaw *= decay;
        this.glancePitch *= decay;
      }
      this.cockpit.update(this.camera, car, this.glanceYaw, this.glancePitch, this.driveSuspended);
      this.vehicleCameraSnap = false;
      return;
    }
    this.pitch = clampOrbitPitch(this.pitch);
    const target = new Vector3(renderPosition.x, renderPosition.y + 0.7, renderPosition.z);
    const offset = new Vector3(-Math.sin(this.yaw) * this.distance, 2 + this.pitch * 4, -Math.cos(this.yaw) * this.distance);
    const length = this.sim.cameraDistance(target, target.add(offset), this.actor);
    this.cameraArm = length < this.cameraArm ? length :
      this.cameraArm + (length - this.cameraArm) * (1 - Math.exp(-dt * 5));
    const desired = target.add(offset.normalize().scale(this.cameraArm));
    if (this.vehicleCameraSnap) {
      this.camera.position.copyFrom(desired);
      this.vehicleCameraSnap = false;
    } else Vector3.LerpToRef(this.camera.position, desired, 1 - Math.exp(-dt * 12), this.camera.position);
    const safe = this.sim.cameraDistance(target, this.camera.position, this.actor);
    const delta = this.camera.position.subtract(target);
    if (safe < delta.length() - 0.005)
      this.camera.position.copyFrom(target.add(delta.normalize().scale(safe)));
    this.camera.setTarget(target);
  }

  private canServiceNetworkGap() {
    return this.network && this.ready && !this.disposed && !this.rendererFailed && !this.uiModal &&
      !this.graphicsApplying && !this.benchmark && !this.respawnPending;
  }

  /** The existing input sender timer can still run when Chromium defers rendering.
   * Keep the same authoritative clock/sequence and leave render dt to the actual frame. */
  serviceNetworkDuringFrameGap(now: number) {
    // Even an early return tells us the page was able to run JavaScript.
    // The timer already supplies this timestamp, independent of render dt.
    this.productionPlayback?.recordGapTimer(now);
    if (this.lastNetworkFrameEndMs === undefined || now - this.lastNetworkFrameEndMs < 2 * INPUT_SEND_INTERVAL_MS) return;
    if (!this.canServiceNetworkGap() || document.hidden || !document.hasFocus()) {
      this.lastNetworkFrameEndMs = undefined;
      return;
    }
    this.onBeforeInputFrame?.(now);
    if (this.lastNetworkFrameEndMs !== undefined && this.canServiceNetworkGap())
      this.advanceSimulation(0, now, "timer");
  }

  advanceSimulation(dt: number, now: number, source: "frame" | "timer" = "frame") {
    if (this.network && CAD_DOOR_DEFINITIONS.length && (!this.doorTimeline?.initialized || this.doorTimeline.needsResync ||
      this.doorTimeline.revisionAt(this.doorInputTickBase + this.seq) === null)) {
      this.accumulator = 0;
      if (source === "frame") this.requestDoorResync();
      return;
    }
    if (this.respawnPending) {
      this.accumulator = 0;
      return;
    }
    this.accumulator += dt;
    const inputAllowed = !this.graphicsApplying;
    const keys = this.touch?.keys ?? this.keys;
    const forward =
        (inputAllowed && (keys.has("KeyW") || keys.has("ArrowUp")) ? 1 : 0) -
        (inputAllowed && (keys.has("KeyS") || keys.has("ArrowDown")) ? 1 : 0),
      side =
        (inputAllowed && (keys.has("KeyD") || keys.has("ArrowRight")) ? 1 : 0) -
        (inputAllowed && (keys.has("KeyA") || keys.has("ArrowLeft")) ? 1 : 0);
    const makeInput = (seq: number): Input => {
      const jumpDown = inputAllowed && keys.has("Space");
      const jumpTap = inputAllowed && this.touch?.input.takeJump();
      const input = canonicalInput({
        ...movementFromKeys(forward, side, this.yaw, this.actor.vehicle),
        yaw: this.yaw,
        roll: inputAllowed && this.actor.vehicle
          ? keys.has("KeyQ") ? -1 : keys.has("KeyX") ? 1 : undefined
          : undefined,
        jump: this.actor.vehicle ? jumpDown :
          !!jumpTap || (inputAllowed && this.keyboardJumpPending === true) || (jumpDown && !this.jumpWasDown),
        seq,
        run: inputAllowed && (keys.has("ShiftLeft") || keys.has("ShiftRight")),
        vehicle: this.actor.vehicle,
      })!;
      this.keyboardJumpPending = false;
      this.jumpWasDown = jumpDown;
      return input;
    };
    const applyStep = (input: Input, time: number) => {
      this.previousPosition.copyFromFloats(
        this.actor.position.x,
        this.actor.position.y,
        this.actor.position.z,
      );
      this.capturePreviousCarPose();
      const doorTick = this.doorInputTickBase + input.seq;
      if (this.network && CAD_DOOR_DEFINITIONS.length) this.restoreDoorTick(doorTick - 1);
      this.actor.step(input, FIXED_DT);
      if (this.network && CAD_DOOR_DEFINITIONS.length) this.restoreDoorTick(doorTick);
      this.sim.tick(time);
      this.seq = input.seq;
    };
    if (this.network) {
      const result = this.networkTimeline.advance(now, makeInput, (step) => {
        applyStep(step.input, step.time);
        this.prediction.push(step.input, this.actor.capture());
        if (this.doorSnapshot) this.predictionDoorRevisions.set(step.input.seq, this.doorSnapshot.revision);
        // Neutral elapsed prefix is predicted for temporal alignment only.
        // Sending it would create late packets and consume the sender budget.
        if (step.source === "input") this.onInput?.(step.input);
      });
      if (result.status === "advanced") {
        this.updateNetworkPresentation(result.presentation);
        if (result.steps) this.accumulator %= FIXED_DT;
      } else {
        this.accumulator = 0;
        if (
          source === "frame" && result.reason !== "no-authority" &&
          now - this.lastTimelineRecoveryAt >= 1000
        ) {
          this.lastTimelineRecoveryAt = now;
          const recoveryRequested = result.reason !== "latency-budget";
          sessionDiagnostics.event("network-timeline-wait", {
            reason: result.reason,
            recoveryRequested,
          });
          if (recoveryRequested) {
            const inputEpoch = this.networkTimeline.snapshot().inputEpoch;
            if (inputEpoch !== null) this.onAction?.("resync", { inputEpoch });
          }
        }
      }
    } else {
      while (this.accumulator >= FIXED_DT) {
        applyStep(makeInput(this.seq + 1), this.trafficInstant());
        this.accumulator -= FIXED_DT;
      }
    }
    if (source === "frame") this.onInputFrame?.();
  }

  private updateNetworkPresentation(presentation: TimelinePresentation) {
    const previous = this.networkPresentation;
    if (!previous) {
      this.networkPresentation = {
        ...presentation,
        timeline: this.networkTimeline,
      };
      return;
    }
    const samePair =
      previous.timeline === this.networkTimeline &&
      previous.inputEpoch === presentation.inputEpoch &&
      previous.currentSeq === presentation.currentSeq;
    previous.alpha = samePair
      ? Math.max(previous.alpha, presentation.alpha)
      : presentation.alpha;
    previous.timeline = this.networkTimeline;
    previous.inputEpoch = presentation.inputEpoch;
    previous.currentSeq = presentation.currentSeq;
  }

  private get interpolationAlpha() {
    if (!this.network) return Math.min(1, this.accumulator / FIXED_DT);
    return this.networkPresentation?.timeline === this.networkTimeline
      ? this.networkPresentation.alpha
      : 1;
  }

  /** Shared by the rendered frame and its timing regression. Keep the caller's
   * captured position and the existing interpolation/offset order unchanged. */
  interpolateLocalPosition(position: Vec3): Vector3 {
    return Vector3.Lerp(
      this.previousPosition,
      new Vector3(position.x, position.y, position.z),
      this.interpolationAlpha,
    ).add(this.visualOffset);
  }

  /** The driven-car branch calls this only with an available previous pose. */
  interpolateDrivenCarPose(position: Vector3, rotation: Quaternion): void {
    const alpha = this.interpolationAlpha;
    Vector3.LerpToRef(
      this.previousCarPose!.position,
      position,
      alpha,
      position,
    );
    Quaternion.SlerpToRef(
      this.previousCarPose!.rotation,
      rotation,
      alpha,
      rotation,
    );
  }

  /** Diagnostic lifetime is a connection, independently of prediction identity. */
  resetDiagnosticContext(): void {
    this.lastNetworkFrameEndMs = undefined;
    this.productionPlayback?.reset();
    this.completedDiagnosticCallback = undefined;
    this.lastAuthorityNetwork = null;
    this.lastAuthorityAtMs = null;
    Object.assign(this.diagnosticNetwork, {
      motionPackets: 0,
      authorityPackets: 0,
      corrections: 0,
      resyncs: 0,
      lastCorrectionMetres: null,
      lastMotionAtMs: 0,
    });
    sessionDiagnostics.resetFrameContext();
  }

  private diagnosticNetworkContext() {
    if (!this.network || this.disposed) return null;
    const now = performance.now();
    return {
      motionPackets: this.diagnosticNetwork.motionPackets,
      authorityPackets: this.diagnosticNetwork.authorityPackets,
      corrections: this.diagnosticNetwork.corrections,
      resyncs: this.diagnosticNetwork.resyncs,
      lastCorrectionMetres: this.diagnosticNetwork.lastCorrectionMetres,
      lastMotionAgeMs: this.diagnosticNetwork.lastMotionAtMs
        ? Math.max(0, now - this.diagnosticNetwork.lastMotionAtMs) : null,
      authorityAgeMs: this.lastAuthorityAtMs === null
        ? null : Math.max(0, now - this.lastAuthorityAtMs),
      authorityTick: this.lastAuthorityTick,
      pendingInputs: this.prediction.inputs.length,
      visualCorrectionMetres: this.visualOffset.length(),
      timeline: snapshotTimelineDiagnostics(this.networkTimeline.snapshot()),
      transport: snapshotTransportDiagnostics(this.onNetworkDiagnostics),
      server: this.lastAuthorityNetwork,
    };
  }

  /** Fixed-size, sampled context; no scene, player or material inventories. */
  private diagnosticContext = () => {
    if (this.disposed) return { mode: "disposed", network: null };
    const position = this.actor.position;
    const stage = this.canvas.dataset.networkStage;
    const rendering = this.renderingSnapshot;
    const driven = this.actor.vehicle ? this.actor.car : undefined;
    return {
      mode: this.network ? "multiplayer" : "guest",
      connection: !this.network ? "offline" : stage === "connected"
        ? "connected" : stage?.startsWith("disconnected") ? "disconnected" : "connecting",
      position: { x: position.x, y: position.y, z: position.z },
      zone: zoneAt(position),
      speed: this.actor.speed,
      vehicle: this.actor.vehicle,
      drive: driven ? { model: driven.model?.name, ...driverIndicators(driven, this.driverView),
        suspended: this.driveSuspended } : undefined,
      rendering: {
        mode: rendering.mode,
        quality: rendering.quality,
        targetFps: rendering.targetFps,
        hardwareScaling: rendering.hardwareScaling,
        renderScale: rendering.renderScale,
        features: rendering.features,
        settingsRevision: rendering.settingsRevision,
        graphicsApplying: rendering.graphicsApplying,
        transitionPhase: this.graphicsState.phase,
      },
      viewport: { width: this.canvas.clientWidth, height: this.canvas.clientHeight },
      renderResolution: { width: this.engine.getRenderWidth(), height: this.engine.getRenderHeight() },
      renderedScene: this.graphicsApplying ? undefined :
        this.sceneFrameMetrics?.snapshot(this.feedbackFrameId, this.feedbackRenderCompletedAtMs),
      lightLayout: this.graphicsApplying ? undefined :
        lightLayoutSnapshot(this.scene, this.sun, this.vehicleLighting?.light, this.b6Reality?.interiorLightEnabled),
      pipelineLag: fixedLightTrial ? this.hitchTiming?.pipelineLag() : undefined,
      cadInteriorVisibility: this.cadBuildings?.visibility.map(stats => ({ ...stats })),
      sceneObjectBudget: this.sceneObjectBudget ? { ...this.sceneObjectBudget.stats } : undefined,
      treeGeometry: this.vegetation ? {
        triangleLimit: this.vegetation.stats.treeTriangleLimit,
        instances: this.vegetation.stats.treeInstances,
        uniqueModels: this.vegetation.stats.uniqueTreeModels,
        enabledPotentialTriangles: this.vegetation.stats.activeTreeTriangles,
        lodInstanceCounts: this.vegetation.stats.treeDetailCounts?.slice(),
        loadedMeshes: this.vegetation.stats.loadedTreeMeshes,
      } : undefined,
      network: this.diagnosticNetworkContext(),
    };
  };

  /** Shared render-only world state; never advances physics or network clocks. */
  private updateWorldPresentation(pos: Vec3) {
    this.worldControllers?.architecture?.update(
      pos,
      this.quality as "low" | "medium" | "high",
    );
    this.b6Reality?.update({ player: pos, quality: this.quality });
    this.worldControllers?.landmarks?.update(
      pos,
      this.quality as "low" | "medium" | "high",
    );
    this.worldControllers?.campusExterior?.update(
      pos.x,
      pos.z,
      this.quality as "low" | "medium" | "high",
    );
    this.worldControllers?.outdoorArtifacts?.update(
      pos.x,
      pos.z,
      this.quality as "low" | "medium" | "high",
    );
    this.environment?.update(pos);
  }
  private updateRenderEnvironment(
    pos: Vec3,
    self: Avatar | undefined,
    cameraLight: boolean,
    dt: number,
    time: number,
    instant = this.timeOverride ?? Date.now(),
    flashlightOn = this.flashlightOn,
    zone?: string,
    raceCar?: TransformNode,
  ) {
    if (this.environmentProfile)
      this.profiledPreviousExposure = this.scene.imageProcessingConfiguration.exposure;
    this.environmentProfile?.begin();
    const weather = this.effectiveWeather;
    const { sun, moon, wind } = this.skyWeather.update({
      instant,
      weather,
      player: pos,
      dt,
      quality: this.quality,
    });
    this.environmentProfile?.mark("skyWeather");
    const beamRoot = raceCar ?? ((this.actor.vehicle && this.actor.car &&
      this.carFleet?.rootFor(this.actor.car.id)) || this.car);
    const interiorLight = this.b6Reality?.interiorLightEnabled ?? false;
    const extraPracticalLightSlots =
      Number(interiorLight) +
      Number(flashlightOn && !!self && !this.actor.vehicle);
    const lighting = applyArtLighting(this, {
      sun,
      moon,
      atmosphere: this.skyWeather.atmosphere,
      headlightRequested: beamRoot.isEnabled(),
      driveStreetSlot: this.driveStreetSlot && !this.engine.isWebGPU && this.actor.vehicle && (zone ??= zoneAt(pos)) === "outside",
      extraPracticalLightSlots,
      weather,
      player: pos,
      dt,
      instant,
    });
    this.environmentProfile?.mark("artLighting");
    this.updateCarLighting?.(lighting.night);
    if (!raceCar && this.carFleet?.updateLights) {
      let braking: boolean | undefined;
      if (this.actor.vehicle) {
        const keys = this.touch?.keys ?? this.keys;
        const pedal = Number(keys.has("KeyW") || keys.has("ArrowUp")) -
          Number(keys.has("KeyS") || keys.has("ArrowDown"));
        braking = driverBrakeLight(this.actor.speed, pedal, keys.has("Space"), !!this.actor.car?.flying);
      }
      this.carFleet.updateLights(lighting.night, this.camera.position, time * 1000, braking);
    }
    this.environmentProfile?.mark("carLighting");
    const standby = this.vehicleLighting?.update(
      beamRoot,
      lighting.night,
      beamRoot.isEnabled(),
      this.quality,
      !interiorLight,
    );
    this.environmentProfile?.mark("vehicleLighting");
    this.flashlight?.update(
      self,
      this.camera,
      flashlightOn && !this.actor.vehicle,
      cameraLight,
      this.quality,
      standby,
    );
    this.environmentProfile?.mark("flashlight");
    this.vegetation?.update({
      dt,
      time,
      wind: { ...wind, speed: Math.hypot(wind.x, wind.z) },
      daylight: sun.daylight,
      player: pos,
      quality: this.quality,
      season: getTreeSeasonState(instant, this.timeOverride === null ? "regional-model" : "demo"),
    });
    this.environmentProfile?.mark("vegetation");
    if (!raceCar) this.transit?.update({
      now: this.trafficInstant(),
      player: pos,
      quality: this.quality as "low" | "medium" | "high",
      dt,
    });
    this.environmentProfile?.mark("transit");
    this.precipitation?.update({dt,weather,wind,position:pos,quality:this.quality,
      illumination:lighting.surfaceIllumination,outside:(zone ?? zoneAt(pos))==="outside"});
    this.environmentProfile?.mark("precipitation");
    this.surfacePack?.update(dt, this.quality, weather?.rain ?? 0);
    this.environmentProfile?.mark("surfaces");
    this.cinematic?.update({
      dt,
      player: pos,
      quality: this.quality,
      cloud: weather?.cloud ?? 0.4,
      rain: weather?.rain ?? 0,
      keySource: lighting.keySource,
      cloudOcclusionApplied: true,
      daylight: sun.daylight,
      avatars: this.avatars.values(),
      localId: this.localId,
    });
    this.environmentProfile?.mark("cinematic");
    if (this.environmentProfile) {
      this.profiledLightingInstant = instant;
      this.profiledDaylight = sun.daylight;
      this.environmentProfile.end(this.environmentProfileMetadata);
    }
    return lighting;
  }
  private prepareLighting(render: () => void, pipelines?: LightingReadiness) {
    if (!this.engine.isWebGPU) return this.prepareLightingVariants(render, pipelines, { timeoutMs: 60_000 });
    const startupMsPerQuality = 120_000;
    // Manual modes prepare only their selected state, including Ultra's 50%.
    if (this.adaptive.preferences && this.adaptive.preferences.mode !== "auto") {
      this.preparingRenderQuality = true;
      const restore = () => {
        const requested = this.adaptive.state;
        this.applyRenderQuality(requested.quality, requested.hardwareScaling);
        this.appliedQualityRevision = requested.revision;
      };
      restore();
      return this.prepareLightingVariants(render, pipelines, { timeoutMs: startupMsPerQuality, restoreQuality: restore })
        .finally(() => { this.preparingRenderQuality = false; });
    }
    const isDisposed = () => this.disposed || this.rendererFailed || this.scene.isDisposed;
    const restoreQuality = () => {
      if (!this.preparingRenderQuality) return;
      this.preparingRenderQuality = false;
      if (isDisposed()) return;
      const requested = this.adaptive.state;
      // A temporary quality does not change the requested revision. Restore
      // explicitly, even when that revision was applied before preparation.
      this.applyRenderQuality(requested.quality, requested.hardwareScaling);
      this.appliedQualityRevision = requested.revision;
    };
    let synchronizeEnvironment = true;
    return prepareRenderQualities({
      initialQuality: this.adaptive.state.quality,
      applyQuality: (quality) => {
        this.preparingRenderQuality = true;
        if (synchronizeEnvironment) {
          synchronizeEnvironment = false;
          // Establish the requested environment before temporary qualities.
          // This callback is inside the original pass and total time budgets.
          const requested = this.adaptive.state;
          this.applyRenderQuality(requested.quality, requested.hardwareScaling);
          this.updateRenderEnvironment(
            this.actor.position,
            this.avatars.get(this.localId),
            false,
            0,
            performance.now() / 1000,
          );
          if (isDisposed()) return;
        }
        this.applyRenderQuality(quality, MANUAL_HARDWARE_SCALING[quality]);
      },
      prepare: ({ timeoutMs, finalPass }) => this.prepareLightingVariants(
        render,
        pipelines,
        { timeoutMs, restoreQuality: finalPass ? restoreQuality : undefined },
      ),
      restore: restoreQuality,
      isDisposed,
      now: () => performance.now(),
    }, startupMsPerQuality);
  }
  private prepareLightingVariants(
    render: () => void,
    pipelines?: LightingReadiness,
    options?: { timeoutMs: number; restoreQuality?: () => void; signal?: AbortSignal },
  ) {
    // Local diagnostics, including multiplayer. Reuse actual results; no extra mesh,
    // Effect or pipeline probes and no retained renderer object references.
    const readiness = this.localPreparationDiagnostics || this.terrainReview && !this.network ? {
      quality: this.quality, stage: "initial", lastGate: null as string | null,
      mesh: null as string | null, material: null as string | null,
      waits: { mesh: 0, precipitation: 0, pipeline: 0, health: 0, effects: 0 },
    } : undefined;
    this.lightingReadiness = readiness;
    let pipelineBlocked = false;
    const pipelineReady = () => {
      const ready = pipelines?.isReady() ?? true;
      pipelineBlocked = !ready;
      return ready;
    };
    const gate = (name: "mesh" | "precipitation" | "pipeline" | "health" | "effects", ready: boolean, mesh?: unknown) => {
      if (!ready && readiness) {
        readiness.lastGate = name; readiness.waits[name]++;
        if (name === "mesh") {
          const m = mesh as { name?: unknown; uniqueId?: unknown; material?: { name?: unknown; uniqueId?: unknown } | null } | undefined;
          // Avatar names embed multiplayer identity. Numeric scene-local tags
          // identify technical objects without retaining those instance names.
          const tag = (kind: string, value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? `${kind}#${value}` : null;
          readiness.mesh = this.network ? tag("mesh", m?.uniqueId)
            : typeof m?.name === "string" ? m.name.slice(0, 120) : null;
          readiness.material = this.network ? tag("material", m?.material?.uniqueId)
            : typeof m?.material?.name === "string" ? m.material.name.slice(0, 120) : null;
        } else {
          readiness.mesh = readiness.material = null;
        }
      }
      return ready;
    };
    const isRetired = () => this.disposed || this.rendererFailed || this.scene.isDisposed || !!options?.signal?.aborted;
    // The same controller/materials survive into gameplay; no proxy shaders.
    this.flashlight ??= new PlayerFlashlight(this.scene, this.getEffectiveVisualSettings().features.shadows);
    const night = selectLightingPreview("night").instant!;
    const includeDayPointVariants = this.engine.isWebGPU;
    const day = includeDayPointVariants ? selectLightingPreview("day").instant! : null;
    // The Medium beam owns a different shadow target. Only lease the car behind
    // the initial cover, never during an abortable in-game graphics change.
    const mediumDrive = this.preparingRenderQuality && this.quality === "medium" &&
      this.adaptive.preferences?.mode === "medium" && !options?.signal;
    const vehicleStreetLightLimit = !this.engine.isWebGPU ? undefined :
      this.quality === "low" ? 1 : mediumDrive ? 2 : undefined;
    const streetLightLimit = () => this.quality === "low" ? 1 : 2;
    // Only the final initial quality is restored here. Never enlarge the view
    // during an in-game quality change or an authored terrain inspection.
    const warmSpawn = this.preparingRenderQuality && !!options?.restoreQuality &&
      !options.signal && !this.terrainReview && AuthoredLightPreparation.supportsSpawn(this.scene);
    const authoredPreparation = vehicleStreetLightLimit || warmSpawn ? new AuthoredLightPreparation(this.scene) : undefined;
    let stopAuthoredPreparation: (() => void) | undefined;
    const restoreAuthoredPreparation = () => {
      const stop = stopAuthoredPreparation;
      stopAuthoredPreparation = undefined;
      stop?.();
    };
    let deactivateGrass: (() => void) | undefined;
    const stopGrassPreparation = () => {
      const stop = deactivateGrass;
      deactivateGrass = undefined;
      stop?.();
    };
    const beginGrassPreparation = () => {
      stopGrassPreparation();
      if (this.engine.isWebGPU && !isRetired())
        deactivateGrass = this.vegetation?.beginGrassPreparation();
    };
    let vehicleLease: {
      car: TransformNode;
      parked: TransformNode;
      carEnabled: boolean;
      parkedEnabled: boolean;
    } | undefined;
    const restoreVehicle = () => {
      const lease = vehicleLease;
      vehicleLease = undefined;
      if (!lease || isRetired()) return;
      // Restore only the concrete nodes whose flags this preparation changed.
      // A replacement root never receives the previous owner's saved flags.
      try {
        if (!lease.car.isDisposed()) lease.car.setEnabled(lease.carEnabled);
      } finally {
        if (!lease.parked.isDisposed()) lease.parked.setEnabled(lease.parkedEnabled);
      }
    };
    const vehicleRootsLive = () => this.car && this.parkedCar && this.car !== this.parkedCar &&
      !this.car.isDisposed() && !this.parkedCar.isDisposed();
    const showVehicle = () => {
      if (vehicleLease && (vehicleLease.car !== this.car || vehicleLease.parked !== this.parkedCar))
        restoreVehicle();
      // A root can be disposed without being replaced or changing mesh count.
      // Validate every reuse, not only acquisition of the visual lease.
      if (!vehicleRootsLive())
        throw new Error("Příprava světel auta nemá platné vlastní vizuální kořeny.");
      if (!vehicleLease) {
        const car = this.car, parked = this.parkedCar;
        vehicleLease = { car, parked, carEnabled: car.isEnabled(false), parkedEnabled: parked.isEnabled(false) };
      }
      vehicleLease.car.setEnabled(true);
      vehicleLease.parked.setEnabled(false);
    };
    const apply = (
      instant: number,
      flashlightOn: boolean,
      streetCount?: number,
      vehicle = false,
    ) => {
      beginGrassPreparation();
      restoreAuthoredPreparation();
      const pos = this.actor.position;
      this.updateWorldPresentation(pos);
      const self = this.avatars.get(this.localId);
      let cameraLight = false;
      if (!vehicle) {
        const position = new Vector3(pos.x, pos.y, pos.z);
        const feet = position.add(new Vector3(0, -0.8, 0));
        // Settle the same collision-aware follow camera behind the loading cover.
        // This is presentation only; no simulation or animation time advances.
        this.updateCameraFollow(position, self?.eyeHeight ?? 1.63, 1);
        const view = this.localAvatarPresentation.update({
          camera: this.camera.position,
          feet,
          bodyHeight: self?.bodyHeight ?? 1.8,
          bodyWidthScale: self ? self.measurements.legSpacing / 0.105 : 1,
          nearPlane: this.camera.minZ,
          firstPerson: this.footFirstPerson,
          vehicle: this.actor.vehicle,
        });
        if (self)
          this.updateAvatarPresentation(
            this.localId,
            self,
            feet,
            0,
            view.visible,
            view.resetAnimation,
          );
        cameraLight = view.cameraLight;
      }
      const lighting = this.updateRenderEnvironment(
        pos,
        self,
        cameraLight,
        0,
        performance.now() / 1000,
        instant,
        flashlightOn,
      );
      if (streetCount !== undefined) {
        // A first walk can leave the last lamp's range and change POINT defines.
        // Prepare each allowed count using existing mapped lamps, only while
        // loading. The normal update below restores selection and intensities.
        const nonStreet = this.scene.lights.filter(
          (light) =>
            light.isEnabled() && !this.lights.includes(light as PointLight),
        ).length;
        const count = Math.min(
          streetCount,
          streetLightLimit(),
          Math.max(0, 4 - nonStreet),
        );
        const distance = (light: PointLight) =>
          (light.position.x - pos.x) ** 2 + (light.position.z - pos.z) ** 2;
        const nearest = [...this.lights]
          .sort((a, b) => distance(a) - distance(b))
          .slice(0, count);
        for (const light of this.lights) {
          const enabled = nearest.includes(light);
          if (light.isEnabled(false) !== enabled) light.setEnabled(enabled);
          light.intensity = enabled ? lighting.night * 0.7 : 0;
        }
      }
      // Select after environment and forced street membership describe this stage.
      if (vehicle) stopAuthoredPreparation = authoredPreparation?.begin(mediumDrive && streetCount === 0);
    };
    const restore = () => {
      restoreVehicle();
      if (!isRetired()) {
        if (vehicleStreetLightLimit && !vehicleRootsLive()) {
          // Inactive update never reads the disposed root's world matrix. Stop
          // this owned beam, but do not run normal presentation on dead roots.
          this.vehicleLighting?.update(this.car, 0, false, this.quality);
          throw new Error("Vizuální kořen auta zanikl během přípravy světel.");
        }
        options?.restoreQuality?.();
        this.compilationProfile.setStage("restore");
        apply(this.timeOverride ?? Date.now(), this.flashlightOn);
      }
    };
    return prepareLightVariants({
      timeoutMs: options?.timeoutMs,
      // Keep the helper's 4ms slice; cheap WebGPU checks should use that slice
      // rather than yield a whole RAF after only128 meshes. Retain a count cap.
      batchSize: this.engine.isWebGPU ? 512 : undefined,
      includeDayPointVariants,
      vehicleStreetLightLimit,
      // Startup holds this quality until its restore. A request for two lamps
      // in Low selects the same nearest lamp as a request for one.
      nightStreetLightLimit: this.engine.isWebGPU && this.preparingRenderQuality ? streetLightLimit() : undefined,
      apply: (stage) => {
        if (readiness && readiness.stage !== stage) {
          readiness.stage = stage; readiness.lastGate = readiness.mesh = readiness.material = null;
          const w = readiness.waits; w.mesh = w.precipitation = w.pipeline = w.health = w.effects = 0;
        }
        if (stage === "restore") return restore();
        const vehicle = stage.startsWith("vehicle-");
        if (vehicle) showVehicle();
        else restoreVehicle();
        this.compilationProfile.setStage(stage);
        if (vehicle) return apply(night, false, Number(stage.split("-")[1]), true);
        const isNight = stage.startsWith("night-");
        const isDay = stage.startsWith("day-");
        apply(
          isNight ? night : isDay ? day! : (this.timeOverride ?? Date.now()),
          stage.endsWith("-on"),
          isNight || isDay ? Number(stage.split("-")[1]) : undefined,
        );
        if (warmSpawn && stage === "current-off")
          stopAuthoredPreparation = authoredPreparation!.beginSpawn(this.actor.position);
      },
      restore,
      // The first progress draw establishes the actual active list, including
      // the real torch prop, instancing and currently selected avatar meshes.
      meshes: () => {
        const active = this.scene.getActiveMeshes();
        return active.data.slice(0, active.length);
      },
      beforeChecks: () => this.scene.incrementRenderId(),
      check: (mesh) => gate("mesh", this.isMeshReadyForCamera(mesh), mesh),
      canWaitForPipeline: this.engine.isWebGPU && pipelines?.canWaitForPipeline
        ? () => pipelineBlocked && pipelines.canWaitForPipeline!()
        : undefined,
      effectsReady: () => {
        pipelineBlocked = false;
        // Reached only after the entire mesh batch passed. An earlier mesh or
        // pipeline wait must not masquerade as the currently blocking gate.
        if (readiness) readiness.lastGate = readiness.mesh = readiness.material = null;
        const health = this.renderHealth.snapshot();
        if (health.errorCount || health.phase === "restart-required")
          throw new Error("Příprava rendereru byla přerušena chybou zařízení nebo shaderu.");
        if (this.visualLoadError || this.vegetation?.stats.loadError)
          throw new Error("Načtení grafiky selhalo: " + String(this.visualLoadError ?? this.vegetation?.stats.loadError));
        // Shader diagnostics remain owned until the final submitted-frame gate.
        // Real preparation and newly requested effects must settle before this
        // variant advances, even if a material can still draw its old effect.
        return (
          !this.pendingVisualLoad &&
          (this.getEffectiveVisualSettings().features.trees === "far-only" || (this.vegetation?.stats.pendingTreeLoads ?? 0) === 0) &&
          gate("precipitation", this.precipitation?.prepare() ?? true) &&
          gate("pipeline", pipelineReady()) &&
          gate("health", health.pendingPreparationOperations === 0) &&
          gate("effects", arePreparationEffectsReady(this.engine))
        );
      },
      render,
      run: (callback) => this.engine.runRenderLoop(callback),
      stop: (callback) => this.engine.stopRenderLoop(callback),
      scheduleChecks: this.engine.isWebGPU ? undefined : (callback) => {
        const timer = window.setTimeout(callback, 0);
        return () => window.clearTimeout(timer);
      },
      onDispose: (callback) => {
        this.cancelLightPreparation = callback;
        const observer = this.scene.onDisposeObservable.add(callback);
        options?.signal?.addEventListener("abort", callback, { once: true });
        if (options?.signal?.aborted) callback();
        return () => {
          this.scene.onDisposeObservable.remove(observer);
          options?.signal?.removeEventListener("abort", callback);
          if (this.cancelLightPreparation === callback)
            this.cancelLightPreparation = undefined;
        };
      },
      isDisposed: isRetired,
      revision: () => [
        this.quality,
        this.appliedVisualSettings,
        this.timeOverride,
        this.profile,
        this.effectiveWeather,
        this.scene.meshes.length,
        this.scene.materials.length,
        this.car,
        this.parkedCar,
        this.car?.isDisposed(),
        this.parkedCar?.isDisposed(),
        this.vegetation,
        this.vegetation?.grassPreparationRevision,
      ],
      revisionKeys: ["quality", "visualSettings", "timeOverride", "profile", "weather", "meshes", "materials", "car", "parkedCar", "carDisposed", "parkedCarDisposed", "vegetation", "grassResources"],
      isVisible: () => !document.hidden,
      onVisibilityChange: (callback) => {
        document.addEventListener("visibilitychange", callback);
        return () => document.removeEventListener("visibilitychange", callback);
      },
      now: () => performance.now(),
      setTimer: (callback, milliseconds) =>
        window.setTimeout(callback, milliseconds),
      clearTimer: (timer) => window.clearTimeout(timer as number),
    }).finally(() => {
      try { restoreVehicle(); } finally {
        try { restoreAuthoredPreparation(); } finally {
          try { authoredPreparation?.dispose(); } finally { stopGrassPreparation(); }
        }
      }
    });
  }

  /** The same live view is used by gameplay and the final settings submission. */
  private updateFramePresentation(dt: number) {
    const pos = this.actor.position;
    this.updateWorldPresentation(pos);
    if (
      !this.network &&
      this.localEmoteUntil &&
      performance.now() > this.localEmoteUntil
    ) {
      this.localPlayer.emote = "";
      this.localEmoteUntil = 0;
    }
    // The local avatar, weather and HUD all refer to this simulation pose.
    // Sample again on the next frame, even when the actor reuses the vector.
    const zone = zoneAt(pos);
    Object.assign(this.localPlayer, pos, {
      yaw: this.actor.yaw,
      speed: this.actor.speed,
      vehicle: this.actor.vehicle,
      zone,
    });
    const self = this.avatars.get(this.localId);
    if (this.actor.vehicle && this.flashlightOn) {
      this.flashlightOn = false;
      this.canvas.dataset.flashlight = "false";
    }
    if (self) Object.assign(self.target, this.localPlayer);
    const worldEnded = performance.now();
    this.setDriveSuspended(this.network && (this.lastAuthorityAtMs === null ||
      worldEnded - this.lastAuthorityAtMs > MAX_AUTHORITY_AGE_MS));
    const time = worldEnded / 1000;
    this.visualOffset.scaleInPlace(Math.exp(-dt * 18));
    const renderPosition = this.interpolateLocalPosition(pos);
    const localFeet = renderPosition.add(new Vector3(0, -0.8, 0));
    for (const [id, a] of this.avatars) {
      // Decide local visibility only after the camera's final collision solve.
      if (id === this.localId) continue;
      const pose = this.snapshots.sample(id);
      if (pose) Object.assign(a.target, pose);
      const p = a.target;
      this.updateAvatarPresentation(
        id,
        a,
        new Vector3(p.x, p.y - 0.8, p.z),
        dt,
        !p.vehicle,
      );
    }
    const selectedAvatar =
      this.selectedTarget?.kind === "player"
        ? this.avatars.get(this.selectedTarget.id)
        : undefined;
    if (this.selectedTarget?.kind === "player" && !selectedAvatar)
      this.selectTarget(null);
    if (selectedAvatar && !this.selectionMarker) {
      this.selectionMarker = MeshBuilder.CreateTorus(
        "selected-player-ring",
        { diameter: 1.15, thickness: 0.035, tessellation: 40 },
        this.scene,
      );
      const material = new StandardMaterial("selected-player-ring", this.scene);
      material.diffuseColor = Color3.FromHexString("#e9c877");
      material.emissiveColor = Color3.FromHexString("#c9a653");
      material.disableLighting = true;
      this.selectionMarker.material = material;
      this.selectionMarker.isPickable = false;
      this.selectionMarker.metadata = { depthCaster: false };
    }
    if (this.selectionMarker) {
      this.selectionMarker.setEnabled(
        !!selectedAvatar && !selectedAvatar.target.vehicle,
      );
      if (selectedAvatar) {
        const feet =
          selectedAvatar === self ? localFeet : selectedAvatar.root.position;
        this.selectionMarker.position.set(feet.x, feet.y + 0.025, feet.z);
      }
    }
    const primaryDriver = this.actor.vehicle && (!this.actor.car || this.actor.car === this.sim.car);
    const remotePrimaryId = this.network && this.primaryOccupant;
    const occupied = primaryDriver || !!(remotePrimaryId && remotePrimaryId !== this.localId);
    this.car.setEnabled(occupied);
    this.parkedCar.setEnabled(!occupied);
    const sampleAt = this.network ? Date.now() + (this.snapshots?.offset ?? 0) - 100 : 0;
    this.carFleet?.render(this.sim, this.actor, sampleAt, this.visualOffset, this.interpolateFleetCar);
    let carState = this.sim.car.capture();
    const carPosition = new Vector3(
        carState.position.x,
        carState.position.y,
        carState.position.z,
      ),
      carRotation = new Quaternion(
        carState.rotation.x,
        carState.rotation.y,
        carState.rotation.z,
        carState.rotation.w,
      );
    if (primaryDriver && this.previousCarPose) {
      this.interpolateDrivenCarPose(carPosition, carRotation);
    } else if (!primaryDriver && this.network && this.carSnapshots.length) {
      const list = this.carSnapshots;
      let before = list[0],
        after = list.at(-1)!;
      for (let i = 1; i < list.length; i++)
        if (list[i].time >= sampleAt) {
          before = list[i - 1];
          after = list[i];
          break;
        }
      const t = Math.max(
        0,
        Math.min(
          1,
          (sampleAt - before.time) / Math.max(1, after.time - before.time),
        ),
      );
      carState = after.state;
      Vector3.LerpToRef(
        new Vector3(
          before.state.position.x,
          before.state.position.y,
          before.state.position.z,
        ),
        new Vector3(
          after.state.position.x,
          after.state.position.y,
          after.state.position.z,
        ),
        t,
        carPosition,
      );
      Quaternion.SlerpToRef(
        new Quaternion(
          before.state.rotation.x,
          before.state.rotation.y,
          before.state.rotation.z,
          before.state.rotation.w,
        ),
        new Quaternion(
          after.state.rotation.x,
          after.state.rotation.y,
          after.state.rotation.z,
          after.state.rotation.w,
        ),
        t,
        carRotation,
      );
    }
    const visualCarX = primaryDriver
      ? carPosition.x + this.visualOffset.x
      : carPosition.x;
    const visualCarY = primaryDriver
      ? carPosition.y + this.visualOffset.y
      : carPosition.y;
    const visualCarZ = primaryDriver
      ? carPosition.z + this.visualOffset.z
      : carPosition.z;
    writeVector3(this.car.position, visualCarX, visualCarY, visualCarZ);
    writeVector3(this.parkedCar.position, visualCarX, visualCarY, visualCarZ);
    writeQuaternion(this.car, carRotation);
    writeQuaternion(this.parkedCar, carRotation);
    this.updateCarWheels?.(carState);
    this.carFleet?.presentPrimary?.(this.car, carState, occupied, primaryDriver);
    this.contactShadows.set(
      "car",
      { x: carPosition.x, y: carPosition.y + 0.035, z: carPosition.z },
      2.3,
      3.8,
      primaryDriver ? this.actor.yaw : (remotePrimaryId && this.avatars.get(remotePrimaryId)?.target.yaw || 0),
      this.getEffectiveVisualSettings().features.shadows,
    );
    this.updateCameraFollow(renderPosition, self?.eyeHeight ?? 1.63, dt);
    const localView = this.localAvatarPresentation.update({
      camera: this.camera.position,
      feet: localFeet,
      bodyHeight: self?.bodyHeight ?? 1.8,
      bodyWidthScale: self ? self.measurements.legSpacing / 0.105 : 1,
      nearPlane: this.camera.minZ,
      firstPerson: this.footFirstPerson,
      vehicle: this.actor.vehicle,
    });
    if (self)
      this.updateAvatarPresentation(
        this.localId,
        self,
        localFeet,
        dt,
        localView.visible,
        localView.resetAnimation,
      );
    this.huntMeshes.forEach((m, i) => {
      m.rotation.y += dt;
      m.position.y =
        (m.metadata?.groundY ?? 0) + 1.3 + Math.sin(time * 2 + i) * 0.12;
    });
    this.cadBuildings?.updateVisibility(this.camera.position);
    // Sample the final pose once per presentation, never during prediction
    // replay. Audio uses the same camera and moving obstacles as this frame.
    this.audio?.update(dt, {
      player: this.localPlayer, renderPosition, grounded: this.actor.grounded,
      car: this.actor.vehicle ? this.actor.car : undefined,
      camera: this.camera, cockpit: this.actor.vehicle && this.driverView, keys: this.touch?.keys ?? this.keys,
      traffic: this.sim.trafficCache, velocities: this.sim.trafficVelocities,
      doors: this.doorSnapshot, doorDefinitions: CAD_DOOR_DEFINITIONS,
      rain: this.effectiveWeather?.rain,
    });
    const avatarsEnded = performance.now();
    return { pos, zone, self, time, cameraLight: localView.cameraLight, worldEnded, avatarsEnded };
  }
  private renderWithMeshDrawSample(frameStarted: number, priorFrameMs: number, position: Vec3) {
    const sinceLastSample = frameStarted - this.lastMeshDrawAt;
    const followsLongFrame = priorFrameMs >= 100;
    const stationary = this.meshDrawMode === "stationary";
    const nearStop = Math.abs(this.actor.speed) < 0.7;
    const sampleInterval = followsLongFrame ? (stationary ? 150 : 250) : 1000;
    const target = this.meshDrawTarget;
    if (this.meshDrawSamples >= MAX_MESH_DRAW_SAMPLES || sinceLastSample < sampleInterval ||
      !this.actor.vehicle || stationary !== nearStop ||
      (target && Math.hypot(position.x - target.x, position.z - target.z) > 8) ||
      !document.hasFocus() || !sessionDiagnostics.isRecording) {
      this.scene.render();
      return;
    }

    const setupStartedAtMs = performance.now();
    const profiler = this.meshDrawProfile ??= new MeshDrawProfile(this.scene);
    this.lastMeshDrawAt = frameStarted;
    const sample = ++this.meshDrawSamples;
    profiler.beginFrame(followsLongFrame ? "after-long-frame" : "interval");
    const renderStartedAtMs = performance.now();
    let renderMs: number | undefined;
    try {
      this.scene.render();
      renderMs = performance.now() - renderStartedAtMs;
    } finally {
      const report = profiler.endFrame();
      const snapshotEndedAtMs = performance.now();
      if (sample === MAX_MESH_DRAW_SAMPLES) {
        // Babylon defers each observer removal with a timer. Leave the paused
        // observers for scene teardown instead of scheduling them in this frame.
        profiler.beginFrame(null);
      }
      // On failure the original render exception continues through the normal handler.
      if (report && renderMs !== undefined) {
        if (stationary) {
          const name = `Strahov mesh draw #${sample}`;
          performance.measure(name, { start: renderStartedAtMs, duration: renderMs });
          performance.clearMeasures(name);
        }
        sessionDiagnostics.event("mesh-draw-profile", {
          ...report, sample, frameStartedAtMs: frameStarted, renderStartedAtMs, renderMs, priorFrameMs,
          setupMs: renderStartedAtMs - setupStartedAtMs,
          snapshotMs: snapshotEndedAtMs - renderStartedAtMs - renderMs,
          rendererId: this.renderHealth.rendererId, quality: this.quality,
          position: { x: position.x, y: position.y, z: position.z },
          mode: this.meshDrawMode, speed: this.actor.speed, cameraYaw: this.yaw,
        });
      }
    }
  }

  private frameSignal(session: SignalSession) {
    const dt = Math.min(.1, this.engine.getDeltaTime() / 1000);
    if (!sessionDiagnostics.isRecording) {
      session.render(this.engine, this.canvas, dt);
      return;
    }
    const start = performance.now();
    session.render(this.engine, this.canvas, dt);
    const view = session.snapshot();
    if (!view?.loaded || view.leaving) {
      this.lastSignalFrame = undefined;
      return;
    }
    const { frame, me } = view;
    const last = this.lastSignalFrame;
    if (!last || frame.phase !== last.phase || frame.mapIndex !== last.map || frame.heat !== last.heat) {
      sessionDiagnostics.resetFrameContext();
      sessionDiagnostics.event("action", { action: "signal-phase", phase: frame.phase, map: frame.mapIndex,
        transitionMs: last ? start - last.start : null });
      this.lastSignalFrame = { start, phase: frame.phase, map: frame.mapIndex, heat: frame.heat };
      return;
    }
    const frameMs = start - last.start;
    last.start = start;
    const cpuMs = performance.now() - start;
    sessionDiagnostics.recordFrame({
      frameMs, frameStartedAtMs: start, cpuMs, gpuMs: null, phases: { signalCallback: cpuMs },
    }, () => ({
      mode: "signal", phase: frame.phase, map: frame.mapIndex, players: frame.players.length,
      collected: frame.collected, alive: me.alive, light: view.light, menu: view.menu,
      position: { x: me.x, z: me.z },
    }));
  }
  frame() {
    if (!this.ready || this.disposed) return;
    if (this.signal?.isActive()) {
      if (!document.hidden) this.frameSignal(this.signal);
      return;
    }
    if (this.race?.isActive() && this.raceWorld) {
      if (!document.hidden) {
        const telemetry = this.raceTelemetry;
        const startedAt = telemetry?.begin();
        this.race.render(this.raceWorld, Math.min(.1, this.engine.getDeltaTime() / 1000), this.audio);
        if (telemetry && telemetry === this.raceTelemetry && startedAt !== undefined)
          telemetry.finish(startedAt, this.race.snapshot());
      }
      return;
    }
    const frameStarted = performance.now();
    const visible = !document.hidden;
    this.hitchTiming?.gameStart(frameStarted, this.graphicsApplying ? "graphics-applying" : "running", visible);
    this.productionPlayback?.frame(frameStarted, visible && !this.graphicsApplying);
    this.onBeforeInputFrame?.(frameStarted);
    const rawFrameMs = this.engine.getDeltaTime(),
      dt = Math.min(0.1, rawFrameMs / 1000);
    const returning = this.returnFromActivity;
    if (returning) {
      this.returnFromActivity = undefined;
      sessionDiagnostics.event("action", { action: returning + "-return-frame", frameStartedAtMs: frameStarted, frameMs: rawFrameMs });
    }
    const gpuCounter = this.engineInstrumentation.captureGPUFrameTime
      ? this.engineInstrumentation.gpuFrameTimeCounter
      : undefined;
    const mainPassTiming = readWebGpuMainPassTiming(this.engine, this.lastMainPassCounterCount);
    this.lastMainPassCounterCount = mainPassTiming.count;
    const freshGpuSample = !!gpuCounter && gpuCounter.count !== this.lastGpuCounterCount;
    if (freshGpuSample) {
      this.lastGpuCounterCount = gpuCounter.count;
      this.lastGpuCounterAt = frameStarted;
      this.lastGpuFrameMs =
        Number.isFinite(gpuCounter.current) && gpuCounter.current > 0
          ? gpuCounter.current / 1e6
          : undefined;
    }
    if (frameStarted - this.lastGpuCounterAt > 500)
      this.lastGpuFrameMs = undefined;
    this.applyAdaptiveQuality(
      this.adaptive.update({
        nowMs: frameStarted,
        frameMs: rawFrameMs,
        visible,
        suspended: !!this.benchmark || this.graphicsApplying,
        cpuFrameMs: this.lastCpuFrameMs,
        gpuFrameMs: this.lastGpuFrameMs,
      }),
    );
    if (
      vehicleCameraCanFollow({
        driving: this.actor.vehicle && !this.driverView,
        speed: this.actor.speed,
        nowMs: frameStarted,
        lastLookMs: this.lastCameraInput,
        orbiting: this.orbiting,
        uiModal: this.uiModal,
      })
    )
      this.yaw = vehicleChaseYaw(this.yaw, this.actor.yaw, dt);
    this.advanceSimulation(dt, frameStarted);
    const simulationEnded = performance.now();
    if (this.graphicsApplying) {
      if (sessionDiagnostics.isRecording && !returning) sessionDiagnostics.recordFrame({
        frameMs: rawFrameMs, frameStartedAtMs: frameStarted, cpuMs: simulationEnded - frameStarted, gpuMs: null,
        phases: { simulation: simulationEnded - frameStarted, world: 0, avatarsAndCamera: 0, environment: 0, render: 0, labels: 0 },
        previousCallback: this.completedDiagnosticCallback,
      }, this.diagnosticContext);
      this.finishDiagnosticCallback(frameStarted);
      return;
    }
    const { pos, zone, self, time, cameraLight, worldEnded, avatarsEnded } = this.updateFramePresentation(dt);
    this.updateRenderEnvironment(pos, self, cameraLight, dt, time, undefined, undefined, zone);
    const environmentEnded = performance.now();
    // Babylon's cache constructor inherits the cumulative NumCacheMiss counter.
    // Read it across this synchronous phase without importing WebGPU on WebGL.
    const pipelineCounter = this.productionPlayback && this.engine.isWebGPU
      ? (this.engine as unknown as { _cacheRenderPipeline?: { constructor: { NumCacheMiss?: number } } })
        ._cacheRenderPipeline?.constructor
      : undefined;
    const missesBefore = pipelineCounter?.NumCacheMiss;
    this.benchmark?.profile.beginFrame();
    const sceneFrameMetrics = this.sceneFrameMetrics;
    sceneFrameMetrics?.startColorFrame();
    let sceneRenderCompleted = false;
    try {
      // All beam, street, interior and celestial shadow states are final here.
      if (import.meta.env.VITE_DRIVE_RENDER_TRACE === "1" && !this.engine.isWebGPU && sessionDiagnostics.isRecording) {
        const profile = this.driveRenderProfile ??= new DriveRenderProfile(this.scene,
          (this.engine as unknown as { _gl?: WebGL2RenderingContext })._gl, undefined,
          import.meta.env.VITE_DRIVE_DRAW_TRACE === "1", import.meta.env.VITE_DRIVE_LIGHT_TRACE === "1");
        const lightWork = this.stableLights.stats;
        const { visits, revisions, sorts } = lightWork;
        const data = profile.run(() => this.gltfLightBudget.prepareFrame(), () => this.stableLights.update(), () => this.scene.render());
        const slow = data.totalMs >= 45;
        if (slow || data.linkedPrograms || data.lightTransition || data.endedAtMs - this.lastDriveRenderSampleAtMs >= 2000) {
          this.lastDriveRenderSampleAtMs = data.endedAtMs;
          sessionDiagnostics.event("drive-render-breakdown", { ...data, frameStartedAtMs: frameStarted, slow,
            ...(import.meta.env.VITE_DRIVE_LIGHT_TRACE === "1" ? {
              stableLightWork: { visits: lightWork.visits - visits, revisions: lightWork.revisions - revisions,
                sorts: lightWork.sorts - sorts, meshes: this.scene.meshes.length },
              position: { x: pos.x, y: pos.y, z: pos.z }, vehicle: this.actor.vehicle,
            } : {}),
          });
        }
      } else {
        this.gltfLightBudget.prepareFrame();
        this.stableLights.update();
        if (this.productionMeshTrace) this.productionMeshTrace.render(frameStarted, rawFrameMs, pos);
        else if (this.meshDrawMode && visible) this.renderWithMeshDrawSample(frameStarted, rawFrameMs, pos);
        else this.scene.render();
      }
      sceneRenderCompleted = true;
    } finally {
      sceneFrameMetrics?.finishColorFrame(sceneRenderCompleted);
    }
    this.feedbackFrameId++;
    this.feedbackRenderCompletedAtMs = performance.now();
    const engineWork = this.benchmark?.profile.endFrame();
    const missesAfter = pipelineCounter?.NumCacheMiss;
    const renderEnded = performance.now();
    for (const [id, a] of this.avatars) {
      if (id === this.localId) continue;
      this.labels.set(
        "player:" + id,
        (a.target.emote ? a.target.emote + " " : "") + a.target.nickname,
        {
          x: a.root.position.x,
          y: a.root.position.y + a.bodyHeight + 0.18,
          z: a.root.position.z,
        },
        true,
      );
    }
    this.labels.render(pos, (point) =>
      this.sim.hasLineOfSight(this.camera.position, point, this.actor),
    );
    if (import.meta.env.DEV) {
      this.frames.push(rawFrameMs);
      if (this.frames.length > 600) this.frames.shift();
    }
    if (this.benchmark || sessionDiagnostics.isRecording) {
      // Callback work through labels; excludes recorder and later HUD/benchmark
      // bookkeeping. Keep one endpoint so the six phases sum to this CPU scope.
      const frameCpuEnded = performance.now();
      const breakdown = {
        simulation: simulationEnded - frameStarted,
        world: worldEnded - simulationEnded,
        avatarsAndCamera: avatarsEnded - worldEnded,
        environment: environmentEnded - avatarsEnded,
        render: renderEnded - environmentEnded,
        labels: frameCpuEnded - renderEnded,
      };
      // The first interval and any pending GPU query straddle two different worlds.
      if (sessionDiagnostics.isRecording && !returning)
        sessionDiagnostics.recordFrame({
          frameMs: rawFrameMs,
          frameStartedAtMs: frameStarted,
          cpuMs: frameCpuEnded - frameStarted,
          gpuMs: freshGpuSample ? (this.lastGpuFrameMs ?? null) : null,
          phases: breakdown,
          previousCallback: this.completedDiagnosticCallback,
        }, this.diagnosticContext);
      if (this.benchmark)
        for (const [key, milliseconds] of Object.entries(breakdown))
          this.benchmark.work[key] = (this.benchmark.work[key] ?? 0) + milliseconds;
    }
    if (this.benchmark) {
      const b = this.benchmark;
      if (engineWork)
        for (const [key, milliseconds] of Object.entries(engineWork))
          b.engineWork[key] = (b.engineWork[key] ?? 0) + milliseconds;
      b.frames.push(rawFrameMs);
      b.minAvatars = Math.min(b.minAvatars, this.avatars.size);
      if (performance.now() - b.start >= 10000) {
        const sorted = b.frames.slice().sort((a, b) => a - b),
          sum = b.frames.reduce((a, b) => a + b, 0);
        // Release before the callback: it may immediately start another run.
        this.benchmark = undefined;
        b.profile.dispose();
        if (this.frameLifecycleProfile) sessionDiagnostics.event("engine-frame-profile", {
          stage: "benchmark-end", rendererId: this.renderHealth.rendererId,
          slowEventLimitPerSecond: 8,
          timing: this.frameLifecycleProfile.snapshot(),
        });
        const durationSeconds = Number(
          ((performance.now() - b.start) / 1000).toFixed(2),
        );
        // Controllers keep updating (or dispose after HMR) while the result is
        // retained by the UI. Snapshot only their small diagnostic records.
        const diagnostics = snapshotBenchmarkDiagnostics({
          renderer: getRendererInfo(this.engine),
          ambient: this.transit?.counts ?? { buses: 0, passengers: 0, cars: 0 },
          realityPack: {
            architecture: this.worldControllers?.architecture?.metrics ?? null,
            referenceOnly: true as const,
            campusExterior:
              this.worldControllers?.campusExterior?.stats ?? null,
            outdoorArtifacts:
              this.worldControllers?.outdoorArtifacts?.stats ?? null,
            landmarks: this.worldControllers?.landmarks?.metrics ?? null,
            b6: this.b6Reality?.stats ?? null,
            cadBuildings: this.cadBuildings?.stats ?? null,
            cadInteriorVisibility: this.cadBuildings?.visibility ?? null,
            parkedCars: PARKING_SLOTS.length,
          },
          renderCost: {
            shadows: this.cinematic?.stats ?? null,
            surfaces: this.surfacePack?.stats ?? null,
            vegetation: this.vegetation?.stats ?? null,
          },
          rendering: this.renderingSnapshot,
          gpu: this.gpu,
          presentationRate: this.presentationRate,
        });
        const healthAtEnd = this.renderHealth.snapshot();
        this.onBenchmark?.({
          ...diagnostics,
          date: new Date().toISOString(),
          sourceSnapshotId: import.meta.env.VITE_SOURCE_SNAPSHOT_ID || null,
          terrainReview: terrainReviewIdentity(this.terrainReview),
          treePilot: this.vegetation?.stats.treePilot,
          treeSeason: this.vegetation?.stats.treeSeason ? { ...this.vegetation.stats.treeSeason } : undefined,
          durationSeconds,
          frames: b.frames.length,
          averageFps: Number(((1000 * b.frames.length) / sum).toFixed(1)),
          p95FrameMs: sorted[Math.floor(sorted.length * 0.95)],
          p99FrameMs: sorted[Math.floor(sorted.length * 0.99)],
          renderErrorCount: this.renderErrorCount,
          assetLoadErrorCount: this.assetLoadErrorCount,
          renderHealth: {
            start: b.healthAtStart,
            end: healthAtEnd,
            valid: b.healthAtStart.valid && healthAtEnd.valid &&
              b.healthAtStart.generation === healthAtEnd.generation &&
              this.assetLoadErrorCount === 0,
          },
          compilation: { start: b.compilationAtStart, end: this.compilationProfile.snapshot() },
          avatars: b.minAvatars,
          viewport: { width: innerWidth, height: innerHeight },
          renderResolution: {
            width: this.engine.getRenderWidth(),
            height: this.engine.getRenderHeight(),
          },
          quality: this.quality,
          triangles: Math.round(this.scene.getActiveIndices() / 3),
          triangleCountScope: "all-render-passes",
          drawCalls: this.instrumentation.drawCallsCounter.current,
          avatarLod: [...this.avatars.values()].reduce(
            (out, a) => (out[a.lod.level]++, out),
            { near: 0, medium: 0, far: 0, budget: 0 },
          ),
          grassClumps: this.vegetation?.stats.visibleGrassClumps ?? 0,
          sceneView: {
            position: { x: pos.x, y: pos.y, z: pos.z },
            yaw: this.yaw,
            pitch: this.pitch,
            lightingInstant: this.timeOverride ?? Date.now(),
            camera: {
              position: {
                x: this.camera.globalPosition.x,
                y: this.camera.globalPosition.y,
                z: this.camera.globalPosition.z,
              },
              fov: this.camera.fov,
              minZ: this.camera.minZ,
              maxZ: this.camera.maxZ,
              viewMatrix: Array.from(this.camera.getViewMatrix().m),
              projectionMatrix: Array.from(this.camera.getProjectionMatrix().m),
            },
          },
          modelReview: captureModelReview(this.scene),
          renderCost: {
            ...diagnostics.renderCost,
            inventory: captureRenderCostInventory(this.scene),
          },
          frameWork: {
            cpuMs: this.lastCpuFrameMs ?? null,
            gpuMs: this.lastGpuFrameMs ?? null,
            webgpuMainPassMs: mainPassTiming.ms,
            webgpuMainPassScope: mainPassTiming.scope,
          },
          frameBreakdownMs: Object.fromEntries(
            Object.entries(b.work).map(([key, sum]) => [
              key,
              sum / b.frames.length,
            ]),
          ),
          engineCpuBreakdownMs: Object.fromEntries(
            Object.entries(b.engineWork).map(([key, sum]) => [
              key,
              sum / b.frames.length,
            ]),
          ),
          engineCpuBreakdownScope: BENCHMARK_RENDER_CPU_SCOPE,
          frameIntervalsMs: b.frames,
          weatherAtStart: b.weatherAtStart,
          weatherAtEnd: this.effectiveWeather ? structuredClone(this.effectiveWeather) : null,
        });
      }
    }
    if (performance.now() - this.lastStats > 200) {
      this.lastStats = performance.now();
      this.touch?.refresh();
      const driven = this.actor.vehicle ? this.actor.car : undefined;
      const nearby = this.actor.vehicle ? undefined : this.sim.nearestCar?.(pos);
      let hint = this.actor.vehicle
        ? driven?.flying ? "Mezerník · přistát" : vehicleExitAllowed(driven?.exitSpeed ?? this.actor.speed)
          ? "E · vystoupit"
          : "Nejdřív zastav auto."
        : nearby
          ? "E · nastoupit do auta"
          : "";
      if (
        !this.actor.vehicle &&
        HUNT_POINTS.some(
          (h, i) =>
            !this.found.has(String(i)) &&
            Math.hypot(h.x - pos.x, h.z - pos.z) < 4,
        )
      )
        hint = "E · najít značku";
      if (
        !this.network &&
        !hint &&
        this.soloDelivery === 0 &&
        Math.hypot(pos.x - SPAWN.x, pos.z - SPAWN.z) < 6
      )
        hint = "E · vyzvednout balíček pro B6";
      if (!this.actor.vehicle && !this.network && this.soloDelivery === 1)
        hint = "Doruč balíček ke vstupu B6 · E";
      const door = this.nearbyDoor();
      if (door) hint = door.state.open ? "E · zavřít dveře" : "E · otevřít dveře";
      this.onStats?.({
        fps: Math.round(this.engine.getFps()),
        triangles: Math.round(this.scene.getActiveIndices() / 3),
        mainTriangles: this.sceneFrameMetrics?.mainTriangleReadout(),
        drawCalls: this.instrumentation.drawCallsCounter.current,
        ...pos,
        speed: this.actor.speed,
        yaw: this.actor.yaw,
        vehicle: this.actor.vehicle,
        vehicleName: (driven ?? nearby)?.model?.name,
        ...driverIndicators(driven, this.driverView),
        driveSuspended: this.driveSuspended,
        flashlight: this.flashlightOn,
        zone,
        hint: this.touch?.keys ? localizeText(hint).replace(/^(E|Mezerník|Space) · | · E$/u, "") : localizeText(hint),
        rendering: this.renderingSnapshot,
        gpu: this.gpu,
        cpuFrameMs: this.lastCpuFrameMs ?? null,
        gpuFrameMs: this.lastGpuFrameMs ?? null,
      });
    }
    this.finishDiagnosticCallback(frameStarted, environmentEnded, renderEnded, missesBefore, missesAfter);
  }
  private finishDiagnosticCallback(
    frameStarted: number, renderStarted?: number, renderEnded?: number, missesBefore?: number, missesAfter?: number,
  ) {
    const endedAt = performance.now();
    if (renderStarted !== undefined && renderEnded !== undefined && !this.disposed)
      this.productionPlayback?.finishFrame(frameStarted, renderStarted, renderEnded, endedAt, missesBefore, missesAfter);
    if (this.network) this.lastNetworkFrameEndMs =
      this.canServiceNetworkGap() && !document.hidden && document.hasFocus() ? endedAt : undefined;
    this.hitchTiming?.gameEnd(endedAt);
    this.lastCpuFrameMs = endedAt - frameStarted;
    if (sessionDiagnostics.isRecording && !this.disposed) {
      // The next frame can pair this endpoint with its preceding interval.
      // Reuse one record; SessionDiagnostics copies only validated primitives.
      const completed = this.completedDiagnosticCallback ??= { frameStartedAtMs: frameStarted, cpuMs: this.lastCpuFrameMs };
      completed.frameStartedAtMs = frameStarted;
      completed.cpuMs = this.lastCpuFrameMs;
    } else this.completedDiagnosticCallback = undefined;
  }
  dispose() {
    if (this.disposed) return;
    this.touch?.dispose();
    this.touch = undefined;
    // The UI can detach the Game before RaceSession.close calls switchWorld.
    this.raceTelemetry?.close();
    this.raceTelemetry = undefined;
    this.race?.close();
    this.signal?.close();
    this.signal = undefined;
    this.race = undefined;
    this.raceWorld = undefined;
    this.hitchTiming?.dispose();
    this.audio?.dispose();
    this.feedbackCapture?.dispose();
    this.graphicsTransition?.dispose();
    this.disposed = true;
    this.ready = false;
    this.startupAbort.abort();
    this.skyDiagnosticPanel?.remove();
    this.skyDiagnosticPanel = undefined;
    this.renderHealth.dispose();
    this.disposeStartupAssets();
    this.cancelLightPreparation?.();
    sessionDiagnostics.event("game-dispose", {});
    this.resetDiagnosticContext();
    window.removeEventListener("keydown", this.keyDown);
    window.removeEventListener("keyup", this.keyUp);
    window.removeEventListener("blur", this.blur);
    document.removeEventListener("mousemove", this.mouse);
    document.removeEventListener("visibilitychange", this.visibility);
    document.removeEventListener("focusin", this.focusChanged);
    this.canvas.removeEventListener("mousedown", this.cockpitMouseDown);
    this.canvas.removeEventListener("pointerdown", this.pointerDown);
    this.canvas.removeEventListener("pointermove", this.pointerMove);
    this.canvas.removeEventListener("pointerup", this.pointerUp);
    this.canvas.removeEventListener("pointercancel", this.pointerCancel);
    this.canvas.removeEventListener("lostpointercapture", this.pointerCancel);
    this.canvas.removeEventListener("contextmenu", this.contextMenu);
    document.removeEventListener("mouseup", this.mouseUp);
    this.canvas.removeEventListener("wheel", this.wheel);
    window.removeEventListener("resize", this.resize);
    if (this.mouseLook || this.pointerPress || this.orbiting) this.blur();
    else if (document.pointerLockElement === this.canvas) document.exitPointerLock();
    this.engine.stopRenderLoop();
    this.productionMeshTrace?.dispose();
    this.meshDrawProfile?.dispose();
    this.startupCpuProfile?.dispose();
    this.syntaxCache?.dispose();
    this.stableLights.dispose();
    this.gltfLightBudget.dispose();
    this.sceneObjectBudget?.dispose();
    this.enabledMeshCandidates.dispose();
    this.mapNavigator?.dispose();
    this.sim?.dispose();
    this.guestDoors.dispose();
    this.doorTimeline = null;
    this.doorStates.clear();
    this.predictionDoorRevisions.clear();
    this.labels.dispose();
    this.contactShadows.dispose();
    this.benchmark?.profile.dispose();
    this.benchmark = undefined;
    this.instrumentation.dispose();
    this.engineInstrumentation.dispose();
    this.cinematic?.dispose();
    this.precipitation?.dispose();
    this.surfacePack?.dispose();
    this.b6Reality?.dispose();
    this.cadBuildings?.dispose();
    this.worldControllers?.architecture?.dispose();
    this.worldControllers?.landmarks?.dispose();
    this.worldControllers?.campusExterior?.dispose();
    this.worldControllers?.outdoorArtifacts?.dispose();
    this.skyWeather.dispose();
    this.vegetation?.dispose();
    this.carFleet?.clear();
    this.cockpit?.dispose(this.camera);
    this.cockpit = undefined;
    this.disposeCarAssets?.();
    this.vehicleLighting?.dispose();
    this.flashlight?.dispose();
    this.transit?.dispose();
    this.avatarPool.dispose();
    this.scene.dispose();
    try { this.engine.dispose(); }
    finally {
      if (this.frameLifecycleProfile) {
        this.frameLifecycleProfile.dispose();
        sessionDiagnostics.event("engine-frame-profile", {
          stage: "engine-disposed", rendererId: this.renderHealth.rendererId,
          timing: this.frameLifecycleProfile.snapshot(),
        });
      }
    }
  }
}
