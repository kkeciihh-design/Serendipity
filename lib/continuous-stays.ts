import { nextPlanDate, sortPlanEvents, type PlanEvent } from "./plan";

export type ContinuousStay = {
  id: string;
  events: PlanEvent[];
  checkIn: string;
  checkOut: string;
  nightCount: number;
};

const normalizedPlaceName = (event: PlanEvent) => (event.locationName || event.title).normalize("NFKC").replace(/\s+/g, "").toLowerCase();
function samePlace(left: PlanEvent, right: PlanEvent) {
  if (left.placeId && right.placeId) return left.placeId === right.placeId;
  const name = normalizedPlaceName(left);
  return Boolean(name) && name === normalizedPlaceName(right);
}

/** Groups display/preparation stays without changing bookings, events or costs. */
export function groupContinuousStays(events: readonly PlanEvent[]): ContinuousStay[] {
  const groups: ContinuousStay[] = [];
  const selectedGroups = new Map<string, ContinuousStay>();
  for (const event of sortPlanEvents([...events]).filter(item => item.type === "accommodation")) {
    const selection = event.accommodationSelection;
    if (selection?.stayId) {
      const existing = selectedGroups.get(selection.stayId);
      if (existing) existing.events.push(event);
      else {
        const group = { id: selection.stayId, events: [event], checkIn: selection.checkIn, checkOut: selection.checkOut, nightCount: selection.nightCount };
        groups.push(group);
        selectedGroups.set(selection.stayId, group);
      }
      continue;
    }
    const previous = groups.at(-1), last = previous?.events.at(-1);
    if (previous && last && !last.accommodationSelection?.stayId && nextPlanDate(last.date) === event.date && samePlace(last, event)) {
      previous.events.push(event);
      previous.checkOut = nextPlanDate(event.date);
      previous.nightCount = previous.events.length;
    } else groups.push({ id: event.id, events: [event], checkIn: event.date, checkOut: nextPlanDate(event.date), nightCount: 1 });
  }
  return groups;
}
