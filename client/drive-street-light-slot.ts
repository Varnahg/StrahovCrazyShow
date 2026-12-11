import { Light } from "@babylonjs/core/Lights/light";
import { PointLight } from "@babylonjs/core/Lights/pointLight";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { GetSupportedSimultaneousLights } from "@babylonjs/core/Materials/materialHelper.functions";
import type { Scene } from "@babylonjs/core/scene";

export const driveStreetLightName = "WebGL2 drive street slot";

function eligibleLamp(light: PointLight) {
  return light.getClassName() === "PointLight" && light.metadata?.artLamp === true &&
    !light.isDisposed() && !light.parent && !light.getShadowGenerators()?.size &&
    !light.includedOnlyMeshes.length && !light.excludedMeshes.length &&
    !light.includeOnlyWithLayerMask && !light.excludeWithLayerMask &&
    light.lightmapMode === Light.LIGHTMAP_DEFAULT && light.renderPriority === 0 &&
    light.falloffType === Light.FALLOFF_STANDARD && Number.isFinite(light.range) && light.range > 0;
}

/** Own one unshadowed POINT. Keep its membership while its contribution is zero. */
export class DriveStreetLightSlot {
  private light?: PointLight;

  constructor(private readonly scene: Scene) {}

  update(lamps: readonly PointLight[], source: PointLight | undefined, intensity: number,
    ambient: Light, key: Light, keyEnabled: boolean) {
    const required = keyEnabled ? 4 : 3; // hemisphere, vehicle beam, POINT, optional celestial key
    const unexpected = this.scene.lights.some(light =>
      light.isEnabled() && light !== ambient && light !== key && light !== this.light &&
      light.metadata?.simulatedVehicleLight !== true && !lamps.includes(light as PointLight));
    const tooFewSlots = GetSupportedSimultaneousLights(this.scene, required) < required ||
      this.scene.materials.some(material =>
        "maxSimultaneousLights" in material &&
        !("disableLighting" in material && material.disableLighting === true) &&
        (material.isFrozen || typeof material.maxSimultaneousLights !== "number" ||
          !Number.isFinite(material.maxSimultaneousLights) ||
          material.maxSimultaneousLights < required));
    if (unexpected || tooFewSlots || (source && !eligibleLamp(source)) ||
        (!source && !this.light?.isEnabled(false))) {
      this.disable();
      return false;
    }

    if (!this.light) {
      this.light = new PointLight(driveStreetLightName, Vector3.Zero(), this.scene);
      this.light.shadowEnabled = false;
      this.light.falloffType = Light.FALLOFF_STANDARD;
    }
    if (source) {
      this.light.position.copyFrom(source.position);
      this.light.diffuse.copyFrom(source.diffuse);
      this.light.specular.copyFrom(source.specular);
      if (this.light.range !== source.range) this.light.range = source.range;
      if (this.light.radius !== source.radius) this.light.radius = source.radius;
      if (this.light.intensityMode !== source.intensityMode) this.light.intensityMode = source.intensityMode;
    }
    this.light.intensity = source ? intensity : 0;
    if (!this.light.isEnabled(false)) this.light.setEnabled(true);
    return true;
  }

  disable() {
    if (!this.light?.isEnabled(false)) return;
    this.light.intensity = 0;
    this.light.setEnabled(false);
  }
}
