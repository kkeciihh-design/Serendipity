import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { beforeAll, afterAll, afterEach, expect, it, vi } from "vitest";
import { isolatedDatabase } from "./helpers/test-database";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";
import { validatePlan } from "../lib/plan";
import { eventDestinationContext, candidateMatchesEventContext } from "../lib/destination-context";
import { candidateResolution, eventPlaceResolution } from "../lib/place-resolution";
import type { PlaceCandidate } from "../lib/places";

let database: ReturnType<typeof isolatedDatabase>, db: PrismaClient;
let trips: typeof import("../lib/trips"), requests: typeof import("../lib/trip-request-service"), plans: typeof import("../lib/plan-service"), maps: typeof import("../lib/map-service"), settings: typeof import("../lib/settings"), generation: typeof import("../lib/plan-generation");
const now = new Date("2026-11-05T04:00:00Z");
const candidate: PlaceCandidate = { provider: "osm", poiId: "node:601", name: "西湖公园", city: "福州市", district: "鼓楼区", address: "福建省福州市鼓楼区", adcode: "", category: "leisure:park", longitude: 119.29, latitude: 26.09, coordinateSystem: "WGS84", retrievedAt: now.toISOString(), rawName: "西湖公园", administrative: { province: "福建省", city: "福州市", district: "鼓楼区", sourceId: "node:601", sourceUrl: "https://www.openstreetmap.org/node/601" } };
const raw = (c: PlaceCandidate) => [{ osm_type: "node", osm_id: c.poiId.split(":")[1], name: c.name, lon: String(c.longitude), lat: String(c.latitude), category: c.category.split(":")[0], type: c.category.split(":")[1], display_name: c.address, address: { country_code: "cn", city: c.city, city_district: c.district, state: c.administrative?.province } }];

beforeAll(async () => {
  vi.stubEnv("SERENDIPITY_PLAN_ENGINE", "legacy"); // This suite supplies full-plan DTOs.
  database = isolatedDatabase("m2-map"); db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now);
  trips = await import("../lib/trips"); requests = await import("../lib/trip-request-service"); plans = await import("../lib/plan-service"); maps = await import("../lib/map-service"); settings = await import("../lib/settings"); generation = await import("../lib/plan-generation");
});
afterEach(() => { vi.restoreAllMocks(); vi.setSystemTime(now); });
afterAll(async () => { await Promise.all([db.$disconnect(), trips.closeTripStore(), requests.closeTripRequestStore(), plans.closePlanStore(), settings.closeSettingsStore()]); vi.useRealTimers(); vi.unstubAllEnvs(); database.cleanup(); });

async function seed(destination = "福州＋扬州") {
  const trip = await trips.createTrip({ originalRequest: `合成地点测试：${destination}，不代表真实地理质量` });
  const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1, request: requestFixture(2, { destination, startDate: "2026-11-07", endDate: "2026-11-08", budgetAmountCents: 2000000 }) });
  await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
  const capture = await plans.getPlanGenerationContext(trip.id, draft.requestRevision);
  const content = planFixture(capture.requestSnapshot);
  Object.assign(content.events.find((e) => e.id === "d1-activity")!, { title: "西湖公园", locationName: "西湖公园", destinationContext: { segmentId: "visit-fuzhou", city: "福州", targetName: "西湖公园" } });
  return { trip, capture, content };
}
async function savedSeed(destination?: string) {
  const input = await seed(destination);
  const saved = await plans.savePlanVersion({ capture: input.capture, plan: input.content, validationResults: validatePlan(input.content, input.capture.requestSnapshot) });
  return { ...input, saved };
}

it("generates, saves and reopens AI coordinates as suggestions without POI, confirmation or payment authority", async () => {
  const input = await seed();
  const event = input.content.events.find((e) => e.id === "d1-activity")!;
  Object.assign(event, { latitude: 30.25, longitude: 120.15, placeId: "invented", provider: "osm", poiId: "node:666", confirmation: "user_confirmed", status: "confirmed", locked: true, costStatus: "user_confirmed", paymentStatus: "paid", placeResolution: { state: "source_resolved", reason: "fake" } });
  vi.spyOn(settings, "storedAIConfiguration").mockResolvedValue({ provider: "openai-chat-completions", baseUrl: "https://synthetic.invalid/v1", apiKey: "synthetic-only", model: "synthetic-fixture", basePrompt: "", systemPrompt: "" });
  const saved = await generation.generatePlanVersion({ tripId: input.trip.id, expectedRequestRevision: input.capture.expectedRequestRevision, expectedPlanVersion: null, completion: async () => ({ ok: true, content: JSON.stringify(input.content) }) });
  await plans.closePlanStore();
  const reopened = await plans.getPlanVersion(input.trip.id, saved.versionNumber);
  const actual = reopened.events.find((e) => e.id === event.id)!;
  expect(actual).toMatchObject({ latitude: 30.25, longitude: 120.15, destinationContext: { city: "福州", segmentId: "visit-fuzhou" } });
  expect(actual.placeId).toBeUndefined(); expect(actual.placeResolution).toBeUndefined(); expect(actual.status).not.toBe("confirmed"); expect(actual.locked).not.toBe(true);
  expect(reopened.places).toEqual([]); expect(reopened.costs.every((c) => c.paymentStatus === "not_paid" && c.certainty !== "user_confirmed")).toBe(true);
  expect(eventPlaceResolution(actual, reopened.places)).toMatchObject({ state: "unresolved", suitableForRouteEstimate: false });
});

it("defaults search from event context, persists source identity, then explicitly confirms the same POI without rewriting history", async () => {
  const { trip, saved } = await savedSeed();
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(raw(candidate)));
  const [selected] = await maps.searchPlanPlaces(trip.id, 1, { eventId: "d1-activity" });
  expect(new URL(String(fetcher.mock.calls[0][0])).searchParams.get("q")).toBe("福州 西湖公园");
  const input = { eventId: "d1-activity", selectionToken: selected.selectionToken, precision: "poi" };
  const v2 = await maps.resolvePlanPlace(trip.id, 1, input);
  await plans.closePlanStore();
  const reopened = await plans.getPlanVersion(trip.id, 2);
  expect(reopened.places[0]).toMatchObject({ confirmation: "source_resolved", confirmedAt: null, poiId: "node:601", rawName: "西湖公园", administrative: { city: "福州市", district: "鼓楼区" } });
  expect(eventPlaceResolution(reopened.events.find(e => e.id === "d1-activity")!, reopened.places)).toMatchObject({ state: "source_resolved", suitableForRouteEstimate: true, suitableForRegionalWeather: true });
  fetcher.mockClear();
  const reused = await maps.searchPlanPlaces(trip.id, 2, { eventId: "d1-activity" });
  expect(fetcher).not.toHaveBeenCalled();
  const v3 = await maps.confirmPlanPlace(trip.id, 2, { ...input, selectionToken: reused[0].selectionToken });
  expect(v3.places[0]).toMatchObject({ confirmation: "user_confirmed", confirmedAt: now.toISOString(), id: v2.places[0].id });
  expect((await plans.getPlanVersion(trip.id, 2)).places[0].confirmation).toBe("source_resolved");
  expect((await plans.getPlanVersion(trip.id, 1)).events).toEqual(saved.events);
  fs.writeFileSync(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, "m2-place-chain.json"), JSON.stringify({ source: "synthetic source response", saved, v2: reopened, v3 }, null, 2));
});

it("keeps matching transfers but preserves paid, locked, ticket-managed and next-day identities", async () => {
  const { trip, saved } = await savedSeed();
  const activity = saved.events.find(e => e.id === "d1-activity")!;
  const incoming = { ...activity, id: "incoming", type: "local_transport" as const, title: "前往西湖公园", locationName: "车站→西湖公园", startTime: "09:00", endTime: "09:30", suggestedDurationSeconds: 1800 };
  const events = saved.events.map(e => e.id === "d1-rest" ? { ...e, title: "西湖公园", locationName: "西湖公园" } : e);
  events.push(incoming, { ...incoming, id: "locked", locked: true, startTime: "09:30", endTime: "09:40", suggestedDurationSeconds: 600 }, { ...incoming, id: "ticket", ticketManaged: true, startTime: "09:40", endTime: "09:50", suggestedDurationSeconds: 600 });
  const costs = saved.costs.map(c => c.linkedEventId === "d1-rest" ? { ...c, paymentStatus: "paid" as const } : c);
  await db.planVersion.update({ where: { id: saved.id }, data: { events: JSON.stringify(events), costs: JSON.stringify(costs) } });
  vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(raw(candidate)));
  const [selected] = await maps.searchPlanPlaces(trip.id, 1, { eventId: activity.id });
  const result = await maps.confirmPlanPlace(trip.id, 1, { eventId: activity.id, selectionToken: selected.selectionToken, precision: "poi" });
  expect(result.events.find(e => e.id === "incoming")?.placeId).toBe(result.places[0].id);
  for (const id of ["locked", "ticket", "d1-rest", "d2-activity"]) expect(result.events.find(e => e.id === id)).toEqual(events.find(e => e.id === id));
  expect(result.costs.find(c => c.linkedEventId === "d1-rest")).toEqual(costs.find(c => c.linkedEventId === "d1-rest"));
});

it("preserves same-name city identity and rejects a nearby wrong entity without a bbox shortcut", async () => {
  for (const [city, name] of [["惠州", "惠州西湖"], ["扬州", "扬州瘦西湖"], ["福州", "福州西湖公园"]]) {
    const { saved } = await savedSeed(`${city}＋杭州`);
    const event = { ...saved.events.find(e => e.id === "d1-activity")!, destinationContext: { city, targetName: name }, locationName: name };
    const plan = { ...saved, events: saved.events.map(e => e.id === event.id ? event : e) };
    expect(eventDestinationContext(plan, event)).toMatchObject({ city, targetName: name });
    expect(candidateMatchesEventContext(plan, event, { ...candidate, city: "杭州市" })).toBe(false);
    // A valid cross-county source remains valid independently of whole-trip geography.
    expect(candidateMatchesEventContext(plan, event, { ...candidate, city: `${city}市`, administrative: undefined })).toBe(true);
    expect(eventPlaceResolution(event, []).state).toBe("unresolved");
  }
  expect(candidateResolution([candidate, { ...candidate, poiId: "node:602", name: "西湖公园（北门）", latitude: candidate.latitude + 0.00001 }]).state).toBe("ambiguous");
});

it("serializes concurrent identical user queries and cancels late selections without a new snapshot", async () => {
  const { trip } = await savedSeed();
  const unique = { ...candidate, poiId: "node:603", name: "合成并发公园" };
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(raw(unique)));
  const query = { eventId: "d1-activity", city: "福州", keywords: unique.name };
  const [first, second] = await Promise.all([maps.searchPlanPlaces(trip.id, 1, query), maps.searchPlanPlaces(trip.id, 1, query)]);
  expect(fetcher).toHaveBeenCalledTimes(1); expect(first[0].poiId).toBe(second[0].poiId);
  await expect(maps.resolvePlanPlace(trip.id, 1, { eventId: query.eventId, selectionToken: first[0].selectionToken, precision: "poi" }, AbortSignal.abort())).rejects.toThrow("取消");
  await expect(maps.searchPlanPlaces(trip.id, 1, query, AbortSignal.abort())).rejects.toThrow("取消");
  const abort = new AbortController();
  fetcher.mockImplementation(async () => { abort.abort(); return Response.json(raw(unique)); });
  await expect(maps.searchPlanPlaces(trip.id, 1, { ...query, keywords: "另一个合成候选" }, abort.signal)).rejects.toThrow("取消");
  expect(await plans.listPlanVersions(trip.id)).toHaveLength(1);
});
