import { PrismaClient } from "@prisma/client";
import fs from "node:fs/promises";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { attractionCatalog } from "../lib/attraction-catalog";
import { restaurantCatalog } from "../lib/restaurant-catalog";
import { buildAttractionRecommendations } from "../lib/attractions";
import { validatePlan } from "../lib/plan";
import { manualReferenceRoute, type RouteLeg } from "../lib/routes";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";
import { isolatedDatabase } from "./helpers/test-database";

// Every provider reply in this file is synthetic. No live recall is asserted.
let database: ReturnType<typeof isolatedDatabase>, db: PrismaClient;
let trips: typeof import("../lib/trips"), requests: typeof import("../lib/trip-request-service"), plans: typeof import("../lib/plan-service");
let attractions: typeof import("../lib/attraction-service"), restaurants: typeof import("../lib/restaurant-service");
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-06T04:00:00Z"));
  database = isolatedDatabase("m2-candidates"); db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  trips = await import("../lib/trips"); requests = await import("../lib/trip-request-service"); plans = await import("../lib/plan-service");
  attractions = await import("../lib/attraction-service"); restaurants = await import("../lib/restaurant-service");
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
afterAll(async () => {
  await Promise.all([trips?.closeTripStore(), requests?.closeTripRequestStore(), plans?.closePlanStore(), db?.$disconnect()]);
  const settings = await import("../lib/settings"), evidence = await import("../lib/evidence-service"), maps = await import("../lib/map-settings");
  await Promise.all([settings.closeSettingsStore(), evidence.closeEvidenceStore(), maps.closeMapSettingsStore()]);
  database?.cleanup(); vi.useRealTimers();
});
async function fixture(destination: string, city = destination, days = 3, segments: Record<number, string> = {}) {
  const trip = await trips.createTrip({ originalRequest: `合成来源测试：${destination}` });
  const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1, request: requestFixture(days, { destination, accommodation: `${city}住宿` }) });
  await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
  const capture = await plans.getPlanGenerationContext(trip.id, draft.requestRevision), content = planFixture(capture.requestSnapshot);
  for (const event of content.events) if (event.type !== "departure_transport" && event.type !== "return_transport") Object.assign(event, { destinationContext: { city: segments[event.dayNumber] ?? city, segmentId: `segment-${event.dayNumber}` } });
  for (const event of content.events.filter((item) => ["d1-activity", "d1-lunch"].includes(item.id))) event.generatedCosts = [{
    version: 1, id: `original-${event.id}`, category: event.type === "meal" ? "meal" : "ticket", currency: "CNY", unit: "per_person",
    amount: { kind: "unit", minCents: 1000, maxCents: 1500 }, coverage: { id: `original-${event.id}`, eventIds: [event.id] }, basis: "合成旧实体估算",
  }];
  return plans.savePlanVersion({ capture, plan: content, validationResults: validatePlan(content, capture.requestSnapshot) });
}
function sourceReply(city: string, name: string, category: "museum" | "restaurant", id = 101) {
  const region = /县$/.test(city) ? city : `${city}市`;
  return { osm_type: "node", osm_id: id, name, display_name: `${name}, ${region}, 中国`, lat: "35.50", lon: "112.10",
    class: category === "museum" ? "tourism" : "amenity", type: category, address: { city: region, country_code: "cn" } };
}
const regions = [
  ["大同", "大同"], ["应县", "应县"], ["大同+应县", "大同"], ["景德镇", "景德镇"], ["婺源篁岭", "婺源"],
  ["景德镇+婺源篁岭+上饶三清山", "景德镇"], ["西安→敦煌→张掖", "敦煌"],
] as const;
describe("M2 source candidate discovery", () => {
  it("records actual catalog coverage and uses the event segment in a multi-city trip", async () => {
    expect(attractionCatalog).toHaveLength(3); expect(restaurantCatalog).toHaveLength(3);
    expect(new Set([...attractionCatalog, ...restaurantCatalog].map((entry) => entry.city))).toEqual(new Set(["长沙"]));
    const plan = await fixture("长沙＋大同", "长沙");
    expect(buildAttractionRecommendations(plan, "d1-activity").candidates.length).toBeGreaterThan(0);
  });
  it.each(regions)("%s: source results enter preview; empty/timeout preserve the text plan", async (destination, city) => {
    const plan = await fixture(destination, city);
    const before = await db.planVersion.findUniqueOrThrow({ where: { id: plan.id } });
    const network = vi.fn(async (url: URL | string | Request) => {
      const query = new URL(String(url)).searchParams.get("q") ?? "";
      if (query.includes("超时")) throw new DOMException("Synthetic timeout", "TimeoutError");
      if (query.includes("空结果")) return new Response("[]");
      const restaurant = query.includes("餐馆");
      return new Response(JSON.stringify([sourceReply(city, restaurant ? `${city}合成餐馆北店` : `${city}合成博物馆东入口`, restaurant ? "restaurant" : "museum")]));
    }); vi.stubGlobal("fetch", network);
    expect((await attractions.getPlanAttractions(plan.tripId, plan.versionNumber, "d1-activity")).candidates).toHaveLength(0);
    expect(network).not.toHaveBeenCalled();
    const found = await attractions.searchPlanAttractions(plan.tripId, plan.versionNumber, "d1-activity", { keywords: `${destination}合成博物馆` });
    expect(found.candidates).toHaveLength(1);
    const card = found.candidates[0]; expect(card.city).toBe(/县$/.test(city) ? city : `${city}市`); expect(card.ticket.minCents).toBeNull(); expect(card.images).toEqual([]);
    const preview = await attractions.previewAttractionReplacement(plan.tripId, plan.versionNumber, "d1-activity", card.id, undefined, card.selectionToken);
    expect(preview.canApply).toBe(true);
    const meals = await restaurants.searchPlanRestaurants(plan.tripId, plan.versionNumber, "d1-lunch", { keywords: `${destination}合成餐馆` });
    expect(meals.candidates).toHaveLength(1); expect(meals.candidates[0].price.minCents).toBeNull(); expect(meals.candidates[0].queue).toBeNull();
    expect((await restaurants.previewRestaurantEdit(plan.tripId, plan.versionNumber, "d1-lunch", meals.candidates[0].id,
      { dinerCount: 2, minCents: null, maxCents: null }, undefined, meals.candidates[0].selectionToken)).canApply).toBe(true);
    for (const [service, eventId] of [[attractions.searchPlanAttractions, "d1-activity"], [restaurants.searchPlanRestaurants, "d1-lunch"]] as const) {
      expect((await service(plan.tripId, plan.versionNumber, eventId, { keywords: `${destination}${eventId}空结果` })).candidates).toHaveLength(0);
      await expect(service(plan.tripId, plan.versionNumber, eventId, { keywords: `${destination}${eventId}超时` })).rejects.toThrow(/超时/);
    }
    const after = await db.planVersion.findUniqueOrThrow({ where: { id: plan.id } });
    expect(before.events).toContain("d1-activity"); expect(after.events).toBe(before.events); expect(await plans.listPlanVersions(plan.tripId)).toHaveLength(1);
  }, 20_000);
  it("persists source identities and unknown facts through the real service and rejects other scopes/events/expiry", async () => {
    const plan = await fixture("大同＋应县", "大同");
    vi.stubGlobal("fetch", vi.fn(async (_url: URL | string | Request) => new Response(JSON.stringify([
      sourceReply("大同", "同名餐馆北店", "restaurant", 2001), sourceReply("大同", "同名餐馆南店", "restaurant", 2002),
      sourceReply("长沙", "错城餐馆", "restaurant", 2003), sourceReply("大同", "非餐馆博物院", "museum", 2004),
    ]))));
    const found = await restaurants.searchPlanRestaurants(plan.tripId, 1, "d1-lunch", { keywords: "合成分店" });
    expect(found.candidates.map((card) => card.location!.poiId)).toEqual(["node:2001", "node:2002"]);
    const card = found.candidates[1];
    const pricing = { dinerCount: 3, minCents: null, maxCents: null };
    await expect(attractions.previewAttractionReplacement(plan.tripId, 1, "d1-activity", card.id, undefined, card.selectionToken)).rejects.toThrow(/不属于/);
    await expect(restaurants.previewRestaurantEdit(plan.tripId, 1, "d2-lunch", card.id, pricing, undefined, card.selectionToken)).rejects.toThrow(/不属于/);
    const tampered = card.selectionToken!.slice(0, -3) + "xyz";
    await expect(restaurants.previewRestaurantEdit(plan.tripId, 1, "d1-lunch", card.id, pricing, undefined, tampered)).rejects.toThrow(/不属于/);
    const proposal = await restaurants.previewRestaurantEdit(plan.tripId, 1, "d1-lunch", card.id, pricing, undefined, card.selectionToken);
    expect(proposal.canApply).toBe(true);
    const saved = await restaurants.applyRestaurantEdit(plan.tripId, 1, "d1-lunch", proposal.previewToken);
    await plans.closePlanStore();
    const reread = await plans.getPlanVersion(plan.tripId, saved.versionNumber);
    expect(reread.events.find((event) => event.id === "d1-lunch")!.id).toBe("d1-lunch");
    expect(reread.places.find((place) => place.poiId === "node:2002")).toMatchObject({ name: "同名餐馆南店", confirmation: "source_resolved", confirmedAt: null });
    expect(reread.costs.find((cost) => cost.linkedEventId === "d1-lunch")!.unitAmountCents).toBeNull();
    expect(reread.costs.find((cost) => cost.linkedEventId === "d1-lunch")!.generation).toBeUndefined();
    expect(reread.events.find((event) => event.id === "d1-lunch")!.generatedCosts).toBeUndefined();
    const current = (await restaurants.getPlanRestaurants(plan.tripId, saved.versionNumber, "d1-lunch")).current!;
    expect(current.location!.poiId).toBe("node:2002"); expect(current.images).toEqual([]); expect(current.opening.status).toBe("pending");
    await fs.writeFile(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, "m2-restaurant-reread.json"), JSON.stringify({ source: "synthetic", plan: reread, card: current }, null, 2));
    expect((await plans.getPlanVersion(plan.tripId, 1)).events).toEqual(plan.events);
    const expiryPlan = await fixture("大同＋应县", "大同");
    const expiryFound = await restaurants.searchPlanRestaurants(expiryPlan.tripId, 1, "d1-lunch", { keywords: "合成分店" });
    vi.setSystemTime(new Date("2026-11-06T04:11:00Z"));
    await expect(restaurants.previewRestaurantEdit(expiryPlan.tripId, 1, "d1-lunch", expiryFound.candidates[0].id, pricing, undefined, expiryFound.candidates[0].selectionToken)).rejects.toThrow(/过期/);
    vi.setSystemTime(new Date("2026-11-06T04:00:00Z"));
  }, 20_000);
  it("finds each region of a five-day itinerary without importing another city's catalog", async () => {
    const plan = await fixture("景德镇＋篁岭＋三清山", "景德镇", 5, { 3: "婺源", 5: "上饶" });
    const network = vi.fn(async (input: URL | string | Request) => {
      const query = new URL(String(input)).searchParams.get("q")!;
      const city = ["景德镇", "婺源", "上饶"].find((item) => query.startsWith(item))!;
      return new Response(JSON.stringify([sourceReply(city, `${city}合成景区入口`, "museum", 500 + query.length), sourceReply("长沙", "不应借用的长沙景点", "museum", 599)]));
    }); vi.stubGlobal("fetch", network);
    for (const [day, city] of [[1, "景德镇"], [3, "婺源"], [5, "上饶"]] as const) {
      const found = await attractions.searchPlanAttractions(plan.tripId, 1, `d${day}-activity`, { keywords: `${city}合成景区入口` });
      expect(found.candidates.map((card) => card.city)).toEqual([`${city}市`]);
      expect((await attractions.previewAttractionReplacement(plan.tripId, 1, `d${day}-activity`, found.candidates[0].id, undefined, found.candidates[0].selectionToken)).canApply).toBe(true);
    }
    expect(network).toHaveBeenCalledTimes(3); expect(await plans.listPlanVersions(plan.tripId)).toHaveLength(1);
  }, 10_000);
  it("keeps two entrances separate and saves a chosen attraction without granting confirmation", async () => {
    const plan = await fixture("大同＋应县", "大同");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify([
      sourceReply("大同", "合成景区东入口", "museum", 7001), sourceReply("大同", "合成景区西入口", "museum", 7002),
    ]))));
    const found = await attractions.searchPlanAttractions(plan.tripId, 1, "d1-activity", { keywords: "合成双入口" });
    expect(new Set(found.candidates.map((card) => card.id)).size).toBe(2);
    const card = found.candidates[0];
    const proposal = await attractions.previewAttractionReplacement(plan.tripId, 1, "d1-activity", card.id, undefined, card.selectionToken);
    const saved = await attractions.applyAttractionReplacement(plan.tripId, 1, "d1-activity", card.id, proposal.previewToken);
    await plans.closePlanStore();
    const reread = await plans.getPlanVersion(plan.tripId, saved.versionNumber);
    expect(reread.places).toHaveLength(1); expect(reread.places[0]).toMatchObject({ poiId: "node:7001", name: "合成景区东入口", confirmation: "source_resolved", confirmedAt: null });
    expect(reread.events.find((event) => event.id === "d1-activity")!.generatedCosts).toBeUndefined();
    expect(reread.costs.find((cost) => cost.linkedEventId === "d1-activity")!.generation).toBeUndefined();
    await fs.writeFile(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, "m2-attraction-reread.json"), JSON.stringify({ source: "synthetic", plan: reread }, null, 2));
    expect((await attractions.getPlanAttractions(plan.tripId, saved.versionNumber, "d1-activity")).current?.ticket.minCents).toBeNull();
    await expect(attractions.previewAttractionReplacement(plan.tripId, saved.versionNumber, "d1-activity", found.candidates[1].id, undefined, found.candidates[1].selectionToken)).rejects.toThrow(/不属于/);
    expect(await plans.listPlanVersions(plan.tripId)).toHaveLength(2);
  }, 10_000);
  it("a cancelled provider reply cannot create a candidate selection or a plan version", async () => {
    const plan = await fixture("大同＋应县", "大同"), controller = new AbortController();
    vi.stubGlobal("fetch", vi.fn(async () => {
      controller.abort(); return new Response(JSON.stringify([sourceReply("大同", "取消的合成景点", "museum", 9001)]));
    }));
    await expect(attractions.searchPlanAttractions(plan.tripId, 1, "d1-activity", { keywords: "取消搜索" }, controller.signal)).rejects.toThrow(/取消/);
    expect((await plans.getPlanVersion(plan.tripId, 1)).events).toEqual(plan.events); expect(await plans.listPlanVersions(plan.tripId)).toHaveLength(1);
  }, 10_000);
  it("invalidates prior route geometry and costs when selecting a source-resolved entrance", async () => {
    let plan = await fixture("大同", "大同");
    for (const [eventId, poiId] of [["d1-breakfast", "node:3101"], ["d1-activity", "node:3102"]]) {
      plan = await plans.savePlanPlaceEdit({ tripId: plan.tripId, expectedPlanVersion: plan.versionNumber, eventId, precision: "poi", candidate: {
        provider: "osm", poiId, name: `合成旧地点${poiId}`, city: "大同", district: "", address: "合成地址", adcode: "", category: "tourism:museum",
        longitude: 113.3, latitude: 40.1, coordinateSystem: "WGS84", retrievedAt: new Date().toISOString(),
      } });
    }
    const reference = manualReferenceRoute({ tripId: plan.tripId, date: plan.events.find((event) => event.id === "d1-activity")!.date, edit: {
      fromEventId: "d1-breakfast", toEventId: "d1-activity", departureTime: "08:30",
      manualReference: { availability: "available", instructions: "合成旧路线", durationMinutes: 10, fareCents: 1000, sourceName: "合成", sourceUrl: null, checkedAt: new Date().toISOString(), acknowledged: true },
    } });
    const route: RouteLeg = { ...reference, mode: "driving", status: "estimated", manualReference: undefined, distanceMeters: 1000,
      polyline: [{ longitude: 113.3, latitude: 40.1 }, { longitude: 113.31, latitude: 40.11 }], includedTimes: ["driving"] };
    plan = await plans.savePlanRouteEdit({ tripId: plan.tripId, expectedPlanVersion: plan.versionNumber, route });
    const network = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.hostname === "nominatim.openstreetmap.org") return Response.json([sourceReply("大同", "新合成入口", "museum", 3103)]);
      if (url.hostname === "routing.openstreetmap.de") return Response.json({ code: "NoRoute" });
      throw new Error(`Unexpected provider: ${url.hostname}`);
    }); vi.stubGlobal("fetch", network);
    const found = await attractions.searchPlanAttractions(plan.tripId, plan.versionNumber, "d1-activity", { keywords: "新合成入口" }), card = found.candidates[0];
    const proposal = await attractions.previewAttractionReplacement(plan.tripId, plan.versionNumber, "d1-activity", card.id, undefined, card.selectionToken);
    expect(proposal.canApply).toBe(true);
    const saved = await attractions.applyAttractionReplacement(plan.tripId, plan.versionNumber, "d1-activity", card.id, proposal.previewToken);
    expect(network.mock.calls.map(([input]) => new URL(input instanceof Request ? input.url : String(input)).hostname))
      .toEqual(["nominatim.openstreetmap.org", "routing.openstreetmap.de"]);
    expect(saved.routeLegs.find((item) => item.id === route.id)).toMatchObject({ status: "pending_confirmation", durationSeconds: null, polyline: [] });
    const routeCost = saved.costs.find((item) => item.id.startsWith("route-") && item.linkedEventId === "d1-activity");
    expect(routeCost).toBeDefined(); expect(routeCost!.unitAmountCents).toBeNull();
    await fs.writeFile(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, "m2-source-route-invalidation.json"), JSON.stringify({ source: "synthetic", before: plan, after: saved }, null, 2));
  }, 10_000);
});
