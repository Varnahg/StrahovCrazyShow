import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine";

/** A rest pose has no scene, colour, player or GPU references. Only the six
 * authored preset builds can enter the scene's existing garment cache. */
export type GarmentShape = { positions: readonly number[]; normals: readonly number[] };

export function createGarmentShapes(engine: AbstractEngine) {
  return !engine.isWebGPU && "webGLVersion" in engine && engine.webGLVersion === 2
    ? new Map<string, GarmentShape>()
    : undefined;
}

export function fitGarmentShape(source: GarmentShape, build: number): GarmentShape {
  const positions = source.positions.slice();
  const normals = source.normals.slice();
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] *= build;
    const x = normals[i] / build;
    const y = normals[i + 1];
    const z = normals[i + 2];
    const length = Math.hypot(x, y, z);
    normals[i] = x / length;
    normals[i + 1] = y / length;
    normals[i + 2] = z / length;
  }
  return { positions, normals };
}
