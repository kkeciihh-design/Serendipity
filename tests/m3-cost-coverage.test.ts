import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { derivePlanCosts, type PlanCostItem } from "../lib/budget";
import { validatePlan } from "../lib/plan";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";
import { ticketFixture } from "./helpers/ticket-fixtures";
import { activateTicket, applyTicketsToEvents } from "../lib/tickets";
import { manualReferenceRoute } from "../lib/routes";
import { bindRouteInputs } from "../lib/route-impact";
import { isolatedDatabase } from "./helpers/test-database";

let database: ReturnType<typeof isolatedDatabase>, db: PrismaClient;
let plans: typeof import("../lib/plan-service"), trips: typeof import("../lib/trips"), requests: typeof import("../lib/trip-request-service");
beforeAll(async () => {
  database = isolatedDatabase("m3-cost-coverage");
  db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  plans = await import("../lib/plan-service"); trips = await import("../lib/trips"); requests = await import("../lib/trip-request-service");
});
afterAll(async () => {
  await Promise.all([db?.$disconnect(), plans?.closePlanStore(), trips?.closeTripStore(), requests?.closeTripRequestStore()]);
  database?.cleanup();
});
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-06T04:00:00.000Z")); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

function fixture(independent: boolean, unknown = false) {
  const snapshot = requestFixture(2, { startDate: "2026-11-20", endDate: "2026-11-21" });
  const events = planFixture(snapshot).events.filter((event) => ["d2-activity", "return"].includes(event.id));
  const ticket = activateTicket(ticketFixture("2026-11-21", { eventId: "return", direction: "return", departureTime: "17:00", arrivalTime: "18:30",
    chainOriginName: independent ? "独立集合点X" : events[0].locationName, accessMode: "public_transit", accessFareCents: unknown ? null : 7000,
    accessOriginBinding: independent ? { version: 1, kind: "independent" } : { version: 1, kind: "event", eventId: "d2-activity", date: "2026-11-21" },
  }), new Date("2026-11-06T04:00:00.000Z"));
  const transferId = `ticket-transfer-${crypto.createHash("sha256").update(JSON.stringify([ticket.eventId, "access", ticket.date, ticket.departureTime, ticket.chainOriginName, ticket.fromName, ticket.fromDetail, ticket.accessMode])).digest("hex").slice(0, 24)}`;
  const cost: PlanCostItem = { ...derivePlanCosts([events[1]])[0], id: transferId, linkedEventId: "return", category: "local_transport", transferSide: "access", unit: "one_time",
    unitAmountCents: unknown ? null : 7000, unitAmountMaxCents: null, quantity: null,
    certainty: unknown ? "pending_confirmation" : "user_confirmed", source: unknown ? "ai_draft" : "user_confirmed", paymentStatus: "not_paid" };
  const route = bindRouteInputs(manualReferenceRoute({ tripId: "m3-cost", date: "2026-11-21", edit: {
    fromEventId: "d2-activity", toEventId: "return", departureTime: "12:00", manualReference: {
      availability: "available", durationMinutes: 20, fareCents: 5000, fareBasis: "total", instructions: "合成A活动至返程站参考",
      sourceName: "合成来源", sourceUrl: null, checkedAt: "2026-11-06T04:00:00.000Z", acknowledged: true,
    },
  } }), { events, places: [] });
  return { events, ticket, cost, route };
}

it.each([false, true])("does not replace independent-origin access costs or suppress a different route (unknown=%s)", (unknown) => {
  const { events, ticket, cost, route } = fixture(true, unknown);
  const result = plans.applyRouteCost(route, events, [cost], [ticket], []);
  expect(result.find((item) => item.id === cost.id)).toEqual(cost);
  expect(result.find((item) => item.id.startsWith("route-"))).toMatchObject({ unitAmountCents: 5000, unit: "one_time" });
  expect(result).toHaveLength(2);
});

it("still merges a proven event-bound access reference and retains its confirmed amount", () => {
  const { events, ticket, cost, route } = fixture(false);
  const result = plans.applyRouteCost(route, events, [cost], [ticket], []);
  expect(result).toHaveLength(1);
  expect(result[0]).toMatchObject({ id: cost.id, unitAmountCents: 7000, certainty: "user_confirmed", source: "user_confirmed" });
});

it("does not treat another traveler's independent unknown access cost as the event-bound ticket's coverage", () => {
  const { events, ticket, cost, route } = fixture(false);
  const independent = fixture(true, true);
  const result = plans.applyRouteCost(route, events, [cost, independent.cost], [ticket, independent.ticket], []);
  expect(result.find((item) => item.id === independent.cost.id)).toEqual(independent.cost);
  expect(result.find((item) => item.id === cost.id)).toMatchObject({ unitAmountCents: 7000, certainty: "user_confirmed" });
  expect(result).toHaveLength(2);
});

async function seedSharedAccessRoute(paid: boolean) {
  const trip = await trips.createTrip({ originalRequest: "M3 合成同段接驳费用重核对" });
  const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1,
    request: requestFixture(2, { startDate: "2026-11-20", endDate: "2026-11-21" }) });
  await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
  const capture = await plans.getPlanGenerationContext(trip.id, draft.requestRevision), plan = planFixture(capture.requestSnapshot);
  const saved = await plans.savePlanVersion({ capture, plan, validationResults: validatePlan(plan, capture.requestSnapshot) });
  const origin = saved.events.find((event) => event.id === "d2-rest")!;
  const ticket = activateTicket(ticketFixture("2026-11-21", { eventId: "return", direction: "return", departureTime: "17:00", arrivalTime: "18:30",
    chainOriginName: origin.locationName, accessMode: "public_transit", accessDurationMinutes: 20, accessFareCents: null,
    accessOriginBinding: { version: 1, kind: "event", eventId: origin.id, date: origin.date } }), new Date());
  const events = applyTicketsToEvents(saved.events, [ticket]);
  const route = bindRouteInputs(manualReferenceRoute({ tripId: saved.tripId, date: origin.date, edit: {
    fromEventId: origin.id, toEventId: "return", departureTime: origin.endTime, manualReference: {
      availability: "available", durationMinutes: 20, fareCents: 5000, fareBasis: "total", instructions: "合成返程休息点至车站全段参考",
      sourceName: "合成来源", sourceUrl: null, checkedAt: new Date().toISOString(), acknowledged: true,
    },
  } }), { events, places: saved.places });
  const costs = plans.applyRouteCost(route, events, saved.costs, [], saved.places).map((cost) => cost.id.startsWith("route-") && paid
    ? { ...cost, paymentStatus: "paid" as const, certainty: "user_confirmed" as const, source: "user_confirmed" as const } : cost);
  // Direct SQL is synthetic setup only; the mutation below uses the real save service.
  await db.planVersion.update({ where: { id: saved.id }, data: { tickets: JSON.stringify([ticket]), events: JSON.stringify(events),
    routeLegs: JSON.stringify([route]), costs: JSON.stringify(costs) } });
  return plans.getPlanVersion(saved.tripId, saved.versionNumber);
}

it.each([false, true])("reconfirming an unchanged access route saves one expense and reuses its checked reference (paid=%s)", async (paid) => {
  const before = await seedSharedAccessRoute(paid);
  const oldRow = await db.planVersion.findUniqueOrThrow({ where: { id: before.id } });
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected provider request in unchanged-route fixture"));
  const saved = await plans.savePlanTicketEdit({ tripId: before.tripId, expectedPlanVersion: before.versionNumber,
    action: { action: "update_details", ticketId: before.tickets[0].id, acknowledged: true,
      ticket: { ...before.tickets[0], accessFareCents: 7000 } } });
  await plans.closePlanStore();
  const reread = await plans.getPlanVersion(saved.tripId, saved.versionNumber);
  const routeCost = before.costs.find((cost) => cost.id.startsWith("route-"))!;
  const sharedCosts = reread.costs.filter((cost) => cost.id === routeCost.id || cost.id === plans.ticketTransferCostId(reread.tickets[0], "access"));
  fs.writeFileSync(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, `m3-origin-cost-reconfirm-${paid ? "paid" : "estimated"}.json`),
    JSON.stringify({ source: "synthetic fixed Beijing clock; real save/reopen service", before, reread, sharedCosts }, null, 2));
  expect(sharedCosts).toHaveLength(1);
  expect(sharedCosts[0]).toMatchObject({ unitAmountCents: paid ? 5000 : 7000, paymentStatus: paid ? "paid" : "not_paid" });
  if (paid) expect(sharedCosts[0]).toMatchObject({ id: routeCost.id, certainty: "user_confirmed", source: "user_confirmed" });
  expect(reread.routeLegs).toEqual(before.routeLegs);
  expect(fetch).not.toHaveBeenCalled();
  const oldAfter = await db.planVersion.findUniqueOrThrow({ where: { id: before.id } });
  expect(oldAfter.costs).toBe(oldRow.costs);
  expect(oldAfter.routeLegs).toBe(oldRow.routeLegs);
  expect(oldAfter.tickets).toBe(oldRow.tickets);
});
