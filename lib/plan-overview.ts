import { planEventStart, type PlanEvent } from "./plan";
import type { RequestSnapshot } from "./trip-request";
import { readBudgetPolicy } from "./budget-policy";
import { formatMoneyRange } from "./budget";

export type PlanOverviewDay = {
  dayNumber: number;
  date: string;
  theme: string;
  events: PlanEvent[];
};

export const planPaceLabels = {
  relaxed: "轻松",
  balanced: "均衡",
  packed: "紧凑",
} as const;

export function planningEmptySummary(input: { isGenerating: boolean; originalRequest: string; hasPlanningInterrupted: boolean }) {
  if (input.isGenerating) return input.originalRequest || "正在整理你的旅行节奏、路线与实用建议，请稍候片刻。";
  return input.hasPlanningInterrupted ? input.originalRequest : "还没有生成行程。确认需求后，点下面的按钮开始。";
}

export function formatMoneyAmount(cents: number | null) {
  return cents === null ? "待确认" : `${Math.round(cents / 100)} 元`;
}

export function formatRequestDateRange(snapshot: RequestSnapshot) {
  if (!snapshot.startDate && !snapshot.endDate) {
    return "未确认";
  }
  if (!snapshot.startDate || !snapshot.endDate) {
    return snapshot.startDate ?? snapshot.endDate ?? "未确认";
  }
  return `${snapshot.startDate} 至 ${snapshot.endDate}`;
}

export function formatBudgetTarget(snapshot: RequestSnapshot) {
  const target = readBudgetPolicy(snapshot).target;
  if (target === null) {
    return "未设置预算";
  }
  const scope =
    target.scope === "per_person"
      ? "人均预算"
      : "全程总预算";
  return `预算目标 ${formatMoneyRange(target.amountCents, target.amountCents)}（${scope}）`;
}

export function formatTravelerCount(snapshot: RequestSnapshot) {
  return snapshot.travelerCount === null
    ? "人数未确认"
    : `${snapshot.travelerCount} 人`;
}

export function formatPlanPace(snapshot: RequestSnapshot) {
  return snapshot.pace === null
    ? "节奏未确认"
    : planPaceLabels[snapshot.pace];
}

export function formatPlanEventTimeRange(event: PlanEvent) {
  const endDate = event.endDate;
  const crossesMidnight = Boolean(endDate && endDate !== event.date);
  return `${event.startTime}–${crossesMidnight ? `次日 ${event.endTime}` : event.endTime}`;
}

function dayTheme(events: PlanEvent[], snapshot: RequestSnapshot) {
  const destination = snapshot.destination ?? "目的地";
  if (events.some((event) => event.type === "departure_transport")) {
    return `抵达${destination}`;
  }
  if (events.some((event) => event.type === "return_transport")) {
    return `返程离开${destination}`;
  }
  return (
    events.find((event) => event.type === "activity")?.title ??
    `${destination}行程`
  );
}

export function buildPlanOverviewDays(
  events: PlanEvent[],
  snapshot: RequestSnapshot,
) {
  const grouped = new Map<number, PlanEvent[]>();
  for (const event of events) {
    const day = grouped.get(event.dayNumber) ?? [];
    day.push(event);
    grouped.set(event.dayNumber, day);
  }

  return [...grouped.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([dayNumber, dayEvents]) => ({
      dayNumber,
      date: dayEvents[0]?.date ?? "",
      theme: dayTheme(dayEvents, snapshot),
      events: [...dayEvents].sort(
        (left, right) =>
          planEventStart(left).getTime() - planEventStart(right).getTime(),
      ),
    }));
}

export function planRequiresUpdate(input: {
  requestRevision: number;
  requirementUpToDate: boolean;
  latestRequestRevision: number;
}) {
  return (
    !input.requirementUpToDate ||
    input.requestRevision !== input.latestRequestRevision
  );
}

export function planStatusLabel(
  plan: {
    requestRevision: number;
    requirementUpToDate: boolean;
    isCurrent: boolean;
  } | null,
  latestRequestRevision: number,
) {
  if (!plan) {
    return "尚无计划";
  }
  const requiresUpdate = planRequiresUpdate({
    requestRevision: plan.requestRevision,
    requirementUpToDate: plan.requirementUpToDate,
    latestRequestRevision,
  });
  if (!plan.isCurrent) {
    return requiresUpdate ? "历史版本待更新" : "历史版本";
  }
  return requiresUpdate ? "当前计划待更新" : "需求依据当前有效";
}
