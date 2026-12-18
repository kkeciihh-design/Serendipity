import { formatPlanDate, planEventEnd, planEventStart, type PlanEvent } from "./plan";

const stationName = (name: string) => name.normalize("NFKC").replace(/\s|火车|高铁|铁路/g, "")
  .replace(/(?:t\d+|第?[一二三四\d]+号?)?航站楼|t\d+/gi, "").replace(/(?:方向|站)$/, "");
export const isScheduleReviewWarning = (message: string) => /\(SCHEDULE_(?:DAY_GAP|EARLY_ARRIVAL|LONG_COMMUTE|MISSING_LUNCH)\)$/.test(message);

/** Read timestamps only; this check neither fills gaps nor moves any node. */
export function planScheduleWarnings(events: PlanEvent[], options?: { pace?: "relaxed" | "balanced" | "packed" | null }): string[] {
  const sorted = [...events].sort((a, b) => +planEventStart(a) - +planEventStart(b));
  const warnings: string[] = [];
  const dayEvents = new Map<string, PlanEvent[]>();
  for (const event of sorted.filter(item => !item.ticketTimingPending && item.type !== "accommodation")) {
    const day = dayEvents.get(event.date) ?? [];
    day.push(event);
    dayEvents.set(event.date, day);
  }
  for (const [date, day] of dayEvents) {
    const lunchStart = Date.parse(`${date}T11:00:00+08:00`);
    const lunchEnd = Date.parse(`${date}T14:30:00+08:00`);
    const fullDay = day.some(event => event.startTime < "11:30") && day.some(event => +planEventEnd(event) > lunchEnd);
    const lunch = day.some(event => event.type === "meal" && +planEventStart(event) <= lunchEnd && +planEventEnd(event) > lunchStart);
    if (fullDay && !lunch) warnings.push(`第 ${day[0].dayNumber} 天 11:00–14:30 未安排午餐，请核对用餐衔接。(SCHEDULE_MISSING_LUNCH)`);
  }
  let previous: PlanEvent | undefined;
  for (const event of sorted) {
    // Unknown ticket placeholders do not establish either end of a real gap.
    if (event.ticketTimingPending) { previous = undefined; continue; }
    if (previous && formatPlanDate(planEventEnd(previous)) === event.date) {
      const gap = (+planEventStart(event) - +planEventEnd(previous)) / 60_000;
      if (gap > 120) warnings.push(`第 ${event.dayNumber} 天 ${previous.endTime}–${event.startTime} 相邻安排之间空白 ${gap} 分钟，超过 120 分钟，请复核衔接安排。(SCHEDULE_DAY_GAP)`);
    }
    if (!previous || +planEventEnd(event) > +planEventEnd(previous)) previous = event;
  }
  for (const departure of sorted.filter(event => !event.ticketTimingPending && ["departure_transport", "return_transport"].includes(event.type))) {
    const location = departure.locationName ?? "";
    if (!/站|机场|航站楼/.test(location)) continue;
    const target = stationName(location);
    // Use the last actual access transfer, allowing a meal/rest between arrival
    // and departure. A transfer leaving this station is not an arrival there.
    let arrival = sorted.filter(event => {
      if (event.ticketTimingPending || event.type !== "local_transport" || +planEventEnd(event) > +planEventStart(departure)) return false;
      if (event.ticketAccessForEventId) return event.ticketAccessForEventId === departure.id;
      const route = event.title.split(/前往|到达|抵达|返回|至|到|→/);
      const destination = route.length > 1 ? route.at(-1)! : event.locationName ?? "";
      return stationName(destination) === target;
    }).sort((a, b) => +planEventEnd(a) - +planEventEnd(b)).at(-1);
    const preceding = sorted.filter(event => !event.ticketTimingPending && event.id !== departure.id && +planEventEnd(event) <= +planEventStart(departure))
      .sort((a, b) => +planEventEnd(a) - +planEventEnd(b)).at(-1);
    const preparationAtStation = Boolean(target) && preceding?.type === "preparation" && [preceding.locationName ?? "", preceding.title]
      .some(name => {
        const normalized = stationName(name);
        return Boolean(normalized) && (normalized.includes(target) || target.includes(normalized));
      });
    if (preparationAtStation) arrival = preceding;
    if (!arrival) continue;
    // If the itinerary leaves the terminal again, the earlier visit is not the
    // final arrival for this departure. Do not infer travel from prose.
    if (sorted.some(event => event.type === "local_transport" && +planEventStart(event) >= +planEventEnd(arrival)
      && +planEventEnd(event) <= +planEventStart(departure) && event.id !== arrival.id)) continue;
    const arrivalAt = preparationAtStation ? planEventStart(arrival) : planEventEnd(arrival);
    const early = (+planEventStart(departure) - +arrivalAt) / 60_000;
    const arrivalTime = preparationAtStation ? arrival.startTime : arrival.endTime;
    if (early > 90) warnings.push(`第 ${departure.dayNumber} 天 ${arrivalTime} 到达${location}，距 ${departure.startTime} 发车/起飞提前 ${early} 分钟，超过 90 分钟，请复核到站时间。(SCHEDULE_EARLY_ARRIVAL)`);
  }
  if (options?.pace === "relaxed") {
    const days = new Map<number, PlanEvent[]>();
    for (const event of sorted.filter(item => item.type === "local_transport" && !item.ticketTimingPending)) {
      const day = days.get(event.dayNumber) ?? [];
      day.push(event);
      days.set(event.dayNumber, day);
      const minutes = (+planEventEnd(event) - +planEventStart(event)) / 60_000;
      if (minutes > 90) warnings.push(`第 ${event.dayNumber} 天单程市内/周边通勤 ${Math.round(minutes)} 分钟，超过 90 分钟，与轻松节奏不符，建议就近调整或考虑在远郊住一晚。(SCHEDULE_LONG_COMMUTE)`);
    }
    for (const [dayNumber, transports] of days) {
      const total = transports.reduce((sum, event) => sum + (+planEventEnd(event) - +planEventStart(event)) / 60_000, 0);
      if (total > 150) warnings.push(`第 ${dayNumber} 天市内/周边通勤累计 ${Math.round(total)} 分钟，超过 150 分钟，与轻松节奏不符，建议就近调整或考虑在远郊住一晚。(SCHEDULE_LONG_COMMUTE)`);
    }
  }
  return warnings;
}
