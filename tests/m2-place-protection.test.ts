import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { readInstanceState } from "../scripts/restore-core.mjs";
import { getDatabasePath } from "../lib/data-directory";
import { createSignedPayload } from "../lib/security";
import { validatePlan } from "../lib/plan";
import type { PlaceCandidate } from "../lib/places";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";
import { isolatedDatabase } from "./helpers/test-database";

// Synthetic POIs only. Real signed selections, business services, SQL writes and
// transaction rollback run against the golden runner's external temporary DB.
const now = new Date("2026-11-06T04:00:00Z");
const candidate: PlaceCandidate = { provider: "osm", poiId: "node:9601", name: "合成大同博物馆", city: "大同市", district: "平城区", address: "合成：大同市平城区", adcode: "", category: "tourism:museum", longitude: 113.30, latitude: 40.08, coordinateSystem: "WGS84", retrievedAt: now.toISOString() };
let database: ReturnType<typeof isolatedDatabase>, db: PrismaClient;
let trips: typeof import("../lib/trips"), requests: typeof import("../lib/trip-request-service"), plans: typeof import("../lib/plan-service"), maps: typeof import("../lib/map-service");
beforeAll(async () => {
  database = isolatedDatabase("m2-place-protection");
  db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  trips = await import("../lib/trips"); requests = await import("../lib/trip-request-service"); plans = await import("../lib/plan-service"); maps = await import("../lib/map-service");
});
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
afterAll(async () => {
  await Promise.all([db?.$disconnect(), trips?.closeTripStore(), requests?.closeTripRequestStore(), plans?.closePlanStore()]);
  database?.cleanup();
});
async function seed() {
  const trip = await trips.createTrip({ originalRequest: "M2 合成地点保护：大同两日" });
  const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1, request: requestFixture(2, { destination: "大同", startDate: "2026-11-20", endDate: "2026-11-21" }) });
  await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
  const capture = await plans.getPlanGenerationContext(trip.id, draft.requestRevision), plan = planFixture(capture.requestSnapshot);
  return plans.savePlanVersion({ capture, plan, validationResults: validatePlan(plan, capture.requestSnapshot) });
}
type Plan = Awaited<ReturnType<typeof seed>>;
function input(plan: Plan, eventId = "d1-activity", place = candidate) {
  return { eventId, precision: "poi" as const, selectionToken: createSignedPayload({ scope: "place-selection", dataGeneration: readInstanceState(getDatabasePath()).dataGeneration, tripId: plan.tripId, version: plan.versionNumber, eventId, candidate: place, exp: Date.now() + 60_000 }) };
}
function artifact(name: string, value: unknown) {
  fs.writeFileSync(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, `m2-protection-${name}.json`), JSON.stringify({ source: "synthetic identities and fault injection; real service and SQLite", value }, null, 2));
}

it("rejects replacing an already user-confirmed POI with a different source-only identity", async () => {
  const initial = await seed();
  const confirmed = await maps.confirmPlanPlace(initial.tripId, initial.versionNumber, input(initial));
  const alternative = { ...candidate, poiId: "node:9602", name: "合成其他博物馆", longitude: 113.38 };
  let failure: unknown;
  try { await maps.resolvePlanPlace(confirmed.tripId, confirmed.versionNumber, input(confirmed, "d1-activity", alternative)); } catch (error) { failure = error; }
  const current = (await plans.listPlanVersions(confirmed.tripId))[0];
  artifact("confirmed-source", { before: confirmed, after: current, rejected: Boolean(failure) });
  expect(failure, "source-only selection must not replace a previously confirmed identity").toBeInstanceOf(Error);
  expect(current.versionNumber).toBe(confirmed.versionNumber);
  expect(current.events).toEqual(confirmed.events);
  expect(current.places).toEqual(confirmed.places);
});

it("keeps a next-day locked visit's shared POI unchanged when another visit selects the same ID with changed coordinates", async () => {
  const initial = await seed();
  const confirmed = await maps.confirmPlanPlace(initial.tripId, initial.versionNumber, input(initial, "d2-activity"));
  const before = await plans.savePlanEventEdit({ tripId: confirmed.tripId, expectedPlanVersion: confirmed.versionNumber, edit: { eventId: "d2-activity", timeEdit: "preserve", note: null, status: "suggested", locked: true, remove: false } });
  const protectedVisit = before.events.find(event => event.id === "d2-activity")!;
  const protectedPlace = before.places.find(place => place.id === protectedVisit.placeId)!;
  let failure: unknown;
  try { await maps.confirmPlanPlace(before.tripId, before.versionNumber, input(before, "d1-activity", { ...candidate, name: "合成大同博物馆（新入口）", entranceName: "新入口", longitude: 113.45, latitude: 40.16 })); } catch (error) { failure = error; }
  const current = (await plans.listPlanVersions(before.tripId))[0];
  artifact("shared-locked", { before, after: current, rejected: Boolean(failure) });
  expect(current.events.find(event => event.id === protectedVisit.id)).toEqual(protectedVisit);
  expect(current.places.find(place => place.id === protectedVisit.placeId), "sharing a source ID must not mutate a locked or next-day location").toEqual(protectedPlace);
  expect((await plans.getPlanVersion(before.tripId, before.versionNumber)).places).toEqual(before.places);
});

it("rolls back cancellation after the current-plan pointer update but before transaction completion", async () => {
  const before = await seed(), controller = new AbortController();
  const priorTrip = await db.trip.findUniqueOrThrow({ where: { id: before.tripId } });
  const priorChecklist = await db.checklistState.findUnique({ where: { tripId: before.tripId } });
  const client = (globalThis as typeof globalThis & { serendipityPlanPrisma: PrismaClient }).serendipityPlanPrisma;
  const transact = client.$transaction.bind(client);
  let cancellationReached = false;
  const cancelAfterPointerWrite = async <T>(operation: (tx: Prisma.TransactionClient) => Promise<T>) => transact(async (transaction) => {
    const proxy = new Proxy(transaction, { get(target, name) {
      if (name !== "trip") return Reflect.get(target, name);
      return new Proxy(target.trip, { get(delegate, method) {
        if (method !== "update") return Reflect.get(delegate, method);
        return async (args: Prisma.TripUpdateArgs) => {
          const result = await delegate.update(args);
          if (args.data.currentPlanVersionId) { cancellationReached = true; controller.abort(); }
          return result;
        };
      } });
    } });
    return operation(proxy);
  });
  // M3 adds a read capture transaction before the write transaction. Intercept
  // both, but abort only after the actual current-plan pointer is written.
  const spy = vi.spyOn(client, "$transaction").mockImplementation(cancelAfterPointerWrite as PrismaClient["$transaction"]);
  let failure: unknown;
  try { await maps.confirmPlanPlace(before.tripId, before.versionNumber, input(before), controller.signal); } catch (error) { failure = error; }
  finally { spy.mockRestore(); }
  const currentTrip = await db.trip.findUniqueOrThrow({ where: { id: before.tripId } });
  const currentChecklist = await db.checklistState.findUnique({ where: { tripId: before.tripId } });
  const versions = await plans.listPlanVersions(before.tripId);
  artifact("late-cancel", { before, versions, priorTrip, currentTrip, priorChecklist, currentChecklist, cancellationReached, rejected: Boolean(failure) });
  expect(cancellationReached).toBe(true);
  expect(failure, "cancellation observed before commit must roll back all writes").toBeInstanceOf(Error);
  expect(currentTrip).toEqual(priorTrip);
  expect(currentChecklist).toEqual(priorChecklist);
  expect(versions).toHaveLength(1);
  expect(versions[0].places).toEqual([]);
});
