import { AsyncLocalStorage } from "node:async_hooks";
import { appendFile, mkdir } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { ZodError } from "zod";
import { getDataDirectory } from "./data-directory";
import type { PlanningActor } from "./planning-trace";

export type AITimeoutSource = "total" | "ttfb" | "idle" | "upstream" | "route_total" | null;
type TerminationReason = "completed" | "response_received" | "timeout" | "aborted" | "error" | "fallback";
type Level = "info" | "success" | "warn" | "error";
export type AIDiagnostics = {
  operationId: string;
  traceId: string;
  spanId?: string;
  dayNumber?: number;
  dayAttempt?: number;
  stage: string;
  elapsedMs: number;
  completionElapsedMs?: number; // Duration of the model call attached to a downstream step.
  ttfbMs: number | null;
  firstTextMs: number | null;
  lastTextMs: number | null;
  headersMs: number | null;
  upstreamStatus: number | null;
  requestId: string | null;
  attempt: number;
  streamed: boolean;
  rawBytes: number;
  textBytes: number;
  timeoutSource: AITimeoutSource;
};

type OperationFields = {
  tripId?: string; requestRevision?: number; targetPlanVersion?: number; savedPlanVersion?: number;
  frontendAttempt?: number; provider?: string; model?: string;
};
export type DiagnosticSpanFields = { dayNumber?: number; dayAttempt?: number };
type Operation = OperationFields & DiagnosticSpanFields & {
  spanId?: string;
  traceId: string; operationId: string; secrets?: Set<string>; completion?: AIDiagnostics; failure?: TerminationReason;
};
const operations = new AsyncLocalStorage<Operation>();
const pendingWrites = new Map<string, Promise<void>>();

async function appendEvent(file: string, line: string) {
  const previous = pendingWrites.get(file) ?? Promise.resolve();
  const pending = previous.catch(() => {}).then(async () => {
    await mkdir(path.dirname(file), { recursive: true });
    await appendFile(file, line + "\n", { mode: 0o600 });
  });
  pendingWrites.set(file, pending);
  try {
    await pending;
  } finally {
    if (pendingWrites.get(file) === pending) pendingWrites.delete(file);
  }
}

// A service called directly gets the same isolation as one nested inside a route.
export function withRuntimeOperation<T>(action: () => T, ids: { traceId?: string; operationId?: string } = {}): T {
  return operations.getStore() ? action() : startRuntimeOperation(action, ids);
}
export function startRuntimeOperation<T>(action: () => T, ids: { traceId?: string; operationId?: string }): T {
  return operations.run({ traceId: ids.traceId ?? randomUUID(), operationId: ids.operationId ?? randomUUID() }, action);
}
// Use a fresh span for each concurrent day and for later code-only merge/validation
// steps. Copy correlation and redaction data only; model timing/failure stays local.
export function runWithDiagnosticSpan<T>(action: () => T, fields: DiagnosticSpanFields = {}): T {
  return withRuntimeOperation(() => {
    const parent = operations.getStore()!;
    return operations.run({
      traceId: parent.traceId, operationId: parent.operationId, spanId: randomUUID(),
      tripId: parent.tripId, requestRevision: parent.requestRevision,
      targetPlanVersion: parent.targetPlanVersion, savedPlanVersion: parent.savedPlanVersion,
      frontendAttempt: parent.frontendAttempt,
      dayNumber: positiveInteger(fields.dayNumber ?? parent.dayNumber) ?? undefined,
      dayAttempt: positiveInteger(fields.dayAttempt ?? parent.dayAttempt) ?? undefined,
      secrets: new Set(parent.secrets),
    }, action);
  });
}
export function updateOperation(fields: OperationFields, secret?: string) {
  const op = operations.getStore();
  if (op) {
    Object.assign(op, fields);
    if (secret) (op.secrets ??= new Set()).add(secret);
  }
}
export function recordCompletion(diagnostics: AIDiagnostics) {
  const op = operations.getStore();
  if (op) op.completion = diagnostics;
}
export function newAIDiagnostics(stage = "completion", operationId?: string): AIDiagnostics {
  const op = operations.getStore();
  return { operationId: op?.operationId ?? operationId ?? randomUUID(), traceId: op?.traceId ?? randomUUID(), stage,
    spanId: op?.spanId, dayNumber: op?.dayNumber, dayAttempt: op?.dayAttempt,
    elapsedMs: 0, ttfbMs: null, firstTextMs: null, lastTextMs: null, headersMs: null,
    upstreamStatus: null, requestId: null, attempt: 0, streamed: false, rawBytes: 0, textBytes: 0, timeoutSource: null };
}

function identifier(value: unknown) {
  return typeof value === "string" && /^[a-zA-Z0-9_.-]{1,160}$/.test(value) ? value : null;
}
function number(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function positiveInteger(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}
function summarize(error: unknown, depth = 0, schemaCode?: "SKELETON_SCHEMA_INVALID" | "DAY_SCHEMA_INVALID"): unknown {
  if (depth > 3 || error == null) return null;
  const record = typeof error === "object" ? error as Record<string, unknown> : {};
  const message = typeof record.message === "string" ? record.message : String(error);
  return { name: error instanceof Error ? identifier(error.name) ?? "Error" : typeof error,
    code: schemaCode ?? (error instanceof Error ? identifier(record.code) : null),
    summary: { characters: message.length, sha256: createHash("sha256").update(message).digest("hex") },
    cause: record.cause === error ? null : summarize(record.cause, depth + 1) };
}
export type AIValidationDiagnostic = {
  eventId: string | null; field: string; reason: string;
  path?: string; code?: string; expected?: string; received?: string; actual?: number; limit?: number;
  matchedCount?: number; totalCount?: number;
  unmatchedCoreAnchor?: string;
};
// Code-owned allowlist: never accept model prose as a business diagnostic code.
export const planningValidationCodes = [
  "PLANNING_INVALID_OUTPUT", "PLANNING_COUNT_EXCEEDED", "PLANNING_JSON_REPAIR_CHANGED",
  "SKELETON_SCHEMA_INVALID", "DAY_SCHEMA_INVALID", "DAY_CORE_ANCHOR_SOFT_MISMATCH",
  "DAY_INVALID_BOUNDARY", "DAY_EMPTY_ITINERARY", "DAY_DUPLICATE_KEY", "DAY_MISSING_SUBSTANCE", "DAY_MISSING_CORE_ANCHOR",
  "DAY_INVALID_ANCHOR_REF", "DAY_DUPLICATE_FROZEN_EVENT", "DAY_INVALID_TIME", "DAY_TIME_OVERLAP", "DAY_PREVIOUS_NIGHT_CONFLICT",
  "DAY_INVALID_COST_REF", "DAY_DANGLING_REF", "DAY_COST_OWNER_MISSING", "DAY_DUPLICATE_TRANSPORT_COST", "DAY_COST_CONFLICT", "DAY_INVALID_COST_UNIT",
  "DAY_BUDGET_EXCEEDED", "DAY_INVALID_PENDING_DEADLINE",
  "SKELETON_INVALID_BOUNDARY", "SKELETON_FACT_CONFLICT", "SKELETON_MISSING_DATES", "SKELETON_DUPLICATE_KEY",
  "SKELETON_INVALID_STAY_REF", "SKELETON_INVALID_OVERNIGHT", "SKELETON_DUPLICATE_TRANSPORT_REF", "SKELETON_DUPLICATE_EVENT_REF",
  "SKELETON_MISSING_TRANSPORT", "SKELETON_TIME_OVERLAP", "SKELETON_HARD_TIME_CONFLICT", "SKELETON_MISSING_OVERNIGHT",
  "SKELETON_MISSING_TRANSFER", "SKELETON_INVALID_STAY_COVERAGE", "SKELETON_INVALID_COST", "SKELETON_BUDGET_EXCEEDED",
  "MERGE_DUPLICATE_EVENT_ID", "MERGE_DUPLICATE_COST_ID", "MERGE_DANGLING_REF", "MERGE_INVALID_VERSION", "MERGE_MISSING_DAYS",
  "MERGE_DUPLICATE_KEY", "MERGE_FROZEN_COST_REF", "MERGE_PENDING_REASON_TOO_LONG", "MERGE_NOTE_TOO_LONG", "MERGE_DUPLICATE_TRANSPORT_REF",
  "MERGE_FROZEN_BOUNDARY_CHANGED", "MERGE_INVALID_BOUNDARY", "MERGE_BUDGET_EXCEEDED", "MERGE_TIME_OVERLAP",
  "MERGE_COST_CONFLICT", "MERGE_COST_INVALID", "MERGE_BUSINESS_RULE_FAILED",
] as const;
export type PlanningValidationCode = typeof planningValidationCodes[number];
const businessCodes = new Set<string>(planningValidationCodes);
// Zod messages, enum values and unrecognized key names may contain model/user
// prose. Only schema-owned path segments and primitive type names are safe.
const schemaFields = new Set(`events anchorNotes pendingItems stays transportAnchors days key startDate startTime endTime endsNextDay type title locationName latitude longitude destinationContext transportLegId exposure exposureQuote effort generatedCosts note amount kind minCents maxCents coverage eventKeys segmentKey category unit basis requiredBefore region route coreAnchors budgetCents eventLimit stay overnightTransportKey billing dayNumber city province district targetName segmentId level walkingDistanceMeters walkingDurationMinutes steps ascentMeters requiresCableCar quote version id currency quantity eventIds checkIn checkOut`.split(" "));
const primitiveTypes = new Set(["string", "number", "int", "boolean", "object", "array", "undefined", "null", "never", "unknown"]);
const zodCodes = new Set(["invalid_type", "too_big", "too_small", "invalid_format", "not_multiple_of", "unrecognized_keys", "invalid_union", "invalid_key", "invalid_element", "invalid_value", "custom"]);
function diagnosticPath(value: string) {
  return value.length <= 240 && /^[\w.-]+(?:\[\d+\][\w.-]*)*$/.test(value) ? value : "plan";
}
export function validationDiagnostics(error: unknown): readonly AIValidationDiagnostic[] | undefined {
  if (error instanceof ZodError) return error.issues.map(issue => {
    const field = issue.path.map(part => typeof part === "number" && number(part) !== null ? String(part)
      : typeof part === "string" && schemaFields.has(part) ? part : "unknown").join(".") || "plan";
    const code = zodCodes.has(issue.code) ? issue.code : "custom";
    const expected = "expected" in issue && typeof issue.expected === "string" && primitiveTypes.has(issue.expected) ? issue.expected : undefined;
    return { eventId: null, field, path: field, code, expected, reason: `schema_${code}` };
  });
  const candidate = (error as { validationIssues?: unknown } | null)?.validationIssues;
  return Array.isArray(candidate) ? candidate as AIValidationDiagnostic[] : undefined;
}
function issues(items: readonly AIValidationDiagnostic[] | undefined, secrets: readonly string[] = []) {
  return items?.map(item => ({ eventId: identifier(item.eventId),
    field: diagnosticPath(item.field), reason: identifier(item.reason) ?? "invalid_output",
    ...(item.path !== undefined ? { path: diagnosticPath(item.path) } : {}),
    ...(item.code !== undefined ? { code: zodCodes.has(item.code) || businessCodes.has(item.code) ? item.code : "custom" } : {}),
    ...(item.expected && primitiveTypes.has(item.expected) ? { expected: item.expected } : {}),
    ...(item.received && primitiveTypes.has(item.received) ? { received: item.received } : {}),
    ...(number(item.actual) !== null ? { actual: item.actual } : {}),
    ...(number(item.limit) !== null ? { limit: item.limit } : {}),
    ...(Number.isSafeInteger(item.matchedCount) && item.matchedCount! >= 0 ? { matchedCount: item.matchedCount } : {}),
    ...(Number.isSafeInteger(item.totalCount) && item.totalCount! >= 0 ? { totalCount: item.totalCount } : {}),
    // Explicitly retained for mismatch investigations; other model prose stays out.
    ...(item.code === "DAY_CORE_ANCHOR_SOFT_MISMATCH" && typeof item.unmatchedCoreAnchor === "string"
      ? { unmatchedCoreAnchor: [...secrets.reduce((text, secret) => text.replaceAll(secret, "[REDACTED]"), item.unmatchedCoreAnchor)]
        .map(character => character.charCodeAt(0) < 32 ? " " : character).join("").slice(0, 160) } : {}),
  }));
}
export function failureReason(error: unknown, category?: string): TerminationReason {
  const name = error instanceof Error ? error.name : null;
  const kind = (error as { category?: unknown } | null)?.category;
  if (name === "TimeoutError" || kind === "timeout" || category === "timeout") return "timeout";
  if (name === "AbortError" || kind === "aborted" || category === "aborted") return "aborted";
  return "error";
}

type EventOptions = {
  actor?: PlanningActor; reason?: TerminationReason; category?: string; retrying?: boolean; error?: unknown;
  abortSource?: "sibling_failure";
  repairs?: readonly AIValidationDiagnostic[]; validationIssues?: readonly AIValidationDiagnostic[]; secrets?: readonly string[];
};
export async function logRuntimeEvent(d: AIDiagnostics, level: Level, options: EventOptions = {}) {
  let line: string | undefined;
  try {
    const op = operations.getStore();
    const timestamp = new Date().toISOString();
    const secrets = [...(options.secrets ?? []), ...(op?.secrets ?? [])].filter(Boolean).sort((a, b) => b.length - a.length);
    const schemaCode = options.error instanceof ZodError ? /^plan\.skeleton\./.test(d.stage) ? "SKELETON_SCHEMA_INVALID"
      : /^plan\.day\.[1-9]\d*\./.test(d.stage) ? "DAY_SCHEMA_INVALID" : undefined : undefined;
    const modelReturned = level === "success" && /^plan\.(?:skeleton|day\.[1-9]\d*)\.(?:generate|retry|json_repair)$/.test(d.stage);
    if (modelReturned) level = "info";
    const reason = options.reason ?? (modelReturned ? "response_received" : level === "success" ? "completed" : level === "error" ? "error" : null);
    if (op && level === "error") op.failure = reason ?? "error";
    const entry = { timestamp, level, actor: options.actor ?? "system", stage: identifier(d.stage),
      traceId: identifier(d.traceId), operationId: identifier(d.operationId), tripId: identifier(op?.tripId),
      spanId: identifier(d.spanId ?? op?.spanId), dayNumber: positiveInteger(d.dayNumber ?? op?.dayNumber),
      dayAttempt: positiveInteger(d.dayAttempt ?? op?.dayAttempt),
      requestRevision: number(op?.requestRevision), targetPlanVersion: number(op?.targetPlanVersion), savedPlanVersion: number(op?.savedPlanVersion),
      provider: identifier(op?.provider), model: op?.model && /^[\w.-]+(?:[/:][\w.-]+)*$/.test(op.model) && op.model.length <= 160 ? op.model : null,
      elapsedMs: number(d.elapsedMs), completionElapsedMs: number(d.completionElapsedMs), ttfbMs: number(d.ttfbMs), firstTextMs: number(d.firstTextMs), lastTextMs: number(d.lastTextMs),
      terminationReason: reason, abortSource: options.abortSource === "sibling_failure" ? "sibling_failure" : null,
      frontendAttempt: number(op?.frontendAttempt), headersMs: number(d.headersMs),
      upstreamStatus: number(d.upstreamStatus), requestId: identifier(d.requestId), attempt: number(d.attempt), streamed: d.streamed === true,
      rawBytes: number(d.rawBytes), textBytes: number(d.textBytes), timeoutSource: d.timeoutSource,
      category: identifier(options.category), retrying: options.retrying ?? false,
      repairs: issues(options.repairs, secrets), validationIssues: issues(options.validationIssues, secrets), error: options.error === undefined ? undefined : summarize(options.error, 0, schemaCode) };
    // Scrub string values before JSON escaping. Even a quoted or one-character key cannot corrupt the JSONL structure.
    line = JSON.stringify(entry, (_, value) => typeof value === "string"
      ? secrets.reduce((text, secret) => text.replaceAll(secret, "[REDACTED]"), value) : value);
    const file = path.join(getDataDirectory(), "logs", `runtime-events-${timestamp.slice(0, 10)}.jsonl`);
    await appendEvent(file, line);
  } catch {
    console.error("Runtime diagnostic event could not be written", line ?? "[unavailable]");
  }
}

export function stepDiagnostics(stage: string, startedAt: number) {
  const op = operations.getStore();
  const codeOnly = stage === "plan.merge" || stage.endsWith(".normalize") || stage.endsWith(".validate") || stage.endsWith(".save") || stage === "plan.persist";
  const completion = codeOnly ? undefined : op?.completion;
  const base = completion ?? newAIDiagnostics(stage);
  return { ...base, stage, traceId: op?.traceId ?? base.traceId, operationId: op?.operationId ?? base.operationId,
    elapsedMs: elapsedSince(startedAt), completionElapsedMs: completion?.elapsedMs };
}

export function elapsedSince(startedAt: number) {
  return Math.max(0, Date.now() - startedAt);
}

export function startRuntimeStep(stage: string) {
  void logRuntimeEvent(newAIDiagnostics(stage), "info");
  return Date.now();
}
export function lastFailureReason() { return operations.getStore()?.failure; }

export function logAIError(d: AIDiagnostics, error: unknown, category: string, retrying = false, secrets: readonly string[] = [], validationIssues?: readonly AIValidationDiagnostic[]) {
  const abortSource = (error as { code?: unknown } | null)?.code === "sibling_failure" ? "sibling_failure" : undefined;
  return logRuntimeEvent(d, retrying ? "warn" : "error", { reason: retrying ? "fallback" : failureReason(error, category), category, error, retrying, secrets, abortSource,
    validationIssues: category === "aborted" ? undefined : validationIssues ?? validationDiagnostics(error) });
}

export async function timedRuntimeStep<T>(
  stage: string, action: () => T | Promise<T>, saved?: (result: T) => OperationFields, signal?: AbortSignal,
) {
  const startedAt = startRuntimeStep(stage);
  try {
    const result = await action();
    if (saved) updateOperation(saved(result));
    await logRuntimeEvent(stepDiagnostics(stage, startedAt), "success");
    return result;
  } catch (error) {
    const reason = signal?.aborted ? failureReason(signal.reason, "aborted") : failureReason(error);
    await logRuntimeEvent(stepDiagnostics(stage, startedAt), "error", { reason, category: "step_failed", error, validationIssues: validationDiagnostics(error) });
    throw error;
  }
}

export function observeRuntimeStep<T>(stage: string, action: () => T) {
  const startedAt = startRuntimeStep(stage);
  try {
    const result = action();
    void logRuntimeEvent(stepDiagnostics(stage, startedAt), "success");
    return result;
  } catch (error) {
    void logAIError(stepDiagnostics(stage, startedAt), error, "step_failed");
    throw error;
  }
}
