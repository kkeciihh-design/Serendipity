import { tripDates } from "../../lib/plan";
import type { RequestSnapshot } from "../../lib/trip-request";
import type { CompactCost, CompactEvent, PlanDayOutput, PlanCompletion } from "../../lib/plan-generation-contract";

export const syntheticNote = "从车站出口步行到公交站，乘公交到公园南门，按入口 → 湖边步道 → 展厅 → 北门游览；中午在附近街区吃当地米粉，晚餐后原路乘公交回住宿片区。提前核对官方预约渠道；雨天改为展厅，体力不足时减少步行并保留休息。";
export function compactCost(category: CompactCost["category"] = "other", cents = 1000, unit: CompactCost["unit"] = "one_time"): CompactCost {
  return { category, unit, amount: { kind: "unit", minCents: cents, maxCents: cents }, basis: "隔离合成参考价，未实时核验" };
}
export function compactEvent(key: string, type: CompactEvent["type"], startTime: string, endTime: string): CompactEvent {
  return { key, type, startTime, endTime, endsNextDay: false, title: type === "activity" ? "核心公园游览" : type === "meal" ? "午餐 · 当地米粉" : `${type} · 合成车站`,
    locationName: type === "activity" ? "核心公园" : "合成街区", latitude: 28.19, longitude: 112.97,
    generatedCosts: [compactCost(type === "meal" ? "meal" : type.endsWith("transport") ? "transport" : "other")], note: syntheticNote,
  };
}

export function stagedFixture(snapshot: RequestSnapshot) {
  const dates = tripDates(snapshot);
  const skeleton = {
    stays: [{ key: "hotel", locationName: "合成住宿片区", latitude: 28.19, longitude: 112.97,
      destinationContext: { city: "长沙", district: "芙蓉区" }, billing: "per_night" as const,
      generatedCosts: [compactCost("accommodation", 10000, "per_room_per_night")], note: syntheticNote }],
    transportAnchors: [
      { ...compactEvent("out", "departure_transport", "06:30", "07:30"), dayNumber: 1 },
      { ...compactEvent("back", "return_transport", "17:00", "18:30"), dayNumber: dates.length },
    ],
    days: dates.map((_, index) => ({ region: "合成街区", route: "住宿片区 → 核心公园 → 餐饮街区 → 住宿片区", coreAnchors: ["核心公园"],
      startTime: "08:00", endTime: "19:00", budgetCents: 40000, eventLimit: 20,
      ...(index < dates.length - 1 ? { stay: { key: "hotel", startTime: "20:00", endTime: "22:00", endsNextDay: false } } : {}),
    })), pendingItems: [],
  };
  const days: PlanDayOutput[] = dates.map(() => ({
    events: [compactEvent("breakfast", "meal", "08:00", "08:30"), compactEvent("park", "activity", "10:00", "12:00"), compactEvent("lunch", "meal", "12:30", "13:30")],
    anchorNotes: [], pendingItems: [],
  }));
  const completion: PlanCompletion = async input => ({ ok: true, content: JSON.stringify(input.stage?.startsWith("plan.skeleton")
    ? skeleton : days[Number(input.stage?.match(/plan\.day\.(\d+)/)?.[1]) - 1]) });
  return { skeleton, days, completion };
}
