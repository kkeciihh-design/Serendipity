import { nextPlanDate, planEventStart, type PlanEvent } from "./plan";
import type { Place } from "./places";
import type { Ticket } from "./tickets";
import { routeDayEvents } from "./route-day";

// A main-transport event currently has only its departure-place identity.
// Its end time cannot turn that place into the arrival station.
export function cityRouteOriginIssue(event: Pick<PlanEvent, "type"> | undefined) {
  return event?.type === "departure_transport" || event?.type === "return_transport"
    ? "主交通的地图地点是出发站，不能作为到站后的路线起点；请在门到门交通中核对后段接驳。"
    : null;
}

type OriginPlan = { events: PlanEvent[]; places: Place[]; tickets: Ticket[] };
type OriginState = { applicable: boolean; reason: string | null; originEventId: string | null; originPlaceId: string | null; legacyUnbound: boolean };

/** Only access reference inputs participate; buffer/detail edits cannot renew an invalid origin. */
export function accessReferenceFingerprint(ticket: Ticket) {
  return JSON.stringify([ticket.id, ticket.date, ticket.departureTime, ticket.chainOriginName, ticket.fromName, ticket.fromDetail,
    ticket.accessOriginBinding ?? null, ticket.accessMode, ticket.accessDurationMinutes, ticket.accessFareCents, ticket.accessNote]);
}

function originCandidates(plan: OriginPlan, ticket: Ticket) {
  if (!ticket.date || !ticket.chainOriginName) return [];
  const departure = ticket.departureTime ? Date.parse(`${ticket.date}T${ticket.departureTime}:00+08:00`) : Infinity;
  return originEvents(plan.events, ticket.date).filter((event) => event.id !== ticket.eventId &&
    event.type !== "local_transport" && !cityRouteOriginIssue(event) && event.locationName === ticket.chainOriginName &&
    planEventStart(event).getTime() < departure);
}

// A legacy nightly stay may identify a checked manual pickup even before the
// user has set a morning departure. Keep that identity for invalidation only;
// official route projection still requires the explicit departure setting.
function originEvents(events: PlanEvent[], date: string) {
  return [...routeDayEvents(events, date), ...events.filter((event) => event.type === "accommodation" &&
    !event.accommodationSelection && nextPlanDate(event.date) === date)];
}

function resolveOrigin(plan: OriginPlan, ticket: Ticket): OriginState {
  const empty: OriginState = { applicable: true, reason: null, originEventId: null, originPlaceId: null, legacyUnbound: false };
  const binding = ticket.accessOriginBinding;
  if (binding?.kind === "independent") return empty;
  if (binding && binding.date !== ticket.date) return { ...empty, applicable: false, reason: "人工接驳的起点日期与当前票面不一致，请重新核对。" };
  if (binding?.kind === "place") {
    const place = plan.places.find((item) => item.id === binding.placeId);
    return { ...empty, originPlaceId: binding.placeId, applicable: Boolean(place && place.name === ticket.chainOriginName && place.precision === "poi"),
      reason: place && place.name === ticket.chainOriginName && place.precision === "poi" ? null : "绑定的接驳地点已缺失、名称或精度已变化，请核对当前起点。" };
  }
  if (binding?.kind === "event") {
    const event = originEvents(plan.events, binding.date).find((item) => item.id === binding.eventId);
    const valid = event && !cityRouteOriginIssue(event) && event.id !== ticket.eventId && event.locationName === ticket.chainOriginName &&
      (!ticket.departureTime || planEventStart(event).getTime() < Date.parse(`${ticket.date}T${ticket.departureTime}:00+08:00`));
    return { ...empty, originEventId: binding.eventId, originPlaceId: event?.placeId ?? null, applicable: Boolean(valid),
      reason: valid ? null : "绑定的接驳起点活动已变化或不在适用日期，请核对当前起点与耗时。" };
  }
  const candidates = originCandidates(plan, ticket);
  if (candidates.length > 1) return { ...empty, applicable: false, reason: "同日有多个同名接驳起点，旧参考无法确定对应活动；请选择具体活动或独立集合点。" };
  if (candidates.length === 1) return { ...empty, originEventId: candidates[0].id, originPlaceId: candidates[0].placeId ?? null };
  return { ...empty, legacyUnbound: true, reason: "旧人工起点未绑定具体活动；请核对其是否为独立集合点。" };
}

/** Also understands earlier restaurant/hotel markers without rewriting historical snapshots. */
export function ticketOriginApplicability(plan: OriginPlan, ticket: Ticket): OriginState {
  const state = resolveOrigin(plan, ticket);
  if (ticket.accessOriginBinding?.kind === "independent") return state;
  const fingerprint = accessReferenceFingerprint(ticket);
  const invalidated = plan.events.flatMap((event) => event.invalidatedAccessOrigins ?? []).find((item) =>
    item.ticketId === ticket.id && item.originName === ticket.chainOriginName &&
    (!item.referenceFingerprint || item.referenceFingerprint === fingerprint));
  if (invalidated) return { ...state, applicable: false, reason: invalidated.reason,
    originEventId: invalidated.originEventId ?? state.originEventId, originPlaceId: invalidated.originPlaceId ?? state.originPlaceId };
  if (!ticket.accessOriginBinding) {
    const restaurant = plan.events.some((event) => event.restaurantSelection?.invalidatedAccessOrigins?.some((item) =>
      item.ticketId === ticket.id && item.originName === ticket.chainOriginName && event.locationName !== item.originName));
    const hotel = plan.events.some((event) => event.accommodationSelection?.invalidatedAccessOrigins?.some((item) =>
      item.ticketId === ticket.id && item.originName === ticket.chainOriginName && event.locationName !== item.originName));
    if (restaurant || hotel) return { ...state, applicable: false, reason: restaurant
      ? "原接驳起点的餐厅已替换，请更新门到门起点并重新核对接驳；旧餐厅耗时不再适用。"
      : "原接驳起点的住宿已改变，请在门到门交通更新起点；旧酒店的接驳耗时不再适用。" };
  }
  return state;
}

function placeFingerprint(place: Place | undefined) {
  return place ? JSON.stringify([place.id, place.provider, place.poiId, place.name, place.city, place.district,
    place.branchName ?? null, place.entranceName ?? null, place.latitude, place.longitude, place.coordinateSystem, place.precision, place.confirmation]) : null;
}

function eventFingerprint(plan: OriginPlan, id: string, date: string | null) {
  const event = date ? originEvents(plan.events, date).find((item) => item.id === id) : undefined;
  return event ? JSON.stringify([event.id, event.date, event.endDate ?? event.date, event.startTime, event.endTime,
    event.type, event.locationName, event.placeId ?? null, event.latitude ?? null, event.longitude ?? null, event.coordinateSystem ?? null,
    placeFingerprint(plan.places.find((place) => place.id === event.placeId))]) : null;
}

/** Pure propagation shared by every edit. It never changes tickets or creates a save transaction. */
export function propagateRouteOrigins(before: OriginPlan, proposed: OriginPlan, options: { confirmedTicketIds?: string[] } = {}): PlanEvent[] {
  const confirmed = new Set(options.confirmedTicketIds ?? []);
  const markers = new Map<string, NonNullable<PlanEvent["invalidatedAccessOrigins"]>[number]>();
  for (const ticket of proposed.tickets.filter((item) => item.status === "active" && item.confirmedAt)) {
    if (!ticket.chainOriginName || ticket.accessOriginBinding?.kind === "independent") continue;
    const prior = before.tickets.find((item) => item.id === ticket.id);
    const currentOrigin = resolveOrigin(proposed, ticket);
    const oldOrigin = prior ? resolveOrigin(before, prior) : currentOrigin;
    const fingerprint = accessReferenceFingerprint(ticket);
    const retained = [...before.events, ...proposed.events].flatMap((event) => event.invalidatedAccessOrigins ?? []).find((item) =>
      item.ticketId === ticket.id && item.originName === ticket.chainOriginName && (!item.referenceFingerprint || item.referenceFingerprint === fingerprint));
    let reason = !currentOrigin.applicable ? currentOrigin.reason : null;
    // Acknowledging other details cannot silently reinterpret a deleted visit
    // as an independent meeting point; that choice must be explicit.
    if (confirmed.has(ticket.id) && currentOrigin.legacyUnbound && (retained || prior && !ticketOriginApplicability(before, prior).applicable)) {
      reason = "原接驳活动已变化且旧名称没有当前关联；请选择具体活动、地点或明确的独立集合点，再核对耗时。";
    }
    if (!confirmed.has(ticket.id)) {
      if (retained) reason = retained.reason;
      if (prior && oldOrigin.originEventId && eventFingerprint(before, oldOrigin.originEventId, prior.date) !== eventFingerprint(proposed, oldOrigin.originEventId, ticket.date)) {
        reason = before.events.find((event) => event.id === oldOrigin.originEventId)?.type === "accommodation"
          ? "原接驳起点的住宿已改变；旧人工耗时不再适用，请重新核对起点、离店时间和接驳。"
          : "原接驳起点活动的地点、日期或时间已变化；旧人工耗时不再适用，请重新核对起点和接驳。";
      } else if (prior && oldOrigin.originPlaceId && placeFingerprint(before.places.find((item) => item.id === oldOrigin.originPlaceId)) !==
        placeFingerprint(proposed.places.find((item) => item.id === oldOrigin.originPlaceId))) {
        reason = "原接驳起点的地点身份、坐标或精度已变化；旧人工耗时不再适用，请重新核对。";
      }
      if (prior && !ticketOriginApplicability(before, prior).applicable && accessReferenceFingerprint(prior) === fingerprint) {
        reason ??= ticketOriginApplicability(before, prior).reason;
      }
    }
    if (reason) markers.set(ticket.id, { version: 1, ticketId: ticket.id, originName: ticket.chainOriginName,
      referenceFingerprint: fingerprint, ...((retained?.originEventId ?? oldOrigin.originEventId) ? { originEventId: retained?.originEventId ?? oldOrigin.originEventId! } : {}),
      ...((retained?.originPlaceId ?? oldOrigin.originPlaceId) ? { originPlaceId: retained?.originPlaceId ?? oldOrigin.originPlaceId! } : {}), reason });
  }
  return proposed.events.map((event) => {
    const invalidatedAccessOrigins = proposed.tickets.filter((ticket) => ticket.eventId === event.id).flatMap((ticket) => {
      const marker = markers.get(ticket.id); return marker ? [marker] : [];
    });
    const { invalidatedAccessOrigins: previous, ...rest } = event;
    if (!previous?.length && !invalidatedAccessOrigins.length) return event;
    return invalidatedAccessOrigins.length ? { ...rest, invalidatedAccessOrigins } : rest;
  });
}

export function routeMatchesTicketOrigin(plan: OriginPlan, ticket: Ticket, fromEventId: string, date: string) {
  const origin = ticketOriginApplicability(plan, ticket);
  if (!origin.applicable || ticket.accessOriginBinding?.kind === "independent" || date !== ticket.date) return false;
  const event = routeDayEvents(plan.events, date).find((item) => item.id === fromEventId);
  if (!event || cityRouteOriginIssue(event)) return false;
  return origin.originEventId ? event.id === origin.originEventId : origin.originPlaceId ? event.placeId === origin.originPlaceId : false;
}
