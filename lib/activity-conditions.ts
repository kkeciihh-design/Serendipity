import { z } from "zod";
import { chineseNumber } from "./request-time-facts";
import { MAX_TRIP_DAYS, isValidTripDate, tripRangeDates } from "./trip-range";

export const exposureSchema = z.enum(["indoor", "outdoor", "mixed", "unknown"]);
export type ActivityExposure = z.infer<typeof exposureSchema>;
const nullableDateTime = z.iso.datetime().nullable().optional();
export const activitySourceSchema = z.object({
  kind: z.enum(["unknown", "model_suggested", "rule_derived", "user_confirmed", "external_evidence"]),
  quote: z.string().trim().max(1200).nullable(),
  evidenceIds: z.array(z.string().min(1).max(120)).max(20).optional(),
  retrievedAt: nullableDateTime, applicableFrom: nullableDateTime, applicableUntil: nullableDateTime,
});
export type ActivitySource = z.infer<typeof activitySourceSchema>;
export const activityEffortSchema = z.object({
  version: z.literal(1),
  level: z.enum(["unknown", "light", "moderate", "strenuous"]).optional(),
  walkingDistanceMeters: z.number().int().min(0).max(200_000).nullable().optional(),
  walkingDurationMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  steps: z.number().int().min(0).max(100_000).nullable().optional(),
  ascentMeters: z.number().int().min(0).max(10_000).nullable().optional(),
  requiresCableCar: z.boolean().nullable().optional(),
  source: activitySourceSchema,
});
export type ActivityEffort = z.infer<typeof activityEffortSchema>;
export type ActivityConditions = { exposure?: ActivityExposure; exposureSource?: ActivitySource; effort?: ActivityEffort };
export const activityConditionsEditSchema = z.object({
  exposure: exposureSchema.optional(), effort: activityEffortSchema.omit({ source: true }).optional(),
  quote: z.string().trim().min(1, "请填写活动环境或体力信息的标注依据。").max(1200),
}).strict();
export type ActivityConditionsEdit = z.infer<typeof activityConditionsEditSchema>;
export function applyUserActivityConditions(before: ActivityConditions, input: ActivityConditionsEdit | undefined): ActivityConditions {
  if (!input) return before;
  const parsed = activityConditionsEditSchema.parse(input), source: ActivitySource = { kind: "user_confirmed", quote: parsed.quote };
  return { ...before, ...(parsed.exposure !== undefined ? { exposure: parsed.exposure, exposureSource: parsed.exposure === "unknown" ? unknownSource() : source } : {}),
    ...(parsed.effort ? { effort: { ...parsed.effort, source } } : {}) };
}
export const exposureLabels: Record<ActivityExposure, string> = { indoor: "室内", outdoor: "户外", mixed: "室内外混合", unknown: "活动环境未知" };
export const activitySourceLabels: Record<ActivitySource["kind"], string> = { unknown: "来源未知", model_suggested: "模型建议", rule_derived: "原话规则推测", user_confirmed: "用户标注", external_evidence: "外部资料引用" };
const unknownSource = (): ActivitySource => ({ kind: "unknown", quote: null });
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const quote = (value: unknown): string | null => typeof value === "string" ? value.trim().slice(0, 1200) || null : null;

/** Every model boundary calls this; claimed evidence or user authority is never accepted. */
export function normalizeModelActivityConditions(value: unknown): ActivityConditions {
  const input = record(value), source = record(input.exposureSource ?? input.source);
  const exposure = exposureSchema.safeParse(input.exposure);
  const rawEffort = record(input.effort);
  const effort = activityEffortSchema.safeParse({ ...rawEffort, version: 1,
    source: { kind: "model_suggested", quote: quote(record(rawEffort.source).quote) } });
  return {
    ...(exposure.success ? { exposure: exposure.data, exposureSource: { kind: exposure.data === "unknown" ? "unknown" as const : "model_suggested" as const, quote: quote(source.quote) } } : {}),
    ...(Object.keys(rawEffort).length && effort.success ? { effort: effort.data } : {}),
  };
}

/** Missing legacy values stay absent in storage; unknown exists only in this read projection. */
export function readActivityConditions(event: ActivityConditions) {
  return { exposure: event.exposure ?? "unknown" as ActivityExposure, exposureSource: event.exposureSource ?? unknownSource(),
    effort: event.effort ?? { version: 1 as const, level: "unknown" as const, source: unknownSource() } };
}

function legacyExposure(note: string): ActivityExposure {
  const text = note.replace(/(?:取消|不再|不安排|避免|不含|无需|不去)[^。；;，,]{0,10}(?:户外|露天|徒步|爬山|登山)[^。；;，,]*/g, "");
  if (/室内外|内外混合/.test(text)) return "mixed";
  const indoor = /全程室内|纯室内|室内参观|室内活动|室内游览/.test(text);
  const outdoor = /户外|露天|室外|登山|爬山|徒步|步道|露营/.test(text);
  return indoor && outdoor ? "mixed" : indoor ? "indoor" : outdoor ? "outdoor" : "unknown";
}
export function projectActivityExposure(event: ActivityConditions & { note?: string | null }) {
  const stored = readActivityConditions(event), inferred = legacyExposure(event.note ?? "");
  if (stored.exposure !== "unknown") {
    const conflict = inferred !== "unknown" && inferred !== stored.exposure;
    return { value: stored.exposure, source: stored.exposureSource,
      status: conflict ? "conflict" as const : stored.exposureSource.kind === "user_confirmed" ? "known" as const : "inferred" as const,
      reason: conflict ? "备注与活动环境字段不同，请核对具体参观路段；不会自动覆盖原标注。" : `${activitySourceLabels[stored.exposureSource.kind]}；活动环境不证明场地开放或运营安全。` };
  }
  if (inferred !== "unknown") return { value: inferred, source: { kind: "rule_derived" as const, quote: (event.note ?? "").slice(0, 1200) }, status: "inferred" as const, reason: "由旧备注推测，尚未确认具体活动环境。" };
  return { value: "unknown" as const, source: stored.exposureSource, status: "unknown" as const, reason: "活动适用性未知；不能据此判断不受降雨影响。" };
}

type ActivityEvidence = { id: string; targetId?: string; effectiveStatus?: string; contentQuote?: string; applicableFrom?: string | null; applicableUntil?: string | null };
type ActivityWindow = { startTime?: string; endTime?: string; endDate?: string | null };
function activityWindow(date: string, event: ActivityWindow = {}) {
  const start = Date.parse(`${date}T${event.startTime ?? "00:00"}:00+08:00`);
  let end = event.endTime ? Date.parse(`${event.endDate ?? date}T${event.endTime}:00+08:00`) : Date.parse(`${date}T23:59:59.999+08:00`);
  if (event.endTime && !event.endDate && end < start) end += 86_400_000;
  return { start, end };
}
function coversActivity(from: string | null | undefined, until: string | null | undefined, window: { start: number; end: number }) {
  return Number.isFinite(window.start) && Number.isFinite(window.end) && window.end >= window.start &&
    (!from || Number.isFinite(Date.parse(from)) && Date.parse(from) <= window.start) &&
    (!until || Number.isFinite(Date.parse(until)) && Date.parse(until) >= window.end);
}
export function activitySourceIsGrounded(source: ActivitySource | undefined, date: string, facts: readonly ActivityEvidence[] = [], eventId?: string, eventTime?: ActivityWindow) {
  if (!source?.quote?.trim()) return false;
  const window = activityWindow(date, eventTime);
  if (!coversActivity(source.applicableFrom, source.applicableUntil, window)) return false;
  if (source.kind === "user_confirmed") return true;
  if (source.kind !== "external_evidence" || !source.evidenceIds?.length) return false;
  return source.evidenceIds.every(id => facts.some(fact => fact.id === id && (!eventId || fact.targetId === eventId) &&
    fact.effectiveStatus === "verified" && !!fact.contentQuote?.includes(source.quote!) && !!fact.applicableFrom && !!fact.applicableUntil &&
    coversActivity(fact.applicableFrom, fact.applicableUntil, window)));
}

/** Source identity is necessary but does not prove an environment conclusion. */
export function activityExposureIsGrounded(event: ActivityConditions & ActivityWindow & { date: string; id?: string; note?: string | null }, facts: readonly ActivityEvidence[] = []) {
  if (!event.exposure || event.exposure === "unknown" || projectActivityExposure(event).status === "conflict" ||
    !activitySourceIsGrounded(event.exposureSource, event.date, facts, event.id, event)) return false;
  if (event.exposureSource?.kind === "user_confirmed") return true;
  const text = event.exposureSource?.quote?.normalize("NFKC") ?? "";
  if (/并非|并不是|不是|不在室内|不表示|不代表|不能保证|无法保证|不保证|不一定|未核实|未确认|未知|可能|尚未|部分室内|主要在室内|室内为主/.test(text)) return false;
  return legacyExposure(text) === event.exposure;
}

export type ActivityEffortConstraint = { maxSteps?: number; maxAscentMeters?: number; maxWalkingDistanceMeters?: number; noCableCar?: boolean };
export function effortConstraintsFromText(text: string): ActivityEffortConstraint {
  return { ...(/不能(?:爬|走|上)?台阶|不(?:能|可)(?:走|爬|上)楼梯|不爬台阶/.test(text) ? { maxSteps: 0 } : {}),
    ...(/不能爬坡|不爬坡|不能爬升/.test(text) ? { maxAscentMeters: 0 } : {}),
    ...(/不能坐索道|不乘索道/.test(text) ? { noCableCar: true } : {}) };
}
function externalEffortValueSupported(field: keyof ActivityEffort, value: unknown, text: string) {
  const normalized = text.normalize("NFKC");
  // A quoted source is untrusted text. Negated, qualified and contradictory
  // measurements stay unknown instead of accepting a matching substring.
  if (/并非|并不是|不是|不表示|不代表|不能保证|无法保证|不保证|不一定|未核实|未确认|未知|可能|尚未/.test(normalized)) return false;
  if (field === "steps") {
    const counts = [...normalized.matchAll(/(\d+)\s*(?:级|个)\s*台阶|台阶(?:数)?\s*(?:为|:)?\s*(\d+)/g)].map(match => Number(match[1] ?? match[2]));
    if (value === 0 && /无台阶|没有台阶|零台阶|全程平路且不含台阶/.test(normalized)) return counts.every(count => count === 0) &&
      !/[一二三四五六七八九十百千万]+级台阶|(?:仍有|有|必经)台阶/.test(normalized.replace(/没有台阶/g, ""));
    return counts.length === 1 && counts[0] === value;
  }
  if (field === "requiresCableCar") {
    const unnecessary = /无需(?:乘坐)?索道|不需(?:要)?(?:乘坐)?索道/.test(normalized), necessary = /必须(?:乘坐)?索道|只能(?:乘坐)?索道/.test(normalized);
    return value === false ? unnecessary && !necessary : necessary && !unnecessary;
  }
  const expression = field === "ascentMeters" ? /爬升(?:高度)?\s*(?:为|:)?\s*(\d+(?:\.\d+)?)\s*(米|公里)/g :
    field === "walkingDistanceMeters" ? /步行(?:距离)?\s*(?:为|:)?\s*(\d+(?:\.\d+)?)\s*(米|公里)/g :
    /步行(?:时长)?\s*(?:为|:)?\s*(\d+(?:\.\d+)?)\s*(分钟|小时)/g;
  const numbers = [...normalized.matchAll(expression)].map(match => Number(match[1]) * (match[2] === "公里" ? 1000 : match[2] === "小时" ? 60 : 1));
  return numbers.length === 1 && numbers[0] === value;
}
export function checkActivityEffort(event: ActivityConditions & ActivityWindow & { date: string; id?: string }, constraints: ActivityEffortConstraint, facts: readonly ActivityEvidence[] = []) {
  const pairs: [keyof ActivityEffort, number | boolean | undefined][] = [["steps", constraints.maxSteps], ["ascentMeters", constraints.maxAscentMeters], ["walkingDistanceMeters", constraints.maxWalkingDistanceMeters], ["requiresCableCar", constraints.noCableCar ? false : undefined]];
  const relevant = pairs.filter(([,limit]) => limit !== undefined);
  const unknown: string[] = [], conflicts: string[] = [];
  for (const [field, limit] of relevant) {
    const value = event.effort?.[field];
    if (value == null || !activitySourceIsGrounded(event.effort?.source, event.date, facts, event.id, event) ||
      event.effort?.source.kind === "external_evidence" && !externalEffortValueSupported(field, value, event.effort.source.quote ?? "")) unknown.push(field);
    else if (typeof limit === "number" && typeof value === "number" && value > limit || limit === false && value === true) conflicts.push(field);
  }
  return { status: conflicts.length ? "conflict" as const : unknown.length ? "unknown" as const : "satisfied" as const, conflicts, unknown };
}

export function invalidateActivityConditions(): ActivityConditions {
  return { exposure: "unknown", exposureSource: unknownSource(), effort: { version: 1, level: "unknown", source: unknownSource() } };
}

export const contingencySchema = z.object({
  version: z.literal(1), id: z.string().min(1).max(80), trigger: z.enum(["rain", "unknown"]),
  targetDate: z.string().refine(isValidTripDate, "条件日期不是有效的日历日期。").nullable(), dayNumber: z.number().int().min(1).max(MAX_TRIP_DAYS).nullable(),
  eventIds: z.array(z.string().min(1).max(80)).max(32), action: z.enum(["indoor_replacement", "unknown"]),
  quote: z.string().trim().min(1).max(1200), status: z.enum(["pending", "disabled"]), source: activitySourceSchema,
});
export type RequestContingency = z.infer<typeof contingencySchema>;
export function normalizeModelContingencies(value: unknown): RequestContingency[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.slice(0, 32).flatMap((item, index) => {
    const input = record(item), text = quote(input.quote);
    if (!text) return [];
    const parsed = contingencySchema.safeParse({ ...input, version: 1, id: typeof input.id === "string" ? input.id : `condition-${index + 1}`,
      trigger: input.trigger === "rain" ? "rain" : "unknown", action: input.action === "indoor_replacement" ? "indoor_replacement" : "unknown",
      targetDate: input.targetDate ?? null, dayNumber: input.dayNumber ?? null, eventIds: Array.isArray(input.eventIds) ? input.eventIds : [],
      quote: text, status: "pending", source: { kind: "model_suggested", quote: text } });
    return parsed.success ? [parsed.data] : [];
  });
}
/** Called only at a new extraction/edit boundary, after M1 dates have resolved. */
export function deriveRequestContingencies<T extends { startDate: string | null; endDate: string | null; contingencies?: RequestContingency[] }>(snapshot: T, text: string): T {
  let dates: string[] = [];
  try { if (snapshot.startDate && snapshot.endDate) dates = tripRangeDates(snapshot.startDate, snapshot.endDate); } catch { /* unresolved dates remain pending */ }
  const existing = snapshot.contingencies ?? [];
  const derived = text.split(/[。；;\n]/).filter(clause => /(?:下雨|降雨|雨天)/.test(clause) && /(?:改|转|换)[^。；;]{0,10}室内/.test(clause)).map((clause,index): RequestContingency => {
    const day = clause.match(/第\s*([一二三四五六七八九十\d]+)\s*(?:天|日)/), dayNumber = day ? chineseNumber(day[1]) : null;
    const validDay = dayNumber && dayNumber <= MAX_TRIP_DAYS ? dayNumber : null;
    const explicit = clause.match(/\d{4}-\d{2}-\d{2}/)?.[0];
    const targetDate = validDay ? dates[validDay - 1] ?? null : explicit && dates.includes(explicit) ? explicit : null;
    const raw = clause.trim().slice(0,1200);
    return { version: 1, id: `rain-intent-${index + 1}`, trigger: "rain", targetDate, dayNumber: validDay, eventIds: [], action: "indoor_replacement", quote: raw, status: "pending", source: { kind: "rule_derived", quote: raw } };
  });
  const items = [...existing.map(item => ({ ...item, targetDate: item.dayNumber ? dates[item.dayNumber - 1] ?? null : dates.includes(item.targetDate ?? "") ? item.targetDate : null,
    status: item.status === "disabled" ? "disabled" as const : "pending" as const })), ...derived.filter(item => !existing.some(previous => previous.quote === item.quote))].slice(0,32);
  return items.length ? { ...snapshot, contingencies: items } : snapshot;
}
