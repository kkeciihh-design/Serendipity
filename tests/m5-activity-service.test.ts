import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { isolatedDatabase } from "./helpers/test-database";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";
import { normalizePlanOutput, parseAIPlanOutput, validatePlan } from "../lib/plan";
import { buildPlanOverviewDays } from "../lib/plan-overview";

const model = vi.hoisted(() => ({ complete: vi.fn() }));
vi.mock("../lib/ai-adapter", () => ({ completeText: model.complete }));
vi.mock("../lib/settings", async importOriginal => ({ ...await importOriginal<typeof import("../lib/settings")>(), storedAIConfiguration: async () => ({ provider: "openai_compatible", baseUrl: "https://synthetic.invalid/v1", apiKey: "synthetic-only", model: "fixed-response", systemPrompt: "" }) }));
let database: ReturnType<typeof isolatedDatabase>, db: PrismaClient;
let trips: typeof import("../lib/trips"), requests: typeof import("../lib/trip-request-service"), extraction: typeof import("../lib/requirement-extraction"), plans: typeof import("../lib/plan-service"), attractions: typeof import("../lib/attraction-service"), restaurants: typeof import("../lib/restaurant-service"), accommodations: typeof import("../lib/accommodation-service");
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-06T04:00:00Z"));
  database = isolatedDatabase("m5-activity"); db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  [trips, requests, extraction, plans, attractions, restaurants, accommodations] = await Promise.all([import("../lib/trips"), import("../lib/trip-request-service"), import("../lib/requirement-extraction"), import("../lib/plan-service"), import("../lib/attraction-service"), import("../lib/restaurant-service"), import("../lib/accommodation-service")]);
});
afterAll(async () => {
  await Promise.all([trips?.closeTripStore(), requests?.closeTripRequestStore(), plans?.closePlanStore(), db?.$disconnect(),
    import("../lib/settings").then(m => m.closeSettingsStore()), import("../lib/map-settings").then(m => m.closeMapSettingsStore()),
    import("../lib/evidence-service").then(m => m.closeEvidenceStore()), import("../lib/checklist-service").then(m => m.closeChecklistStore()),
    import("../lib/advisory-service").then(m => m.closeAdvisoryStore()), import("../lib/execution-service").then(m => m.closeExecutionStore())]);
  vi.useRealTimers();
});

const source = { kind: "user_confirmed", quote: "合成AI冒充的确认", evidenceIds: ["forged-fact"] };
async function fixture(destination = "长沙", intent = "第二日下雨则改室内", constraints: string[] = ["不自驾"]) {
  const trip = await trips.createTrip({ originalRequest: `2026-11-07出发去${destination}，2026-11-08返程，共两天，两人。${intent}` });
  const request = requestFixture(2, { destination, startDate: "2026-11-07", endDate: "2026-11-08", constraints });
  model.complete.mockResolvedValueOnce({ ok: true, content: JSON.stringify({ request: { ...request, contingencies: [{ version: 1, id: "model-rain", trigger: "rain", targetDate: "2026-11-08", dayNumber: 2, eventIds: ["d2-activity"], action: "indoor_replacement", quote: intent, status: "triggered", source }] } }) });
  const extracted = await extraction.extractTripRequest(trip.id, 1);
  const saved = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: extracted.requestRevision, request: extracted.extractedRequest! });
  const confirmed = await requests.confirmRequest(trip.id, { expectedRequestRevision: saved.requestRevision });
  const capture = await plans.getPlanGenerationContext(trip.id, saved.requestRevision), content = planFixture(capture.requestSnapshot);
  for (const event of content.events.filter(event => ["activity", "meal", "accommodation"].includes(event.type))) Object.assign(event, { exposure: "outdoor", exposureSource: source, effort: { version: 1, level: "light", steps: 0, walkingDistanceMeters: 250, source } });
  const normalized = normalizePlanOutput(parseAIPlanOutput(JSON.stringify(content), capture.requestSnapshot));
  const plan = await plans.savePlanVersion({ capture, plan: normalized, validationResults: validatePlan(normalized, capture.requestSnapshot) });
  return { plan, extracted, saved, confirmed, normalized };
}
const edit = (eventId: string, note: string | null = null) => ({ eventId, timeEdit: "preserve" as const, note, locked: false, status: "suggested" as const, remove: false });

describe("M5 real request/plan/edit services with isolated SQLite; all model facts synthetic", () => {
  it.each(["大同/应县", "景德镇/婺源/三清山", "合成非目录地区"])("persists the complete activity and intent chain for %s", async destination => {
    const chain = await fixture(destination), base = chain.plan;
    for (const snapshot of [chain.extracted.extractedRequest, chain.saved.extractedRequest, chain.confirmed.confirmedRequest, base.requestSnapshot]) expect(snapshot?.contingencies?.[0]).toMatchObject({ targetDate: "2026-11-08", dayNumber: 2, eventIds: ["d2-activity"], status: "pending", source: { kind: "model_suggested" } });
    const beforeRow = await db.planVersion.findUniqueOrThrow({ where: { id: base.id } });
    expect(base.events.find(event => event.id === "d1-activity")).toMatchObject({ exposure: "outdoor", exposureSource: { kind: "model_suggested" }, effort: { steps: 0, source: { kind: "model_suggested" } } });
    await plans.closePlanStore();
    const reopened = await plans.getPlanVersion(base.tripId, base.versionNumber);
    expect(reopened.events).toEqual(base.events);
    expect(buildPlanOverviewDays(reopened.events, reopened.requestSnapshot).flatMap(day => day.events).find(event => event.id === "d1-activity")?.effort).toEqual(base.events.find(event => event.id === "d1-activity")?.effort);
    const note = await plans.savePlanEventEdit({ tripId: base.tripId, expectedPlanVersion: base.versionNumber, expectedEditRevision: 0, edit: edit("d1-activity", "合成无关备注") });
    expect(note).toMatchObject({ id: base.id, editRevision: 1 });
    const changed = await plans.savePlanEventEdit({ tripId: base.tripId, expectedPlanVersion: base.versionNumber, expectedEditRevision: 1, edit: { ...edit("d1-activity", "全程室内参观，取消户外徒步。"), activityConditions: { exposure: "indoor", effort: { version: 1, steps: 0, walkingDistanceMeters: 200, requiresCableCar: false }, quote: "合成用户标注：仅参观主展厅，无台阶" } } });
    expect(changed).toMatchObject({ versionNumber: base.versionNumber + 1, editRevision: 0 });
    expect(changed.events.find(event => event.id === "d1-activity")).toMatchObject({ exposure: "indoor", exposureSource: { kind: "user_confirmed" }, effort: { steps: 0, source: { kind: "user_confirmed" } } });
    expect(await db.planVersion.findUniqueOrThrow({ where: { id: base.id } })).toEqual(beforeRow);
    expect((await plans.getPlanVersion(base.tripId, base.versionNumber, 0)).events).toEqual(base.events);
    await plans.closePlanStore(); expect((await plans.getPlanVersion(base.tripId, changed.versionNumber)).events).toEqual(changed.events);
    const root = process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!;
    fs.writeFileSync(path.join(root, `m5-activity-${base.tripId}.json`), JSON.stringify({ synthetic: true, extracted: chain.extracted, confirmed: chain.confirmed, base, note, changed, historicalBytesUnchanged: true }, null, 2));
  });
  it("refuses proven effort conflict, keeps unknown pending and preserves stale revision protection", async () => {
    const { plan } = await fixture("合成山岳", "第二日下雨则改室内", ["不能爬台阶"]);
    expect(plan.validationResults.warnings.join()).toContain("体力");
    const conflict = { ...edit("d1-activity"), activityConditions: { exposure: "outdoor" as const, effort: { version: 1 as const, steps: 300 }, quote: "合成用户提供300级台阶" } };
    await expect(plans.savePlanEventEdit({ tripId: plan.tripId, expectedPlanVersion: 1, expectedEditRevision: 0, edit: conflict })).rejects.toThrow(/体力条件.*冲突/);
    expect(await db.planVersion.count({ where: { tripId: plan.tripId } })).toBe(1);
    const known = await plans.savePlanEventEdit({ tripId: plan.tripId, expectedPlanVersion: 1, expectedEditRevision: 0, edit: { ...conflict, activityConditions: { ...conflict.activityConditions, effort: { version: 1, steps: 0 }, quote: "合成用户确认可用无台阶通道" } } });
    await expect(plans.savePlanEventEdit({ tripId: plan.tripId, expectedPlanVersion: 1, expectedEditRevision: 0, edit: edit("d1-activity", "迟到编辑") })).rejects.toThrow();
    expect((await plans.getPlanVersion(plan.tripId, known.versionNumber)).events.find(event => event.id === "d1-activity")?.effort?.steps).toBe(0);
  });
  it("invalidates original venue environment and effort on attraction, meal and accommodation replacement", async () => {
    const { plan: base } = await fixture();
    const attractionPreview = await attractions.previewAttractionReplacement(base.tripId, base.versionNumber, "d1-activity", "yuelu-academy");
    expect(attractionPreview.canApply).toBe(true);
    const activity = await attractions.applyAttractionReplacement(base.tripId, base.versionNumber, "d1-activity", "yuelu-academy", attractionPreview.previewToken);
    expect(activity.events.find(event => event.id === "d1-activity")).toMatchObject({ exposure: "unknown", effort: { source: { kind: "unknown" } } });
    const mealPreview = await restaurants.previewRestaurantEdit(activity.tripId, activity.versionNumber, "d1-lunch", "xinyuloudong-wanjiali", { dinerCount: 2, minCents: 3000, maxCents: 5000 });
    expect(mealPreview.canApply).toBe(true);
    const meal = await restaurants.applyRestaurantEdit(activity.tripId, activity.versionNumber, "d1-lunch", mealPreview.previewToken);
    expect(meal.events.find(event => event.id === "d1-lunch")).toMatchObject({ exposure: "unknown", effort: { source: { kind: "unknown" } } });
    const stayPreview = await accommodations.previewAccommodation(meal.tripId, meal.versionNumber, "d1-hotel", { areaId: "today", kind: "area", hotelToken: null, routeMode: "walking", checkIn: "2026-11-07", checkOut: "2026-11-08", roomCount: 1, minCents: 20000, maxCents: 30000, morningDepartureTime: "07:00", checkInFrom: "14:00", checkOutBy: "12:00", luggageStorage: "unknown", conditionNote: "合成住宿选择", acknowledged: true }, undefined, meal.editRevision);
    expect(stayPreview.canApply).toBe(true);
    const stay = await accommodations.applyAccommodation(meal.tripId, meal.versionNumber, "d1-hotel", stayPreview.previewToken);
    expect(stay.events.find(event => event.id === "d1-hotel")).toMatchObject({ exposure: "unknown", effort: { source: { kind: "unknown" } } });
    expect((await plans.getPlanVersion(stay.tripId, stay.versionNumber)).events).toEqual(stay.events);
    expect((await plans.getPlanVersion(base.tripId, base.versionNumber)).events).toEqual(base.events);
  });
});
