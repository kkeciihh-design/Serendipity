export const planViews = ["timeline", "budget", "transport", "accommodation", "map", "checklist", "advisories", "replan", "more"] as const;
export type PlanView = (typeof planViews)[number];
export type PlanLocation = { view: PlanView; dayNumber: number; eventId: string | null };

export function readPlanLocation(params: URLSearchParams, days: readonly number[], events: readonly { id: string; dayNumber: number }[]): PlanLocation {
  const view = params.get("view");
  const day = Number(params.get("day"));
  const event = events.find(item => item.id === params.get("event"));
  return {
    view: planViews.includes(view as PlanView) ? view as PlanView : "timeline",
    dayNumber: event?.dayNumber ?? (days.includes(day) ? day : days[0] ?? 1),
    eventId: event?.id ?? null,
  };
}

export function writePlanLocation(url: URL, location: PlanLocation): string {
  url.searchParams.set("view", location.view);
  url.searchParams.set("day", String(location.dayNumber));
  if (location.eventId) url.searchParams.set("event", location.eventId);
  else url.searchParams.delete("event");
  return `${url.pathname}${url.search}${url.hash}`;
}
