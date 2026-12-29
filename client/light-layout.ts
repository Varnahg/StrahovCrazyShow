import type { Scene } from "@babylonjs/core/scene";
import type { Light } from "@babylonjs/core/Lights/light";
import { GetSupportedSimultaneousLights } from "@babylonjs/core/Materials/materialHelper.functions";
import type { ArtLightingContext } from "./art-lighting";
import { framePriority } from "./frame-priority";

export function lightLayoutRequested(url: Pick<Location, "hostname" | "search"> | undefined) {
  if (!url || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return false;
  const flags = new URLSearchParams(url.search).getAll("lightLayout");
  return flags.length === 1 && flags[0] === "1";
}

export const fixedLightTrial = lightLayoutRequested(globalThis.location);
export const solarReceiverTrial = fixedLightTrial &&
  new URLSearchParams(globalThis.location.search).getAll("sunHold").join(",") === "1";

type Layout = { lights: number; sources: string; reason: string };
const layouts = new WeakMap<Scene, Layout>();

// In the fast view mapped lamps are off. Keep the sky, directional key
// and one shared cone, with the fourth slot reserved for the interior.
// An unrelated light or a receiver with a smaller budget must take priority.
function sourceStatus({ scene, sun, ambient }: ArtLightingContext) {
  let cars = 0, torches = 0, corridors = 0;
  for (const light of scene.lights) {
    if (light === sun || light === ambient || light.metadata?.artLamp) continue;
    if (light.metadata?.simulatedVehicleLight) cars++;
    else if (light.metadata?.localFlashlight) torches++;
    else if (light.metadata?.inferredCorridorFill) corridors++;
    else return "other-light";
  }
  if (cars !== 1 || torches > 1 || corridors > 1) return "source-count";
  return "fixed";
}

// A material can reduce its own cap without a topology event. Only inspect
// material limits in this local trial, never walk meshes or submeshes here.
function receiverStatus(scene: Scene) {
  if (GetSupportedSimultaneousLights(scene, 4) < 4) return "device-limit";
  const materials = scene.materials;
  for (let i = 0; i < materials.length; i++) {
    const material = materials[i];
    if (!("maxSimultaneousLights" in material)) continue;
    const cap = material.maxSimultaneousLights;
    if (typeof cap === "number" && Number.isFinite(cap) && cap >= 4) continue;
    if (!("disableLighting" in material && material.disableLighting === true)) return "material-limit";
  }
  return "fixed";
}

/** Called before either light changes membership. Removing a light
 * invalidates even a same-count replacement in one tick. */
export function updateLightLayout(context: ArtLightingContext) {
  if (!fixedLightTrial) return false;
  const { scene } = context;
  let layout = layouts.get(scene);
  if (!framePriority(scene)) {
    if (layout) layout.reason = "view";
    return false;
  }
  if (!layout) {
    const state = { lights: -1, sources: "pending", reason: "pending" };
    scene.onLightRemovedObservable.add(() => { state.lights = -1; });
    layouts.set(scene, state);
    layout = state;
  }
  if (layout.lights !== scene.lights.length) {
    layout.sources = sourceStatus(context);
    layout.lights = scene.lights.length;
  }
  layout.reason = layout.sources === "fixed" ? receiverStatus(scene) : layout.sources;
  return layout.reason === "fixed";
}

export function keepDayBeam(scene: Scene) {
  return fixedLightTrial && layouts.get(scene)?.reason === "fixed";
}

export function lightLayoutSnapshot(scene: Scene, sun: Light, beam?: Light, interior = false) {
  if (!fixedLightTrial) return undefined;
  const layout = layouts.get(scene);
  const reason = framePriority(scene) ? layout?.reason ?? "pending" : "view";
  const keyOn = sun.isEnabled(), beamOn = beam?.isEnabled() ?? false;
  const solar = solarReceiverTrial ? sun.getShadowGenerator() : null;
  const map = solar?.getShadowMap();
  const darkness = solar && "getDarkness" in solar && typeof solar.getDarkness === "function"
    ? solar.getDarkness() as number : null;
  return {
    active: reason === "fixed" && keyOn && !!beam && !beam.isDisposed() &&
      (beamOn || interior) && !beam.shadowEnabled,
    reason, interior, keyOn, keyIntensity: sun.intensity, keyShadow: sun.shadowEnabled,
    ...(solarReceiverTrial ? {solar:{
      held: keyOn && sun.shadowEnabled && map?.refreshRate === 0 && !!map.renderList?.length && darkness === 1,
      refresh: map?.refreshRate ?? null, darkness,
    }} : {}),
    beamOn, beamIntensity: beam?.intensity ?? null, dayStandby: beamOn && beam?.metadata?.dayStandby === true,
  };
}
