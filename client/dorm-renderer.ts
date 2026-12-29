import type { Scene } from "@babylonjs/core/scene";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { CadPoint3 } from "../shared/cad-building-geometry";
import { CAD_DOOR_INTERACTION_RANGE, type CadDoorDefinition, type CadDoorState } from "../shared/cad-doors";
import type { CadBuildingAsset } from "./cad-buildings";
import { createCadDoorReplica, type CadDoorRenderer } from "./cad-doors";
import { copyCadGeometryBudget, type CadGeometryBudget } from "./cad-geometry-budget";
import { CAD_ENTRY_DEPTH, cadMeshRole, type createCadInteriorVisibility } from "./cad-interior-visibility";
import { installInsideLevels } from "./inside-levels";
import { framePriority } from "./frame-priority";
import { invalidateShadowPlacement } from "./shadow-candidates";
import { attachWorldAssetNode, disposeEmptyWorldAssetRoots, getWorldAssetRoot } from "./world-asset-identity";

type Change = Pick<CadDoorState, "id" | "open">;
type Interior = ReturnType<typeof createCadInteriorVisibility>;
type Sink = (changes: readonly Change[]) => void;
type Binding = { id: string; open: boolean | undefined; sink: Sink; revision: number };

/** Vstup může být úplná verze nebo jen změny. Nejdřív ověřit celý seznam,
 * potom předat každé budově jen změněné dveře v souřadnicích jejího modelu. */
export class CadDoorDispatch {
  private readonly bindings = new Map<string, Binding>();
  private revision = 0;

  register(definitions: readonly CadDoorDefinition[], sink: Sink, template = false) {
    for (const door of definitions) {
      if (this.bindings.has(door.id)) throw new Error("Duplicitní dveře CAD " + door.id);
      const id = template ? "b06:" + door.sourceDoorId : door.id;
      this.bindings.set(door.id, { id, open: false, sink, revision: 0 });
    }
  }

  apply(states: readonly Change[]) {
    if (!this.bindings.size) return;
    const revision = ++this.revision;
    const updates = new Map<Sink, Change[]>();
    const changed = new Map<Binding, boolean>();
    for (const state of states) {
      const door = this.bindings.get(state?.id);
      if (!door || door.revision === revision || typeof state.open !== "boolean")
        throw new Error("CAD door renderer: unknown/duplicate/invalid door state");
      door.revision = revision;
      if (state.open === door.open) continue;
      let changes = updates.get(door.sink);
      if (!changes) updates.set(door.sink, (changes = []));
      changes.push({ id: door.id, open: state.open });
      changed.set(door, state.open);
    }
    // Při chybě mohl příjemce provést i jen část vlastní dávky. Neznámý
    // stav musí příští zpráva doručit i při návratu k původní hodnotě.
    let complete = false;
    try {
      for (const [sink, changes] of updates) sink(changes);
      complete = true;
    } finally {
      for (const [door, open] of changed) door.open = complete ? open : undefined;
    }
  }

  clear() {
    this.bindings.clear();
  }
}

export type DormSource = {
  asset: CadBuildingAsset;
  meshes: readonly AbstractMesh[];
  exterior?: readonly AbstractMesh[];
  budget: CadGeometryBudget;
  doors: CadDoorRenderer;
  interior: Interior;
};

type Block = {
  asset: CadBuildingAsset;
  anchor: TransformNode;
  shell: TransformNode;
  open: Set<string>;
  stats: Interior["stats"];
  cos: number;
  sin: number;
};

export function isDormCopy(asset: CadBuildingAsset) {
  return /^b(?:0[2-5789]|10)$/.test(asset.id) && asset.block !== undefined;
}

function checkReplica(source: DormSource, copy: CadBuildingAsset, originals: Map<string, CadDoorDefinition>) {
  const { x, y, z } = copy.placement.translation;
  const doors = copy.model?.interactiveDoors;
  if (
    copy.site?.id !== copy.id ||
    copy.id !== "b" + String(copy.block).padStart(2, "0") ||
    ![x, y, z, copy.placement.yaw].every(Number.isFinite) ||
    !doors ||
    doors.length !== originals.size ||
    copy.glbSha256 !== source.asset.glbSha256 ||
    copy.sourceRecipeSha256 !== source.asset.sourceRecipeSha256 ||
    copy.url !== source.asset.url ||
    copy.identity.key === source.asset.identity.key
  )
    throw new Error("Kopie nemá očekávanou vazbu na B6: " + copy.id);
  for (const door of doors) {
    const original = originals.get(door.sourceDoorId);
    if (
      !original ||
      door.buildingId !== copy.id ||
      door.id !== copy.id + ":" + door.sourceDoorId ||
      door.floor !== original.floor ||
      door.renderPartIds.length !== original.renderPartIds.length ||
      door.renderPartIds.some((part, i) => part !== original.renderPartIds[i])
    )
      throw new Error("Dveře nemají původní díly B6: " + door.id);
  }
  return doors;
}

/** Geometrie obou připnutých GLB je již v místní soustavě B6. Zdrojová
 * hierarchie glTF nese roli i podlaží na předkovi vícemateriálových dílů. */
function extrasOf(mesh: AbstractMesh) {
  for (let node: typeof mesh.parent = mesh; node; node = node.parent) {
    const extras = node.metadata?.gltf?.extras;
    if (extras?.role || extras?.doorId || extras?.sourceDoor) return extras;
  }
}

// Zadní klubový nápis patří B6. Jeho skutečné kolizní zábradlí zachováme.
function originalOnly(mesh: AbstractMesh) {
  const { role, doorId, sourceDoor } = extrasOf(mesh) ?? {};
  return doorId || sourceDoor || role === "venue-sign-board" || role === "venue-sign-lettering";
}

// Only this verified source layout. The ivory facade is the first user of a
// pipeline shared with indoor fabric. Keep its original submission timing.
const verifiedB6 = "a94cc77ff20d7a4777508aa943f5ca01248dc115533905fb60e586f5df8119d7";
function nativeBoundsParts(source: DormSource) {
  const fixed = source.meshes.filter(mesh => !originalOnly(mesh));
  if (fixed.length !== 416 || fixed.some(mesh =>
    mesh.metadata?.renderGlbSha256 !== verifiedB6 || mesh.metadata?.cadEntrySlice ||
    mesh.metadata?.cadDoorBatch || !mesh.material ||
    mesh.cullingStrategy !== Mesh.CULLINGSTRATEGY_BOUNDINGSPHERE_ONLY)) return;
  const parts = fixed.filter(mesh => mesh.material!.name !== "B6 / b6_facade_ivory");
  return parts.length === 394 ? parts : undefined;
}

function duplicate(source: AbstractMesh, parent: TransformNode) {
  if (
    !(source instanceof Mesh) ||
    !source.geometry ||
    source.hasInstances ||
    source.hasThinInstances ||
    source.skeleton ||
    source.morphTargetManager ||
    !source.material
  )
    throw new Error("Nepodporovaný díl kopie B6: " + source.name);
  const mesh = new Mesh(source.name, parent.getScene());
  mesh.parent = parent;
  source.geometry.applyToMesh(mesh);
  mesh.releaseSubMeshes();
  for (const sub of source.subMeshes) sub.clone(mesh, mesh);
  mesh.sideOrientation = source.sideOrientation;
  mesh.useVertexColors = source.useVertexColors;
  mesh.hasVertexAlpha = source.hasVertexAlpha;
  mesh.isVisible = source.isVisible;
  mesh.visibility = source.visibility;
  mesh.layerMask = source.layerMask;
  mesh.renderingGroupId = source.renderingGroupId;
  mesh.applyFog = source.applyFog;
  mesh.material = source.material;
  mesh.isPickable = false;
  mesh.receiveShadows = source.receiveShadows;
  mesh.setEnabled(source.isEnabled(false));
  mesh.metadata = {
    ...source.metadata,
    cadSourceBuilding: "b06",
    cadSourceName: source.name,
    gltf: { ...source.metadata.gltf, extras: extrasOf(source) },
  };
  return mesh;
}

function setOwner(mesh: Mesh, asset: CadBuildingAsset) {
  const tag = mesh.metadata;
  tag.cadSourceBuilding = "b06";
  tag.cadSourceName ??= mesh.name;
  tag.cadBuilding = asset.id;
  tag.assetKey = asset.identity.key;
  tag.sourceId = asset.identity.sourceId;
  mesh.name = asset.id + ":" + tag.cadSourceName.replace(/^b06:/, "");
  mesh.id = mesh.name;
  if (!tag.cadDoorBatch && !tag.cadEntryDoors) return;
  const id = (value: string) => asset.id + value.slice(3);
  if (tag.cadEntryDoors) tag.cadEntryDoors = tag.cadEntryDoors.map(id);
  if (tag.cadDoorBatch) {
    tag.cadDoorIds = tag.cadDoorIds.map(id);
    tag.cadDoorRanges = tag.cadDoorRanges.map((range: { id: string }) => ({ ...range, id: id(range.id) }));
    if (tag.cadVisibilityGroup && tag.cadVisibilityGroup !== "exterior")
      tag.cadVisibilityGroup = tag.cadVisibilityGroup.split("|").map(id).join("|");
  }
}

// Okolí celého půdorysu včetně vystupujících schodišť. Přepnutí před
// dosahem interakce, návrat o několik metrů dál brání blikání na mezi LOD.
const approach = CAD_ENTRY_DEPTH;
const retreat = approach + CAD_DOOR_INTERACTION_RANGE;

export function createDormRenderer(
  scene: Scene,
  source: DormSource,
  assets: readonly CadBuildingAsset[],
  dispatch: CadDoorDispatch,
  refineNativeBounds = false,
) {
  const { asset, doors, interior } = source;
  const originals = new Map(asset.model!.interactiveDoors!.map((door) => [door.sourceDoorId, door]));
  const blocks: Block[] = [];
  const roots = new Set<TransformNode>();
  const anchors: TransformNode[] = [];
  const replicas: CadDoorRenderer[] = [];
  const nativePieces = refineNativeBounds ? nativeBoundsParts(source) : undefined;
  const nativeStats = nativePieces ? Object.assign(interior.stats, { nativeBounds: 0 }) : undefined;
  function setNativeBounds(active: boolean) {
    if (!nativePieces || !nativeStats || (nativeStats.nativeBounds > 0) === active) return;
    const strategy = active ? Mesh.CULLINGSTRATEGY_STANDARD : Mesh.CULLINGSTRATEGY_BOUNDINGSPHERE_ONLY;
    for (const mesh of nativePieces) mesh.cullingStrategy = strategy;
    nativeStats.nativeBounds = active ? nativePieces.length : 0;
  }
  const detail = new TransformNode("cad-building:dorm-detail", scene);
  detail.setEnabled(false);
  let active: Block | undefined;
  let levels: ReturnType<typeof installInsideLevels>;
  let visibility: ReturnType<Interior["replica"]> | undefined;
  let disposed = false;

  function dispose() {
    if (disposed) return;
    disposed = true;
    setNativeBounds(false);
    if (nativePieces) nativePieces.length = 0;
    levels?.dispose();
    visibility?.dispose();
    for (const renderer of replicas) renderer.dispose();
    detail.dispose(false, false);
    for (const anchor of anchors) anchor.dispose(false, false);
    disposeEmptyWorldAssetRoots(roots);
    blocks.length = replicas.length = anchors.length = 0;
    active = undefined;
    roots.clear();
  }

  try {
    const copies = new Map<AbstractMesh, Mesh>();
    const leaves = createCadDoorReplica(doors, detail);
    replicas.push(leaves);
    doors.meshes.forEach((mesh, i) => copies.set(mesh, leaves.meshes[i]));
    const resolve = (mesh: AbstractMesh) => {
      let copy = copies.get(mesh);
      if (!copy) {
        copy = duplicate(mesh, detail);
        copies.set(mesh, copy);
      }
      return copy;
    };
    const pieces: Mesh[] = [];
    for (const mesh of source.meshes) {
      if (originalOnly(mesh)) continue;
      // Static copies already use both sphere and box, independent of the trial.
      const fixed = resolve(mesh);
      fixed.cullingStrategy = Mesh.CULLINGSTRATEGY_STANDARD;
      pieces.push(fixed);
    }
    const floors = asset.model!.floors!;
    const budget = copyCadGeometryBudget(source.budget, floors, resolve);
    const local = (visibility = interior.replica(resolve, budget));
    const contents = [...copies.values()];
    copies.clear();
    if (framePriority(scene)) levels = installInsideLevels(detail, pieces, floors);

    const closedOutside = source.exterior?.filter((mesh) => !originalOnly(mesh));
    // Pokud není vzdálený GLB dostupný, ponechat skutečný vnější výběr
    // připravený na plném zdroji. Nezůstane prázdný dům bez kolizního protějšku.
    const shellParts =
      closedOutside ??
      source.meshes.filter(
        (mesh) =>
          mesh.isEnabled(false) && !originalOnly(mesh) && !cadMeshRole(mesh).startsWith("interior-"),
      );

    const detailOpen = new Set<string>();
    let interrupted: Set<string> | undefined;
    let repairs: Map<Block, { entrance: CadDoorRenderer; ids: Set<string> }> | undefined;
    const applyDetail = (changes: readonly Change[]) => {
      if (!changes.length) return;
      try {
        leaves.setStates(changes);
        local.setDoorStates(changes);
      } catch (error) {
        // Detail může být před doručením opravy přiřazen jinému domu.
        interrupted ??= new Set();
        for (const s of changes) interrupted.add(s.id);
        throw error;
      }
      for (const s of changes) {
        interrupted?.delete(s.id);
        if (s.open) detailOpen.add(s.id);
        else detailOpen.delete(s.id);
      }
      if (active) Object.assign(active.stats, local.stats, { buildingId: active.asset.id });
    };
    for (const copy of assets) {
      const definitions = checkReplica(source, copy, originals);
      const root = getWorldAssetRoot(scene, copy.identity, copy.placement.translation);
      if (roots.has(root)) throw new Error("Duplicitní umístění koleje " + copy.id);
      roots.add(root);
      const anchor = new TransformNode("cad-building:" + copy.id, scene);
      anchors.push(anchor);
      const { x, y, z } = copy.placement.translation;
      anchor.position.set(x, y, z);
      anchor.rotation.y = copy.placement.yaw;
      attachWorldAssetNode(anchor, root);
      const shell = new TransformNode(anchor.name + ":exterior", scene);
      shell.parent = anchor;
      for (const part of shellParts) setOwner(duplicate(part, shell), copy);
      const entrance = createCadDoorReplica(doors, shell, true);
      replicas.push(entrance);
      for (const mesh of entrance.meshes) {
        mesh.metadata.cadSourceName = "exterior:" + mesh.name;
        setOwner(mesh, copy);
      }
      const block: Block = {
        asset: copy,
        anchor,
        shell,
        open: new Set(),
        stats: { ...local.stats, buildingId: copy.id },
        cos: Math.cos(copy.placement.yaw),
        sin: Math.sin(copy.placement.yaw),
      };
      blocks.push(block);
      dispatch.register(
        definitions,
        (changes) => {
          try {
            entrance.setStates(changes);
            if (active === block) applyDetail(changes);
          } catch (error) {
            // Ani vypnutý plášť se po přesunu nesmí ukázat s polovinou
            // křídla. Potvrzený stav ponecháme až do úspěchu obou zápisů.
            repairs ??= new Map();
            const repair = repairs.get(block) ?? { entrance, ids: new Set<string>() };
            for (const s of changes) repair.ids.add(s.id);
            repairs.set(block, repair);
            throw error;
          }
          for (const s of changes) {
            if (s.open) block.open.add(s.id);
            else block.open.delete(s.id);
          }
        },
        true,
      );
    }

    let minX = Infinity,
      minZ = Infinity,
      maxX = -Infinity,
      maxZ = -Infinity;
    for (const { bounds } of asset.site!.supportSurfaces) {
      minX = Math.min(minX, bounds.minX);
      minZ = Math.min(minZ, bounds.minZ);
      maxX = Math.max(maxX, bounds.maxX);
      maxZ = Math.max(maxZ, bounds.maxZ);
    }
    function choose(eye: CadPoint3) {
      let nearest: Block | undefined,
        distance = Infinity;
      for (const block of blocks) {
        const {
          cos,
          sin,
          asset: {
            placement: { translation },
          },
        } = block;
        const x = eye.x - translation.x,
          z = eye.z - translation.z;
        const u = x * cos - z * sin,
          v = x * sin + z * cos;
        const dx = Math.max(0, minX - u, u - maxX),
          dz = Math.max(0, minZ - v, v - maxZ);
        const d = dx * dx + dz * dz;
        const limit = block === active ? retreat : approach;
        if (d <= limit * limit && d < distance) {
          nearest = block;
          distance = d;
        }
      }
      return nearest;
    }
    function transfer(next: Block | undefined) {
      invalidateShadowPlacement(scene);
      detail.setEnabled(false);
      if (active) {
        active.shell.setEnabled(true);
        active.stats.inside = false;
        active.stats.enabledMeshes = active.stats.enabledPotentialTriangles = 0;
      }
      active = next;
      detail.parent = next?.anchor ?? null;
      // Babylon může při druhém výběru ve stejném renderId vrátit dřívější
      // matici dítěte i po změně rodiče. Zneplatnit jen při přesunu detailu.
      if (levels) levels.relocate();
      else detail.computeWorldMatrix(true);
      if (!next) return;
      for (const mesh of contents) {
        mesh.markAsDirty();
        setOwner(mesh, next.asset);
      }
      const changes: Change[] = [];
      if (interrupted) {
        for (const id of interrupted) {
          if (detailOpen.has(id) === next.open.has(id)) changes.push({id, open: next.open.has(id)});
        }
      }
      for (const id of detailOpen) if (!next.open.has(id)) changes.push({ id, open: false });
      for (const id of next.open) if (!detailOpen.has(id)) changes.push({ id, open: true });
      try {
        applyDetail(changes);
      } catch (error) {
        active = undefined;
        throw error;
      }
      next.shell.setEnabled(false);
      detail.setEnabled(true);
    }
    return {
      dispose,
      visibility: blocks.map((block) => block.stats),
      meshes: contents.length + blocks.reduce((n, block) => n + block.shell.getChildMeshes().length, 0),
      update(eye: CadPoint3, preparing: boolean) {
        if (disposed) return;
        // Keep the original shader coverage through every quality preparation.
        if (nativePieces) setNativeBounds(!preparing);
        if (repairs) {
          for (const [block, { entrance, ids }] of repairs) {
            const states = Array.from(ids, (id) => ({ id, open: block.open.has(id) }));
            entrance.setStates(states);
            if (active === block) applyDetail(states);
          }
          repairs = undefined;
        }
        const next = choose(eye);
        if (next !== active) transfer(next);
        if (!next) return;
        const space = local.update(eye, next.asset.placement);
        if (levels && (space || levels.attached)) levels.update(eye, space, preparing);
        if (
          next.stats.inside !== local.stats.inside ||
          next.stats.enabledMeshes !== local.stats.enabledMeshes ||
          next.stats.enabledPotentialTriangles !== local.stats.enabledPotentialTriangles
        )
          Object.assign(next.stats, local.stats, { buildingId: next.asset.id });
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
