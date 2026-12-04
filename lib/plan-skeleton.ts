import { z } from "zod";
import { confirmedRequestBudgetLimit } from "./budget-limit";
import { nextPlanDate, planEventEnd, planEventStart, tripDates, type PlanEvent } from "./plan";
import { validateTripHardTimes, getTripHardTimeConstraints } from "./trip-hard-constraints";
import type { RequestSnapshot } from "./trip-request";
import { MAX_TRIP_DAYS } from "./trip-range";
import { blankAsOmitted, clockSchema, compactCostSchema, compactCostUpperBound, compactDestinationSchema, compactEventSchema, compactPendingSchema, localKeySchema, modelDayNumber, modelNumber, optionalModelField, parsePlanningSchema, planningCountError, planningValidationError as invalid, type CompactEvent } from "./plan-generation-contract";

// Total nodes, including frozen transport/stays. The skeleton's eventLimit is advice.
export const MAX_DAY_EVENTS = 32;
export function dayEventAllowance(eventLimit: number, frozenCount: number) {
  const capacity = Math.max(0, MAX_DAY_EVENTS - frozenCount);
  const suggested = Math.max(0, Math.min(eventLimit - frozenCount, capacity));
  return { frozenCount, suggestedNewMin: Math.max(0, suggested - 2), suggestedNewMax: Math.min(capacity, suggested + 2), hardLimit: MAX_DAY_EVENTS };
}

const staySchema = z.object({
  key: localKeySchema, locationName: z.string().min(1).max(160),
  latitude: modelNumber(z.number().min(-90).max(90)), longitude: modelNumber(z.number().min(-180).max(180)),
  destinationContext: optionalModelField(compactDestinationSchema),
  billing: blankAsOmitted(z.enum(["per_night", "whole_stay"]).default("per_night")),
  generatedCosts: z.array(compactCostSchema).min(1).max(16), note: z.string().min(1).max(6000),
}).strip();
const daySchema = z.object({
  region: z.string().min(1).max(160), route: z.string().min(1).max(1200),
  coreAnchors: z.array(z.string().min(1).max(160)).max(24),
  startTime: clockSchema, endTime: clockSchema,
  budgetCents: modelNumber(z.number().int().min(0).max(2_000_000_000)), eventLimit: modelNumber(z.number().int().min(1).max(240)),
  stay: optionalModelField(z.object({ key: localKeySchema, startTime: clockSchema, endTime: clockSchema, endsNextDay: blankAsOmitted(z.boolean().default(false)) }).strip()),
  overnightTransportKey: optionalModelField(localKeySchema),
}).strip();
export const skeletonOutputSchema = z.object({
  stays: z.array(staySchema).max(MAX_TRIP_DAYS),
  transportAnchors: z.array(compactEventSchema.extend({ dayNumber: z.preprocess(modelDayNumber, z.number().int().min(1).max(MAX_TRIP_DAYS)),
    type: z.enum(["departure_transport", "return_transport", "local_transport"]),
  })).min(2).max(120),
  days: z.array(daySchema).min(2).max(MAX_TRIP_DAYS), pendingItems: blankAsOmitted(z.array(compactPendingSchema).max(24).default([])),
}).strip();
type SkeletonOutput = z.infer<typeof skeletonOutputSchema>;
export type PlanningSkeletonV1 = Omit<SkeletonOutput, "days"> & {
  version: 1;
  days: (SkeletonOutput["days"][number] & { dayNumber: number; date: string })[];
  budget: { hardLimitCents: number | null; globalMaxCents: number; dailyMaxCents: number };
};
export type FrozenPlanningAnchor = CompactEvent & {
  dayNumber: number; date: string; preservedEventId?: string;
  stayCheckoutTime?: string;
  stayCoverage?: { checkIn: string; checkOut: string; anchorKeys: string[] };
};
export type PlanDayBoundary = {
  dayNumber: number; date: string; startTime: string; endTime: string;
  previousNight: FrozenPlanningAnchor | null; tonight: FrozenPlanningAnchor | null;
  anchors: FrozenPlanningAnchor[];
};

export function skeletonAnchors(skeleton: PlanningSkeletonV1, snapshot: RequestSnapshot): FrozenPlanningAnchor[] {
  const constraints = getTripHardTimeConstraints(snapshot);
  const anchors: FrozenPlanningAnchor[] = skeleton.transportAnchors.map((anchor, index) => {
    const date = skeleton.days[anchor.dayNumber - 1]?.date;
    if (!date) throw invalid("SKELETON_INVALID_BOUNDARY", `交通 ${anchor.key} 日期超出行程。`, `transportAnchors.${index}.dayNumber`);
    const matching = constraints.filter(fact => {
      const type = fact.kind.startsWith("outbound") ? "departure_transport" : fact.kind.startsWith("return") ? "return_transport" : "local_transport";
      if (anchor.type !== type) return false;
      if (fact.legId && anchor.transportLegId) return anchor.transportLegId === fact.legId;
      const arrival = fact.role === "transport_arrival" || fact.role === "station_deadline";
      const text = `${anchor.title} ${anchor.locationName} ${anchor.note}`;
      return fact.date === (arrival && anchor.endsNextDay ? nextPlanDate(date) : date) &&
        (!fact.origin || text.includes(fact.origin)) && (!fact.destination || text.includes(fact.destination));
    });
    const eventIds = [...new Set(matching.flatMap(item => item.eventId ? [item.eventId] : []))];
    const legIds = [...new Set(matching.flatMap(item => item.legId ? [item.legId] : []))];
    if (eventIds.length > 1 || legIds.length > 1 || legIds.length && anchor.transportLegId && anchor.transportLegId !== legIds[0]) throw invalid("SKELETON_FACT_CONFLICT", `交通 ${anchor.key} 的已确认事实关联冲突。`, `transportAnchors.${index}.transportLegId`);
    return { ...anchor, date, preservedEventId: eventIds[0], transportLegId: legIds[0] ?? anchor.transportLegId };
  });
  for (const stay of skeleton.stays) {
    const nights = skeleton.days.filter(day => day.stay?.key === stay.key);
    for (const [index, day] of nights.entries()) {
      const whole = stay.billing === "whole_stay";
      const coverageDays = whole ? nights : [day];
      // Hotel occupancy until checkout is not continuous sleep. Freeze the
      // overnight rest only until the next day's planned start, retaining the
      // original checkout context. Transport arrival is never shortened.
      const nextStart = skeleton.days[day.dayNumber]?.startTime;
      const endTime = day.stay!.endsNextDay && nextStart && nextStart < day.stay!.endTime ? nextStart : day.stay!.endTime;
      anchors.push({ key: `${stay.key}-n${day.dayNumber}`, dayNumber: day.dayNumber, date: day.date,
        type: "accommodation", title: `住宿 · ${stay.locationName}`, locationName: stay.locationName,
        latitude: stay.latitude, longitude: stay.longitude, destinationContext: stay.destinationContext,
        startTime: day.stay!.startTime, endTime, endsNextDay: day.stay!.endsNextDay,
        stayCheckoutTime: day.stay!.endsNextDay ? day.stay!.endTime : undefined,
        generatedCosts: whole && index > 0 ? [] : stay.generatedCosts,
        note: stay.note, stayCoverage: { checkIn: coverageDays[0].date, checkOut: nextPlanDate(coverageDays.at(-1)!.date),
          anchorKeys: coverageDays.map(item => `${stay.key}-n${item.dayNumber}`) },
      });
    }
  }
  return anchors;
}

export function anchorAsEvent(anchor: FrozenPlanningAnchor): PlanEvent {
  return { ...anchor, id: anchor.preservedEventId ?? `anchor:${anchor.key}`, endDate: anchor.endsNextDay ? nextPlanDate(anchor.date) : undefined,
    coordinateSystem: "WGS84", costStatus: "estimated", costDraftCents: null, suggestedDurationSeconds: 1, generatedCosts: undefined,
    effort: anchor.effort ? { ...anchor.effort, version: 1, source: { kind: "model_suggested", quote: anchor.effort.quote ?? null } } : undefined,
  };
}

export function planDayBoundary(skeleton: PlanningSkeletonV1, dayNumber: number, snapshot: RequestSnapshot): PlanDayBoundary {
  const day = skeleton.days[dayNumber - 1];
  if (!day) throw invalid("SKELETON_INVALID_BOUNDARY", "分日日期不存在。", "dayNumber");
  const anchors = skeletonAnchors(skeleton, snapshot);
  const night = (number: number) => anchors.find(anchor => anchor.dayNumber === number &&
    (anchor.type === "accommodation" || anchor.endsNextDay)) ?? null;
  return { dayNumber, date: day.date, startTime: day.startTime, endTime: day.endTime,
    previousNight: night(dayNumber - 1), tonight: night(dayNumber), anchors: anchors.filter(anchor => anchor.dayNumber === dayNumber) };
}

function freeze<T>(value: T): T {
  if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}

/** No user place selection is created here. A stay is only a suggested planning base. */
export function freezePlanningSkeleton(raw: unknown, snapshot: RequestSnapshot): PlanningSkeletonV1 {
  const dates = tripDates(snapshot);
  const rawAnchors = raw && typeof raw === "object" && "transportAnchors" in raw && Array.isArray(raw.transportAnchors) ? raw.transportAnchors : [];
  const prepared = rawAnchors.map(anchor => {
    if (!anchor || typeof anchor !== "object" || Array.isArray(anchor)) return anchor;
    const dateIndex = typeof anchor.startDate === "string" ? dates.indexOf(anchor.startDate) : -1;
    return { ...anchor, dayNumber: anchor.dayNumber == null && dateIndex >= 0 ? dateIndex + 1 : modelDayNumber(anchor.dayNumber) };
  });
  // A supplied date must be checked even when the missing day number could not
  // be inferred. Never let DTO stripping hide an invalid or conflicting date.
  for (const [index, anchor] of prepared.entries()) {
    if (!anchor || typeof anchor !== "object" || Array.isArray(anchor) || anchor.startDate === undefined) continue;
    if (!dates.includes(anchor.startDate) || typeof anchor.dayNumber === "number" && anchor.startDate !== dates[anchor.dayNumber - 1]) {
      throw invalid("SKELETON_INVALID_BOUNDARY", "交通开始日期超出已确认日期范围，或与日序不一致。", `transportAnchors.${index}.startDate`);
    }
  }
  const parsed = parsePlanningSchema(skeletonOutputSchema,
    raw && typeof raw === "object" && "transportAnchors" in raw && Array.isArray(raw.transportAnchors) ? { ...raw, transportAnchors: prepared } : raw,
    "SKELETON_SCHEMA_INVALID");
  if (parsed.days.length !== dates.length) throw invalid("SKELETON_MISSING_DATES", "骨架日期必须完整覆盖已确认行程。", "days", undefined, { actual: parsed.days.length, limit: dates.length });
  const skeleton: PlanningSkeletonV1 = { ...parsed, version: 1,
    days: parsed.days.map((day, index) => ({ ...day, dayNumber: index + 1, date: dates[index] })),
    budget: { hardLimitCents: confirmedRequestBudgetLimit(snapshot), globalMaxCents: 0, dailyMaxCents: 0 },
  };
  const keys = [...parsed.stays, ...parsed.transportAnchors].map(item => item.key);
  if (new Set(keys).size !== keys.length) throw invalid("SKELETON_DUPLICATE_KEY", "骨架共享 key 重复。", ["stays", "transportAnchors"]);
  const stayKeys = new Set(parsed.stays.map(stay => stay.key));
  for (const day of skeleton.days) {
    const field = `days.${day.dayNumber - 1}`;
    if (day.startTime >= day.endTime) throw invalid("SKELETON_INVALID_BOUNDARY", `第 ${day.dayNumber} 天的细化时段无效。`, `${field}.startTime`, day.dayNumber);
    if (day.stay?.endsNextDay && day.stay.endTime > day.stay.startTime) throw invalid("SKELETON_INVALID_BOUNDARY", `第 ${day.dayNumber} 天住宿的跨日时长不能超过24小时。`, `${field}.stay.endTime`, day.dayNumber);
    if (day.stay && !stayKeys.has(day.stay.key)) throw invalid("SKELETON_INVALID_STAY_REF", "骨架住宿引用不存在。", `${field}.stay.key`, day.dayNumber);
    if (day.dayNumber === dates.length && (day.stay || day.overnightTransportKey)) throw invalid("SKELETON_INVALID_OVERNIGHT", "最后一天不能新增过夜安排。", field, day.dayNumber);
  }
  const anchors = skeletonAnchors(skeleton, snapshot);
  if (new Set(anchors.map(a => a.key)).size !== anchors.length) throw invalid("SKELETON_DUPLICATE_KEY", "骨架展开后的锚点 key 重复。", "anchors");
  const legIds = anchors.flatMap(anchor => anchor.transportLegId ? [anchor.transportLegId] : []);
  if (new Set(legIds).size !== legIds.length) throw invalid("SKELETON_DUPLICATE_TRANSPORT_REF", "不同冻结交通不能复用同一航段关联。", "transportAnchors.transportLegId");
  const events = anchors.map(anchorAsEvent);
  if (new Set(events.map(e => e.id)).size !== events.length) throw invalid("SKELETON_DUPLICATE_EVENT_REF", "骨架已确认事件引用重复。", "anchors");
  for (const direction of ["departure_transport", "return_transport"] as const) {
    const found = events.filter(event => event.type === direction);
    if (found.length !== 1 || found[0].dayNumber !== (direction === "departure_transport" ? 1 : dates.length)) throw invalid("SKELETON_MISSING_TRANSPORT", "骨架去返程必须各一次并在首末日。", "transportAnchors", undefined, { actual: found.length, limit: 1 });
  }
  const departure = events.find(e => e.type === "departure_transport")!;
  const returning = events.find(e => e.type === "return_transport")!;
  const sorted = [...events].sort((a, b) => +planEventStart(a) - +planEventStart(b));
  for (const [index, event] of sorted.entries()) {
    const duration = +planEventEnd(event) - +planEventStart(event);
    const anchor = anchors.find(item => (item.preservedEventId ?? `anchor:${item.key}`) === event.id)!;
    const field = `anchors.${anchors.indexOf(anchor)}`;
    if (!anchor.endsNextDay && event.endTime <= event.startTime) throw invalid("SKELETON_INVALID_BOUNDARY", "跨夜交通或住宿必须明确 endsNextDay。", field, event.dayNumber);
    if (duration <= 0 || duration > 86_400_000 || (event.endDate ?? event.date) > dates.at(-1)!) throw invalid("SKELETON_INVALID_BOUNDARY", `骨架 ${event.title} 的跨日时刻无效。`, field, event.dayNumber);
    if (index && +planEventStart(event) < +planEventEnd(sorted[index - 1])) throw invalid("SKELETON_TIME_OVERLAP", `骨架「${sorted[index - 1].title}」与「${event.title}」时段重叠；调整住宿休息或交通安排以消除冲突。`, [field, `anchors.${events.indexOf(sorted[index - 1])}`], event.dayNumber);
    if (event.type === "accommodation" && (+planEventStart(event) < +planEventEnd(departure) || +planEventEnd(event) > +planEventStart(returning))) throw invalid("SKELETON_INVALID_BOUNDARY", "骨架住宿超出去返程边界。", field, event.dayNumber);
  }
  const hardErrors = validateTripHardTimes(events, snapshot);
  if (hardErrors.length) throw invalid("SKELETON_HARD_TIME_CONFLICT", hardErrors.join("；"), "transportAnchors", undefined, { actual: hardErrors.length });
  for (const day of skeleton.days) {
    const overnight = anchors.filter(anchor => anchor.dayNumber === day.dayNumber && anchor.endsNextDay && anchor.type !== "accommodation");
    const field = `days.${day.dayNumber - 1}`;
    if (day.dayNumber < dates.length && Number(Boolean(day.stay)) + overnight.length !== 1) throw invalid("SKELETON_MISSING_OVERNIGHT", `第 ${day.dayNumber} 天必须唯一安排住宿或夜车。`, field, day.dayNumber);
    if (day.overnightTransportKey !== overnight[0]?.key) throw invalid("SKELETON_INVALID_OVERNIGHT", `第 ${day.dayNumber} 天夜车交接引用不一致。`, `${field}.overnightTransportKey`, day.dayNumber);
    const previous = planDayBoundary(skeleton, day.dayNumber, snapshot).previousNight;
    if (previous?.endsNextDay && day.startTime < previous.endTime) throw invalid("SKELETON_INVALID_BOUNDARY", `第 ${day.dayNumber} 天早于前夜释放边界。`, `${field}.startTime`, day.dayNumber);
    const tonight = anchors.find(anchor => anchor.dayNumber === day.dayNumber && anchor.type === "accommodation");
    const fromCity = previous?.destinationContext?.city;
    const toCity = tonight?.destinationContext?.city;
    if (fromCity && toCity && fromCity !== toCity && !anchors.some(anchor => anchor.dayNumber === day.dayNumber && anchor.type === "local_transport")) {
      throw invalid("SKELETON_MISSING_TRANSFER", `第 ${day.dayNumber} 天住宿换城缺少城际交通交接。`, field, day.dayNumber);
    }
    const anchoredCount = anchors.filter(anchor => anchor.dayNumber === day.dayNumber).length;
    if (anchoredCount > MAX_DAY_EVENTS) throw planningCountError(`第 ${day.dayNumber} 天冻结节点`, `days.${day.dayNumber - 1}.anchors`, anchoredCount, MAX_DAY_EVENTS, day.dayNumber);
  }
  for (const [index, stay] of skeleton.stays.entries()) {
    const nights = skeleton.days.filter(day => day.stay?.key === stay.key);
    if (!nights.length || nights.some((day, index) => index > 0 && day.dayNumber !== nights[index - 1].dayNumber + 1)) throw invalid("SKELETON_INVALID_STAY_COVERAGE", "同一住宿引用只能覆盖连续夜晚，换城后请使用独立住宿 key。", `stays.${index}.key`);
    if (stay.generatedCosts.some(cost => cost.category !== "accommodation" || cost.coverage)) throw invalid("SKELETON_INVALID_COST", "全局住宿费用由代码按入住区间建立覆盖，不能自带覆盖引用。", `stays.${index}.generatedCosts`);
    skeleton.budget.globalMaxCents += stay.generatedCosts.reduce((sum, cost) => sum + (stay.billing === "per_night"
      ? compactCostUpperBound(cost, snapshot) * nights.length : compactCostUpperBound(cost, snapshot, nights.length)), 0);
  }
  for (const [index, anchor] of skeleton.transportAnchors.entries()) {
    if (!anchor.generatedCosts.length || anchor.generatedCosts.some(cost => cost.coverage || !["transport", "local_transport"].includes(cost.category) || ["per_night", "per_room_per_night"].includes(cost.unit))) throw invalid("SKELETON_INVALID_COST", "全局交通须独立计费，覆盖由代码建立；按晚计价只适用于住宿。", `transportAnchors.${index}.generatedCosts`);
    skeleton.budget.globalMaxCents += anchor.generatedCosts.reduce((sum, cost) => sum + compactCostUpperBound(cost, snapshot), 0);
  }
  skeleton.budget.dailyMaxCents = skeleton.days.reduce((sum, day) => sum + day.budgetCents, 0);
  if (anchors.length > 240) throw planningCountError("骨架全程冻结节点", "anchors", anchors.length, 240);
  if (skeleton.budget.hardLimitCents !== null && skeleton.budget.globalMaxCents + skeleton.budget.dailyMaxCents > skeleton.budget.hardLimitCents) {
    throw invalid("SKELETON_BUDGET_EXCEEDED", "全局住宿交通与每日额度之和超过已确认硬预算。", "budget", undefined,
      { actual: skeleton.budget.globalMaxCents + skeleton.budget.dailyMaxCents, limit: skeleton.budget.hardLimitCents });
  }
  return freeze(skeleton);
}
