import { createCadPlacementCheck } from "./transform-updates";
import { LoadAssetContainerAsync } from "@babylonjs/core/Loading/sceneLoader";
import type { AssetContainer } from "@babylonjs/core/assetContainer";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { Scene } from "@babylonjs/core/scene";
import type { CadDoorDefinition, CadDoorState } from "../shared/cad-doors";
import { createCadDoorRenderer } from "./cad-doors";
import { createCadGeometryBudget } from "./cad-geometry-budget";
import { installCadFacingRanges } from "./cad-facing-ranges";
import { installInsideLevels } from "./inside-levels";
import { CadDoorDispatch, createDormRenderer, isDormCopy, type DormSource } from "./dorm-renderer";
import { framePriority } from "./frame-priority";
import "@babylonjs/loaders/glTF";
import type { CadPlacement, CadBuildingSite, CadPoint3 } from "../shared/cad-building-geometry";
import { cadEntryZones, cadDoorVisibilityGroup, configureCadWindowGlass, createCadInteriorVisibility } from "./cad-interior-visibility";
import geometryRelease from "../shared/data/assets/geometry-release-20261111.json";
import surfaceRepair from "../shared/data/assets/cad-surface-repair-20261114.json";
import exteriorPins from "../shared/data/assets/cad-budget-exteriors-20261213.json";
import sharedGeometry from "../shared/data/assets/cad-shared-static-20261122.json";
import { isVersionedCad, readCadAsset, readCadExterior } from "./cad-asset-cache";
import { canLoadPackedCad, loadPackedCadContainer, registerPackedCadSources } from "./cad-shared-geometry.mjs";
import type { WorldAssetIdentity } from "../shared/world-asset-identity";
import {
  attachWorldAssetNode,
  disposeEmptyWorldAssetRoots,
  getWorldAssetRoot,
} from "./world-asset-identity";

export type CadBuildingAsset = {
  id: string;
  block?: number;
  identity: WorldAssetIdentity;
  url: string;
  glbSha256: string;
  sourceRecipeSha256: string;
  placement: CadPlacement;
  model?: { interactiveDoors?: CadDoorDefinition[]; floors?: { id: string; elevation: number }[] };
  site?: CadBuildingSite;
};

type ContainerLoader = (url: string, scene: Scene) => Promise<AssetContainer>;

type CadExteriorLod = {
  sha256: string;
  bytes: number;
  triangles: number;
  minimumDistanceMetres: number;
};
export type CadExteriorLods = ReadonlyMap<string, CadExteriorLod>;

/** Only the known building ID determines the URL. */
export function parseCadExteriorLods(json?: string | typeof exteriorPins): CadExteriorLods {
  const pins = new Map<string, CadExteriorLod>();
  if (!json) return pins;
  const value = typeof json === "string" ? JSON.parse(json) : json;
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Neplatný katalog vzdálených CAD variant.");
  for (const [id, pin] of Object.entries(value as Record<string, CadExteriorLod | null>)) {
    if ((id !== "b01" && id !== "b06") || !pin ||
      typeof pin.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(pin.sha256) ||
      !Number.isSafeInteger(pin.bytes) || pin.bytes <= 0 ||
      !Number.isSafeInteger(pin.triangles) || pin.triangles <= 0 ||
      !Number.isFinite(pin.minimumDistanceMetres) || pin.minimumDistanceMetres <= 0)
      throw new Error(`Neplatný popis vzdálené CAD varianty ${id}.`);
    pins.set(id, pin);
  }
  return pins;
}

export const defaultCadExteriorLods = parseCadExteriorLods(exteriorPins);

function localCadOption(name: string, location?: Pick<Location, "hostname" | "search">) {
  if (!location || !["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)) return false;
  const values = new URLSearchParams(location.search).getAll(name);
  return values.length === 1 && values[0] === "1";
}

/** Near-plane ordering costs CPU time. Keep it a local comparison until
 * the recorded views also demonstrate a consistent frame-time benefit. */
export function cadNearPlanesRequested(location?: Pick<Location, "hostname" | "search">) {
  return localCadOption("cadNearPlanes", location);
}

export function nativeDormBoundsRequested(location?: Pick<Location, "hostname" | "search">) {
  return localCadOption("b6Bounds", location);
}

async function loadPackedRender(scene: Scene, url: string, pin: { bytes: number; sha256: string }, packedSource: string,
  signal?: AbortSignal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`Načtení renderu budovy selhalo (${response.status}).`);
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength !== pin.bytes)
    throw new Error("Render budovy neodpovídá vydané geometrii.");
  // The packed loader verifies these exact bytes before admitting its glTF extension.
  return loadPackedCadContainer(scene, buffer, { packedSha256: pin.sha256, sourceSha256: packedSource, signal });
}

function importVerifiedRender(scene: Scene, url: string, buffer: ArrayBuffer) {
  return LoadAssetContainerAsync(new Uint8Array(buffer), scene, { pluginExtension: ".glb", name: url.split("?")[0].split("/").at(-1) });
}

function inspectCadContainer(container: AssetContainer, asset: CadBuildingAsset) {
  const nodes = [...container.transformNodes, ...container.meshes];
  const sourceRoot = nodes.find((node) => node.name === asset.identity.key);
  const extras = sourceRoot?.metadata?.gltf?.extras;
  if (extras?.buildingId !== asset.id || extras?.sourceRecipeSha256 !== asset.sourceRecipeSha256)
    throw new Error(`CAD model ${asset.id} nemá očekávanou identitu a původ.`);
  const importedRoots = nodes.filter((node) => !node.parent);
  const meshes = container.meshes.filter((mesh) => mesh.getTotalVertices() > 0);
  if (!importedRoots.length || !meshes.length)
    throw new Error(`CAD model ${asset.id} neobsahuje stavební geometrii.`);
  return { importedRoots, meshes };
}

function createCadExteriorSelection(
  scene: Scene, root: TransformNode, full: TransformNode, distant: TransformNode,
  original: ReturnType<typeof inspectCadContainer>["meshes"],
  proxy: ReturnType<typeof inspectCadContainer>["meshes"],
  minimumDistanceMetres: number,
) {
  const originalMatrix = root.computeWorldMatrix(true).clone();
  const atOrigin = createCadPlacementCheck(root, originalMatrix, localCadOption("steadyRoots", globalThis.location));
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const mesh of original) {
    const { minimumWorld, maximumWorld } = mesh.getBoundingInfo().boundingBox;
    minX = Math.min(minX, minimumWorld.x);
    minZ = Math.min(minZ, minimumWorld.z);
    maxX = Math.max(maxX, maximumWorld.x);
    maxZ = Math.max(maxZ, maximumWorld.z);
  }
  const leaveDistance = minimumDistanceMetres ** 2;
  const enterDistance = (minimumDistanceMetres + 5) ** 2;
  const engine = scene.getEngine();
  let usingProxy = false;
  return (camera: CadPoint3, preparing: boolean) => {
    const x = Math.max(minX - camera.x, camera.x - maxX, 0);
    const z = Math.max(minZ - camera.z, camera.z - maxZ, 0);
    const distance = x * x + z * z;
    const far = distance >= (usingProxy ? leaveDistance : enterDistance) &&
      atOrigin();
    if (far === usingProxy) return;
    // Hidden preparation draws compile the chosen model through the existing
    // startup gates. A live transition must wait for the candidate materials.
    if (far && !preparing) {
      const renderPassId = scene.activeCamera?.renderPassId;
      if (renderPassId === undefined) return;
      const previousPass = engine.currentRenderPassId;
      engine.currentRenderPassId = renderPassId;
      try {
        if (!proxy.every(mesh => mesh.isReady(true))) return;
      } finally {
        engine.currentRenderPassId = previousPass;
      }
    }
    full.setEnabled(!far);
    distant.setEnabled(far);
    usingProxy = far;
  };
}

export type CadBuildingsController = {
  readonly stats: { buildings: number; meshes: number; materials: number };
  readonly visibility: readonly ReturnType<typeof createCadInteriorVisibility>["stats"][];
  updateVisibility(camera: CadPoint3, preparing?: boolean): void;
  setDoorStates(states: readonly Pick<CadDoorState, "id" | "open">[]): void;
  dispose(): void;
};

/** Each scene owns its imported model, materials and source-identity pivot.
 * The caller awaits this critical asset before allowing gameplay to start. */
export async function loadCadBuildings(
  scene: Scene,
  assets: readonly CadBuildingAsset[],
  options: {
    signal?: AbortSignal;
    loadContainer?: ContainerLoader;
    partitionB6Interior?: boolean;
    compactCad?: boolean;
    nearFacingRanges?: boolean;
    exteriorLods?: CadExteriorLods;
  } = {},
): Promise<CadBuildingsController> {
  if (!scene.useRightHandedSystem)
    throw new Error("CAD model vyžaduje pravotočivou scénu hry.");
  const containers: AssetContainer[] = [];
  const pivots: TransformNode[] = [];
  const doors: ReturnType<typeof createCadDoorRenderer>[] = [];
  const dispatch = new CadDoorDispatch();
  const transfer = new AbortController();
  const copies = assets.filter(isDormCopy);
  let template: DormSource | undefined;
  let dorms: ReturnType<typeof createDormRenderer> | undefined;
  const interiors: ReturnType<typeof createCadInteriorVisibility>[] = [];
  let insideLevels: ReturnType<typeof installInsideLevels>;
  const exteriorSelections: ReturnType<typeof createCadExteriorSelection>[] = [];
  const facingRanges: NonNullable<ReturnType<typeof installCadFacingRanges>>[] = [];
  const nearFacing = options.nearFacingRanges ??
    cadNearPlanesRequested(typeof window === "undefined" ? undefined : window.location);
  const packedRanges: ReturnType<typeof registerPackedCadSources>[] = [];
  const roots = new Set<TransformNode>();
  const stats = { buildings: 0, meshes: 0, materials: 0 };
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    transfer.abort();
    options.signal?.removeEventListener("abort", dispose);
    scene.onDisposeObservable.remove(sceneObserver);
    dispatch.clear();
    dorms?.dispose();
    dorms = undefined;
    template = undefined;
    insideLevels?.dispose();
    for (const ranges of facingRanges) ranges.dispose();
    facingRanges.length = 0;
    for (const ranges of packedRanges) ranges.dispose();
    packedRanges.length = 0;
    for (const interior of interiors) interior.dispose();
    interiors.length = 0;
    exteriorSelections.length = 0;
    for (const renderer of doors) renderer.dispose();
    doors.length = 0;
    for (const container of containers) container.dispose();
    for (const pivot of pivots) if (!pivot.isDisposed()) pivot.dispose(false, false);
    disposeEmptyWorldAssetRoots(roots);
    containers.length = pivots.length = 0;
    roots.clear();
  };
  const sceneObserver = scene.onDisposeObservable.add(dispose);
  options.signal?.addEventListener("abort", dispose, { once: true });
  const assertActive = () => {
    if (disposed || scene.isDisposed || options.signal?.aborted)
      throw new Error("Načítání CAD budov bylo zrušeno.");
  };
  const load = options.loadContainer ?? LoadAssetContainerAsync;
  const addContainer = (container: AssetContainer, asset: CadBuildingAsset,
    renderSha256: string, geometry: ReturnType<typeof inspectCadContainer>, distant = false) => {
    const pivot = new TransformNode(`cad-building:${asset.id}${distant ? ":budget-exterior" : ""}`, scene);
    pivots.push(pivot);
    const { x, y, z } = asset.placement.translation;
    pivot.position.set(x, y, z);
    pivot.rotation.y = asset.placement.yaw;
    pivot.setEnabled(!distant);
    // Keep the native glTF hierarchy and local transforms intact. In an RH
    // scene these are the same local coordinates as the collision export.
    container.addAllToScene();
    for (const node of geometry.importedRoots) node.parent = pivot;
    const root = getWorldAssetRoot(scene, asset.identity, asset.placement.translation);
    roots.add(root);
    attachWorldAssetNode(pivot, root);
    for (const mesh of geometry.meshes) {
      mesh.receiveShadows = true;
      mesh.isPickable = false;
      mesh.metadata = {
        ...mesh.metadata,
        cadBuilding: asset.id,
        assetKey: asset.identity.key,
        sourceId: asset.identity.sourceId,
        sourceGlbSha256: asset.glbSha256,
        renderGlbSha256: renderSha256,
        shadowCaster: true,
        ...(distant ? { cadRenderLod: "budget-exterior" } : {}),
      };
      mesh.computeWorldMatrix(true);
    }
    for (const material of container.materials) {
      material.metadata = {
        ...material.metadata,
        sourcePack: "cad-buildings",
        buildingId: asset.id,
        sourceGlbSha256: asset.glbSha256,
        renderGlbSha256: renderSha256,
      };
      configureCadWindowGlass(material);
    }
    return { pivot, root };
  };
  try {
    assertActive();
    for (const asset of assets) {
      if (isDormCopy(asset)) continue;
      const copying = asset.id === "b06" && copies.length > 0;
      let shell: readonly AbstractMesh[] | undefined;
      const released = asset.id === "b06" && asset.glbSha256 === geometryRelease.b06.sourceSha256
        ? geometryRelease.b06 : undefined;
      const repair = surfaceRepair[asset.id as keyof typeof surfaceRepair];
      // The repair baked from the released B6 geometry also records its
      // original CAD identity so it can replace that model directly.
      const original = repair?.nativeSha256 === asset.glbSha256 ? repair : released;
      // The compact branch owns independent index prefixes for each floor.
      const compact = (options.compactCad || copying) && asset.site && asset.model?.floors && repair?.sha256 === original?.sha256;
      const packed = !compact && !options.loadContainer && asset.id === "b06" &&
        original?.sha256 === sharedGeometry.b06.sourceSha256 && canLoadPackedCad(scene)
        ? sharedGeometry.b06 : undefined;
      const render = packed ?? original;
      const renderUrl = render ? `${render.url}?v=${render.sha256}` : asset.url;
      const pin = options.exteriorLods?.get(asset.id) ?? (copying ? defaultCadExteriorLods.get(asset.id) : undefined);
      const url = pin ? `/cad-budget/v1/${asset.id}.glb?v=${pin.sha256}` : "";
      let pending: ReturnType<typeof readCadExterior> | undefined;
      let container: AssetContainer;
      if (!render || options.loadContainer) {
        container = await load(renderUrl, scene);
      } else if (packed) {
        container = await loadPackedRender(scene, renderUrl, render, packed.sourceSha256, transfer.signal);
      } else {
        const bytes = await readCadAsset(renderUrl, render, transfer.signal);
        assertActive();
        // At most the smaller exterior of this very building may overlap
        // import. The two large buildings still load one at a time.
        if (pin && pin.bytes <= 8 * 1024 * 1024 && isVersionedCad(url, pin))
          pending = readCadExterior(url, pin, transfer.signal);
        container = await importVerifiedRender(scene, renderUrl, bytes);
      }
      if (disposed || scene.isDisposed || options.signal?.aborted) {
        container.dispose();
        assertActive();
      }
      containers.push(container);
      const geometry = inspectCadContainer(container, asset);
      const { meshes } = geometry;
      const { pivot, root } = addContainer(container, asset, render?.sha256 ?? asset.glbSha256, geometry);
      if (pin) {
        let proxy: AssetContainer | undefined;
        let proxyGeometry: ReturnType<typeof inspectCadContainer> | undefined;
        try {
          if (options.loadContainer) {
            proxy = await load(url, scene);
          } else {
            const result = await (pending ?? readCadExterior(url, pin, transfer.signal));
            if (!result.ok) throw result.error;
            assertActive();
            proxy = await importVerifiedRender(scene, url, result.buffer);
          }
          assertActive();
          proxyGeometry = inspectCadContainer(proxy, asset);
          const triangles = proxyGeometry.meshes.reduce((sum, mesh) => sum + mesh.getTotalIndices() / 3, 0);
          if (triangles !== pin.triangles)
            throw new Error(`Vzdálená CAD varianta ${asset.id} má ${triangles} místo ${pin.triangles} trojúhelníků.`);
        } catch (error) {
          proxy?.dispose();
          proxy = undefined;
          assertActive();
          console.warn(`Vzdálená CAD varianta ${asset.id} není dostupná.`, error);
        }
        if (proxy && proxyGeometry) {
          containers.push(proxy);
          const distant = addContainer(proxy, asset, pin.sha256, proxyGeometry, true);
          if (copying) shell = proxyGeometry.meshes;
          if (pin.sha256 === defaultCadExteriorLods.get(asset.id)?.sha256) {
            const ranges = installCadFacingRanges(scene, distant.pivot, proxyGeometry.meshes);
            if (ranges) facingRanges.push(ranges);
          }
          exteriorSelections.push(createCadExteriorSelection(
            scene, root, pivot, distant.pivot, meshes, proxyGeometry.meshes, pin.minimumDistanceMetres,
          ));
        }
      }
      const definitions = asset.model?.interactiveDoors ?? [];
      const zones = asset.site ? cadEntryZones(asset.site, definitions) : [];
      let renderer: ReturnType<typeof createCadDoorRenderer> | undefined;
      if (definitions.length) {
        renderer = createCadDoorRenderer(scene, pivot, meshes, definitions,
          asset.site ? door => cadDoorVisibilityGroup(zones, door) : undefined);
        doors.push(renderer);
      }
      let interior: ReturnType<typeof createCadInteriorVisibility> | undefined;
      if (asset.site) {
        const budget = compact && original && asset.model?.floors
          ? createCadGeometryBudget(asset.site, original.sha256, meshes, asset.model.floors)
          : undefined;
        interior = createCadInteriorVisibility(
          pivot, meshes, asset.site, asset.placement, zones, renderer?.meshes ?? [], options.partitionB6Interior, budget,
        );
        interiors.push(interior);
        if (copying && budget && renderer)
          template = {asset,meshes,exterior:shell,budget,interior,doors:renderer};
        if (budget && !nearFacing && asset.id === "b06" && asset.model?.floors && framePriority(scene))
          insideLevels = installInsideLevels(pivot, meshes, asset.model.floors);
        if (nearFacing && budget && pin && pin.sha256 === defaultCadExteriorLods.get(asset.id)?.sha256) {
          const ranges = installCadFacingRanges(scene, pivot, meshes, budget);
          if (ranges) facingRanges.push(ranges);
        }
      }
      if (renderer) dispatch.register(definitions,changes=>{
        renderer.setStates(changes);
        interior?.setDoorStates(changes);
      });
      if (packed) packedRanges.push(registerPackedCadSources(scene, meshes));
      assertActive();
      stats.buildings++;
      stats.meshes += meshes.length;
      stats.materials += container.materials.length;
    }
    if (copies.length) {
      if (!template) throw new Error("Pro kopie kolejí chybí úplná zdrojová B6.");
      const refine = !nearFacing && !options.loadContainer && options.partitionB6Interior === true &&
        framePriority(scene) && nativeDormBoundsRequested(globalThis.location);
      dorms = createDormRenderer(scene,template,copies,dispatch,refine);
      stats.buildings += copies.length;
      stats.meshes += dorms.meshes;
      assertActive();
    }
    return {
      stats, dispose, visibility: [...interiors.map(interior => interior.stats), ...(dorms?.visibility ?? [])],
      updateVisibility(camera, preparing = false) {
        for (const ranges of facingRanges) ranges.restoreInterrupted();
        for (const interior of interiors) {
          const space = interior.update(camera);
          if (insideLevels && (space || insideLevels.attached) && interior.stats.buildingId === "b06")
            insideLevels.update(camera, space, preparing);
        }
        for (const selectExterior of exteriorSelections) selectExterior(camera, preparing);
        dorms?.update(camera, preparing);
      },
      setDoorStates(states) {
        if (disposed) return;
        for (const ranges of facingRanges) ranges.restoreInterrupted();
        dispatch.apply(states);
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
