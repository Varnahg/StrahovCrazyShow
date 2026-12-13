/** Privacy projection used before HTTP and again before disk. No player identities,
 * chat, modelReview, arbitrary map keys, filenames or client timestamps survive.
 * The explicit local QA view identity is a finite, versioned whitelist. */
const object = (value: unknown): Record<string, any> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("object");
  return value as Record<string, any>;
};
const number = (value: unknown, min = 0, max = 1e12) => {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < min ||
    value > max
  )
    throw new Error("number");
  return value;
};
const text = (value: unknown) => {
  if (
    typeof value !== "string" ||
    value.length > 512 ||
    /[\u0000-\u001f]/.test(value)
  )
    throw new Error("text");
  return value;
};
const choice = (value: unknown, choices: readonly unknown[]) => {
  if (!choices.includes(value)) throw new Error("choice");
  return value;
};
const fields = (value: unknown, keys: readonly string[], nullable = false) => {
  const raw = object(value),
    result: Record<string, number | null> = {};
  for (const key of keys)
    if (raw[key] !== undefined)
      result[key] = nullable && raw[key] === null ? null : number(raw[key]);
  return result;
};
// A 10s HUD sample fits even at high refresh rates, with room for metadata
// under the collector's independent 256 KiB body limit. Never truncate evidence.
export const MAX_LOCAL_BENCHMARK_FRAME_INTERVALS = 8192;
function projectFrameIntervals(value: unknown, frames: number) {
  if (!Array.isArray(value) || value.length !== frames ||
      value.length > MAX_LOCAL_BENCHMARK_FRAME_INTERVALS)
    throw new Error("frame intervals");
  const result: number[] = [];
  // Explicit indices reject sparse arrays; only detached primitive values leave.
  for (let i = 0; i < value.length; i++) result.push(number(value[i], 0, 1200000));
  return result;
}
function projectFrameWork(value: unknown) {
  const raw = object(value);
  const result: Record<string, number | string | null> = fields(raw, ["cpuMs", "gpuMs"], true);
  if (raw.webgpuMainPassMs !== undefined || raw.webgpuMainPassScope !== undefined) {
    choice(raw.webgpuMainPassScope, ["main-render-pass-only"]);
    if (raw.webgpuMainPassMs !== undefined) {
      // The native reader treats missing/zero/stale samples as unknown, not free.
      const ms = raw.webgpuMainPassMs === null ? null : number(raw.webgpuMainPassMs, 0, 1200000);
      result.webgpuMainPassMs = ms === 0 ? null : ms;
    }
    result.webgpuMainPassScope = "main-render-pass-only";
  }
  return result;
}
const triple = (value: unknown) => {
  if (!Array.isArray(value) || value.length !== 3) throw new Error("triple");
  return value.map((v) => number(v));
};
const avatarCount = (value: unknown) => {
  // Game records min(this.avatars.size) across the sample, including the local
  // browser. It is not a 1/30 cohort enum. This is an evidence sanity bound,
  // not a server capacity limit or a claim that 10,000 avatars perform well.
  const result = number(value, 1, 10_000);
  if (!Number.isInteger(result)) throw new Error("avatars");
  return result;
};
function projectTerrainReview(value: unknown) {
  if (value === null) return null;
  const view = object(value);
  const xz = (value: unknown) => {
    if (!Array.isArray(value) || value.length !== 2) throw new Error("terrain review coordinates");
    // Explicit indices reject sparse arrays too. The same metre bound is used
    // by sceneView; neither source prose nor arbitrary metadata is persisted.
    return [number(value[0], -1e6, 1e6), number(value[1], -1e6, 1e6)];
  };
  return {
    version: choice(view.version, [1]),
    id: choice(view.id, ["b6-rear-path", "b6-front-lawn", "osm-grass-control", "b6-far-context", "b6-tree-near", "b5-tree-near", "b5-tree-mid", "b5-tree-far", "b5-tree-ground", "b5-tree-hero", "small-tree-close", "b6-tree-far-upper"]),
    scope: choice(view.scope, ["static-guest-start"]),
    spawnXZ: xz(view.spawnXZ),
    lookAtXZ: xz(view.lookAtXZ),
    ...(view.targetHeight === undefined ? {} : { targetHeight: number(view.targetHeight, 0, 100) }),
    ...(view.sourceTreeId === undefined ? {} : { sourceTreeId: choice(view.sourceTreeId, ["ipr-crown-014", "ipr-b6-north-conifer", "4314257232"]) }),
  };
}
function projectGpu(value: unknown) {
  const gpu = object(value);
  const result: Record<string, any> = {
    renderer: text(gpu.renderer),
    vendor: text(gpu.vendor),
    classification: choice(gpu.classification, [
      "integrated",
      "dedicated",
      "software",
      "unknown",
    ]),
  };
  if (gpu.version !== undefined) result.version = text(gpu.version);
  if (gpu.context !== undefined) {
    const context = object(gpu.context);
    const sampleCount = (value: unknown, maximum: number) => {
      if (value === null) return null;
      const count = number(value, 0, maximum);
      if (!Number.isInteger(count)) throw new Error("sample count");
      return count;
    };
    result.context = {
      requestedAntialias: choice(context.requestedAntialias, [
        true,
        false,
        null,
      ]),
      actualAntialias: choice(context.actualAntialias, [true, false, null]),
      defaultFramebuffer: choice(context.defaultFramebuffer, [
        true,
        false,
        null,
      ]),
      sampleBuffers: sampleCount(context.sampleBuffers, 1),
      samples: sampleCount(context.samples, 64),
    };
    if (
      context.defaultFramebuffer !== true &&
      (context.sampleBuffers !== null || context.samples !== null)
    )
      throw new Error("offscreen sample count");
  }
  if (gpu.webglVersion !== undefined)
    result.webglVersion = choice(gpu.webglVersion, [1, 2, null]);
  if (gpu.requestedPowerPreference !== undefined)
    result.requestedPowerPreference = choice(gpu.requestedPowerPreference, [
      "default",
      "high-performance",
      "low-power",
      "unknown",
    ]);
  return result;
}

function projectSceneView(value: unknown) {
  const view = object(value),
    p = object(view.position);
  const result: Record<string, any> = {
    position: {
      x: number(p.x, -1e6, 1e6),
      y: number(p.y, -1e6, 1e6),
      z: number(p.z, -1e6, 1e6),
    },
    yaw: number(view.yaw, -1e6, 1e6),
    pitch: number(view.pitch, -1e6, 1e6),
    lightingInstant: number(view.lightingInstant, 0, 8640000000000000),
  };
  if (view.camera !== undefined) {
    const camera = object(view.camera),
      position = object(camera.position);
    const matrix = (value: unknown) => {
      if (!Array.isArray(value) || value.length !== 16)
        throw new Error("camera matrix");
      return value.map((v) => number(v, -1e8, 1e8));
    };
    result.camera = {
      position: {
        x: number(position.x, -1e6, 1e6),
        y: number(position.y, -1e6, 1e6),
        z: number(position.z, -1e6, 1e6),
      },
      fov: number(camera.fov, 0.001, Math.PI),
      minZ: number(camera.minZ, 0.001, 1e6),
      maxZ: number(camera.maxZ, 0.001, 1e6),
      viewMatrix: matrix(camera.viewMatrix),
      projectionMatrix: matrix(camera.projectionMatrix),
    };
    if (result.camera.maxZ <= result.camera.minZ)
      throw new Error("camera clip planes");
  }
  return result;
}

function projectRenderCost(value: unknown) {
  const cost = object(value);
  const result: Record<string, any> = {};
  const keys: Record<string, string[]> = {
    inventory: [
      "registeredMeshes",
      "enabledVisibleGeometryMeshes",
      "hiddenGeometryMeshes",
      "enabledRegularInstances",
      "uniqueGeometries",
      "uniqueGeometryTriangles",
      "enabledPotentialTriangles",
      "registeredMaterials",
      "enabledDistinctMaterials",
      "materialLightAssignmentGroups",
      "lights",
      "enabledLights",
    ],
    shadows: [
      "shadowCasters",
      "alphaCasters",
      "glassMaterials",
      "skyUpdates",
      "shadowMapSize",
      "shadowCandidates",
      "shadowFrustumRejected",
      "shadowInactiveRejected",
      "selectionMeshVisits",
      "glassVisits",
    ],
    surfaces: ["meshVisits", "conversionPasses", "materialUpdates"],
    vegetation: [
      "treeInstances",
      "mappedTrees",
      "inferredTrees",
      "photoInterpretedTrees",
      "grassTiles",
      "grassClumps",
      "visibleGrassTiles",
      "visibleGrassClumps",
      "uniqueTreeModels",
      "loadedTreeMeshes",
      "bootstrapBytes",
      "activeTreeTriangles",
      "pendingTreeLoads",
      "legacyTreeInstances",
      "rankEnabledTreeInstances",
      "treeDetailCacheEntries",
      "treeDetailCacheBytes",
      "treeDetailReservedBytes",
      "treePilotGeometryBytes",
      "treePilotSourceBytes",
      "treePilotSeasonBytes",
      "treeTextureSourceBytes",
      "treeFetchedBytes",
      "treeFetchRequests",
    ],
  };
  for (const [group, names] of Object.entries(keys))
    if (cost[group]) result[group] = fields(cost[group], names);
  if (cost.inventory?.enabledMeshCountsByMaterialClass)
    result.inventory.enabledMeshCountsByMaterialClass = fields(
      cost.inventory.enabledMeshCountsByMaterialClass,
      ["PBRMaterial", "StandardMaterial", "ShaderMaterial", "MultiMaterial"],
    );
  if (cost.inventory?.enabledTreeMeshesByLod)
    result.inventory.enabledTreeMeshesByLod = triple(
      cost.inventory.enabledTreeMeshesByLod,
    );
  if (cost.vegetation?.treeDetailCounts)
    result.vegetation.treeDetailCounts = triple(
      cost.vegetation.treeDetailCounts,
    );
  if (cost.vegetation?.treeLitter) {
    const litter = object(cost.vegetation.treeLitter);
    result.vegetation.treeLitter = {
      ...fields(litter, ["activePatches", "activeItems", "triangles", "cachedPatches", "cacheBytes", "generatedPatches", "pendingPatches"]),
      ready: choice(litter.ready, [true, false]),
      preparing: choice(litter.preparing, [true, false]),
      supportsTwigs: choice(litter.supportsTwigs, [true, false]),
    };
  }
  return result;
}

export function projectLocalBenchmark(value: unknown) {
  const raw = object(value);
  if (
    typeof raw.sourceSnapshotId !== "string" ||
    !/^[a-f0-9]{64}$/.test(raw.sourceSnapshotId)
  )
    throw new Error("source");
  const dimensions = (value: unknown) => {
    const size = object(value),
      width = number(size.width, 1, 32768),
      height = number(size.height, 1, 32768);
    if (!Number.isInteger(width) || !Number.isInteger(height))
      throw new Error("dimensions");
    return { width, height };
  };
  const frames = number(raw.frames, 1, 1e8);
  if (!Number.isInteger(frames)) throw new Error("frames");
  const result: Record<string, any> = {
    sourceSnapshotId: raw.sourceSnapshotId,
    durationSeconds: number(raw.durationSeconds, 10, 1200),
    frames,
    averageFps: number(raw.averageFps, 0, 10000),
    p95FrameMs: number(raw.p95FrameMs, 0, 1200000),
    p99FrameMs: number(raw.p99FrameMs, 0, 1200000),
    // A partly missing scene can produce deceptively good FPS. Such a run
    // remains visible in the browser but is never accepted as performance proof.
    renderErrorCount: number(raw.renderErrorCount, 0, 0),
    assetLoadErrorCount: number(raw.assetLoadErrorCount, 0, 0),
    avatars: avatarCount(raw.avatars),
    viewport: dimensions(raw.viewport),
    renderResolution: dimensions(raw.renderResolution),
    quality: choice(raw.quality, ["low", "medium", "high"]),
  };
  result.gpu = projectGpu(raw.gpu);
  if (raw.avatarLod)
    result.avatarLod = fields(raw.avatarLod, ["near", "medium", "far", "budget"]);
  for (const key of ["triangles", "drawCalls", "grassClumps"])
    if (raw[key] !== undefined) result[key] = number(raw[key]);
  if (raw.triangleCountScope !== undefined)
    result.triangleCountScope = choice(raw.triangleCountScope, [
      "all-render-passes",
    ]);
  if (raw.ambient)
    result.ambient = fields(raw.ambient, ["buses", "passengers", "cars"]);
  if (raw.sceneView) result.sceneView = projectSceneView(raw.sceneView);
  if (raw.frameWork) result.frameWork = projectFrameWork(raw.frameWork);
  // Exact numeric whitelist; no renderer names, paths or arbitrary stage keys.
  if (raw.engineCpuBreakdownMs)
    result.engineCpuBreakdownMs = fields(raw.engineCpuBreakdownMs, [
      "activeMeshes",
      "mainDraw",
      "renderTargets",
    ]);
  if (raw.frameBreakdownMs)
    result.frameBreakdownMs = fields(raw.frameBreakdownMs, [
      "simulation",
      "world",
      "avatarsAndCamera",
      "environment",
      "render",
      "labels",
      "sky",
      "vegetation",
      "transit",
      "artLighting",
      "surfaces",
      "cinematic",
    ]);
  if (raw.rendering) {
    const rendering = object(raw.rendering);
    result.rendering = fields(
      rendering,
      [
        "targetFps",
        "effectiveTargetFps",
        "presentationHz",
        "hardwareScaling",
        "renderScale",
        "revision",
        "settingsRevision",
      ],
      true,
    );
    if (rendering.mode !== undefined)
      result.rendering.mode = choice(rendering.mode, [
        "auto",
        "ultra",
        "custom",
        "low",
        "medium",
        "high",
      ]);
    if (rendering.features !== undefined) {
      const features = object(rendering.features);
      const projected: Record<string, boolean | string> = {};
      for (const key of ["shadows", "clouds", "groundVegetation", "postProcesses"]) {
        if (typeof features[key] !== "boolean") throw new Error("visual feature");
        projected[key] = features[key];
      }
      projected.trees = choice(features.trees, ["normal", "far-only"]) as "normal" | "far-only";
      result.rendering.features = projected;
    }
    if (rendering.graphicsApplying !== undefined) {
      if (typeof rendering.graphicsApplying !== "boolean") throw new Error("graphicsApplying");
      result.rendering.graphicsApplying = rendering.graphicsApplying;
    }
    if (rendering.transitionPhase !== undefined)
      result.rendering.transitionPhase = rendering.transitionPhase === null ? null : choice(rendering.transitionPhase, ["preparing", "restoring"]);
    if (rendering.quality !== undefined)
      result.rendering.quality = choice(rendering.quality, [
        "low",
        "medium",
        "high",
      ]);
    if (rendering.budgets) {
      result.rendering.budgets = fields(rendering.budgets, [
        "architectureDetailMetres",
        "avatarNearMetres",
        "avatarMediumMetres",
        "grassRangeMetres",
        "grassTiles",
        "grassDensity",
        "b6PropRadiusMetres",
        "shadowMapSize",
      ]);
      if (typeof rendering.budgets.postProcesses !== "boolean")
        throw new Error("postProcesses");
      result.rendering.budgets.postProcesses = rendering.budgets.postProcesses;
    }
    if (rendering.statistics)
      result.rendering.statistics = fields(
        rendering.statistics,
        [
          "durationMs",
          "samples",
          "averageFps",
          "medianFrameMs",
          "p95FrameMs",
          "p99FrameMs",
          "slowFrameFraction",
          "averageCpuFrameMs",
          "averageGpuFrameMs",
        ],
        true,
      );
  }
  if (raw.renderCost) result.renderCost = projectRenderCost(raw.renderCost);
  if (raw.terrainReview !== undefined) {
    result.terrainReview = projectTerrainReview(raw.terrainReview);
    if (result.terrainReview && result.avatars !== 1) throw new Error("terrain review population");
  }
  if (raw.treeSeason !== undefined) {
    const season = object(raw.treeSeason), sampledAt = number(season.sampledAt, -8640000000000000, 8640000000000000), phaseDay = number(season.phaseDay, 0, 365);
    if (!Number.isInteger(sampledAt) || phaseDay >= 365) throw new Error("tree season sample");
    result.treeSeason = { sampledAt, source: choice(season.source, ["regional-model", "demo"]), phaseDay };
  }
  if (raw.treePilot !== undefined) {
    result.treePilot = choice(raw.treePilot, ["own", "mtree"]);
    if (!result.terrainReview) throw new Error("tree pilot requires static review");
  }
  if (raw.frameIntervalsMs !== undefined)
    result.frameIntervalsMs = projectFrameIntervals(raw.frameIntervalsMs, frames);
  return result;
}
