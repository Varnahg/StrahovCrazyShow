import type { RenderQuality } from "../shared/render-quality";
import type { LightPreparationResult } from "./light-preparation";

export type RenderQualityPreparationPass = {
  quality: RenderQuality;
  timeoutMs: number;
  /** The caller must prove the latest requested restore in this pass. */
  finalPass: boolean;
};

export type RenderQualityPreparationOptions = {
  initialQuality: RenderQuality;
  /** Temporary render state only; do not change the adaptive requested mode. */
  applyQuality(quality: RenderQuality): void;
  prepare(pass: RenderQualityPreparationPass): Promise<LightPreparationResult>;
  /** Read the latest request. Idempotent when final-pass restore already ran. */
  restore(): void;
  isDisposed(): boolean;
  now(): number;
};

type QualityResult = Pick<LightPreparationResult, "status" | "failureStep"> & {
  quality: RenderQuality;
  finalPass: boolean;
  elapsedMs: number;
  activeElapsedMs: number;
  pausedMs: number;
  stageCount: number;
};

export type RenderQualityPreparationResult = Omit<
  LightPreparationResult,
  "stages"
> & {
  /** Pass attribution; a final restore can render a different latest request. */
  stages: (LightPreparationResult["stages"][number] & {
    passQuality: RenderQuality;
  })[];
  qualities: QualityResult[];
};

const QUALITIES: readonly RenderQuality[] = ["low", "medium", "high"];
/** Finite startup sequencing only. The existing light helper owns its loop,
 * visibility/watchdog and real readiness. This adds no timer or GPU resource. */
export async function prepareRenderQualities(
  options: RenderQualityPreparationOptions,
  activeMsPerQuality = 60_000,
): Promise<RenderQualityPreparationResult> {
  const totalBudgetMs = activeMsPerQuality * QUALITIES.length;
  if (!(activeMsPerQuality > 0) || !Number.isSafeInteger(totalBudgetMs))
    throw new RangeError("Invalid quality preparation budget");
  const started = options.now();
  const order = QUALITIES.filter(
    (quality) => quality !== options.initialQuality,
  );
  // Filtering the fixed list also prevents an invalid untyped caller adding a
  // fourth pass. The typed contract supplies one of the three known qualities.
  order.push(
    ...QUALITIES.filter((quality) => quality === options.initialQuality),
  );
  const stages: RenderQualityPreparationResult["stages"] = [];
  const qualities: QualityResult[] = [];
  let status: LightPreparationResult["status"] = "complete";
  let failureStep: LightPreparationResult["failureStep"] = null;
  let pausedMs = 0;
  let lastPassStarted = started;
  let lastPassPausedBefore = 0;
  let hasError = false;
  let originalError: unknown;
  const activeElapsed = (at: number) => Math.max(0, at - started - pausedMs);
  const updatePassTiming = (at: number) => {
    const pass = qualities.at(-1);
    if (!pass) return;
    pass.elapsedMs = Math.max(0, at - lastPassStarted);
    pass.pausedMs = pausedMs - lastPassPausedBefore;
    pass.activeElapsedMs = Math.max(0, pass.elapsedMs - pass.pausedMs);
  };
  try {
    for (const [index, quality] of order.entries()) {
      if (options.isDisposed()) {
        status = "disposed";
        break;
      }
      const at = options.now();
      if (activeElapsed(at) >= totalBudgetMs) {
        status = "timeout";
        break;
      }
      lastPassStarted = at;
      lastPassPausedBefore = pausedMs;
      const finalPass = index === order.length - 1;
      const pass: QualityResult = {
        quality,
        finalPass,
        status: "complete",
        failureStep: null,
        elapsedMs: 0,
        activeElapsedMs: 0,
        pausedMs: 0,
        stageCount: 0,
      };
      qualities.push(pass);
      options.applyQuality(quality);
      if (options.isDisposed()) {
        status = pass.status = "disposed";
        break;
      }
      const prepareStarted = options.now();
      const timeoutMs = Math.min(
        activeMsPerQuality - (prepareStarted - lastPassStarted),
        totalBudgetMs - activeElapsed(prepareStarted),
      );
      if (timeoutMs <= 0) {
        status = pass.status = "timeout";
        break;
      }
      const result = await options.prepare({ quality, timeoutMs, finalPass });
      const completedAt = options.now();
      // A report cannot subtract unobserved time, negative/NaN data, apply or
      // restoration cost outside the underlying preparation interval.
      if (Number.isFinite(result.pausedMs) && result.pausedMs > 0)
        pausedMs += Math.min(
          result.pausedMs,
          Math.max(0, completedAt - prepareStarted),
        );
      for (const stage of result.stages)
        stages.push({ ...stage, passQuality: quality });
      pass.stageCount = result.stages.length;
      status = pass.status = result.status;
      failureStep = pass.failureStep = result.failureStep;
      updatePassTiming(completedAt);
      if (status === "complete") {
        if (options.isDisposed()) status = pass.status = "disposed";
        else if (
          pass.activeElapsedMs >= activeMsPerQuality ||
          activeElapsed(completedAt) >= totalBudgetMs
        )
          status = pass.status = "timeout";
      }
      if (status !== "complete") break;
    }
  } catch (error) {
    hasError = true;
    originalError = error;
  } finally {
    try {
      if (!options.isDisposed()) options.restore();
    } catch (error) {
      if (!hasError && status === "complete") {
        hasError = true;
        originalError = error;
      }
    }
  }
  if (hasError) throw originalError;
  const finished = options.now();
  updatePassTiming(finished);
  if (status === "complete") {
    if (options.isDisposed()) status = "disposed";
    else if (
      activeElapsed(finished) >= totalBudgetMs ||
      (qualities.at(-1)?.activeElapsedMs ?? 0) >= activeMsPerQuality
    )
      status = "timeout";
    if (qualities.length) qualities[qualities.length - 1].status = status;
  }
  return {
    status,
    elapsedMs: Math.max(0, finished - started),
    activeElapsedMs: activeElapsed(finished),
    pausedMs,
    failureStep,
    stages,
    qualities,
  };
}
