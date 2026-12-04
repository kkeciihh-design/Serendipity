// Keep extraction and existing callers on the original two-completion budget.
export const PLANNING_COMPLETION_TIMEOUT_MS = 300_000;
export const PLANNING_DAY_TTFB_TIMEOUT_MS = 55_000;
export const PLANNING_ROUTE_TIMEOUT_MS = 660_000;
export const PLANNING_REQUEST_TIMEOUT_MS = 675_000;

export const MAX_PLAN_GENERATION_TIMEOUT_MS = 1_500_000;
export const PLAN_GENERATION_REQUEST_TIMEOUT_MS = 1_530_000;

// Opt in once the generation engine knows the confirmed trip length. This does
// not change the supported trip range or the per-model-call timeout.
export function getPlanGenerationTimeoutMs(days: number) {
  if (!Number.isSafeInteger(days) || days < 1) throw new RangeError("Trip days must be a positive safe integer.");
  return Math.min(MAX_PLAN_GENERATION_TIMEOUT_MS, 420_000 + Math.ceil(days / 2) * 360_000);
}
