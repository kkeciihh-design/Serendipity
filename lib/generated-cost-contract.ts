import { z } from "zod";
import type { PlanCostItem } from "./budget";
import type { PlanEvent } from "./plan";
import type { RequestSnapshot } from "./trip-request";
import { isValidTripDate, MAX_PLAN_EVENTS, MAX_TRIP_NIGHTS, tripNightCount } from "./trip-range";

export const GENERATED_COST_MODEL_INSTRUCTIONS = `新费用使用事件内 generatedCosts 数组。每项格式：{"version":1,"id":"独立稳定费用ID","category":"transport|accommodation|meal|ticket|local_transport|other","currency":"CNY","unit":"one_time|per_person|per_room_per_night|per_night|per_ticket","amount":{"kind":"unit|total","minCents":3000,"maxCents":5000},"coverage":{"id":"一次消费的稳定ID","eventIds":["关联活动ID"],"segmentId":"可选逻辑交通段ID","checkIn":"住宿必填YYYY-MM-DD","checkOut":"住宿必填YYYY-MM-DD"},"quantity":1,"basis":"估算依据"}。字段示例中的枚举须选单个合法值。金额均为人民币整数分，unit表示单价，total表示合计；未知上下限均用null，免费明确写0。数量从已确认人数/房数/入住覆盖推导，模型quantity只供核对，不得对合计再乘人/房/晚。区间上限参与硬预算校验，不能改取中间值。相同接驳复用coverage.segmentId与相同价格，不同接驳用不同身份；正文变化不得改价。已由其他费用eventIds覆盖的活动可给空数组；否则不能用[]省略未知费用。估算不代表用户确认、已付或已核验。`;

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
  const dto = generatedCostSchema.parse(input);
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
