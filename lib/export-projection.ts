import { formatPlanDate, nextPlanDate, planEventEnd, planEventStart, sortPlanEvents, type PlanEvent } from "./plan";
import { isValidTripDate, tripRangeDates } from "./trip-range";
import { ExportError } from "./export-snapshot";
import { calculateBudgetSummary, type PlanCostItem } from "./budget";
import { presentBudgetSummary, presentCostAmounts } from "./budget-presentation";
import type { RequestSnapshot } from "./trip-request";

/** Full-trip amounts from the captured plan; never rewrites stored exports. */
export function projectExportBudget(plan: { costs: PlanCostItem[]; requestSnapshot: RequestSnapshot }) {
  const summary = calculateBudgetSummary(plan.costs, plan.requestSnapshot);
  return {
    summary, ...presentBudgetSummary(summary),
    paid: presentCostAmounts(plan.costs.filter((cost) => cost.paymentStatus === "paid"), summary.factors),
  };
}

export type ExportVisitRole = "start" | "continue" | "end" | "checkout" | "arrival";

export type ExportDayVisit = {
  /** The original event object from the captured plan. It is never mutated. */
  event: PlanEvent;
  label: string;
  role: ExportVisitRole;
  timeLabel: string;
};

export type ExportDayProjection = {
  date: string;
  dayNumber: number;
  visits: ExportDayVisit[];
};

export type ExportDaysProjection = {
  allDates: string[];
  dates: string[];
  days: ExportDayProjection[];
  selectedEvents: PlanEvent[];
};

type PlanWithEvents = { events: PlanEvent[]; requestSnapshot?: { startDate: string | null; endDate: string | null } };

function datesBetween(start: string, end: string) {
  const result: string[] = [];
  for (let date = start; date <= end; date = nextPlanDate(date)) result.push(date);
  return result;
}

function eventDateRange(event: PlanEvent) {
  return { start: event.date, end: formatPlanDate(planEventEnd(event)) };
}

function isTransport(event: PlanEvent) {
  return ["departure_transport", "return_transport", "local_transport"].includes(event.type);
}

function roleFor(event: PlanEvent, date: string, checkout: boolean): ExportVisitRole {
  const range = eventDateRange(event);
  const startDate = range.start;
  const endDate = range.end;
  if (checkout) return "checkout";
  if (date === startDate && date === endDate) return "start";
  if (date === startDate) return "start";
  if (date === endDate) return isTransport(event) ? "arrival" : "end";
  return "continue";
}

function timeLabelFor(event: PlanEvent, role: ExportVisitRole) {
  if (role === "continue") return "00:00–24:00 · 延续";
  if (role === "checkout") return event.accommodationSelection?.checkOutBy ? `${event.accommodationSelection.checkOutBy} 前退房` : "退房时间待确认";
  if (role === "arrival") return event.endTime === "00:00" ? "00:00 抵达摘要" : `00:00–${event.endTime} · 抵达`;
  if (role === "end") return `00:00–${event.endTime} · 延续至结束`;
  const end = eventDateRange(event).end;
  return `${event.startTime}–${end === event.date ? "" : `${end} `}${event.endTime}`;
}

export const projectionRoleLabel: Record<ExportVisitRole, string> = {
  start: "开始", continue: "延续", end: "结束", checkout: "离店 / 寄存", arrival: "抵达",
};

/** Preserves unknown conditions as unknown and never interprets free-text facts. */
export function stayDepartureSummary(event: PlanEvent) {
  const stay = event.accommodationSelection;
  return stay ? `退房 ${stay.checkOut} ${stay.checkOutBy ?? "时间待确认"}；计划离店 ${stay.morningDepartureTime}；寄存${stay.luggageStorage === "available" ? "用户记录可用" : stay.luggageStorage === "unavailable" ? "不可用" : "待确认"}。${stay.conditionNote}`
    : "离店 / 行李寄存资料：请核对原始住宿备注；退房与寄存条件以本人预订资料为准。";
}

/**
 * Shared Beijing-local day projection for every export renderer.
 * Dates use half-open event intervals [start,end), with checkout projected
 * separately on the checkout date so a last lodging night is not duplicated.
 */
export function projectExportDays(plan: PlanWithEvents, selectedDates: readonly string[] | null = null): ExportDaysProjection {
  const events = sortPlanEvents(plan.events);
  const byDate = new Map<string, PlanEvent[]>();
  const checkoutById = new Map<string, string>();
  // A structured stay may own one event per night. Its checkout summary belongs
  // to the last nightly event, while all source event IDs and costs stay intact.
  const stays = new Map<string, PlanEvent>();
  for (const event of events) if (event.accommodationSelection) stays.set(event.accommodationSelection.stayId, event);
  for (const event of stays.values()) checkoutById.set(event.id, event.accommodationSelection!.checkOut);
  for (const event of events) {
    const range = eventDateRange(event);
    for (const date of datesBetween(range.start, range.end)) {
      const midnight = Date.parse(`${date}T00:00:00+08:00`);
      const start = planEventStart(event).getTime(), end = planEventEnd(event).getTime();
      const overlaps = start < midnight + 86_400_000 && end > midnight;
      const midnightSummary = end === midnight && (isTransport(event) || event.type === "accommodation");
      if (!overlaps && !midnightSummary) continue;
      const list = byDate.get(date) ?? [];
      list.push(event);
      byDate.set(date, list);
    }
    const checkout = checkoutById.get(event.id);
    if (checkout) {
      const list = byDate.get(checkout) ?? [];
      if (!list.includes(event)) list.push(event);
      byDate.set(checkout, list);
    }
  }
  const request = plan.requestSnapshot;
  const requestDates = request?.startDate && request.endDate ? tripRangeDates(request.startDate, request.endDate) : [];
  const allDates = [...new Set([...requestDates, ...byDate.keys()])].sort();
  const dates = selectedDates == null ? allDates : [...new Set(selectedDates)].sort();
  const unknown = dates.filter((date) => !allDates.includes(date));
  if (!dates.length || unknown.length || dates.some((date) => !isValidTripDate(date))) throw new ExportError("所选日期不属于这份已保存计划，请重新读取后选择。");
  const originalIndex = new Map<string, string>();
  const perDateIndex = new Map<string, number>();
  for (const event of events) {
    const index = perDateIndex.get(event.date) ?? 0;
    perDateIndex.set(event.date, index + 1);
    originalIndex.set(event.id, `${event.dayNumber}.${index + 1}`);
  }
  const selectedIds = new Set<string>();
  const days = dates.map((date) => {
    const visits: ExportDayVisit[] = [];
    for (const event of byDate.get(date) ?? []) {
      const role = roleFor(event, date, checkoutById.get(event.id) === date || event.type === "accommodation" && !event.accommodationSelection && eventDateRange(event).end === date && date !== event.date && event.endTime === "00:00");
      visits.push({ event, label: originalIndex.get(event.id) ?? `${event.dayNumber}.1`, role, timeLabel: timeLabelFor(event, role) });
      selectedIds.add(event.id);
    }
    visits.sort((a, b) => planEventStart(a.event).getTime() - planEventStart(b.event).getTime() || (a.event.order ?? 0) - (b.event.order ?? 0) || a.event.id.localeCompare(b.event.id));
    const anchor = request?.startDate ?? events[0]?.date ?? date;
    const dayNumber = Math.round((Date.parse(`${date}T00:00:00+08:00`) - Date.parse(`${anchor}T00:00:00+08:00`)) / 86_400_000) + (request?.startDate ? 1 : events[0]?.dayNumber ?? 1);
    return { date, dayNumber, visits };
  });
  return { allDates, dates, days, selectedEvents: events.filter((event) => selectedIds.has(event.id)) };
}

