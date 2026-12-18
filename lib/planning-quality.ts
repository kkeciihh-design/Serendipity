import { formatPlanDate, planEventEnd, type PlanContent, type PlanEvent } from "./plan";
import type { RequestSnapshot } from "./trip-request";
import { exactTransportTimeCopy } from "./trip-hard-constraints";

// Internal scheduling policy, NOT verified venue opening hours. Keep overrides
// here so normalization and validation use the same boundary. Real opening-hour
// evidence must be verified separately; these defaults must never assert it.
const visitPlanningPolicy = { defaultEnd: "17:30", quanzhouKaiyuanEnd: "18:00" } as const;

function visitPlanningEnd(event: PlanEvent, snapshot: RequestSnapshot) {
  if (event.type !== "activity") return null;
  const name = `${event.title} ${event.locationName ?? ""}`;
  if (/夜场|夜游专场|夜间开放/.test(`${name} ${event.note ?? ""}`)) return null;
  const nearbyLeisure = /茶馆|喝茶|慢喝|咖啡|小吃|散步|漫步|闲逛|夜市/.test(name) &&
    /周边|附近|一带|山门外|门口/.test(name) && !/参观|游览|参拜|入寺|进寺/.test(event.title);
  if (nearbyLeisure) return null;
  if (/开元寺/.test(name) && /泉州/.test(snapshot.destination ?? "")) return visitPlanningPolicy.quanzhouKaiyuanEnd;
  return /寺(?:庙)?|博物馆|博物院|古迹|纪念馆|故居|遗址/.test(name) ? visitPlanningPolicy.defaultEnd : null;
}

function hasArrivalLuggageAdvice(arrival: PlanEvent, events: PlanEvent[]) {
  const arrivalDate = formatPlanDate(planEventEnd(arrival));
  return events.some(event => (event.id === arrival.id || event.date === arrivalDate) &&
    /寄存|存包|存放行李|行李存放/.test(`${event.title} ${event.note ?? ""}`));
}

// Only new generation calls this function; stored versions are never migrated.
export function normalizeGeneratedQuality(plan: PlanContent, snapshot: RequestSnapshot): PlanContent {
  return { events: plan.events.map((event) => {
    if (event.locked || event.status === "confirmed") return { ...event };
    const closing = visitPlanningEnd(event, snapshot);
    let note = exactTransportTimeCopy(event.note ?? "", snapshot);
    let endTime = event.endTime;
    if (closing && event.startTime < closing && endTime > closing && (!event.endDate || event.endDate === event.date)) {
      endTime = closing;
      note += ` 建议在 ${closing} 前结束游览；实际开放时间请以场馆当日公告为准。`;
    }
    if (event.type === "departure_transport" && event.endTime >= "11:00" && event.endTime <= "14:00" && !hasArrivalLuggageAdvice(event, plan.events)) {
      note += " 如需寄存行李，请先核实可用服务、位置和时间，再按当日行程安排。";
    }
    return { ...event, endTime, note: note || null };
  }), pendingItems: plan.pendingItems.map((item) => ({ ...item, title: exactTransportTimeCopy(item.title, snapshot), reason: exactTransportTimeCopy(item.reason, snapshot) })) };
}

export function validateVisitHours(events: PlanEvent[], snapshot: RequestSnapshot) {
  return events.flatMap((event) => {
    const closing = visitPlanningEnd(event, snapshot);
    return closing && (event.startTime >= closing || event.endTime > closing || event.endDate && event.endDate !== event.date)
      ? [`${event.title} 安排偏晚（建议不晚于 ${closing}），请提前调整；实际开放时间请以场馆当日公告为准。`] : [];
  });
}

export function validateArrivalLunch(events: PlanEvent[]) {
  const arrival = events.find((event) => event.type === "departure_transport");
  if (!arrival || arrival.endTime < "11:00" || arrival.endTime > "14:00") return [];
  const arrivalDate = formatPlanDate(planEventEnd(arrival));
  const lunch = events.find((event) => event.date === arrivalDate && event.type === "meal" && event.startTime >= arrival.endTime && event.startTime <= "14:30");
  return lunch ? [] : ["中午到达当日应在到达后、14:30前安排午餐；如需寄存行李，请先核实可用服务并结合当日行程安排。"];
}
