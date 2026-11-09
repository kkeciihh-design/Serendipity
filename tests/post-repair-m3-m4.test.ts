import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { beforeAll, beforeEach, afterEach, afterAll, expect, it, vi } from "vitest";
import { isolatedDatabase } from "./helpers/test-database";
import { requestFixture, planFixture } from "./helpers/plan-fixtures";
import { validatePlan } from "../lib/plan";
import { placeSchema } from "../lib/places";
import { manualReferenceRoute } from "../lib/routes";

// Independent review probes. Synthetic network; production service functions;
// only the golden runner's temporary SQLite. Existing failing tests are untouched.
let database: ReturnType<typeof isolatedDatabase>, db: PrismaClient;
let plans: typeof import("../lib/plan-service"), trips: typeof import("../lib/trips"), requests: typeof import("../lib/trip-request-service");
const clock = "2026-11-06T04:00:00.000Z";
beforeAll(async () => {
  database = isolatedDatabase("post-review-m3-m4");
  db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  plans = await import("../lib/plan-service"); trips = await import("../lib/trips"); requests = await import("../lib/trip-request-service");
});
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(clock); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
afterAll(async () => {
  const settings = await import("../lib/settings"), maps = await import("../lib/map-settings");
  await Promise.all([db?.$disconnect(), plans?.closePlanStore(), trips?.closeTripStore(), requests?.closeTripRequestStore(), settings.closeSettingsStore(), maps.closeMapSettingsStore()]);
  database?.cleanup();
});
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const record = (name: string, value: unknown) => fs.writeFileSync(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, name), JSON.stringify(value, null, 2));
async function seed() {
  const trip = await trips.createTrip({ originalRequest: "独立审查合成行程：长沙两天" });
  const snapshot = requestFixture(2, { startDate: "2026-11-20", endDate: "2026-11-21" });
  const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1, request: snapshot });
  await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
  const capture = await plans.getPlanGenerationContext(trip.id, draft.requestRevision), plan = planFixture(snapshot);
  return plans.savePlanVersion({ capture, plan, validationResults: validatePlan(plan, snapshot) });
}

it("independently distinguishes immutable raw legacy fare, current effective E and next content version", async () => {
  const base = await seed();
  const route = manualReferenceRoute({ tripId: base.tripId, date: base.requestSnapshot.startDate!, edit: {
    fromEventId: "departure", toEventId: "d1-activity", departureTime: "07:30", manualReference: {
      availability: "available", instructions: "合成旧错起点路线", durationMinutes: 20, fareCents: 600,
      sourceName: "独立审查合成", sourceUrl: null, checkedAt: clock, acknowledged: true,
    },
  } });
  const costs = plans.applyRouteCost(route, base.events.filter(event => ["departure", "d1-activity"].includes(event.id)), base.costs);
  const raw = await db.planVersion.update({ where: { id: base.id }, data: { routeLegs: JSON.stringify([route]), costs: JSON.stringify(costs) } });
  const fare = (plan: { costs: typeof costs }) => plan.costs.find(cost => cost.id.startsWith("route-"))?.unitAmountCents;
  expect(fare({ costs })).toBe(600);
  const before = await plans.getPlanVersion(base.tripId, base.versionNumber);
  expect(fare(before)).toBeNull();
  const edited = await plans.savePlanEventEdit({ tripId: base.tripId, expectedPlanVersion: base.versionNumber, expectedEditRevision: 0,
    edit: { eventId: "d1-breakfast", timeEdit: "preserve", note: "独立审查备注", status: "suggested", locked: false, remove: false } });
  expect(edited).toMatchObject({ id: base.id, versionNumber: base.versionNumber, editRevision: 1 });
  expect(fare(edited)).toBeNull();
  expect(await db.planVersion.findUniqueOrThrow({ where: { id: base.id } })).toEqual(raw);
  await plans.closePlanStore();
  const reopened = await plans.getPlanVersion(base.tripId, base.versionNumber);
  expect(fare(reopened)).toBeNull();
  const content = await plans.savePlanEventEdit({ tripId: base.tripId, expectedPlanVersion: base.versionNumber, expectedEditRevision: 1,
    edit: { eventId: "d1-breakfast", timeEdit: "start_end", startTime: "08:05", endTime: "08:30", endDate: null,
      note: "独立审查备注", status: "suggested", locked: false, remove: false } });
  expect(content).toMatchObject({ versionNumber: base.versionNumber + 1, editRevision: 0 });
  expect(fare(content)).toBeNull();
  const historical = await plans.getPlanVersion(base.tripId, base.versionNumber);
  expect(fare(historical)).toBe(600);
  expect(historical.events.find(event => event.id === "d1-breakfast")?.note).toBeNull();
  expect((await plans.getPlanVersion(base.tripId, base.versionNumber, 1)).events.find(event => event.id === "d1-breakfast")?.note).toBe("独立审查备注");
  expect(await db.planVersion.findUniqueOrThrow({ where: { id: base.id } })).toEqual(raw);
  record("review-m3-m4-legacy-fare.json", { rawHashBefore: hash(raw), rawHashAfter: hash(await db.planVersion.findUniqueOrThrow({ where: { id: base.id } })),
    rawFare: fare({ costs }), before, edited, reopened, content, historical });
});

it("independently rejects a late route after same-V E increments and preserves every successful field", async () => {
  const base = await seed();
  const ids = ["d2-activity", "d2-lunch"];
  const places = ids.map((id, i) => placeSchema.parse({ id: `osm:node:review${i}:poi`, provider: "osm", poiId: `node:review${i}`, name: `合成站点${i}`, city: "长沙", district: "", address: "合成地址", adcode: "", category: "tourism:museum", latitude: 28.2 + i / 100, longitude: 112.9 + i / 100, coordinateSystem: "WGS84", precision: "poi", confirmation: "source_resolved", confirmedAt: null, retrievedAt: clock, source: "OpenStreetMap / Nominatim" }));
  const events = base.events.map(event => ids.includes(event.id) ? { ...event, placeId: places[ids.indexOf(event.id)].id } : event);
  await db.planVersion.update({ where: { id: base.id }, data: { places: JSON.stringify(places), events: JSON.stringify(events) } });
  const before = await plans.getPlanVersion(base.tripId, base.versionNumber), raw = await db.planVersion.findUniqueOrThrow({ where: { id: base.id } });
  let enter!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { enter = resolve; }), gate = new Promise<void>(resolve => { release = resolve; });
  vi.stubGlobal("fetch", vi.fn(async () => { enter(); await gate; return Response.json({ code: "Ok", routes: [{ duration: 900, distance: 1200, geometry: "", legs: [{ steps: [] }] }] }); }));
  const pending = plans.savePlanEventEdit({ tripId: base.tripId, expectedPlanVersion: base.versionNumber, expectedEditRevision: 0,
    edit: { eventId: ids[0], timeEdit: "start_end", startTime: "10:00", endTime: "12:05", endDate: null, status: "suggested", locked: false, note: null, remove: false } });
  const result = pending.then(value => ({ value, error: null }), error => ({ value: null, error }));
  await started;
  const winner = await plans.savePlanEventEdit({ tripId: base.tripId, expectedPlanVersion: base.versionNumber, expectedEditRevision: 0,
    edit: { eventId: ids[1], timeEdit: "preserve", status: "suggested", locked: true, note: "并发获胜备注", remove: false } });
  release();
  const late = await result;
  expect(late.error).toMatchObject({ status: 409 });
  expect(winner).toMatchObject({ id: base.id, versionNumber: base.versionNumber, editRevision: 1 });
  await plans.closePlanStore();
  const reopened = await plans.getPlanVersion(base.tripId, base.versionNumber);
  expect(reopened.events).toEqual(winner.events);
  expect(reopened.events.find(event => event.id === ids[0])?.endTime).toBe("12:00");
  for (const field of ["costs", "routeLegs", "tickets", "places", "requestSnapshot", "pendingItems"] as const) expect(reopened[field]).toEqual(before[field]);
  expect(await db.planVersion.count({ where: { tripId: base.tripId } })).toBe(1);
  expect(await db.planEditRevision.count({ where: { planVersionId: base.id } })).toBe(1);
  expect(await db.planVersion.findUniqueOrThrow({ where: { id: base.id } })).toEqual(raw);
  record("review-m3-m4-late-route.json", { before, winner, reopened, lateError: { message: late.error.message, status: late.error.status }, rawHash: hash(raw) });
});
