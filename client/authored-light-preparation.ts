import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { InstancedMesh } from "@babylonjs/core/Meshes/instancedMesh";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial";
import type { Material } from "@babylonjs/core/Materials/material";
import type { Scene } from "@babylonjs/core/scene";
import { framePriority } from "./frame-priority";

type Spawn = { x: number; z: number };

function roadLines(node: AbstractMesh, material: Material | null) {
  return node.metadata?.roadPaint === true && material instanceof PBRMaterial && !material.albedoTexture;
}

// During the first turn the eye orbits the player. Cover that swept area
// without moving the real camera or changing any LOD or light selection.
function spawnReceiver(node: AbstractMesh, spawn: Spawn, radius: number, pass: number) {
  const tag = node.metadata;
  if (!(tag?.sourcePack || tag?.roadPaint || tag?.templateBlock || tag?.sourceTreeModel)) return false;
  if (node.infiniteDistance || node.skeleton || node.morphTargetManager || node.bakedVertexAnimationManager) return false;
  // The mapped road stripes are one opaque batch with long cells. Unlike
  // sourcePack, the live NearView leaves it to Babylon's frustum test.
  if (tag.roadPaint && roadLines(node, node.getMaterialForRenderPass(pass) ?? node.material)) return true;
  // The environment can move receivers in this same render ID. A normal
  // compute would reuse the preceding bounds until the next render.
  node.computeWorldMatrix(!node.isSynchronized());
  const box = node.getBoundingInfo().boundingBox;
  const dx = Math.max(0, box.minimumWorld.x - spawn.x, spawn.x - box.maximumWorld.x);
  const dz = Math.max(0, box.minimumWorld.z - spawn.z, spawn.z - box.maximumWorld.z);
  return dx * dx + dz * dz <= radius * radius;
}

// The distant and indoor CAD owners are mutually exclusive. Share their
// actual buffers with a temporary draw instead of enabling a hidden parent.
// The fir uses a real instance so the shader sees the prototype's layout.
function nightSamples(scene: Scene, samples: AbstractMesh[]) {
  const seen = new Set<string>();
  const count = scene.meshes.length;
  for (let i = 0; i < count; i++) {
    const node = scene.meshes[i], tag = node.metadata;
    if (!(tag?.cadBuilding === "b06" || tag?.treeRole === "foliage") || node.isDisposed()) continue;
    const source = node instanceof InstancedMesh ? node.sourceMesh : node;
    if (!(source instanceof Mesh) || !source.geometry || source.skeleton || source.hasThinInstances ||
        source.morphTargetManager || source.bakedVertexAnimationManager || source.isUnIndexed ||
        source.getTotalIndices() < 3) continue;
    const material = source.material;
    if (!(material instanceof PBRMaterial)) continue;
    const fir = node instanceof InstancedMesh && tag.treeRole === "foliage" &&
      material.metadata?.materialKey === "fir_tree_01";
    const cad = node === source && tag.cadBuilding === "b06" && material.metadata?.buildingId === "b06" &&
      (material.name === "B6 / b6_facade_ivory" || material.name === "B6 / b6_ceramic");
    if (!cad && !fir) continue;
    const key = [material.uniqueId, source.geometry.getIndexBuffer()?.is32Bits, source.sideOrientation,
      source.getVerticesDataKinds().join(","), source.nonUniformScaling].join("/");
    if (seen.has(key)) continue;
    seen.add(key);
    const sample = fir ? source.createInstance("night preparation") : new Mesh("night preparation", scene);
    samples.push(sample);
    if (sample instanceof Mesh) {
      source.geometry.applyToMesh(sample);
      sample.material = material;
      sample.sideOrientation = source.sideOrientation;
      sample.receiveShadows = source.receiveShadows;
      sample.useVertexColors = source.useVertexColors;
      // Only a private submesh range changes. No index or vertex data is copied.
      sample.subMeshes[0].indexCount = 3;
    }
    sample.metadata = { nightPreparation: true, shadowCaster: false };
    sample.isPickable = false;
    sample.hasVertexAlpha = source.hasVertexAlpha;
    sample.freezeWorldMatrix(node.computeWorldMatrix(true).clone());
    sample.alwaysSelectAsActiveMesh = true;
  }
}

/** Temporary main-pass visibility of selected authored receivers.
 * The spawn pass shares real buffers and restores all borrowed flags. */
export class AuthoredLightPreparation {
  private generation = 0;
  private disposed = false;
  private stop?: () => void;
  readonly selection = { selected: 0, unsupported: 0, nightSamples: 0 };

  constructor(private readonly scene: Scene) {}

  static supportsSpawn(scene: Scene) {
    return framePriority(scene);
  }

  beginSpawn(position: Spawn): () => void {
    return this.select(false, position);
  }

  begin(driveView = false): () => void {
    return this.select(driveView);
  }

  private select(driveView: boolean, spawn?: Spawn): () => void {
    this.stop?.();
    if (this.disposed || this.scene.isDisposed) return () => {};
    const generation = ++this.generation;
    const changed: AbstractMesh[] = [];
    const samples: AbstractMesh[] = [];
    const release = () => {
      if (this.generation !== generation) return;
      this.generation++;
      this.stop = undefined;
      let hasError = false, failure: unknown;
      for (const sample of samples.splice(0).reverse()) {
        try { if (!sample.isDisposed()) sample.dispose(false, false); }
        catch (error) { if (!hasError) { hasError = true; failure = error; } }
      }
      for (const mesh of changed.splice(0)) {
        try {
          // A later external false write wins. A true flag present before this
          // lease was never changed or added to this list in the first place.
          if (!mesh.isDisposed() && mesh.alwaysSelectAsActiveMesh === true)
            mesh.alwaysSelectAsActiveMesh = false;
        } catch (error) { if (!hasError) { hasError = true; failure = error; } }
      }
      if (hasError) throw failure;
    };
    this.stop = release;
    this.selection.selected = this.selection.unsupported = this.selection.nightSamples = 0;
    const seen = new Map<Material, Set<string>>();
    const roadMaterials = new Set<Material>();
    // The parking approach exposes the shop frame outside the spawn orbit.
    // Borrow the live near mesh only for the zero-street-light vehicle pass.
    const prepareShopFrame = driveView && AuthoredLightPreparation.supportsSpawn(this.scene);
    const include = (mesh: AbstractMesh) => {
      this.selection.selected++;
      if (!mesh.alwaysSelectAsActiveMesh) {
        changed.push(mesh);
        mesh.alwaysSelectAsActiveMesh = true;
      }
    };
    const camera = this.scene.activeCamera;
    const pass = camera?.renderPassId ?? this.scene.getEngine().currentRenderPassId;
    const radius = spawn && camera
      ? camera.maxZ + Math.hypot(camera.position.x - spawn.x, camera.position.z - spawn.z)
      : 0;
    try {
      for (const node of this.scene.meshes) {
        const pack = node.metadata?.sourcePack;
        const road = driveView && (node.metadata?.roadPaint === true ||
          node.parent?.metadata?.roadSign === true || pack === "landmark-reality" || pack === "campus-exterior");
        if (!spawn && !road && pack !== "architecture-reality" && pack !== "outdoor-artifacts") continue;
        if (node.isDisposed() || !node.isEnabled() || !node.isVisible || node.visibility <= 0) continue;
        // alwaysSelect bypasses frustum culling only, not these actual draw gates.
        if (node.scaling.hasAZeroComponent || (camera && !(node.layerMask & camera.layerMask))) continue;
        if (spawn) {
          if (radius > 0 && spawnReceiver(node, spawn, radius, pass)) include(node);
          continue;
        }
        const source = node instanceof InstancedMesh ? node.sourceMesh : node;
        const material = source.getMaterialForRenderPass(pass) ?? source.material;
        if (road) {
          // Use the real mesh/instance, so Babylon sees the actual instance buffers,
          // depth bias and shadow textures during its normal pipeline cache miss.
          if (!(material instanceof PBRMaterial) || roadMaterials.has(material) ||
              !(source instanceof Mesh) || !source.geometry || source.skeleton || source.morphTargetManager ||
              source.bakedVertexAnimationManager || source.hasThinInstances) continue;
          if (node instanceof InstancedMesh ? node.parent?.metadata?.roadSign !== true :
              !(roadLines(node, material) ||
                pack === "landmark-reality" && material.metadata?.landmarkGlass ||
                pack === "campus-exterior" && material.bumpTexture && material.zOffset === -3)) continue;
          roadMaterials.add(material);
          include(node);
          continue;
        }
        if (pack === "architecture-reality") {
          if (!(material instanceof StandardMaterial)) continue;
          const shopFrame = prepareShopFrame && node.metadata.assetKey === "building:osm:way:7645350" &&
            node.metadata.lod === "near" && material.name === "reality entrance galvanized frame";
          if (material.metadata?.exteriorOnlyGlass !== true && !shopFrame) continue;
        } else if (!(material instanceof PBRMaterial) || material.metadata?.sourcePack !== "outdoor-artifacts") continue;
        if (!(node instanceof Mesh) || node.getClassName() !== "Mesh" || !node.geometry ||
            node.skeleton || node.morphTargetManager || node.bakedVertexAnimationManager ||
            node.hasThinInstances || node.instances.length) {
          this.selection.unsupported++; continue;
        }
        const attributes = node.getVerticesDataKinds().sort().map(kind => {
          const buffer = node.getVertexBuffer(kind)!;
          return [kind, buffer.getSize(), buffer.type, buffer.normalized, buffer.byteStride, buffer.byteOffset, buffer.getInstanceDivisor()];
        });
        if (attributes.some(attribute => attribute[6] !== 0)) {
          this.selection.unsupported++; continue;
        }
        const layout = JSON.stringify([attributes, node.receiveShadows, node.useVertexColors, node.hasVertexAlpha,
          node.applyFog, node.sideOrientation, node.nonUniformScaling, node.visibility, node.isUnIndexed,
          node.getWorldMatrix().determinant() < 0, node.geometry.getIndexBuffer()?.is32Bits ?? false,
          // Conservative identity/order coverage: equal material and buffers do
          // not imply equal shader slots when light membership differs by mesh.
          node.lightSources.map(light => light.uniqueId)]);
        let layouts = seen.get(material);
        if (!layouts) { layouts = new Set(); seen.set(material, layouts); }
        if (layouts.has(layout)) continue;
        layouts.add(layout);
        include(node);
      }
      if (spawn && AuthoredLightPreparation.supportsSpawn(this.scene) &&
          this.scene.lights.some(l => l.metadata?.simulatedVehicleLight && !l.metadata.dayStandby &&
            l.isEnabled() && !l.shadowEnabled)) {
        nightSamples(this.scene, samples);
        this.selection.nightSamples = samples.length;
      }
      return release;
    } catch (error) {
      try { release(); } finally { throw error; }
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stop?.();
  }
}
