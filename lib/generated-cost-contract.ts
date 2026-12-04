import { z } from "zod";
import { normalizeGeneratedChineseText } from "./ai-normalizer";
import type { PlanCostItem } from "./budget";
import type { PlanEvent } from "./plan";
import type { RequestSnapshot } from "./trip-request";
import { isValidTripDate, MAX_PLAN_EVENTS, MAX_TRIP_NIGHTS, tripNightCount } from "./trip-range";

export const GENERATED_COST_MODEL_INSTRUCTIONS = `新费用使用事件内 generatedCosts 数组。每项格式：{"version":1,"id":"独立稳定费用ID","category":"transport|accommodation|meal|ticket|local_transport|other","currency":"CNY","unit":"one_time|per_person|per_room_per_night|per_night|per_ticket","amount":{"kind":"unit|total","minCents":3000,"maxCents":5000},"coverage":{"id":"一次消费的稳定ID","eventIds":["关联活动ID"],"segmentId":"可选逻辑交通段ID","checkIn":"住宿必填YYYY-MM-DD","checkOut":"住宿必填YYYY-MM-DD"},"quantity":1,"basis":"估算依据"}。字段示例中的枚举须选单个合法值。金额均为人民币整数分，unit表示单价，total表示合计；未知上下限均用null，免费明确写0。休息、缓冲、自由活动、散步、返程准备等无强制消费节点写0；无法判断是否消费时写null，不能留空数组。仅当其他费用的eventIds明确覆盖该活动时才可用空数组。数量从已确认人数/房数/入住覆盖推导，模型quantity只供核对，不得对合计再乘人/房/晚。区间上限参与硬预算校验，不能改取中间值。相同接驳复用coverage.segmentId与相同价格，不同接驳用不同身份；正文变化不得改价。已由其他费用eventIds覆盖的活动可给空数组；否则不能用[]省略未知费用。估算不代表用户确认、已付或已核验。`;

const cents = z.number().int().min(0).max(2_000_000_000).nullable();
const date = z.string().refine(isValidTripDate, "费用覆盖日期不是有效日历日期。");

/** Versioned AI estimate only: this DTO grants no confirmation/payment authority. */
export const generatedCostSchema = z.object({
  version: z.literal(1),
  id: z.string().trim().min(1).max(80),
  category: z.enum(["transport", "accommodation", "meal", "ticket", "local_transport", "other"]),
  currency: z.literal("CNY"),
  unit: z.enum(["one_time", "per_person", "per_room_per_night", "per_night", "per_ticket"]),
  amount: z.object({ kind: z.enum(["unit", "total"]), minCents: cents, maxCents: cents }).superRefine((amount, ctx) => {
    if (amount.minCents === null && amount.maxCents !== null || amount.minCents !== null && amount.maxCents !== null && amount.maxCents < amount.minCents) {
      ctx.addIssue({ code: "custom", message: "费用未知时上下限均须为 null；区间上限不能低于下限。" });
    }
  }),
  // An identity describes one billable occurrence, not a place or equal price.
  coverage: z.object({
    id: z.string().trim().min(1).max(120),
    eventIds: z.array(z.string().trim().min(1).max(80)).min(1).max(MAX_PLAN_EVENTS),
    segmentId: z.string().trim().min(1).max(120).optional(),
    checkIn: date.optional(), checkOut: date.optional(),
  }).superRefine((coverage, ctx) => {
    if (Boolean(coverage.checkIn) !== Boolean(coverage.checkOut) || coverage.checkIn && coverage.checkOut && tripNightCount(coverage.checkIn, coverage.checkOut) < 1) {
      ctx.addIssue({ code: "custom", message: "入住费用覆盖必须有合法的入住和退房日期。" });
    }
  }),
  quantity: z.number().int().min(1).max(10000).optional(),
  basis: z.string().trim().min(1).max(600),
});
export type GeneratedCostDTO = z.infer<typeof generatedCostSchema>;


export type GeneratedCostNormalization = {
  eventId: string;
  field: string;
  reason: "empty_uncovered_costs_filled_free" | "empty_uncovered_costs_filled_unknown" | "numeric_string_coerced" | "invalid_cost_entry_removed" | "event_date_corrected" | "event_time_inferred" | "invalid_end_date_removed" | "invalid_cost_amount_unknown" | "invalid_generated_cost_container_cleared" | "quantity_numeric_string_coerced" | "event_day_number_corrected" | "event_day_number_inferred" | "event_schedule_overlap_nudged" | "empty_uncovered_costs_preserved_legacy_amount";
};

type ModelRecord = Record<string, unknown>;

function record(value: unknown): ModelRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as ModelRecord : {};
}

function modelCents(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "number" && typeof value !== "string") return null;
  const numeric = typeof value === "number" ? value : /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) : NaN;
  return Number.isFinite(numeric) && numeric >= 0 && numeric <= 2_000_000_000 ? Math.round(numeric) : null;
}

function fallbackCategory(type: unknown): GeneratedCostDTO["category"] {
  if (type === "accommodation") return "accommodation";
  if (type === "meal") return "meal";
  if (type === "local_transport" || type === "departure_transport" || type === "return_transport") return "local_transport";
  return "other";
}

function noMandatorySpend(event: ModelRecord) {
  const type = String(event.type ?? "").toLowerCase();
  const id = String(event.id ?? "").toLowerCase();
  const titleAndNote = String(event.title ?? "").toLowerCase();
  const titleAndDetails = (titleAndNote + " " + String(event.note ?? "")).toLowerCase();
  // Service/optional spending is unknown even when the surrounding activity is a rest or walk.
  if (/寄存|补水|咖啡|茶饮|出租车|网约车|打车|购买食品/.test(titleAndDetails)) return false;
  const hasMandatoryCharge = /门票|购票|票价|收费|游船|船票|观光车|电瓶车|索道|缆车|\bticket\b|\bfare\b|\bcruise\b|\bboat\b|\btram\b|cable car/i.test(titleAndDetails);
  if (hasMandatoryCharge) return false;
  if (type === "rest" || type === "preparation" || /(?:^|[-_. ])(?:buffer|free|rest|break|stroll|walk|return[_ -]?prep|departure[_ -]?prep)(?:$|[-_. ])/i.test(id)) return true;
  return /(?:缓冲|机动|自由活动|休息|午休|散步|漫步|返程准备|行前准备|出发准备|收拾行李|整理行李|免费|free time|free activity|\bbuffer\b|\brest\b|rest break|\bstroll\b|walk along)/i.test(titleAndNote);
}

function uniqueGeneratedCostId(base: string, used: Set<string>) {
  const normalized = base.slice(0, 80) || "auto-cost";
  if (!used.has(normalized)) { used.add(normalized); return normalized; }
  for (let suffix = 2; ; suffix += 1) {
    const ending = "-" + suffix;
    const candidate = normalized.slice(0, 80 - ending.length) + ending;
    if (!used.has(candidate)) { used.add(candidate); return candidate; }
  }
}

function normalizeCostDto(value: unknown, event: ModelRecord, index: number, usedIds: Set<string>, knownEventIds: Set<string>, repairs: GeneratedCostNormalization[]): GeneratedCostDTO | null {
  const input = record(value);
  if (!Object.keys(input).length) {
    repairs.push({ eventId: String(event.id), field: "generatedCosts[" + index + "]", reason: "invalid_cost_entry_removed" });
    return null;
  }
  const amount = record(input.amount);
  const coverage = record(input.coverage);
  const rawMin = amount.minCents;
  const rawMax = amount.maxCents;
  const minCents = modelCents(rawMin);
  let maxCents = modelCents(rawMax);
  if ((typeof rawMin === "string" && minCents !== null) || (typeof rawMax === "string" && maxCents !== null)) {
    repairs.push({ eventId: String(event.id), field: "generatedCosts[" + index + "].amount", reason: "numeric_string_coerced" });
  }
  let normalizedMin = minCents;
  if (normalizedMin === null && maxCents !== null || normalizedMin !== null && maxCents !== null && maxCents < normalizedMin) {
    normalizedMin = null;
    maxCents = null;
  }
  const eventId = String(event.id);
  const eventIds = Array.isArray(coverage.eventIds)
    ? Array.from(new Set(coverage.eventIds.filter((id): id is string => typeof id === "string" && knownEventIds.has(id))))
    : [];
  if (!eventIds.includes(eventId)) eventIds.push(eventId);
  const checkIn = typeof coverage.checkIn === "string" && isValidTripDate(coverage.checkIn) ? coverage.checkIn : undefined;
  const checkOut = typeof coverage.checkOut === "string" && isValidTripDate(coverage.checkOut) ? coverage.checkOut : undefined;
  const validStay = Boolean(checkIn && checkOut && tripNightCount(checkIn!, checkOut!) > 0);
  const rawQuantity = typeof input.quantity === "string" && /^\d+$/.test(input.quantity.trim()) ? Number(input.quantity) : input.quantity;
  const quantity = typeof rawQuantity === "number" && Number.isFinite(rawQuantity) ? Math.max(1, Math.min(10_000, Math.round(rawQuantity))) : undefined;
  if (typeof input.quantity === "string" && quantity !== undefined) repairs.push({ eventId, field: "generatedCosts[" + index + "].quantity", reason: "quantity_numeric_string_coerced" });
  const allowedCategories = ["transport", "accommodation", "meal", "ticket", "local_transport", "other"];
  const allowedUnits = ["one_time", "per_person", "per_room_per_night", "per_night", "per_ticket"];
  const category = allowedCategories.includes(String(input.category)) ? input.category as GeneratedCostDTO["category"] : fallbackCategory(event.type);
  const unit = allowedUnits.includes(String(input.unit)) ? input.unit as GeneratedCostDTO["unit"]
    : category === "meal" ? "per_person" : category === "accommodation" ? "per_room_per_night" : "one_time";
  const baseId = typeof input.id === "string" && input.id.trim() ? input.id.trim() : "auto-cost:" + eventId + ":" + (index + 1);
  const id = uniqueGeneratedCostId(baseId, usedIds);
  const amountKind = amount.kind === "unit" ? "unit" : "total";
  const basis = typeof input.basis === "string" && input.basis.trim() ? input.basis.trim().slice(0, 600) : "自动补齐字段；具体费用仍需按现场或官方信息确认。";
  return generatedCostSchema.parse({
    version: 1,
    id,
    category,
    currency: "CNY",
    unit,
    amount: { kind: amountKind, minCents: normalizedMin, maxCents },
    coverage: {
      id: typeof coverage.id === "string" && coverage.id.trim() ? coverage.id.trim().slice(0, 120) : "auto-coverage:" + eventId + ":" + (index + 1),
      eventIds,
      ...(typeof coverage.segmentId === "string" && coverage.segmentId.trim() ? { segmentId: coverage.segmentId.trim().slice(0, 120) } : {}),
      ...(validStay ? { checkIn, checkOut } : {}),
    },
    ...(quantity ? { quantity } : {}),
    basis: normalizeGeneratedChineseText(basis) || "具体费用请按现场或官方信息确认。",
  });
}

/** Coerce small AI DTO defects and fill only uncovered empty arrays before strict cost validation. */
export function normalizeGeneratedCostDraft(events: unknown[]): { events: unknown[]; repairs: GeneratedCostNormalization[] } {
  const repairs: GeneratedCostNormalization[] = [];
  const records = events.map(record);
  const knownEventIds = new Set(records.map((event) => event.id).filter((id): id is string => typeof id === "string"));
  const usedIds = new Set<string>();
  const normalized: ModelRecord[] = records.map((event): ModelRecord => {
    if (event.generatedCosts === undefined) return { ...event };
    const rawCosts = Array.isArray(event.generatedCosts) ? event.generatedCosts : [];
    if (!Array.isArray(event.generatedCosts)) repairs.push({ eventId: String(event.id), field: "generatedCosts", reason: "invalid_generated_cost_container_cleared" });
    const costs = rawCosts.map((item, index) => normalizeCostDto(item, event, index, usedIds, knownEventIds, repairs)).filter((item): item is GeneratedCostDTO => item !== null);
    return { ...event, generatedCosts: costs };
  });
  const coveredIds = new Set<string>();
  for (const event of normalized) {
    const costs = Array.isArray(event.generatedCosts) ? event.generatedCosts as GeneratedCostDTO[] : [];
    for (const cost of costs) for (const coveredId of cost.coverage.eventIds) coveredIds.add(coveredId);
  }
  for (const event of normalized) {
    if (!Array.isArray(event.generatedCosts) || event.generatedCosts.length !== 0 || typeof event.id !== "string" || coveredIds.has(event.id)) continue;
    if (event.locked || event.status === "confirmed" || event.costStatus === "user_confirmed") continue;
    const legacyAmount = modelCents(event.costDraftCents);
    const free = noMandatorySpend(event) || legacyAmount === 0;
    const category = fallbackCategory(event.type);
    const unit: GeneratedCostDTO["unit"] = category === "meal" ? "per_person" : category === "accommodation" ? "per_room_per_night" : "one_time";
    const id = uniqueGeneratedCostId("auto:" + event.id, usedIds);
    const reason = free ? "empty_uncovered_costs_filled_free" : legacyAmount !== null ? "empty_uncovered_costs_preserved_legacy_amount" : "empty_uncovered_costs_filled_unknown";
    const minCents = free ? 0 : legacyAmount;
    event.generatedCosts = [{
      version: 1,
      id,
      category,
      currency: "CNY",
      unit,
      amount: { kind: unit === "one_time" ? "total" : "unit", minCents, maxCents: minCents },
      coverage: { id: ("auto-coverage:" + event.id).slice(0, 120), eventIds: [event.id] },
      basis: free ? "无强制消费或已明确免费，按无额外费用记录。"
        : legacyAmount !== null ? "按提供的金额估算，具体计价仍需核对。"
          : "费用未定，按需现场确认。",
    }];
    repairs.push({ eventId: event.id, field: "generatedCosts", reason });
    coveredIds.add(event.id);
  }
  for (const event of normalized) {
    const costs = event.generatedCosts as GeneratedCostDTO[] | undefined;
    if (costs?.some(cost => cost.amount.minCents === null)) {
      event.costDraftCents = null;
      event.costStatus = "pending_confirmation";
    }
  }
  return { events: normalized, repairs };
}

export const generatedCostProvenanceSchema = z.object({
  version: z.literal(1),
  input: generatedCostSchema,
  derivedQuantity: z.number().int().min(1).max(10000),
  diagnostics: z.array(z.string().max(240)).max(20),
});

function overnightCount(event: PlanEvent) {
  const explicit = event.endDate && tripNightCount(event.date, event.endDate);
  return explicit || (event.endTime < event.startTime ? 1 : 0);
}

/** Convert a new estimate without looking at human-readable note/title prices. */
export function generatedCostToPlanCost(input: GeneratedCostDTO, event: PlanEvent, events: PlanEvent[], snapshot: RequestSnapshot): PlanCostItem {
  const dto = generatedCostSchema.parse({ ...input, basis: normalizeGeneratedChineseText(input.basis) || "具体费用请按现场或官方信息确认。" });
  const eventIds = new Set(events.map((item) => item.id));
  if (!dto.coverage.eventIds.includes(event.id) || dto.coverage.eventIds.some((id) => !eventIds.has(id))) {
    throw new Error(`费用 ${dto.id} 的覆盖关联必须包含所属活动且所有活动必须存在。`);
  }
  const diagnostics: string[] = [];
  const travelerCount = snapshot.travelerCount ?? 1;
  if (snapshot.travelerCount === null) diagnostics.push("需求人数未知，数量暂按 1 人估算。");
  const roomCount = event.accommodationSelection?.roomCount ?? Math.ceil(travelerCount / 2);
  const stay = dto.coverage.checkIn && dto.coverage.checkOut ? dto.coverage : undefined;
  const nightCount = stay ? tripNightCount(stay.checkIn!, stay.checkOut!) : overnightCount(event) || 1;
  const nightly = dto.unit === "per_room_per_night" || dto.unit === "per_night";
  if (nightly) {
    if (dto.category !== "accommodation" || event.type !== "accommodation") throw new Error(`费用 ${dto.id} 的按晚计价只适用于住宿。`);
    if (nightCount > MAX_TRIP_NIGHTS || nightCount > tripNightCount(snapshot.startDate, snapshot.endDate) ||
      stay && (stay.checkIn! < snapshot.startDate! || stay.checkOut! > snapshot.endDate! || event.date < stay.checkIn! || event.date >= stay.checkOut!)) {
      throw new Error(`费用 ${dto.id} 的入住覆盖或计费晚数超出行程范围。`);
    }
    const coveredStays = events.filter((item) => dto.coverage.eventIds.includes(item.id));
    const coverageStart = stay?.checkIn ?? event.date;
    const coverageEnd = stay?.checkOut ?? new Date(Date.parse(`${event.date}T00:00:00Z`) + nightCount * 86_400_000).toISOString().slice(0, 10);
    if (coveredStays.some((item) => item.type !== "accommodation" || item.date < coverageStart || item.date >= coverageEnd)) {
      throw new Error(`费用 ${dto.id} 的每个住宿覆盖活动都必须处于其入住至退房的计费范围内。`);
    }
    if (!stay) diagnostics.push("未单列入住覆盖日期，按该住宿事件跨夜范围计算；日内入住节点计一晚。");
    if (!event.accommodationSelection && dto.unit === "per_room_per_night") diagnostics.push(`房间尚未确认，按 ${travelerCount} 人暂估 ${roomCount} 间房。`);
  }
  const derivedQuantity = dto.unit === "one_time" ? 1 : dto.unit === "per_room_per_night" ? roomCount * nightCount : dto.unit === "per_night" ? nightCount : travelerCount;
  if (dto.quantity !== undefined && dto.quantity !== derivedQuantity) diagnostics.push(`模型数量 ${dto.quantity} 与需求/事件推导数量 ${derivedQuantity} 不一致，使用推导数量。`);
  const total = dto.amount.kind === "total";
  return {
    id: `generated-${dto.id}`,
    linkedEventId: event.id,
    category: dto.category,
    currency: "CNY",
    // A supplied group total must never be multiplied a second time. Its
    // original pricing unit and factors remain in versioned provenance.
    unit: total ? "one_time" : dto.unit,
    unitAmountCents: dto.amount.minCents,
    unitAmountMaxCents: dto.amount.maxCents,
    quantity: !total && dto.unit === "per_ticket" ? derivedQuantity : null,
    ...(!total && dto.unit === "per_person" && dto.category === "meal" ? { dinerCount: travelerCount } : {}),
    ...(!total && nightly ? { nightCount } : {}),
    ...(!total && dto.unit === "per_room_per_night" ? { roomCount } : {}),
    certainty: dto.amount.minCents === null ? "pending_confirmation" : "estimated",
    paymentStatus: "not_paid", source: "ai_draft", eventRemoved: false,
    note: dto.basis.slice(0, 240), estimateBasis: "structured_v1",
    generation: { version: 1, input: dto, derivedQuantity, diagnostics },
  };
}

export function structuredGeneratedCosts(events: PlanEvent[], snapshot: RequestSnapshot): PlanCostItem[] {
  const grouped = new Map<string, { event: PlanEvent; cost: PlanCostItem }>();
  for (const event of events) {
    if (!event.generatedCosts || event.locked || event.status === "confirmed" || event.costStatus === "user_confirmed") continue;
    for (const dto of event.generatedCosts) {
      const cost = generatedCostToPlanCost(dto, event, events, snapshot);
      const key = `${dto.category}:${dto.coverage.segmentId ?? dto.coverage.id}`;
      const previous = grouped.get(key);
      if (!previous) { grouped.set(key, { event, cost }); continue; }
      // Prefer the dedicated transport node when both its own DTO and another
      // event's embedded transfer refer to this same logical segment.
      const preferCurrent = event.type === "local_transport" && previous.event.type !== "local_transport";
      const winner = preferCurrent ? cost : previous.cost;
      const loser = preferCurrent ? previous.cost : cost;
      if (JSON.stringify([winner.unit, winner.unitAmountCents, winner.unitAmountMaxCents, winner.generation!.derivedQuantity]) !==
        JSON.stringify([loser.unit, loser.unitAmountCents, loser.unitAmountMaxCents, loser.generation!.derivedQuantity])) {
        throw new Error(`费用覆盖 ${dto.coverage.id} 的重复估算冲突，请统一同一接驳的价格和计价单位。`);
      }
      winner.generation!.input.coverage.eventIds = [...new Set([
        ...winner.generation!.input.coverage.eventIds, ...loser.generation!.input.coverage.eventIds,
      ])].sort();
      // Unioned references must still agree with a nightly bill's interval.
      generatedCostToPlanCost(winner.generation!.input, preferCurrent ? event : previous.event, events, snapshot);
      if (preferCurrent) grouped.set(key, { event, cost });
    }
  }
  const result = [...grouped.values()].map(({ cost }) => cost);
  for (const event of events.filter((item) => item.generatedCosts?.length === 0 && !item.locked && item.status !== "confirmed" && item.costStatus !== "user_confirmed")) {
    // A shared bill's owning event may already be confirmed/locked. It is
    // deliberately not regenerated above, but remains valid coverage while
    // the caller preserves that existing cost fact.
    if (!events.some((owner) => owner.generatedCosts?.some((cost) => cost.coverage.eventIds.includes(event.id)))) {
      throw new Error(`活动 ${event.id} 的空费用数组必须由另一笔费用明确覆盖；免费请提供金额 0，未知请提供 null。`);
    }
  }
  if (new Set(result.map((cost) => cost.id)).size !== result.length) throw new Error("结构化费用 ID 重复，请为不同费用使用稳定且独立的 ID。");
  return result;
}
