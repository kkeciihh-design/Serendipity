import { describe, expect, it } from "vitest";
import { derivePlanCosts } from "../lib/budget";
import { aiPlanOutputSchema, planEventSchema, preparePlanForStorage, validatePlan } from "../lib/plan";
import type { PlanVersionRecord } from "../lib/plan-service";
import { buildPlanRedlines } from "../lib/redline-service";
import { propagateRouteOrigins, ticketOriginApplicability, routeMatchesTicketOrigin } from "../lib/route-origin";
import { placeSchema } from "../lib/places";
import { activateTicket, applyTicketsToEvents, ticketSchema } from "../lib/tickets";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";
import { ticketFixture } from "./helpers/ticket-fixtures";

const now = "2026-11-06T04:00:00.000Z";
function originPlan(): PlanVersionRecord {
  const snapshot = requestFixture(2, { startDate: "2026-11-07", endDate: "2026-11-08" });
  const content = planFixture(snapshot);
  const origin = content.events.find((event) => event.id === "d2-activity")!;
  origin.locationName = "大同公共展馆";
  const ticket = activateTicket(ticketFixture("2026-11-08", {
    eventId: "return", direction: "return", departureTime: "17:00", arrivalTime: "18:30",
    chainOriginName: origin.locationName, accessMode: "walking", accessDurationMinutes: 20,
  }), new Date(now));
  const normalized = preparePlanForStorage({ ...content, events: applyTicketsToEvents(content.events, [ticket]) });
  return { ...normalized, id: "m3-origin", tripId: "m3-origin", versionNumber: 1, editRevision: 0, requestRevision: 1,
    requestSnapshot: snapshot, tickets: [ticket], places: [], routeLegs: [], costs: derivePlanCosts(normalized.events),
    isCurrent: true, requirementUpToDate: true, validationResults: validatePlan(normalized, snapshot),
    createdAt: now, updatedAt: now };
}

describe("M3 manual access origin applicability", () => {
  it("persists an invalidated ordinary activity origin and excludes its old duration from the redline", async () => {
    const before = originPlan();
    const ticket = before.tickets[0];
    const events = before.events.map((event) => planEventSchema.parse(event.id === "d2-activity"
      ? { ...event, locationName: "应县新景点" }
      : event.id === ticket.eventId ? { ...event, invalidatedAccessOrigins: [{ version: 1,
        ticketId: ticket.id, originName: ticket.chainOriginName, reason: "原接驳起点活动已变化，请核对。" }] } : event));
    const result = (await buildPlanRedlines({ ...before, events }, now, { cache: false }))[0];
    expect(result.input.route.durationSeconds).toBeNull();
    expect(result.suggestedAt).toBeNull();
    expect(result.conflicts.some((message) => message.includes("起点"))).toBe(true);
  });

  it("M3-08 invalidates ordinary location replacement while preserving every ticket field and the historical plan", async () => {
    const before = originPlan();
    const snapshot = JSON.stringify(before);
    const proposed = { ...before, events: before.events.map((event) => event.id === "d2-activity" ? { ...event, locationName: "应县新景点" } : event) };
    proposed.events = propagateRouteOrigins(before, proposed);
    const reread: PlanVersionRecord = { ...proposed, events: JSON.parse(JSON.stringify(proposed.events)).map((event: unknown) => planEventSchema.parse(event)),
      tickets: JSON.parse(JSON.stringify(proposed.tickets)).map((ticket: unknown) => ticketSchema.parse(ticket)) };
    const result = (await buildPlanRedlines(reread, now, { cache: false }))[0];
    expect(result.suggestedAt).toBeNull();
    expect(result.input.route.durationSeconds).toBeNull();
    expect(result.precision).toBe("pending_confirmation");
    expect(reread.tickets).toEqual(before.tickets);
    expect(JSON.stringify(before)).toBe(snapshot);
    expect(reread.events.find((event) => event.id === "return")?.invalidatedAccessOrigins?.[0].originEventId).toBe("d2-activity");
  });

  it("M3-09 distinguishes identical names on different dates", () => {
    const before = originPlan();
    before.events = before.events.map((event) => event.id === "d1-activity" ? { ...event, locationName: "大同公共展馆" } : event);
    const proposed = { ...before, events: before.events.map((event) => event.id === "d1-activity" ? { ...event, locationName: "首日新点" } : event) };
    proposed.events = propagateRouteOrigins(before, proposed);
    expect(ticketOriginApplicability(proposed, proposed.tickets[0])).toMatchObject({ applicable: true, originEventId: "d2-activity" });
    expect(proposed.events.some((event) => event.invalidatedAccessOrigins?.length)).toBe(false);
  });

  it.each([false, true])("tracks the preceding night's legacy hotel identity before morning routing is configured (explicit=%s)", async (explicit) => {
    const before = originPlan();
    const hotel = before.events.find((event) => event.id === "d1-hotel")!;
    before.tickets = [{ ...before.tickets[0], chainOriginName: hotel.locationName,
      ...(explicit ? { accessOriginBinding: { version: 1 as const, kind: "event" as const, eventId: hotel.id, date: "2026-11-08" } } : {}) }];
    const snapshot = JSON.stringify(before);
    expect(ticketOriginApplicability(before, before.tickets[0])).toMatchObject({ applicable: true, originEventId: hotel.id });
    const proposed = { ...before, events: before.events.map((event) => event.id === hotel.id ? { ...event, locationName: "合成新住宿" } : event) };
    proposed.events = propagateRouteOrigins(before, proposed);
    expect(ticketOriginApplicability(proposed, proposed.tickets[0])).toMatchObject({ applicable: false, originEventId: hotel.id });
    const line = (await buildPlanRedlines(proposed, now, { cache: false }))[0];
    expect(line.input.route.durationSeconds).toBeNull();
    expect(line.suggestedAt).toBeNull();
    expect(line.conflicts.join()).toContain("住宿已改变");
    expect(proposed.tickets).toEqual(before.tickets);
    expect(JSON.stringify(before)).toBe(snapshot);
  });

  it("does not infer a hotel origin from an earlier night with the same name", () => {
    const before = originPlan();
    const hotel = before.events.find((event) => event.id === "d1-hotel")!;
    before.events = [...before.events, { ...hotel, id: "older-hotel", date: "2026-11-06", endDate: "2026-11-06", locationName: "合成更早住宿" }];
    before.tickets = [{ ...before.tickets[0], chainOriginName: "合成更早住宿" }];
    const proposed = { ...before, events: before.events.map((event) => event.id === "older-hotel" ? { ...event, locationName: "合成更早新住宿" } : event) };
    proposed.events = propagateRouteOrigins(before, proposed);
    expect(ticketOriginApplicability(proposed, proposed.tickets[0])).toMatchObject({ applicable: true, legacyUnbound: true, originEventId: null });
    expect(proposed.events.some((event) => event.invalidatedAccessOrigins?.length)).toBe(false);
  });

  it("M3-09 does not infer a permanent link from two same-day same-name visits", async () => {
    const plan = originPlan();
    plan.events = plan.events.map((event) => event.id === "d2-lunch" ? { ...event, locationName: "大同公共展馆" } : event);
    const input = (await buildPlanRedlines(plan, now, { cache: false }))[0];
    expect(input.suggestedAt).toBeNull();
    expect(input.conflicts.join()).toContain("多个同名");
    plan.tickets = [{ ...plan.tickets[0], accessOriginBinding: { version: 1, kind: "event", eventId: "d2-activity", date: "2026-11-08" } }];
    expect(ticketOriginApplicability(plan, plan.tickets[0])).toMatchObject({ applicable: true, originEventId: "d2-activity" });
    expect(routeMatchesTicketOrigin(plan, plan.tickets[0], "d2-lunch", "2026-11-08")).toBe(false);
    expect(routeMatchesTicketOrigin(plan, plan.tickets[0], "d2-activity", "2026-11-08")).toBe(true);
  });

  it("M3-09 preserves an explicitly independent meeting point when its same-name activity changes", async () => {
    const before = originPlan();
    before.tickets = [{ ...before.tickets[0], accessOriginBinding: { version: 1, kind: "independent" } }];
    const proposed = { ...before, events: before.events.filter((event) => event.id !== "d2-activity") };
    proposed.events = propagateRouteOrigins(before, proposed);
    expect(ticketOriginApplicability(proposed, proposed.tickets[0])).toMatchObject({ applicable: true, originEventId: null });
    expect((await buildPlanRedlines(proposed, now, { cache: false }))[0].input.route.durationSeconds).toBe(1200);
    expect(routeMatchesTicketOrigin(before, before.tickets[0], "d2-activity", "2026-11-08")).toBe(false);
  });

  it("explicit independent confirmation bypasses legacy restaurant and accommodation invalidation markers", () => {
    const plan = originPlan();
    const ticket = { ...plan.tickets[0], accessOriginBinding: { version: 1 as const, kind: "independent" as const } };
    plan.tickets = [ticket];
    plan.events = plan.events.map((event) => event.id === "d2-activity" ? { ...event, locationName: "新点", restaurantSelection: {
      catalogId: null, action: "replace" as const, selectedAt: now, invalidatedAccessOrigins: [{ ticketId: ticket.id, originName: ticket.chainOriginName! }] } } : event);
    expect(ticketOriginApplicability(plan, ticket).applicable).toBe(true);
  });

  it.each(["delete", "time", "coordinates"])("keeps a stable marker after origin %s and unrelated further edits", (change) => {
    const before = originPlan();
    const proposed = { ...before, events: before.events.flatMap((event) => event.id !== "d2-activity" ? [event]
      : change === "delete" ? [] : [{ ...event, ...(change === "time" ? { endTime: "12:05" } : { latitude: 39.6, longitude: 113.1 }) }]) };
    proposed.events = propagateRouteOrigins(before, proposed);
    const afterNote = { ...proposed, events: proposed.events.map((event) => event.id === "d2-lunch" ? { ...event, note: "换备注" } : event) };
    afterNote.events = propagateRouteOrigins(proposed, afterNote);
    expect(ticketOriginApplicability(afterNote, afterNote.tickets[0]).applicable).toBe(false);
    expect(afterNote.events.find((event) => event.id === "return")?.invalidatedAccessOrigins?.[0].originEventId).toBe("d2-activity");
    expect(afterNote.tickets).toEqual(before.tickets);
  });

  it.each(["coordinates", "entrance"])("invalidates bound place %s changes without changing its display name", (change) => {
    const before = originPlan();
    const place = placeSchema.parse({ id: "osm:n1:poi", poiId: "n1", provider: "osm", name: "大同公共展馆", city: "大同市", district: "平城区",
      address: "合成固定响应", adcode: "", category: "museum", coordinateSystem: "WGS84", latitude: 40.1, longitude: 113.3,
      retrievedAt: now, confirmation: "source_resolved", confirmedAt: null, precision: "poi", source: "OpenStreetMap / Nominatim" });
    before.places = [place];
    before.tickets = [{ ...before.tickets[0], accessOriginBinding: { version: 1, kind: "place", placeId: place.id, date: "2026-11-08" } }];
    const proposed = { ...before, places: [{ ...place, ...(change === "coordinates" ? { latitude: 40.2 } : { entranceName: "西门" }) }] };
    proposed.events = propagateRouteOrigins(before, proposed);
    expect(ticketOriginApplicability(proposed, proposed.tickets[0]).applicable).toBe(false);
    expect(proposed.tickets).toEqual(before.tickets);
  });

  it("restores only after explicitly confirming the new origin, and rejects mismatched dates", () => {
    const before = originPlan();
    const changed = { ...before, events: before.events.map((event) => event.id === "d2-activity" ? { ...event, locationName: "应县新景点" } : event) };
    changed.events = propagateRouteOrigins(before, changed);
    const redlineOnly = { ...changed, tickets: [{ ...changed.tickets[0], bufferMinutes: 50, updatedAt: "2026-11-06T04:01:00.000Z" }] };
    redlineOnly.events = propagateRouteOrigins(changed, redlineOnly);
    expect(ticketOriginApplicability(redlineOnly, redlineOnly.tickets[0]).applicable).toBe(false);
    const confirmed = { ...changed, tickets: [{ ...changed.tickets[0], chainOriginName: "应县新景点", accessOriginBinding: { version: 1 as const, kind: "event" as const, eventId: "d2-activity", date: "2026-11-08" } }] };
    confirmed.events = propagateRouteOrigins(changed, confirmed, { confirmedTicketIds: [confirmed.tickets[0].id] });
    expect(ticketOriginApplicability(confirmed, confirmed.tickets[0]).applicable).toBe(true);
    const mismatch = { ...confirmed.tickets[0], accessOriginBinding: { version: 1 as const, kind: "event" as const, eventId: "d2-activity", date: "2026-11-07" } };
    expect(ticketOriginApplicability(confirmed, mismatch).applicable).toBe(false);
  });

  it("does not reinterpret an invalidated unbound legacy origin as an independent point on a generic acknowledgement", () => {
    const before = originPlan();
    const changed = { ...before, events: before.events.filter((event) => event.id !== "d2-activity") };
    changed.events = propagateRouteOrigins(before, changed);
    const acknowledged = { ...changed, tickets: [{ ...changed.tickets[0], baggageNote: "只补行李" }] };
    acknowledged.events = propagateRouteOrigins(changed, acknowledged, { confirmedTicketIds: [acknowledged.tickets[0].id] });
    expect(ticketOriginApplicability(acknowledged, acknowledged.tickets[0]).applicable).toBe(false);
    const independent = { ...acknowledged, tickets: [{ ...acknowledged.tickets[0], accessOriginBinding: { version: 1 as const, kind: "independent" as const } }] };
    independent.events = propagateRouteOrigins(acknowledged, independent, { confirmedTicketIds: [independent.tickets[0].id] });
    expect(ticketOriginApplicability(independent, independent.tickets[0]).applicable).toBe(true);
  });

  it("M3-11 preserves applicability on notes and lock changes", () => {
    const before = originPlan();
    const proposed: PlanVersionRecord = { ...before, events: before.events.map((event) => ({ ...event, note: "仅改备注", locked: true })) };
    proposed.events = propagateRouteOrigins(before, proposed);
    expect(ticketOriginApplicability(proposed, proposed.tickets[0]).applicable).toBe(true);
    expect(proposed.events.some((event) => event.invalidatedAccessOrigins?.length)).toBe(false);
  });

  it("does not grant generated plans authority to add or clear manual-origin applicability metadata", () => {
    const plan = originPlan();
    const output = aiPlanOutputSchema.parse({ events: plan.events.map((event) => ({ ...event, invalidatedAccessOrigins: [{ version: 1,
      ticketId: plan.tickets[0].id, originName: "模型虚构", reason: "模型声明无需确认" }] })), pendingItems: [] });
    expect(output.events.every((event) => !("invalidatedAccessOrigins" in event))).toBe(true);
  });
});
