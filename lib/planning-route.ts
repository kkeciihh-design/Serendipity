import { businessRoute } from "./business-route";
import { failureReason, lastFailureReason, logRuntimeEvent, newAIDiagnostics, stepDiagnostics, updateOperation, startRuntimeOperation } from "./ai-diagnostics";
import { TRACE_HEADER, OPERATION_HEADER, ACTOR_HEADER, ATTEMPT_HEADER, readPlanningTraceId } from "./planning-trace";

export function planningRoute<A extends [Request, ...{ params: Promise<{ id: string }> }[]]>(stage: string, handler: (...args: A) => Promise<Response>) {
  const guarded = businessRoute(handler);
  return (...args: A) => {
    const [request, context] = args;
    const supplied = request.headers.get(TRACE_HEADER);
    if (request.method === "GET" && !supplied) return guarded(...args);
    // Reject malformed IDs instead of reflecting free text or credentials.
    const traceId = readPlanningTraceId(supplied);
    return startRuntimeOperation(async () => {
      const startedAt = Date.now();
      const d = newAIDiagnostics(stage);
      const actor = request.headers.get(ACTOR_HEADER) === "system" ? "system" : "user";
      const attempt = request.headers.get(ATTEMPT_HEADER);
      try {
        updateOperation({ tripId: (await context?.params)?.id, frontendAttempt: attempt && /^[1-9]\d{0,5}$/.test(attempt) ? Number(attempt) : undefined });
        void logRuntimeEvent(d, "info", { actor });
        const response = await guarded(...args);
        response.headers.set(TRACE_HEADER, d.traceId);
        response.headers.set(OPERATION_HEADER, d.operationId);
        const reason = response.ok ? "completed"
          : response.status === 504 ? "timeout"
          : response.status === 499 ? "aborted"
          : request.signal.aborted ? failureReason(request.signal.reason, "aborted")
          : lastFailureReason() ?? "error";
        await logRuntimeEvent(stepDiagnostics(stage, startedAt), response.ok ? "success" : "error", { actor, reason, category: `http_${response.status}` });
        return response;
      } catch (error) {
        await logRuntimeEvent(stepDiagnostics(stage, startedAt), "error", { actor, reason: failureReason(error), error });
        throw error;
      }
    }, { traceId });
  };
}
