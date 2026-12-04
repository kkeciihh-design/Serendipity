import { newAIDiagnostics, logAIError, stepDiagnostics, failureReason, withRuntimeOperation } from "./ai-diagnostics";
import { createAIRequestScope, AITransportError } from "./ai-transport";
import { getPlanGenerationTimeoutMs, PLANNING_ROUTE_TIMEOUT_MS } from "./planning-timeouts";

type PlanningDeadlineBudget = number | { days?: number };

export async function withPlanningDeadline<T>(parent: AbortSignal, stage: string,
  action: (signal: AbortSignal, operationId: string) => Promise<T>, budget: PlanningDeadlineBudget = PLANNING_ROUTE_TIMEOUT_MS): Promise<T> {
  // Preserve both the no-argument default and the existing explicit ms override.
  const timeoutMs = typeof budget === "number" ? budget
    : budget.days === undefined ? PLANNING_ROUTE_TIMEOUT_MS : getPlanGenerationTimeoutMs(budget.days);
  return withRuntimeOperation(() => runDeadline(parent, stage, action, timeoutMs));
}

async function runDeadline<T>(parent: AbortSignal, stage: string,
  action: (signal: AbortSignal, operationId: string) => Promise<T>, timeoutMs: number): Promise<T> {
  const startedAt = Date.now();
  const diagnostics = newAIDiagnostics(stage);
  const scope = createAIRequestScope(timeoutMs, parent, undefined, "route_total");
  try {
    return await scope.run(() => action(scope.signal, diagnostics.operationId));
  } catch (error) {
    const finished = stepDiagnostics(stage, startedAt);
    if (error instanceof AITransportError) finished.timeoutSource = error.timeoutSource;
    await logAIError(finished, error, parent.aborted ? failureReason(parent.reason, "aborted") : failureReason(error));
    throw error;
  } finally { scope.dispose(); }
}
