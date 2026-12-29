import type { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";

/**
 * Let a driver distinguish the pavement, the unlit side of a car and barriers
 * between streetlights. The regular environment rebuilds the baseline on every
 * frame, including the first pedestrian frame. Leave sky, fog and key alone.
 */
export function applyCircuitFill(ambient: HemisphericLight, night: number) {
  if (!(night > 0)) return;
  const amount = Math.min(1, night);
  ambient.intensity = Math.max(ambient.intensity, .32 * amount);
  const ground = ambient.groundColor;
  // Diffuse spill from the roadway hits the sides of the cars, too.
  ground.r = Math.max(ground.r, .18 * amount);
  ground.g = Math.max(ground.g, .205 * amount);
  ground.b = Math.max(ground.b, .245 * amount);
}
