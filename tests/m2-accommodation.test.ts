import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import fs from "node:fs";
import path from "node:path";
import { readInstanceState } from "../scripts/restore-core.mjs";
import { getDatabasePath } from "../lib/data-directory";
import { createSignedPayload } from "../lib/security";
import { calculateBudgetSummary } from "../lib/budget";
import { validatePlan, type PlanContent } from "../lib/plan";
import type { StayInput } from "../lib/accommodations";
import type { PlaceCandidate } from "../lib/places";
import { isolatedDatabase } from "./helpers/test-database";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";

// All objects and network responses in this file are synthetic. The storage,
// signature, search adapter, preview and apply services are the real code.
const fixedNow = new Date("2026-11-06T04:00:00Z");
let database: ReturnType<typeof isolatedDatabase>, db: PrismaClient;
let trips: typeof import("../lib/trips"), requests: typeof import("../lib/trip-request-service"), plans: typeof import("../lib/plan-service"), stays: typeof import("../lib/accommodation-service"), maps: typeof import("../lib/map-service"), settings: typeof import("../lib/settings"), mapSettings: typeof import("../lib/map-settings"), evidence: typeof import("../lib/evidence-service"), execution: typeof import("../lib/execution-service");
beforeAll(async () => {
  database = isolatedDatabase("m2-accommodation");
  db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  trips = await import("../lib/trips"); requests = await import("../lib/trip-request-service"); plans = await import("../lib/plan-service"); stays = await import("../lib/accommodation-service"); maps = await import("../lib/map-service"); settings = await import("../lib/settings"); mapSettings = await import("../lib/map-settings"); evidence = await import("../lib/evidence-service"); execution = await import("../lib/execution-service");
});
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(fixedNow); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
afterAll(async () => {
  await Promise.all([db?.$disconnect(), trips?.closeTripStore(), requests?.closeTripRequestStore(), plans?.closePlanStore(), settings?.closeSettingsStore(), mapSettings?.closeMapSettingsStore(), evidence?.closeEvidenceStore(), execution?.closeExecutionStore()]);
  database?.cleanup();
});

const hotel = (overrides: Partial<PlaceCandidate> = {}): PlaceCandidate => ({ provider: "osm", poiId: "node:9201", name: "合成大同古城酒店", city: "大同市", district: "平城区", address: "合成地址：山西省大同市平城区", adcode: "", category: "tourism:hotel", longitude: 113.3, latitude: 40.08, coordinateSystem: "WGS84", retrievedAt: fixedNow.toISOString(), ...overrides });
async function seed(destination = "大同＋应县", secondStayCity = "大同", edit?: (content: PlanContent) => void) {
  const trip = await trips.createTrip({ originalRequest: `合成 M2 住宿测试：${destination}` });
  const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1, request: requestFixture(3, { destination, travelerCount: 6, budgetAmountCents: 500000, startDate: "2026-11-20", endDate: "2026-11-22" }) });
  await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
  const capture = await plans.getPlanGenerationContext(trip.id, draft.requestRevision), content = planFixture(capture.requestSnapshot);
  for (const event of content.events) {
    if (event.type === "accommodation") event.title = event.locationName = `${event.dayNumber === 2 ? secondStayCity : "大同"}住宿区域`;
    if (event.type === "activity") event.title = event.locationName = `${event.dayNumber === 3 ? "应县" : "大同"}合成博物馆`;
  }
  edit?.(content);
  return plans.savePlanVersion({ capture, plan: content, validationResults: validatePlan(content, capture.requestSnapshot) });
}
type Plan = Awaited<ReturnType<typeof seed>>;
const values = (p: Plan, overrides: Partial<StayInput> = {}): StayInput => ({ areaId: "today", kind: "hotel", hotelToken: token(p), routeMode: "public_transit", checkIn: p.requestSnapshot.startDate!, checkOut: p.requestSnapshot.endDate!, roomCount: 3, minCents: 18050, maxCents: 22050, morningDepartureTime: "07:00", checkInFrom: "14:00", checkOutBy: "12:00", luggageStorage: "available", conditionNote: "合成：已向酒店确认寄存，退房12点", acknowledged: true, ...overrides });
const token = (p: Plan, candidate = hotel(), extra: Record<string, unknown> = {}) => createSignedPayload({ scope: "place-selection", dataGeneration: readInstanceState(getDatabasePath()).dataGeneration, tripId: p.tripId, version: p.versionNumber, eventId: "d1-hotel", candidate, exp: Date.now() + 60_000, ...extra });
const preview = (p: Plan, overrides: Partial<StayInput> = {}) => stays.previewAccommodation(p.tripId, p.versionNumber, "d1-hotel", values(p, overrides));

describe("M2 hotel segment identity and preserved stay facts", () => {
  it("M2-01/10 searches a signed Datong hotel for a multi-destination trip, applies two nights and rereads its exact identity", async () => {
    const p = await seed();
    const fetch = vi.fn(async () => new Response(JSON.stringify([{ osm_type: "node", osm_id: 9201, name: hotel().name, display_name: hotel().address.replace("合成地址：", ""), address: { city: "大同市", city_district: "平城区", country_code: "cn" }, class: "tourism", type: "hotel", lon: "113.3", lat: "40.08" }])));
    vi.stubGlobal("fetch", fetch);
    const results = await maps.searchPlanPlaces(p.tripId, p.versionNumber, { eventId: "d1-hotel", city: "大同", keywords: hotel().name });
    expect(results).toHaveLength(1);
    const proposal = await preview(p, { hotelToken: results[0].selectionToken });
    expect(proposal.canApply).toBe(true);
    const saved = await stays.applyAccommodation(p.tripId, p.versionNumber, "d1-hotel", proposal.previewToken);
    await plans.closePlanStore();
    const reread = await plans.getPlanVersion(p.tripId, saved.versionNumber);
    expect(reread.places.find(place => place.id === reread.events.find(event => event.id === "d1-hotel")?.placeId)).toMatchObject({ poiId: "node:9201", city: "大同市", precision: "poi", confirmation: "user_confirmed" });
    const nights = reread.events.filter(event => event.type === "accommodation");
    expect(nights).toHaveLength(2);
    expect(nights.every(event => event.accommodationSelection?.nightCount === 2 && event.accommodationSelection.roomCount === 3 && event.accommodationSelection.luggageStorage === "available" && event.accommodationSelection.checkOutBy === "12:00")).toBe(true);
    const costs = reread.costs.filter(cost => cost.category === "accommodation");
    expect(costs.every(cost => cost.nightCount === 1 && cost.roomCount === 3)).toBe(true);
    expect(calculateBudgetSummary(costs, reread.requestSnapshot).totalMinCents).toBe(108300);
    expect((await plans.getPlanVersion(p.tripId, p.versionNumber)).events).toEqual(p.events);
    fs.writeFileSync(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, "m2-datong-stay.json"), JSON.stringify({ fixedNow, source: "synthetic OSM response", preview: proposal, saved: reread }, null, 2));
  });
  it("retains the exact single-city positive control", async () => {
    const p = await seed("大同");
    expect((await preview(p)).canApply).toBe(true);
  });
  it("accepts an explicit province prefix without inventing a different municipality", async () => {
    const p = await seed("山西大同");
    expect((await preview(p)).canApply).toBe(true);
  });
  it("M2-02 rejects wrong-city, administrative-center, wrong-scope and expired tokens without creating a plan", async () => {
    const p = await seed();
    for (const invalid of [token(p, hotel({ city: "北京市", district: "东城区" })), token(p, hotel({ category: "boundary:administrative" })), token(p, hotel(), { scope: "restaurant" }), token(p, hotel(), { exp: Date.now() - 1 })]) await expect(preview(p, { hotelToken: invalid })).rejects.toThrow();
    expect(await plans.listPlanVersions(p.tripId)).toHaveLength(1);
    expect(await plans.getPlanVersion(p.tripId, p.versionNumber)).toEqual(p);
  });
  it("rejects applying one hotel across a later night belonging to another city", async () => {
    const p = await seed("大同＋应县＋北京", "北京");
    await expect(preview(p)).rejects.toThrow(/住宿段|城市/);
    expect(await plans.listPlanVersions(p.tripId)).toHaveLength(1);
  });
  it("M2-15 permits a nearby county only with a named transfer and source POIs on both sides, and persists the explanation", async () => {
    let p = await seed("大同＋阳高", "大同", content => {
      const first = content.events.find(event => event.id === "d1-activity")!;
      first.locationName = first.title = "大同合成东郊活动";
      const next = content.events.find(event => event.id === "d2-activity")!;
      next.locationName = next.title = "阳高合成入口";
      content.events.push({ ...first, id: "county-transfer", type: "local_transport", startTime: "18:00", endTime: "19:00", suggestedDurationSeconds: 3600, locationName: "大同前往阳高", title: "大同前往阳高接驳" });
    });
    p = await plans.savePlanPlaceEdit({ tripId: p.tripId, expectedPlanVersion: p.versionNumber, eventId: "d1-activity", candidate: hotel({ poiId: "node:9301", name: "合成东郊活动", category: "tourism:attraction", longitude: 113.72, latitude: 40.28 }), precision: "poi" });
    p = await plans.savePlanPlaceEdit({ tripId: p.tripId, expectedPlanVersion: p.versionNumber, eventId: "d2-activity", candidate: hotel({ poiId: "node:9302", city: "阳高县", district: "", name: "合成阳高入口", category: "tourism:attraction", longitude: 113.74, latitude: 40.30 }), precision: "poi" });
    const near = hotel({ poiId: "node:9303", city: "阳高县", district: "", name: "合成阳高旅馆", longitude: 113.741, latitude: 40.301 });
    const proposal = await preview(p, { areaId: "tomorrow", checkOut: "2026-11-21", hotelToken: token(p, near) });
    expect(proposal.canApply).toBe(true);
    expect(proposal.warnings.join()).toContain("邻近行政区住宿");
    expect(proposal.warnings.join()).toContain("实际道路耗时");
    const saved = await stays.applyAccommodation(p.tripId, p.versionNumber, "d1-hotel", proposal.previewToken);
    expect((await plans.getPlanVersion(p.tripId, saved.versionNumber)).events.find(event => event.id === "d1-hotel")?.accommodationSelection?.geographyBasis).toMatchObject({ kind: "nearby_transfer", city: "阳高县" });
    expect(saved.places.find(place => place.poiId === near.poiId)?.city).toBe("阳高县");
    fs.writeFileSync(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, "m2-nearby-county-stay.json"), JSON.stringify({ source: "synthetic named transfer and provider POIs; not live geography validation", preview: proposal, saved }, null, 2));
  });
  it("M2-15 rejects a close candidate without transfer evidence and an obvious wrong-city hotel", async () => {
    let p = await seed("大同＋阳高", "大同", content => { content.events.find(event => event.id === "d2-activity")!.locationName = "阳高合成入口"; });
    p = await plans.savePlanPlaceEdit({ tripId: p.tripId, expectedPlanVersion: p.versionNumber, eventId: "d1-activity", candidate: hotel({ poiId: "node:9401", category: "tourism:attraction", longitude: 113.72, latitude: 40.28 }), precision: "poi" });
    p = await plans.savePlanPlaceEdit({ tripId: p.tripId, expectedPlanVersion: p.versionNumber, eventId: "d2-activity", candidate: hotel({ poiId: "node:9402", city: "阳高县", district: "", category: "tourism:attraction", longitude: 113.74, latitude: 40.30 }), precision: "poi" });
    for (const candidate of [hotel({ poiId: "node:9403", city: "阳高县", district: "", longitude: 113.741, latitude: 40.301 }), hotel({ poiId: "node:9404", city: "北京市", district: "东城区" })]) {
      await expect(preview(p, { areaId: "tomorrow", checkOut: "2026-11-21", hotelToken: token(p, candidate) })).rejects.toThrow("酒店城市");
    }
    expect(await plans.listPlanVersions(p.tripId)).toHaveLength(3);
  });
  it("M2-02 protects paid hotel costs after geography succeeds", async () => {
    const p = await seed();
    const paid = await plans.savePlanCostEdit({ tripId: p.tripId, expectedPlanVersion: p.versionNumber, edit: { costId: "cost-d1-hotel", unit: "one_time", unitAmountCents: 32100, unitAmountMaxCents: null, quantity: null, paymentStatus: "paid" } });
    await expect(preview(paid)).rejects.toThrow("已支付");
    expect((await plans.getPlanVersion(p.tripId, paid.versionNumber)).costs).toEqual(paid.costs);
    expect(await plans.listPlanVersions(p.tripId)).toHaveLength(2);
  });
  it("retains area precision when the user selects an area from a source-resolved anchor", async () => {
    let p = await seed();
    p = await plans.savePlanPlaceEdit({ tripId: p.tripId, expectedPlanVersion: p.versionNumber, eventId: "d1-activity", candidate: hotel({ poiId: "node:9501", category: "tourism:attraction", name: "合成大同活动" }), precision: "poi", resolution: "source_resolved" });
    const proposal = await preview(p, { kind: "area", hotelToken: null, checkOut: "2026-11-21" });
    expect(proposal.canApply).toBe(true);
    const saved = await stays.applyAccommodation(p.tripId, p.versionNumber, "d1-hotel", proposal.previewToken);
    const selection = saved.places.find(place => place.id === saved.events.find(event => event.id === "d1-hotel")?.placeId);
    expect(selection).toMatchObject({ precision: "area_reference", confirmation: "user_confirmed" });
    expect(selection?.confirmedAt).not.toBeNull();
    expect(saved.places.find(place => place.poiId === "node:9501" && place.precision === "poi")).toMatchObject({ confirmation: "source_resolved", confirmedAt: null });
  });
  it("protects any stay covered by a paid shared bill and clears superseded structured estimates after an unpaid replacement", async () => {
    const sharedStay = (content: PlanContent) => {
      const stays = content.events.filter(event => event.type === "accommodation");
      for (const event of stays) event.generatedCosts = [{ version: 1, id: "shared-stay", category: "accommodation", currency: "CNY", unit: "per_room_per_night", amount: { kind: "unit", minCents: 10000, maxCents: null }, coverage: { id: "old-hotel-stay", eventIds: stays.map(stay => stay.id), checkIn: "2026-11-20", checkOut: "2026-11-22" }, basis: "合成旧酒店连住估算" }];
    };
    const original = await seed("大同＋应县", "大同", sharedStay);
    const shared = original.costs.find(cost => cost.generation?.input.coverage.id === "old-hotel-stay")!;
    expect(shared.linkedEventId).toBe("d1-hotel");
    const paid = await plans.savePlanCostEdit({ tripId: original.tripId, expectedPlanVersion: original.versionNumber, edit: { costId: shared.id, unit: "one_time", unitAmountCents: 60000, unitAmountMaxCents: null, quantity: null, paymentStatus: "paid" } });
    const secondToken = createSignedPayload({ scope: "place-selection", dataGeneration: readInstanceState(getDatabasePath()).dataGeneration, tripId: paid.tripId, version: paid.versionNumber, eventId: "d2-hotel", candidate: hotel(), exp: Date.now() + 60_000 });
    let blocked: unknown;
    try { await stays.previewAccommodation(paid.tripId, paid.versionNumber, "d2-hotel", values(paid, { checkIn: "2026-11-21", hotelToken: secondToken })); } catch (error) { blocked = error; }
    expect.soft(blocked, "a paid bill owned by the first night also protects its covered second night").toBeInstanceOf(Error);
    expect((await plans.getPlanVersion(paid.tripId, paid.versionNumber)).costs).toEqual(paid.costs);
    expect(await plans.listPlanVersions(paid.tripId)).toHaveLength(2);

    const unpaid = await seed("大同＋应县", "大同", sharedStay);
    const partialToken = createSignedPayload({ scope: "place-selection", dataGeneration: readInstanceState(getDatabasePath()).dataGeneration, tripId: unpaid.tripId, version: unpaid.versionNumber, eventId: "d2-hotel", candidate: hotel(), exp: Date.now() + 60_000 });
    await expect(stays.previewAccommodation(unpaid.tripId, unpaid.versionNumber, "d2-hotel", values(unpaid, { checkIn: "2026-11-21", hotelToken: partialToken }))).rejects.toThrow(/共享|覆盖|全部晚数/);
    expect(await plans.listPlanVersions(unpaid.tripId)).toHaveLength(1);
    const proposal = await preview(unpaid);
    expect(proposal.canApply).toBe(true);
    const saved = await stays.applyAccommodation(unpaid.tripId, unpaid.versionNumber, "d1-hotel", proposal.previewToken);
    const reread = await plans.getPlanVersion(unpaid.tripId, saved.versionNumber);
    expect.soft(reread.events.filter(event => event.type === "accommodation").every(event => event.generatedCosts === undefined)).toBe(true);
    expect.soft(reread.costs.filter(cost => cost.category === "accommodation").every(cost => cost.generation === undefined && cost.estimateBasis === undefined)).toBe(true);
    expect(calculateBudgetSummary(reread.costs.filter(cost => cost.category === "accommodation"), reread.requestSnapshot).totalMinCents).toBe(108300);
    expect((await plans.getPlanVersion(unpaid.tripId, unpaid.versionNumber)).costs).toEqual(unpaid.costs);
  });
});
