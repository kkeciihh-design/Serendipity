import { z } from "zod";
import type { completeText } from "./ai-adapter";
import { activityEffortSchema, exposureSchema } from "./activity-conditions";
import { eventDestinationSchema } from "./destination-context";
import { generatedCostSchema } from "./generated-cost-contract";
import { planEventTypeSchema, planPendingItemSchema } from "./plan";
import type { RequestSnapshot } from "./trip-request";
import { validationDiagnostics, type AIValidationDiagnostic, type PlanningValidationCode } from "./ai-diagnostics";

export type PlanCompletion = typeof completeText;
export type PlanningModelConfiguration = Pick<Parameters<PlanCompletion>[0], "provider" | "baseUrl" | "apiKey" | "model"> & {
  basePrompt?: string; systemPrompt?: string;
};
export type PlanningTraceContext = { traceId?: string; operationId?: string; deadlineAt?: number; dayAttempt?: 1 | 2 };
export const localKeySchema = z.string().trim().regex(/^[A-Za-z0-9_-]{1,32}$/);
export const clockSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const modelNumber = <T extends z.ZodType>(schema: T) => z.preprocess(value =>
  typeof value === "string" && /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim()) ? Number(value.trim()) : value, schema);
/** Only unambiguous positive day ordinals; never clamp or guess from other text. */
export function modelDayNumber(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const text = value.normalize("NFKC").trim();
  const digits = text.match(/^(?:([0-9]+)|第\s*([0-9]+)\s*天|day\s*([0-9]+))$/i);
  const number = digits ? Number(digits[1] ?? digits[2] ?? digits[3]) : NaN;
  return Number.isSafeInteger(number) && number > 0 ? number : value;
}
export const blankAsOmitted = <T extends z.ZodType>(schema: T) => z.preprocess(value =>
  value === null || typeof value === "string" && value.trim() === "" ? undefined : value, schema);
export const optionalModelField = <T extends z.ZodType>(schema: T) => blankAsOmitted(schema.optional());
export const compactDestinationSchema = eventDestinationSchema.extend({
  segmentId: optionalModelField(eventDestinationSchema.shape.segmentId), province: optionalModelField(eventDestinationSchema.shape.province),
  district: optionalModelField(eventDestinationSchema.shape.district), targetName: optionalModelField(eventDestinationSchema.shape.targetName),
}).strip();
export const compactCostSchema = generatedCostSchema.omit({ version: true, id: true, currency: true, quantity: true, coverage: true, amount: true }).extend({
  amount: z.object({ kind: z.enum(["unit", "total"]), minCents: modelNumber(z.number().int().min(0).max(2_000_000_000)).nullable(), maxCents: modelNumber(z.number().int().min(0).max(2_000_000_000)).nullable() }).strip().refine(
    a => a.minCents === null ? a.maxCents === null : a.maxCents === null || a.maxCents >= a.minCents, "费用区间上下界无效。"),
  coverage: optionalModelField(z.object({
    key: optionalModelField(localKeySchema),
    // Bare keys refer to this day; dN.key and anchor:key are explicit shared references.
    eventKeys: optionalModelField(z.array(z.string().min(1).max(120)).min(1).max(240)),
    segmentKey: optionalModelField(localKeySchema),
    // These legacy references affect billing, so never silently discard them.
    id: z.never().optional(), eventIds: z.never().optional(), segmentId: z.never().optional(),
    checkIn: z.never().optional(), checkOut: z.never().optional(),
  }).strip()),
}).strip();
export type CompactCost = z.infer<typeof compactCostSchema>;
export const compactPendingSchema = planPendingItemSchema.omit({ id: true }).extend({
  requiredBefore: blankAsOmitted(planPendingItemSchema.shape.requiredBefore.default(null)),
}).strip();
const effort = activityEffortSchema.shape;
const compactEffortSchema = activityEffortSchema.omit({ version: true, source: true }).extend({
  level: optionalModelField(effort.level), walkingDistanceMeters: optionalModelField(modelNumber(effort.walkingDistanceMeters)),
  walkingDurationMinutes: optionalModelField(modelNumber(effort.walkingDurationMinutes)), steps: optionalModelField(modelNumber(effort.steps)),
  ascentMeters: optionalModelField(modelNumber(effort.ascentMeters)), requiresCableCar: optionalModelField(effort.requiresCableCar),
  quote: optionalModelField(z.string().max(1200)),
}).strip();
export const compactEventSchema = z.object({
  key: localKeySchema,
  startTime: clockSchema, endTime: clockSchema, endsNextDay: blankAsOmitted(z.boolean().default(false)),
  type: planEventTypeSchema, title: z.string().trim().min(1).max(240),
  locationName: z.string().trim().min(1).max(160),
  latitude: modelNumber(z.number().min(-90).max(90)), longitude: modelNumber(z.number().min(-180).max(180)),
  destinationContext: optionalModelField(compactDestinationSchema), transportLegId: optionalModelField(z.string().min(1).max(100)),
  exposure: optionalModelField(exposureSchema), exposureQuote: optionalModelField(z.string().max(1200)),
  effort: optionalModelField(compactEffortSchema),
  generatedCosts: z.array(compactCostSchema).max(16), note: z.string().trim().min(1).max(6000),
}).strip();
export type CompactEvent = z.infer<typeof compactEventSchema>;
export const planDayOutputSchema = z.object({
  events: z.array(compactEventSchema).max(240),
  anchorNotes: blankAsOmitted(z.array(z.object({ key: z.string().min(1).max(80), note: z.string().min(1).max(6000),
    latitude: optionalModelField(modelNumber(z.number().min(-90).max(90))), longitude: optionalModelField(modelNumber(z.number().min(-180).max(180))),
    destinationContext: optionalModelField(compactDestinationSchema),
  }).strip()).max(240).default([])),
  pendingItems: blankAsOmitted(z.array(compactPendingSchema).max(24).default([])),
}).strip();
export type PlanDayOutput = z.infer<typeof planDayOutputSchema>;
export type GeneratedPlanDay = { dayNumber: number; output: PlanDayOutput; attempts: number };

/** Same quantity semantics as generatedCostToPlanCost; never multiply a group total. */
export function compactCostRange(cost: Pick<CompactCost, "unit" | "amount">, snapshot: RequestSnapshot, nights = 1) {
  const travelers = snapshot.travelerCount ?? 1;
  const quantity = cost.unit === "one_time" ? 1 : cost.unit === "per_room_per_night" ? Math.ceil(travelers / 2) * nights
    : cost.unit === "per_night" ? nights : travelers;
  const multiplier = cost.amount.kind === "total" ? 1 : quantity;
  return [cost.amount.minCents, cost.amount.maxCents ?? cost.amount.minCents].map(value => value === null ? null : value * multiplier);
}
export function compactCostUpperBound(cost: CompactCost, snapshot: RequestSnapshot, nights = 1): number {
  return compactCostRange(cost, snapshot, nights)[1] ?? 0;
}

export class PlanningStageError extends Error {
  constructor(public category: "configuration" | "invalid_url" | "aborted" | "auth" | "model" | "rate_limit" | "timeout" | "network" | "service" | "invalid_response" | "invalid_output", message: string, public dayNumber?: number,
    public validationIssues?: readonly AIValidationDiagnostic[],
    public code: string = category === "invalid_output" ? "PLANNING_INVALID_OUTPUT" : "PLANNING_STAGE_FAILED") {
    super(message); this.name = "PlanningStageError";
    if (category === "invalid_output" && !validationIssues?.length) this.validationIssues = [
      { eventId: null, field: "plan", path: "plan", code, reason: code },
    ];
  }
}

export function planningSchemaError(error: z.ZodError, code: "SKELETON_SCHEMA_INVALID" | "DAY_SCHEMA_INVALID", dayNumber?: number) {
  const issues = validationDiagnostics(error);
  const label = code === "SKELETON_SCHEMA_INVALID" ? "骨架" : "单日";
  return new PlanningStageError("invalid_output", `${label}字段缺失或格式不符；按输出契约补齐并修正字段：${issues?.map(issue => `${issue.path} (${issue.code})`).join("；") ?? "plan"}。`,
    dayNumber, issues, code);
}

export function parsePlanningSchema<T extends z.ZodType>(schema: T, raw: unknown, code: "SKELETON_SCHEMA_INVALID" | "DAY_SCHEMA_INVALID", dayNumber?: number): z.output<T> {
  const result = schema.safeParse(raw);
  if (!result.success) throw planningSchemaError(result.error, code, dayNumber);
  return result.data;
}

/** Prose is retry feedback only; diagnostics contain code-owned paths and numbers. */
export function planningValidationError(code: PlanningValidationCode, message: string, fields: string | string[], dayNumber?: number,
  metrics: { actual?: number; limit?: number } = {}) {
  return new PlanningStageError("invalid_output", message, dayNumber,
    (Array.isArray(fields) ? fields : [fields]).map(field => ({ eventId: null, field, path: field, code, reason: code, ...metrics })), code);
}

export function planningCountError(label: string, field: string, actual: number, limit: number, dayNumber?: number) {
  return new PlanningStageError("invalid_output", `${label}：实际数量 ${actual} / 允许上限 ${limit}。`, dayNumber,
    [{ eventId: null, field, path: field, code: "too_big", reason: "count_limit_exceeded", actual, limit }], "PLANNING_COUNT_EXCEEDED");
}
