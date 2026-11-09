import { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { readTravelBackup } from "../scripts/restore-core.mjs";
import { parseTravelBackup } from "../scripts/travel-backup-format.mjs";
import { getDatabasePath } from "../lib/data-directory";
import { validatePlan } from "../lib/plan";
import type { PlaceCandidate } from "../lib/places";
import { buildPlanRedlines } from "../lib/redline-service";
import { manualReferenceRoute, routeLegSchema } from "../lib/routes";
import { bindRouteInputs } from "../lib/route-impact";
import { activateTicket, applyTicketsToEvents, type AccessOriginBinding } from "../lib/tickets";
import { ticketFixture } from "./helpers/ticket-fixtures";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";
import { isolatedDatabase } from "./helpers/test-database";

// Synthetic names/POIs and fixed Beijing time, real business services and SQLite.
const now = new Date("2026-11-06T04:00:00Z");
const candidate: PlaceCandidate = { provider: "osm", poiId: "node:9501", name: "合成应县新景点", city: "朔州市", district: "应县", address: "合成固定响应", adcode: "", category: "tourism:museum", longitude: 113.19, latitude: 39.55, coordinateSystem: "WGS84", retrievedAt: now.toISOString() };
let database: ReturnType<typeof isolatedDatabase>, db: PrismaClient;
let trips: typeof import("../lib/trips"), requests: typeof import("../lib/trip-request-service"), plans: typeof import("../lib/plan-service");
beforeAll(async () => {
  database = isolatedDatabase("m3-origin-service");
  db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  trips = await import("../lib/trips"); requests = await import("../lib/trip-request-service"); plans = await import("../lib/plan-service");
});
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
afterAll(async () => {
  await Promise.all([db?.$disconnect(), trips?.closeTripStore(), requests?.closeTripRequestStore(), plans?.closePlanStore()]);
  database?.cleanup();
});

async function seed(binding?: AccessOriginBinding) {
  const trip = await trips.createTrip({ originalRequest: "M3 合成接驳起点：大同应县两日" });
  const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1, request: requestFixture(2, { destination: "大同＋应县", startDate: "2026-11-20", endDate: "2026-11-21" }) });
  await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
  const capture = await plans.getPlanGenerationContext(trip.id, draft.requestRevision), plan = planFixture(capture.requestSnapshot);
  plan.events = plan.events.map((event) => event.id.endsWith("activity") ? { ...event, locationName: "大同公共展馆" } : event);
  const saved = await plans.savePlanVersion({ capture, plan, validationResults: validatePlan(plan, capture.requestSnapshot) });
  const ticket = activateTicket(ticketFixture("2026-11-21", { eventId: "return", direction: "return", departureTime: "17:00", arrivalTime: "18:30",
    chainOriginName: "大同公共展馆", accessMode: "walking", accessDurationMinutes: 20, accessFareCents: 0, seat: "合成 03车08A",
    ...(binding ? { accessOriginBinding: binding } : {}) }), now);
  // Only fixture setup writes direct SQL. Mutation under test uses the real service.
  await db.planVersion.update({ where: { id: saved.id }, data: { tickets: JSON.stringify([ticket]), events: JSON.stringify(applyTicketsToEvents(saved.events, [ticket])) } });
  return plans.getPlanVersion(saved.tripId, saved.versionNumber);
}
type Plan = Awaited<ReturnType<typeof seed>>;
function move(plan: Plan, eventId = "d2-activity") {
  return plans.savePlanPlaceEdit({ tripId: plan.tripId, expectedPlanVersion: plan.versionNumber, eventId, candidate, precision: "poi" });
}
function artifact(name: string, value: unknown) {
  fs.writeFileSync(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, `m3-origin-${name}.json`), JSON.stringify({ source: "synthetic fixed Beijing clock and POI; real service SQLite", value }, null, 2));
}

it("M3-08 saves ordinary location invalidation, reloads null redline, and preserves ticket and old snapshot bytes", async () => {
  const before = await seed({ version: 1, kind: "event", eventId: "d2-activity", date: "2026-11-21" });
  const oldRow = await db.planVersion.findUniqueOrThrow({ where: { id: before.id } });
  const beforeRedline = (await buildPlanRedlines(before, now.toISOString(), { cache: false }))[0];
  expect(beforeRedline.input.route.durationSeconds).toBe(1200);
  expect(beforeRedline.suggestedAt).not.toBeNull();
  const saved = await move(before);
  await plans.closePlanStore();
  const reread = await plans.getPlanVersion(before.tripId, saved.versionNumber);
  const redline = (await buildPlanRedlines(reread, now.toISOString(), { cache: false }))[0];
  const afterRow = await db.planVersion.findUniqueOrThrow({ where: { id: before.id } });
  expect(afterRow.events).toBe(oldRow.events);
  expect(afterRow.tickets).toBe(oldRow.tickets);
  expect(reread.tickets).toEqual(before.tickets);
  expect(redline.input.route.durationSeconds).toBeNull();
  expect(redline.suggestedAt).toBeNull();
  expect(redline.precision).toBe("pending_confirmation");
  expect(reread.events.find((event) => event.id === "return")?.invalidatedAccessOrigins?.[0]).toMatchObject({ version: 1, originEventId: "d2-activity", ticketId: before.tickets[0].id });

  const backup = readTravelBackup(getDatabasePath());
  const parsed = parseTravelBackup(JSON.stringify(backup));
  const backupRow = parsed.tables.PlanVersion.find((row: { id: string }) => row.id === reread.id)!;
  expect(backupRow.events).toBe((await db.planVersion.findUniqueOrThrow({ where: { id: reread.id } })).events);
  expect(JSON.parse(backupRow.tickets)[0].accessOriginBinding).toEqual(before.tickets[0].accessOriginBinding);
  const oldTicket = reread.tickets[0];
  const restored = await plans.savePlanTicketEdit({ tripId: reread.tripId, expectedPlanVersion: reread.versionNumber,
    action: { action: "update_details", ticketId: oldTicket.id, acknowledged: true,
      ticket: { ...oldTicket, chainOriginName: candidate.name, accessDurationMinutes: 25,
        accessOriginBinding: { version: 1, kind: "event", eventId: "d2-activity", date: "2026-11-21" } } } });
  await plans.closePlanStore();
  const confirmed = await plans.getPlanVersion(restored.tripId, restored.versionNumber);
  const confirmedRedline = (await buildPlanRedlines(confirmed, now.toISOString(), { cache: false }))[0];
  expect(confirmedRedline.input.route.durationSeconds).toBe(1500);
  expect(confirmedRedline.suggestedAt).not.toBeNull();
  expect(confirmed.tickets[0]).toMatchObject({ id: oldTicket.id, confirmedAt: oldTicket.confirmedAt, serviceNumber: oldTicket.serviceNumber, fareCents: oldTicket.fareCents, seat: oldTicket.seat });
  expect(confirmed.events.some((event) => event.invalidatedAccessOrigins?.some((origin) => origin.ticketId === oldTicket.id))).toBe(false);
  artifact("service-chain", { before, beforeRedline, saved: reread, redline, confirmed, confirmedRedline, backupFormat: parsed.version });
});

it.each(["other-day", "independent"])("M3-09 preserves unrelated %s manual reference after save and reread", async (kind) => {
  const before = await seed(kind === "independent" ? { version: 1, kind: "independent" } : undefined);
  const saved = await move(before, kind === "other-day" ? "d1-activity" : "d2-activity");
  await plans.closePlanStore();
  const reread = await plans.getPlanVersion(saved.tripId, saved.versionNumber);
  const redline = (await buildPlanRedlines(reread, now.toISOString(), { cache: false }))[0];
  expect(reread.tickets).toEqual(before.tickets);
  expect(redline.input.route.durationSeconds).toBe(1200);
  expect(redline.suggestedAt).not.toBeNull();
  expect(reread.events.some((event) => event.invalidatedAccessOrigins?.length)).toBe(false);
  artifact(kind, { before, after: reread, redline });
});

it("round-trips M3 coverage, source state, applicability and manual draft provenance through existing backup JSON", async () => {
  const plan = await seed({ version: 1, kind: "event", eventId: "d2-activity", date: "2026-11-21" });
  const route = routeLegSchema.parse(bindRouteInputs(manualReferenceRoute({ tripId: plan.tripId, date: "2026-11-21", edit: {
    fromEventId: "d2-activity", toEventId: "d2-lunch", departureTime: "12:00", manualReference: {
      availability: "unknown", durationMinutes: null, fareCents: null, fareBasis: "total",
      instructions: "合成分享：地铁2号线，换乘信息待核对", sourceName: "合成手工参考", sourceUrl: null,
      checkedAt: now.toISOString(), acknowledged: true,
      draftSource: { version: 1, rawText: "地铁2号线，约45分钟，票价待查", fieldEvidence: { line: "地铁2号线", durationMinutes: "约45分钟" } },
    },
  } }), plan));
  // This fixture exercises persisted-format compatibility only, not a provider/navigation result.
  route.protectedCostIds = ["synthetic-protected-cost-format-only"];
  await db.planVersion.update({ where: { id: plan.id }, data: { routeLegs: JSON.stringify([route]) } });
  const backup = parseTravelBackup(JSON.stringify(readTravelBackup(getDatabasePath())));
  const row = backup.tables.PlanVersion.find((item: { id: string }) => item.id === plan.id)!;
  const returned = routeLegSchema.parse(JSON.parse(row.routeLegs)[0]);
  expect(returned).toEqual(route);
  expect(returned).toMatchObject({ coverage: { version: 1, visitEventIds: ["d2-activity", "d2-lunch"], transportEventIds: [], transportLegIds: [] },
    protectedCostIds: ["synthetic-protected-cost-format-only"], sourceStatus: "unknown", applicability: "applicable",
    manualReference: { availability: "unknown", fareBasis: "total", draftSource: route.manualReference!.draftSource } });
  expect(returned.inputFingerprint).toMatch(/^[a-f0-9]{64}$/);
  expect(returned.durationSeconds).toBeNull();
  expect(returned.cost.minCents).toBeNull();
  artifact("backup-m3-json", { backupVersion: backup.version, route, returned });
});
