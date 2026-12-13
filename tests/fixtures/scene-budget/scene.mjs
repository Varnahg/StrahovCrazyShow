import { Scene } from "@babylonjs/core/scene";
import { UniversalCamera } from "@babylonjs/core/Cameras/universalCamera";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { SceneInstrumentation } from "@babylonjs/core/Instrumentation/sceneInstrumentation";
import "../../../client/render-shaders";
import { buildWorld } from "../../../client/world-renderer";
import { SceneFrameMetrics } from "../../../client/scene-frame-metrics";
import { SceneObjectBudget } from "../../../client/scene-object-budget";
import { loadCadBuildings, defaultCadExteriorLods } from "../../../client/cad-buildings";
import { loadVegetation } from "../../../client/vegetation";
import { GltfLightBudget } from "../../../client/gltf-light-budget";
import { StableLightState } from "../../../client/stable-light-state";
import { EnabledMeshCandidates } from "../../../client/active-mesh-candidates";
import { SceneTextureDiagnostics } from "../../../client/texture-diagnostics";
import { SkyWeatherController } from "../../../client/sky-weather";
import { PrecipitationRenderer } from "../../../client/precipitation-renderer";
import { applyArtLighting } from "../../../client/art-lighting";
import { CinematicAtmosphere } from "../../../client/cinematic";
import { SurfacePack } from "../../../client/surface-pack";
import { CAD_BUILDINGS } from "../../../shared/cad-buildings";
import { createRenderPreferences, resolveVisualSettings } from "../../../shared/render-quality";
import { createWeatherScenario } from "../../../shared/weather-scenarios";
import { getTreeSeasonState } from "../../../shared/tree-season";
import { groundHeight } from "../../../shared/terrain";
import { B6_ENTRY, zoneAt } from "../../../shared/world";
import quarterTrees from "../../../shared/data/assets/tree-quarter-rollout-20261113.json";
import { createBudgetActors, transitView } from "./actors.mjs";

const { quality, features } = resolveVisualSettings(createRenderPreferences("high"));
const next = () => new Promise(resolve => requestAnimationFrame(resolve));
const summerNight = Date.UTC(2026, 6, 17, 21);
const size = [1652, 798];

export function componentViews(views) {
  function lawn(id, x, z, height, look, utc, weather) {
    const y = groundHeight(x,z);
    return { id, eye: [x,y+height,z], player: [x,groundHeight(x,z-1.3)+.8,z-1.3], forward: [0,-height,look],
      driving: false, size, utc, weather };
  }
  const { x, y, z, nx, nz } = B6_ENTRY;
  return [
    ...views.map(view => ({ ...view, utc: summerNight, weather: "rain-heavy", driving: true })),
    lawn("grass",23.7,-34.2,.9,2,Date.UTC(2026,6,17,11),"clear"),
    lawn("snow",110.5,34.5,1.7,3,Date.UTC(2026,0,17,11),"snow-heavy"),
    { id: "entrance", eye: [x + nx*4, y+1.6, z+nz*4], player: [x,y+.8,z],
      forward: [-nx,-.14,-nz], driving: false, size, utc: transitView.utc, weather: "clear" },
    { ...transitView, id: "transit", weather: "rain-heavy" },
  ];
}

function context(scene) {
  const materials = new Map();
  const mat = hex => {
    if (!materials.has(hex)) {
      const m = new StandardMaterial("m"+hex,scene);
      m.diffuseColor = Color3.FromHexString(hex);
      m.specularColor = new Color3(.08,.08,.08);
      materials.set(hex,m);
    }
    return materials.get(hex);
  };
  const ambient = new HemisphericLight("sky",Vector3.Up(),scene);
  ambient.intensity = .85;
  ambient.groundColor = new Color3(.27,.32,.24);
  const sun = new DirectionalLight("sun",new Vector3(-1,-1,.2),scene);
  sun.intensity = 1.2;
  const lamps = mat("#f7d590");
  lamps.emissiveColor = Color3.FromHexString("#f7d590").scale(.4);
  return { scene, mat, lamps, ambient, sun, quality, lights: [], clouds: [],
    staticMeshes: new Map(), huntMeshes: [], label() {} };
}

// Capture the subset that actually reached Babylon's draw method. These
// identities complement (and never substitute for) the native command total.
function layerWitness(scene,camera) {
  const engine = scene.getEngine();
  const original = Mesh.prototype._draw;
  const layers = { buses:0, grass:0, precipitation:0, b06:0, farB06:0, farB01:0, playerCar:0 };
  Mesh.prototype._draw = function(sub,mode,count,range) {
    const result = original.apply(this,arguments);
    if (engine.currentRenderPassId !== camera.renderPassId || scene.activeCamera !== camera ||
      scene._isInIntermediateRendering() || !engine.getColorWrite() || mode !== 0) return result;
    const triangles = Math.floor((range ?? sub.indexCount)/3)*(this.forcedInstanceCount || count || 1);
    const meta = this.metadata;
    if (meta?.assetId === "strahov-city-bus") layers.buses += triangles;
    if (meta?.assetId === "campus-hatchback" && meta.lod === "far") layers.playerCar += triangles;
    if (this.name === "weather:precipitation-batch") layers.precipitation += triangles;
    if (meta?.photographicGrass) layers.grass += triangles;
    if (meta?.cadBuilding === "b06") {
      layers.b06 += triangles;
      if (meta.cadRenderLod === "budget-exterior") layers.farB06 += triangles;
    }
    if (meta?.cadBuilding === "b01" && meta.cadRenderLod === "budget-exterior") layers.farB01 += triangles;
    return result;
  };
  return () => {
    Mesh.prototype._draw = original;
    const active = scene.getActiveMeshes(), passengers = new Set();
    for (let i=0; i<active.length; i++) {
      let root = active.data[i];
      while (root.parent) root = root.parent;
      if (root.name.startsWith("npc:")) passengers.add(root);
    }
    return { ...layers, passengersInFrustum:passengers.size };
  };
}

export async function makeScene(engine, own, first) {
  const scene = own(new Scene(engine));
  const gltf = own(new GltfLightBudget(scene));
  const lights = own(new StableLightState(scene));
  own(new EnabledMeshCandidates(scene,scene.getActiveMeshCandidates));
  const textures = own(new SceneTextureDiagnostics(scene));
  scene.useRightHandedSystem = true;
  scene.clearColor = new Color4(.58,.72,.73,1);
  scene.fogMode = Scene.FOGMODE_EXP;
  scene.fogDensity = .0018;
  const camera = new UniversalCamera("component",Vector3.FromArray(first.eye),scene);
  scene.activeCamera = camera;
  camera.minZ = .08;
  camera.maxZ = 1100;
  camera.fov = .85;
  camera.setTarget(camera.position.add(Vector3.FromArray(first.forward)));
  let vegetation;
  const budget = own(new SceneObjectBudget(scene,camera,() => vegetation));
  const instrumentation = own(new SceneInstrumentation(scene));
  const metrics = own(new SceneFrameMetrics(scene,camera,instrumentation.drawCallsCounter,true));
  const ctx = context(scene);
  const world = buildWorld(ctx,{compactGround:true});
  for (const controller of [world.architecture,world.landmarks,world.campusExterior,world.outdoorArtifacts])
    own(controller);
  world.architecture.setTriangleLimit(60_000);
  const sky = own(new SkyWeatherController(scene,{cloudsEnabled:features.clouds}));
  const rain = own(new PrecipitationRenderer(scene));

  const prepare = () => {
    gltf.prepareFrame();
    lights.update();
  };
  const draw = (counter) => {
    if (!counter) prepare();
    counter?.start(scene,camera);
    if (counter) metrics.startColorFrame();
    engine.beginFrame();
    const endWitness = counter && layerWitness(scene,camera);
    let layers;
    let done = false;
    try {
      scene.render();
      done = true;
    } finally {
      try { layers = endWitness?.(); engine.endFrame(); }
      finally { if (counter) metrics.finishColorFrame(done); }
    }
    if (!counter) return;
    const native = counter.finish();
    const snapshot = metrics.snapshot(scene.getFrameId(),performance.now());
    const { geometry } = snapshot;
    return { native, layers, camera:snapshot.camera, color: geometry.colorSubmission, estimate: { ...budget.stats },
      activeIndexTriangles: { main: geometry.triangleEquivalentMainCamera, all: geometry.triangleEquivalentAllPasses } };
  };

  // Imported glTF and shader promises need rendering progress on both backends.
  let loading = true;
  const pump = (async () => {
    while (loading) { await next(); if (loading) draw(); }
  })();
  let actors, cad;
  const startup = new AbortController();
  try {
    const ready = (async () => {
      actors = await createBudgetActors(scene,camera,own);
      startup.signal.throwIfAborted();
      vegetation = own(await loadVegetation(scene,{treeCatalog:quarterTrees,treeTriangleLimit:95_000,
        groundVegetationTriangleLimit:12_000,visualFeatures:features}));
      startup.signal.throwIfAborted();
      cad = own(await loadCadBuildings(scene,CAD_BUILDINGS,{signal:startup.signal,
        compactCad:true,partitionB6Interior:true,exteriorLods:defaultCadExteriorLods,
      }));
    })();
    await Promise.race([ready,pump]);
  } catch (error) {
    startup.abort();
    throw error;
  } finally { loading = false; await pump; }
  if (cad.stats.buildings !== 2 || ![...defaultCadExteriorLods.values()].every(pin =>
    scene.meshes.some(mesh => mesh.metadata?.renderGlbSha256 === pin.sha256)))
    throw Error("Missing CAD geometry");
  const pack = own(new SurfacePack(scene));
  const cinematic = own(new CinematicAtmosphere(scene,camera,ctx.sun,features));
  let time = 0, plantInput;
  const pendingGround = () => {
    const s = vegetation.stats;
    return Boolean(!s.photographicGrass?.ready || s.photographicGrass.preparing ||
      s.photographicGrass.transitionRoots || s.treeLitter?.preparing);
  };
  // The terrain scheduler amortizes root selection and litter over updates.
  // A ready material alone says nothing about the queued placement work.
  const advanceGround = dt => vegetation.update({ ...plantInput, dt, time:time+=dt });
  const settleGround = () => {
    const started = performance.now();
    do { advanceGround(.2); } while (pendingGround() && performance.now()-started < 8);
  };
  function select(view) {
    const { player, eye, forward, size, utc } = view;
    engine.setSize(...size);
    camera.position.copyFromFloats(...eye);
    camera.setTarget(camera.position.add(Vector3.FromArray(forward).scale(100)));
    camera.position.copyFromFloats(...eye);
    camera.getViewMatrix(true);
    // Match the source frustum. Depth is expressed in the target API's range.
    camera.freezeProjectionMatrix(Matrix.PerspectiveFovRH(camera.fov,view.aspect ?? size[0]/size[1],
      camera.minZ,camera.maxZ,engine.isNDCHalfZRange));
    const pos = Vector3.FromArray(player);
    world.architecture.update(pos,quality);
    world.landmarks.update(pos,quality);
    world.campusExterior.update(pos.x,pos.z,quality);
    world.outdoorArtifacts.update(pos.x,pos.z,quality);
    const weather = createWeatherScenario(view.weather,utc);
    const season = getTreeSeasonState(utc,"demo");
    return after => {
      const dt = 1/30;
      cad.updateVisibility(camera.position);
      after?.("CAD");
      const { sun, moon, wind } = sky.update({instant:utc,weather,player:pos,dt,quality});
      const lighting = applyArtLighting(ctx,{sun,moon,atmosphere:sky.atmosphere,instant:utc,
        weather,dt,player:pos,headlightRequested:view.driving});
      after?.("lighting");
      plantInput = {quality,player:pos,season,daylight:sun.daylight,wind:{...wind,speed:Math.hypot(wind.x,wind.z)}};
      advanceGround(dt);
      after?.("vegetation");
      // As in the client the traffic clock can differ from the environment time.
      actors.update(view,transitView.utc,quality,lighting.night);
      after?.("characters and traffic");
      rain.update({dt,weather,wind,position:pos,quality,illumination:lighting.surfaceIllumination,
        outside:zoneAt(pos)==="outside"});
      after?.("precipitation");
      pack.update(dt,quality,weather.rain);
      after?.("surfaces");
      cinematic.update({dt,player:pos,quality,cloud:weather.cloud,rain:weather.rain,keySource:lighting.keySource,
        cloudOcclusionApplied:true,daylight:sun.daylight,avatars:actors.avatars,localId:"local"});
    };
  }
  const stats = () => {
    const s = vegetation.stats;
    if (s.loadError || textures.count) throw Error("Missing texture or tree: "+(s.loadError ?? textures.count));
    return { trees: s.treeInstances, treeLoads: s.pendingTreeLoads ?? 0, treeLimit: s.treeTriangleLimit,
      grass: s.photographicGrass?.instances ?? 0, pendingGround:pendingGround(),
      tiles:s.photographicGrass?.pendingTiles, vegetationTriangles:(s.photographicGrass?.triangles ?? 0)+(s.treeLitter?.triangles ?? 0),
      precipitation: rain.activeCount, actors: actors.stats() };
  };
  return { scene, select, settleGround, prepare, draw, stats, quality, features, trafficUtc: transitView.utc };
}
