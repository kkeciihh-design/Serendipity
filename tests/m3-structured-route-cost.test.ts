import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { calculateBudgetSummary, type PlanCostItem } from "../lib/budget";
import { deriveGeneratedPlanCosts } from "../lib/generated-costs";
import type { GeneratedCostDTO } from "../lib/generated-cost-contract";
import { validatePlan, type PlanEvent } from "../lib/plan";
import { placeSchema } from "../lib/places";
import { bindRouteInputs, routeCoverageMatches } from "../lib/route-impact";
import { clearRouteCache, manualReferenceRoute, type RouteLeg } from "../lib/routes";
import { assertTestDataPath } from "../scripts/test-data-safety.mjs";
import { isolatedDatabase } from "./helpers/test-database";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";

const clock = new Date("2026-11-06T04:00:00Z");
const date = "2026-11-21";
const ids = ["d2-activity", "d2-lunch", "d2-rest"];
let database: ReturnType<typeof isolatedDatabase>, db: PrismaClient;
let trips: typeof import("../lib/trips"), requests: typeof import("../lib/trip-request-service"), plans: typeof import("../lib/plan-service");
type Plan = import("../lib/plan-service").PlanVersionRecord;

beforeAll(async () => {
  database = isolatedDatabase("m3-structured-route-cost");
  db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  trips = await import("../lib/trips"); requests = await import("../lib/trip-request-service"); plans = await import("../lib/plan-service");
});
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(clock); clearRouteCache(); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });
afterAll(async () => {
  const settings = await import("../lib/settings"), maps = await import("../lib/map-settings");
  await Promise.all([db.$disconnect(), trips.closeTripStore(), requests.closeTripRequestStore(), plans.closePlanStore(), settings.closeSettingsStore(), maps.closeMapSettingsStore()]);
  database.cleanup();
});

function place(index: number) {
  return placeSchema.parse({ id: `osm:node:structured${index}:poi`, provider: "osm", poiId: `node:structured${index}`,
    name: `合成地点${index}`, city: "大同市", district: "平城区", address: "合成测试地址", adcode: "", category: "tourism:museum",
    longitude: 113.3 + index / 100, latitude: 40.1 + index / 100, coordinateSystem: "WGS84", precision: "poi",
    confirmation: "source_resolved", confirmedAt: null, retrievedAt: clock.toISOString(), source: "OpenStreetMap / Nominatim" });
}
function dto(id: string, eventIds: string[], segmentId: string): GeneratedCostDTO {
  return { version: 1, id, category: "local_transport", currency: "CNY", unit: "per_person", amount: { kind: "unit", minCents: 5000, maxCents: 7000 },
    coverage: { id: `coverage-${id}`, eventIds, segmentId }, quantity: 2, basis: "M1 合成结构化接驳估算，非真实报价" };
}
function reference(plan: Plan, fromEventId = ids[0], toEventId = ids[1]): RouteLeg {
  const from = plan.events.find(event => event.id === fromEventId)!;
  return bindRouteInputs(manualReferenceRoute({ tripId: plan.tripId, date, edit: { fromEventId, toEventId, departureTime: from.endTime,
    manualReference: { availability: "available", instructions: "合成人工公交含换乘", durationMinutes: 15, fareCents: 600, sourceName: "合成来源",
      sourceUrl: null, checkedAt: clock.toISOString(), acknowledged: true } } }), plan);
}
const response = () => Response.json({ code: "Ok", routes: [{ distance: 1200, duration: 600, geometry: "_p~iF~ps|U_ulLnnqC_mqNvxq`@",
  legs: [{ steps: [{ name: "合成道路", distance: 1200, duration: 600, maneuver: { type: "depart" } }] }] }] });

async function seed(options: { shared?: boolean; located?: boolean; outsidePaid?: boolean } = {}) {
  const trip = await trips.createTrip({ originalRequest: "M3 结构化费用合成回归：大同两天" });
  const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1,
    request: requestFixture(2, { destination: "大同", startDate: "2026-11-20", endDate: date, budgetAmountCents: 1000000 }) });
  await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
  const capture = await plans.getPlanGenerationContext(trip.id, draft.requestRevision), content = planFixture(capture.requestSnapshot);
  const saved = await plans.savePlanVersion({ capture, plan: content, validationResults: validatePlan(content, capture.requestSnapshot) });
  const events: PlanEvent[] = saved.events.map(event => {
    const index = ids.indexOf(event.id);
    return index >= 0 && (index !== 1 || options.located) ? { ...event, placeId: place(index).id, locationName: place(index).name } : event;
  });
  for (const [id, startTime, endTime] of [["T1", "12:00", "12:30"], ["T2", "13:30", "14:00"]]) {
    const shared = options.shared ? dto("shared", ["T1", "T2"], "whole-two-transfer-journey") : dto(id, [id], `leg-${id}`);
    events.push({ ...events.find(event => event.id === ids[0])!, id, type: "local_transport", title: `合成接驳${id}`, locationName: null,
      placeId: null, startTime, endTime, suggestedDurationSeconds: 1800, costDraftCents: null, transportLegId: `leg-${id}`,
      generatedCosts: options.shared && id === "T2" ? [] : [shared] });
  }
  if (options.outsidePaid) events.push({ ...events.find(event => event.id === "T1")!, id: "T-outside", startTime: "15:00", endTime: "15:15",
    suggestedDurationSeconds: 900, transportLegId: "outside-leg", generatedCosts: [dto("outside", ["T-outside"], "outside-leg")] });
  const places = [place(0), place(2), ...(options.located ? [place(1)] : [])];
  const costs = deriveGeneratedPlanCosts(events, saved.requestSnapshot).map(cost => options.outsidePaid && cost.linkedEventId === "T-outside"
    ? { ...cost, source: "user_confirmed" as const, certainty: "user_confirmed" as const, paymentStatus: "paid" as const } : cost);
  await db.planVersion.update({ where: { id: saved.id }, data: { events: JSON.stringify(events), places: JSON.stringify(places), costs: JSON.stringify(costs) } });
  return plans.getPlanVersion(saved.tripId, saved.versionNumber);
}
async function reread(plan: Plan) { await plans.closePlanStore(); return plans.getPlanVersion(plan.tripId, plan.versionNumber); }
const transportCosts = (costs: PlanCostItem[]) => costs.filter(cost => cost.category === "local_transport");
function artifact(name: string, before: Plan, after: Plan) {
  fs.writeFileSync(assertTestDataPath(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, name)), JSON.stringify({
    source: "synthetic geography/provider; real service, SQLite save and reopen", clock: clock.toISOString(), before, after }, null, 2));
}

describe("M3 consumes M1 structured coverage without erasing or duplicating estimates", () => {
  it("retains original structured estimates when newly inferred edges fail, including quantity and provenance after reopen", async () => {
    const before = await seed();
    const fetch = vi.fn(async () => { throw new Error("synthetic provider timeout"); }); vi.stubGlobal("fetch", fetch);
    const after = await reread(await plans.savePlanPlaceEdit({ tripId: before.tripId, expectedPlanVersion: before.versionNumber,
      eventId: ids[1], candidate: place(1), precision: "poi", resolution: "source_resolved" }));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(after.routeLegs).toHaveLength(2);
    expect(after.routeLegs.every(route => route.durationSeconds === null && route.sourceStatus === "unknown")).toBe(true);
    expect(transportCosts(after.costs)).toEqual(transportCosts(before.costs));
    expect(after.costs.some(cost => cost.id.startsWith("route-"))).toBe(false);
    expect(calculateBudgetSummary(transportCosts(after.costs), after.requestSnapshot)).toMatchObject({ totalMinCents: 20000, totalMaxCents: 28000 });
    artifact("m3-structured-failed-new-edges.json", before, after);
  });

  it("keeps one indivisible estimate spanning both edges when either half gets a route, without adding route fares", async () => {
    const before = await seed({ shared: true, located: true });
    const shared = transportCosts(before.costs)[0];
    expect(transportCosts(before.costs)).toHaveLength(1);
    expect(shared.generation?.input.coverage.eventIds).toEqual(["T1", "T2"]);
    const first = await plans.savePlanRouteEdit({ tripId: before.tripId, expectedPlanVersion: before.versionNumber, route: reference(before) });
    expect(transportCosts(first.costs)).toEqual([shared]);
    const after = await reread(await plans.savePlanRouteEdit({ tripId: first.tripId, expectedPlanVersion: first.versionNumber, route: reference(first, ids[1], ids[2]) }));
    expect(transportCosts(after.costs)).toEqual([shared]);
    expect(after.routeLegs.map(route => route.coverage?.transportEventIds)).toEqual([["T1"], ["T2"]]);
    expect(after.costs.some(cost => cost.id.startsWith("route-"))).toBe(false);
    expect(calculateBudgetSummary(transportCosts(after.costs), after.requestSnapshot)).toMatchObject({ totalMinCents: 10000, totalMaxCents: 14000 });
    expect((await plans.getPlanVersion(before.tripId, before.versionNumber)).costs).toEqual(before.costs);
    artifact("m3-structured-shared-coverage.json", before, after);
  });

  it("restores released M1 coverage as unknown while retaining its original versioned metadata", async () => {
    const seedPlan = await seed({ located: true });
    const originalEstimate = seedPlan.costs.find(cost => cost.linkedEventId === "T1")!;
    const before = await plans.savePlanRouteEdit({ tripId: seedPlan.tripId, expectedPlanVersion: seedPlan.versionNumber, route: reference(seedPlan) });
    expect(before.costs.some(cost => cost.id === originalEstimate.id)).toBe(false);
    const after = await reread(await plans.savePlanEventEdit({ tripId: before.tripId, expectedPlanVersion: before.versionNumber, edit: {
      eventId: "T1", timeEdit: "start_end", startTime: "15:30", endTime: "16:00", endDate: null, note: null, locked: false, status: "suggested", remove: false } }));
    const restored = after.costs.find(cost => cost.id === originalEstimate.id)!;
    expect(restored).toMatchObject({ unitAmountCents: null, unitAmountMaxCents: null, certainty: "pending_confirmation", estimateBasis: "structured_v1" });
    expect(restored.generation).toEqual(originalEstimate.generation);
    expect(after.routeLegs.find(route => route.fromEventId === ids[0])?.transportEventIds).toEqual([]);
    expect((await plans.getPlanVersion(before.tripId, before.versionNumber)).costs).toEqual(before.costs);
    const noted = await reread(await plans.savePlanEventEdit({ tripId: after.tripId, expectedPlanVersion: after.versionNumber, edit: {
      eventId: "T1", timeEdit: "preserve", note: "单独核对移动后的接驳", locked: false, status: "suggested", remove: false } }));
    expect(noted.costs).toEqual(after.costs);
    artifact("m3-structured-released-coverage.json", before, after);
  });

  it("an invalid historical A-C route cannot grant an unrelated paid reference to the later legitimate direct route", async () => {
    const seedPlan = await seed({ outsidePaid: true });
    const paid = seedPlan.costs.find(cost => cost.linkedEventId === "T-outside")!;
    // Explicit corrupted/legacy evidence: A-C skips unlocated B and claims a
    // paid item that is outside even the A-C interval. It must not gain authority.
    const illegal = { ...reference(seedPlan, ids[0], ids[2]), protectedCostIds: [paid.id], transportEventIds: ["T1", "T2"], coverage: undefined };
    expect(routeCoverageMatches(illegal, seedPlan.events)).toBe(false);
    await db.planVersion.update({ where: { id: seedPlan.id }, data: { routeLegs: JSON.stringify([illegal]) } });
    const before = await plans.getPlanVersion(seedPlan.tripId, seedPlan.versionNumber);
    vi.stubGlobal("fetch", vi.fn(async () => response()));
    const after = await reread(await plans.savePlanEventEdit({ tripId: before.tripId, expectedPlanVersion: before.versionNumber, edit: {
      eventId: ids[1], timeEdit: "preserve", note: null, locked: false, status: "suggested", remove: true } }));
    const direct = after.routeLegs.find(route => route.fromEventId === ids[0] && route.toEventId === ids[2])!;
    expect(direct.transportEventIds).toEqual(["T1", "T2"]);
    expect(direct.protectedCostIds ?? []).not.toContain(paid.id);
    expect(after.costs.find(cost => cost.id === paid.id)).toEqual(paid);
    // Rechecking the new legitimate edge cannot reuse the unproven financial
    // claim; its own fare remains separate from the unrelated protected fact.
    const confirmed = await reread(await plans.savePlanRouteEdit({ tripId: after.tripId, expectedPlanVersion: after.versionNumber, route: {
      ...reference(after, ids[0], ids[2]), protectedCostIds: [paid.id] } }));
    expect(confirmed.routeLegs.find(route => route.fromEventId === ids[0] && route.toEventId === ids[2])?.protectedCostIds ?? []).not.toContain(paid.id);
    expect(confirmed.costs.find(cost => cost.id === paid.id)).toEqual(paid);
    expect(confirmed.costs.filter(cost => cost.id.startsWith("route-"))).toHaveLength(1);
    expect(confirmed.costs.find(cost => cost.id.startsWith("route-"))).toMatchObject({ unitAmountCents: 600, unit: "per_person" });
    artifact("m3-structured-illegal-financial-reference.json", before, confirmed);
  });
});
