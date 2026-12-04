// Shared by the browser and route handlers. Trace identifiers are opaque UUIDs.
export const TRACE_HEADER = "x-trace-id";
export const OPERATION_HEADER = "x-operation-id";
export const ACTOR_HEADER = "x-planning-actor";
export const ATTEMPT_HEADER = "x-frontend-attempt";
export type PlanningActor = "user" | "system";

export function readPlanningTraceId(value: string | null) {
  return value && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value) ? value : undefined;
}

export function newPlanningTraceId() {
  if (globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID();
  // randomUUID requires a secure origin; local LAN clients still have getRandomValues.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function planningHeaders(traceId: string, actor: PlanningActor, attempt?: number) {
  return { [TRACE_HEADER]: traceId, [ACTOR_HEADER]: actor, ...(attempt ? { [ATTEMPT_HEADER]: String(attempt) } : {}) };
}
