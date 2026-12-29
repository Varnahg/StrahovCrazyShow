import { SpotLight } from "@babylonjs/core/Lights/spotLight";
import { Light } from "@babylonjs/core/Lights/light";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator";
import { shadowCasterKind, shadowBoundsIntersectFrustum } from "./cinematic";
import { Vector3, Matrix } from "@babylonjs/core/Maths/math.vector";
import { Frustum } from "@babylonjs/core/Maths/math.frustum";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial";
import { ShadowDepthWrapper } from "@babylonjs/core/Materials/shadowDepthWrapper";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh";
import type { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture";
import { Color3 } from "@babylonjs/core/Maths/math.color";
import type { Scene } from "@babylonjs/core/scene";
import { TransformNode } from "@babylonjs/core/Meshes/transformNode";
import type { Observer } from "@babylonjs/core/Misc/observable";
import manifest from "../shared/data/assets/vehicles-manifest.json";
import { installStaticSubmeshShadowCull } from "./static-submesh-shadows";
import { EnabledMeshCandidates } from "./active-mesh-candidates";
import { framePriority } from "./frame-priority";
import { keepDayBeam } from "./light-layout";

type BeamQuality = "low" | "medium" | "high";
// Standard attenuation has a hard outer cutoff. The narrower torch fades
// to <2% before that edge. Keep its cone identical on either light.
// At 12 m a 70 cm low beam reaches a level road with N·L ≈ .058. Give
// the two combined headlights more diffuse output at that grazing angle.
// Keep the specular response and the borrowed hand torch at their old level.
const carCone = { angle: 0.8, exponent: 2, range: 32, diffuse: new Color3(4.5, 4.36, 4.05) };
const torchCone = { angle: 0.72, exponent: 64, range: 24, diffuse: Color3.FromHexString("#fff2d4") };
const beamIntensity = 1.6;
const shadowMapSize = (quality: BeamQuality) =>
  quality === "high" ? 512 : quality === "medium" ? 256 : 128;

// Read Babylon's own live bounds, including geometry replacements. A second
// copy keyed by mesh would also have to track changes to the whole hierarchy.
function beamSphere(mesh: AbstractMesh, renderId: number) {
  const synchronized = mesh.isSynchronized();
  if (mesh.computeWorldMatrix !== TransformNode.prototype.computeWorldMatrix) {
    mesh.computeWorldMatrix(!synchronized);
  } else if (!synchronized) {
    // Force also updates every ancestor, invalidating the cached transform of
    // every sibling. Across render ids a clean parent needs no such update.
    const parent = mesh.parent;
    const force = mesh._currentRenderId === renderId || !parent ||
      parent["_isDirty"] !== false || !parent.isSynchronized();
    mesh.computeWorldMatrix(force);
  } else if (mesh["_isDirty"] !== false) {
    // Node.isSynchronized checks the parent and local vectors, but doesn't
    // cover the node's own explicit markAsDirty() in Babylon 9.30.
    mesh.computeWorldMatrix();
  }
  return mesh.getBoundingInfo().boundingSphere;
}

/** Bounded spotlight and shared shadow lifecycle for the car or local torch.
 * These artistic units are not measured photometry. Only one is used by the
 * local player at a time; parked cars and remote avatars do not add spotlights.
 */
export class VehicleLighting {
  readonly light: SpotLight;
  private origin = Vector3.Zero();
  private direction = new Vector3(0, -0.1, 1).normalize();
  private shadow?: ShadowGenerator;
  private lastSelection = -Infinity;
  private shadowQuality = "";
  private lastPosition = new Vector3(Infinity, Infinity, Infinity);
  private lastMeshCount = -1;
  private meshRemoved?: Observer<AbstractMesh>;
  private deferredRevision?: number;
  private shadowPlanes = Frustum.GetPlanes(Matrix.Identity());
  private visibleCasters: AbstractMesh[] = [];
  private wrappers = new Map<ShaderMaterial, ShadowDepthWrapper>();
  private disposed = false;
  private standby = false;
  private usingTorchCone = false;
  private customRenderList: RenderTargetTexture["getCustomRenderList"] = null;
  constructor(
    private scene: Scene,
    private readonly kind: "vehicle" | "player" = "vehicle",
    private shadowsAllowed = true,
  ) {
    for (const point of manifest.lights.frontCentres)
      this.origin.addInPlace(Vector3.FromArray(point));
    this.origin.scaleInPlace(1 / manifest.lights.frontCentres.length);
    this.origin.z += 0.025;
    const cone = kind === "vehicle" ? carCone : torchCone;
    this.light = new SpotLight(
      kind === "vehicle"
        ? "shared car · simulated low beam"
        : "local player · flashlight",
      Vector3.Zero(),
      Vector3.Forward(),
      cone.angle,
      cone.exponent,
      scene,
    );
    this.light.diffuse.copyFrom(cone.diffuse);
    this.light.falloffType = Light.FALLOFF_STANDARD;
    this.light.range = cone.range;
    this.light.renderPriority = 10;
    this.light.intensity = 0;
    this.light.setEnabled(false);
    this.light.shadowEnabled = false;
    this.light.shadowMinZ = 0.1;
    this.light.shadowMaxZ = this.light.range;
    this.light.metadata = {
      simulatedVehicleLight: kind === "vehicle",
      assetId: kind === "vehicle" ? manifest.assetId : undefined,
      intensityUnits: "artist units, not measured luminous flux",
      combinedHeadlamps: kind === "vehicle",
      localFlashlight: kind === "player",
    };
  }
  /** The beam stays active; only its owned shadow pass is suspended. */
  setShadowsEnabled(enabled: boolean) {
    if (this.disposed || this.shadowsAllowed === enabled) return;
    this.shadowsAllowed = enabled;
    this.lastSelection = -Infinity;
    if (!enabled) {
      this.light.shadowEnabled = false;
      this.visibleCasters.length = 0;
    }
  }
  update(
    root: TransformNode,
    night: number,
    driving: boolean,
    quality = "medium",
    spareLightSlot = false,
  ) {
    if (!this.disposed && driving && night > 0.1) {
      const world = root.computeWorldMatrix(true);
      Vector3.TransformCoordinatesToRef(
        root.metadata?.beamOrigin ?? this.origin,
        world,
        this.light.position,
      );
      Vector3.TransformNormalToRef(this.direction, world, this.light.direction);
      this.light.direction.normalize();
    }
    this.updateBeam(night, driving, quality, spareLightSlot);
    return this.standby && !this.disposed ? this : undefined;
  }
  private setCone(cone: typeof carCone) {
    this.light.diffuse.copyFrom(cone.diffuse);
    this.light.angle = cone.angle;
    this.light.exponent = cone.exponent;
    this.light.range = cone.range;
    this.light.shadowMaxZ = cone.range;
  }
  private setPose(position: Vector3, direction: Vector3) {
    this.light.position.copyFrom(position);
    this.light.direction.copyFrom(direction).normalize();
  }
  /** Only the inactive, already bound beam may be aimed by the torch.
   * Uniform changes happen before rendering without changing mesh membership. */
  aimStandby(position: Vector3, direction: Vector3) {
    if (this.disposed || !this.standby) return false;
    if (!this.usingTorchCone) this.setCone(torchCone);
    this.usingTorchCone = true;
    this.setPose(position, direction);
    this.light.intensity = beamIntensity;
    return true;
  }
  releaseTorch() {
    if (this.disposed || !this.usingTorchCone) return;
    this.usingTorchCone = false;
    this.setCone(carCone);
    this.light.intensity = 0;
  }
  /** Already computed socket/camera pose: no temporary transform node or matrix. */
  updateFromPose(
    position: Vector3,
    direction: Vector3,
    enabled: boolean,
    quality = "medium",
  ) {
    if (!this.disposed && enabled) this.setPose(position, direction);
    this.updateBeam(1, enabled, quality);
  }
  private updateBeam(night: number, driving: boolean, quality: string, spareLightSlot = false) {
    if (this.disposed) return;
    const strength = Number.isFinite(night)
      ? Math.max(0, Math.min(1, night))
      : 0;
    const resolvedQuality: BeamQuality =
      quality === "high" ? "high" : quality === "medium" ? "medium" : "low";
    const active = driving && strength > 0.1;
    // A free SPOT slot can serve the torch between drives. Reclaim
    // it before assigning the driver's intensity, even on a camera change.
    const standby = !active && spareLightSlot && this.kind === "vehicle" &&
      (strength > 0.1 || keepDayBeam(this.scene)) && framePriority(this.scene);
    // Intensity alone cannot distinguish the two inactive states.
    const dayStandby = standby && strength <= 0.1;
    if (dayStandby !== (this.light.metadata?.dayStandby === true)) this.light.metadata.dayStandby = dayStandby;
    this.standby = standby;
    if (!standby && this.usingTorchCone) this.releaseTorch();
    const enabled = active || standby;
    if (this.light.isEnabled(false) !== enabled) this.light.setEnabled(enabled);
    this.light.intensity = active ? strength * beamIntensity : 0;
    if (standby) this.light.shadowEnabled = false;
    if (!active) {
      // Babylon excludes disabled lights from both material light slots and
      // shadow collection. Retain the configured shadow mode while off: also
      // changing shadowEnabled needlessly dirties every affected mesh on the
      // next activation, although the same shader/map can be used again.
      this.lastSelection = -Infinity;
      return;
    }
    // The fast view uses one unshadowed SPOT slot for the standby car and
    // the active torch. Changing its shadow defines on a turn stalls WebGPU.
    // Other profiles keep the close-range torch map even on low.
    this.light.shadowEnabled =
      this.shadowsAllowed && (this.kind === "player" || resolvedQuality !== "low") &&
      !framePriority(this.scene);
    if (!this.light.shadowEnabled) {
      this.lastSelection = -Infinity;
      return;
    }
    if (!this.shadow) {
      this.shadow = new ShadowGenerator(
        shadowMapSize(resolvedQuality),
        this.light,
      );
      installStaticSubmeshShadowCull(
        this.shadow,
        shadowBoundsIntersectFrustum,
        0.02,
      );
      this.shadowQuality = resolvedQuality;
      // remove + add in the same task may preserve scene.meshes.length.
      this.meshRemoved = this.scene.onMeshRemovedObservable.add(() => {
        this.lastMeshCount = -1;
      });
      this.shadow.usePercentageCloserFiltering = true;
      this.shadow.filteringQuality = ShadowGenerator.QUALITY_LOW;
      this.shadow.bias = 0.0007;
      this.shadow.normalBias = 0.015;
      this.customRenderList = (_pass, candidates, length) => {
        this.visibleCasters.length = 0;
        if (
          this.disposed ||
          !this.light.shadowEnabled ||
          !this.light.isEnabled() ||
          !candidates
        )
          return this.visibleCasters;
        // A disabled LOD may be enabled (or reparented) after updateBeam.
        // Re-evaluate the broad query before it can cast a shadow.
        if (this.candidatesChanged()) {
          const owned = this.shadow!.getShadowMap()!.renderList;
          if (owned && owned === candidates) {
            this.selectCandidates(owned);
            length = owned.length;
          }
        }
        Frustum.GetPlanesToRef(
          this.shadow!.getTransformMatrix(),
          this.shadowPlanes,
        );
        for (let i = 0; i < length; i++) {
          const mesh = candidates[i];
          if (!shadowCasterKind(mesh)) continue;
          // A new/moved mesh may share Babylon's current render id before the
          // main pass; force only unsynchronised transforms, not frozen scenery.
          mesh.computeWorldMatrix(!mesh.isSynchronized());
          const bounds = mesh.getBoundingInfo().boundingBox;
          if (
            !shadowBoundsIntersectFrustum(
              bounds.minimumWorld,
              bounds.maximumWorld,
              this.shadowPlanes,
              0.02 + (mesh.metadata?.windDeformed ? 0.5 : 0),
            )
          )
            continue;
          if (
            mesh.material instanceof ShaderMaterial &&
            mesh.metadata?.windDeformed &&
            !mesh.material.shadowDepthWrapper
          ) {
            const wrapper = new ShadowDepthWrapper(mesh.material, this.scene, {
              remappedVariables: [
                "worldPos",
                "worldPosition",
                "vNormalW",
                "vNormal",
              ],
            });
            mesh.material.shadowDepthWrapper = wrapper;
            this.wrappers.set(mesh.material, wrapper);
          }
          this.visibleCasters.push(mesh);
        }
        return this.visibleCasters;
      };
    }
    const now = performance.now();
    if (resolvedQuality !== this.shadowQuality) {
      this.shadow.mapSize = shadowMapSize(resolvedQuality);
      this.shadowQuality = resolvedQuality;
      this.lastSelection = -Infinity;
    }
    // Resizing recreates the render target; retain the same draw-time filter.
    const shadowMap = this.shadow.getShadowMap()!;
    if (shadowMap.getCustomRenderList !== this.customRenderList)
      shadowMap.getCustomRenderList = this.customRenderList;
    if (
      now - this.lastSelection > 250 ||
      this.candidatesChanged() ||
      Vector3.DistanceSquared(this.lastPosition, this.light.position) > 4
    ) {
      this.lastSelection = now;
      this.lastPosition.copyFrom(this.light.position);
      const candidates = shadowMap.renderList ?? (shadowMap.renderList = []);
      this.selectCandidates(candidates);
    }
  }

  private candidatesChanged() {
    return this.scene.meshes.length !== this.lastMeshCount ||
      this.deferredRevision !== EnabledMeshCandidates.activationRevision(this.scene);
  }

  private selectCandidates(candidates: AbstractMesh[]) {
    this.lastMeshCount = this.scene.meshes.length;
    const revision = EnabledMeshCandidates.activationRevision(this.scene);
    const reuseDisabled = revision !== undefined && this.deferredRevision !== undefined;
    this.deferredRevision = revision;
    let count = 0;
    const renderId = this.scene.getRenderId();
    for (const mesh of this.scene.meshes) {
      if (
        mesh.isDisposed() ||
        !mesh.getTotalVertices() ||
        mesh.metadata?.depthCaster === false ||
        mesh.metadata?.shadowCaster === false ||
        mesh.infiniteDistance
      )
        continue;
      const sphere = reuseDisabled && !mesh.isEnabled()
        ? mesh.getBoundingInfo().boundingSphere
        : beamSphere(mesh, renderId);
      const reach = this.light.range + 4 + sphere.radiusWorld;
      if (
        !(
          Vector3.DistanceSquared(sphere.centerWorld, this.light.position) <
          reach * reach
        )
      )
        continue;
      // Babylon observes renderList mutators to dirty shadow defines when
      // the list becomes empty/nonempty. Preserve that notification once,
      // while reusing the same array for ordinary broad-phase refreshes.
      if (candidates.length === 0) candidates.push(mesh);
      else candidates[count] = mesh;
      count++;
    }
    if (count === 0 && candidates.length > 0) {
      candidates.length = 1;
      candidates.pop();
    } else candidates.length = count;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.meshRemoved) this.scene.onMeshRemovedObservable.remove(this.meshRemoved);
    this.meshRemoved = undefined;
    this.shadow?.dispose();
    for (const [material, wrapper] of this.wrappers) {
      if (material.shadowDepthWrapper === wrapper)
        material.shadowDepthWrapper = null;
      wrapper.dispose();
    }
    this.wrappers.clear();
    this.visibleCasters.length = 0;
    this.light.dispose();
  }
}
