/** Bound gameplay only. Startup uses the engine's unrestricted preparation loop. */
export const GAMEPLAY_MAX_FPS = 100;

export function limitGameplay(engine: { maxFPS: number | undefined }) {
  engine.maxFPS = Math.min(engine.maxFPS ?? Infinity, GAMEPLAY_MAX_FPS);
}
