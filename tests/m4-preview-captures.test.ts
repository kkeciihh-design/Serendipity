import { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { validatePlan } from "../lib/plan";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";
import { isolatedDatabase } from "./helpers/test-database";
import type { StayInput } from "../lib/accommodations";
import type { RequestSnapshot } from "../lib/trip-request";

vi.mock("../lib/settings", () => ({
  storedAIConfiguration: async () => ({ provider: "openai-chat-completions", baseUrl: "http://127.0.0.1:9999", model: "synthetic-m4", apiKey: "test-only", basePrompt: "", systemPrompt: "" }),
  getSettingsRecord: async () => ({ mapProvider: "osm" }),
}));
const now = new Date("2026-11-06T04:00:00Z");
let database: ReturnType<typeof isolatedDatabase>, db: PrismaClient;
let trips: typeof import("../lib/trips"), requests: typeof import("../lib/trip-request-service"), plans: typeof import("../lib/plan-service");
let meals: typeof import("../lib/restaurant-service"), stays: typeof import("../lib/accommodation-service"), replan: typeof import("../lib/replan-service"), maps: typeof import("../lib/map-service");
beforeAll(async () => {
  database = isolatedDatabase("m4-preview-captures"); db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  trips = await import("../lib/trips"); requests = await import("../lib/trip-request-service"); plans = await import("../lib/plan-service");
  meals = await import("../lib/restaurant-service"); stays = await import("../lib/accommodation-service"); replan = await import("../lib/replan-service"); maps = await import("../lib/map-service");
});
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
afterAll(async () => {
  const evidence = await import("../lib/evidence-service"), mapSettings = await import("../lib/map-settings");
  await Promise.all([db.$disconnect(), trips?.closeTripStore(), requests?.closeTripRequestStore(), plans?.closePlanStore(), replan?.closeReplanStore(), evidence.closeEvidenceStore(), mapSettings.closeMapSettingsStore()]);
  database.cleanup();
});
async function seed(requestOverrides: Partial<RequestSnapshot> = {}) {
  const trip = await trips.createTrip({ originalRequest: "M4合成资料，长沙两天三人" });
  const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1, request: requestFixture(2, { startDate: "2026-11-20", endDate: "2026-11-21", travelerCount: 3, ...requestOverrides }) });
  await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
  const capture = await plans.getPlanGenerationContext(trip.id, draft.requestRevision), content = planFixture(capture.requestSnapshot);
  return plans.savePlanVersion({ capture, plan: content, validationResults: validatePlan(content, capture.requestSnapshot) });
}
type Plan = Awaited<ReturnType<typeof seed>>;
async function note(plan: Plan, text = "轻量备注") {
  const event = plan.events.find(event => event.id === "d1-rest")!;
  return plans.savePlanEventEdit({ tripId: plan.tripId, expectedPlanVersion: plan.versionNumber, expectedEditRevision: plan.editRevision,
    edit: { eventId: event.id, timeEdit: "preserve", note: text, locked: event.locked ?? false, status: event.status ?? "suggested", remove: false } });
}
const mealPreview = (plan: Plan) => meals.previewRestaurantEdit(plan.tripId, plan.versionNumber, "d1-lunch", null, { dinerCount: 3, minCents: 3000, maxCents: 3000 }, undefined, undefined, plan.editRevision);
const cappedBudget: Partial<RequestSnapshot> = { budgetPolicy: { version: 1, currency: "CNY", coordination: "keep_separate",
  target: { amountCents: 150000, scope: "total", source: { kind: "user_confirmed", quote: "合成预算目标1500元" } },
  hardLimit: { amountCents: 50000, scope: "total", source: { kind: "user_confirmed", quote: "合成硬上限500元" } } } };

it("M4-01 repeated identical three-person meal is unchanged across every business collection and revision", async () => {
  const original = await seed(), first = await mealPreview(original);
  const saved = await meals.applyRestaurantEdit(original.tripId, original.versionNumber, "d1-lunch", first.previewToken);
  const checklist = await db.checklistState.findUniqueOrThrow({ where: { tripId: saved.tripId } });
  vi.setSystemTime(new Date(now.getTime() + 60_000));
  const second = await mealPreview(saved), repeated = await meals.applyRestaurantEdit(saved.tripId, saved.versionNumber, "d1-lunch", second.previewToken);
  expect(repeated.mutationStatus).toBe("unchanged"); expect(repeated.id).toBe(saved.id); expect(repeated.editRevision).toBe(saved.editRevision);
  for (const field of ["events", "costs", "places", "routeLegs", "tickets", "pendingItems", "requestSnapshot"] as const) expect(repeated[field]).toEqual(saved[field]);
  expect(await db.planVersion.count({ where: { tripId: saved.tripId } })).toBe(2);
  expect(await db.planEditRevision.count({ where: { planVersionId: saved.id } })).toBe(0);
  expect(await db.checklistState.findUnique({ where: { tripId: saved.tripId } })).toEqual(checklist);
});

it("M4-06 restaurant preview and legacy page are rejected after a lightweight revision", async () => {
  const original = await seed(), preview = await mealPreview(original), saved = await note(original);
  expect(saved.versionNumber).toBe(original.versionNumber); expect(saved.editRevision).toBe(original.editRevision + 1);
  await expect(meals.applyRestaurantEdit(saved.tripId, saved.versionNumber, "d1-lunch", preview.previewToken)).rejects.toThrow(/修订|变化/);
  await expect(meals.previewRestaurantEdit(saved.tripId, saved.versionNumber, "d1-lunch", null, { dinerCount: 3, minCents: 3000, maxCents: 3000 })).rejects.toThrow(/修订/);
  await expect(mealPreview(saved)).resolves.toMatchObject({ canApply: true });
  expect((await plans.getPlanVersion(saved.tripId, saved.versionNumber)).events).toEqual(saved.events);
});

it("M4-13 meal ranges block an upper bound above the hard limit and preserve unknown pricing", async () => {
  const plan = await seed(cappedBudget);
  const range = await meals.previewRestaurantEdit(plan.tripId, plan.versionNumber, "d1-lunch", null,
    { dinerCount: 3, minCents: 3000, maxCents: 20000 }, undefined, undefined, plan.editRevision);
  expect(range.afterBudget.totalMinCents).toBeLessThan(50000);
  expect(range.afterBudget.totalMaxCents).toBeGreaterThan(50000);
  expect(range.canApply).toBe(false); expect(range.conflicts.join(" ")).toMatch(/上界.*上限/);
  await expect(meals.applyRestaurantEdit(plan.tripId, plan.versionNumber, "d1-lunch", range.previewToken)).rejects.toThrow(/上界.*上限/);
  const unknown = await meals.previewRestaurantEdit(plan.tripId, plan.versionNumber, "d1-lunch", null,
    { dinerCount: 3, minCents: null, maxCents: null }, undefined, undefined, plan.editRevision);
  expect(unknown.afterBudget.unknownItemCount).toBe(unknown.beforeBudget.unknownItemCount + 1);
  expect(unknown.afterBudget.overspendStatus).toBe("unknown_amounts");
  expect((await plans.getPlanVersion(plan.tripId, plan.versionNumber)).costs).toEqual(plan.costs);
});

it("M4-13 accommodation range blocks an upper bound above the hard limit", async () => {
  const plan = await seed(cappedBudget), data = await stays.getPlanAccommodations(plan.tripId, plan.versionNumber, "d1-hotel");
  const stay: StayInput = { areaId: data.areas[0].id, kind: "area", hotelToken: null, checkIn: data.checkIn, checkOut: data.checkOut,
    roomCount: 2, minCents: 10000, maxCents: 30000, morningDepartureTime: "07:00", checkInFrom: null, checkOutBy: null,
    luggageStorage: "unknown", conditionNote: "", routeMode: "public_transit", acknowledged: true };
  const preview = await stays.previewAccommodation(plan.tripId, plan.versionNumber, "d1-hotel", stay, undefined, plan.editRevision);
  expect(preview.afterBudget.totalMinCents).toBeLessThan(50000);
  expect(preview.afterBudget.totalMaxCents).toBeGreaterThan(50000);
  expect(preview.canApply).toBe(false); expect(preview.conflicts.join(" ")).toMatch(/上界.*上限/);
  await expect(stays.applyAccommodation(plan.tripId, plan.versionNumber, "d1-hotel", preview.previewToken)).rejects.toThrow(/上界.*上限/);
  expect((await plans.getPlanVersion(plan.tripId, plan.versionNumber)).costs).toEqual(plan.costs);
});

it("M4-06 accommodation token cannot apply after a note leaves content version unchanged", async () => {
  const original = await seed(), data = await stays.getPlanAccommodations(original.tripId, original.versionNumber, "d1-hotel");
  const stay: StayInput = { areaId: data.areas[0].id, kind: "area", hotelToken: null, checkIn: data.checkIn, checkOut: data.checkOut,
    roomCount: 2, minCents: 20000, maxCents: 20000, morningDepartureTime: "07:00", checkInFrom: null, checkOutBy: null,
    luggageStorage: "unknown", conditionNote: "", routeMode: "public_transit", acknowledged: true };
  const preview = await stays.previewAccommodation(original.tripId, original.versionNumber, "d1-hotel", stay, undefined, original.editRevision);
  expect(preview.canApply).toBe(true);
  const saved = await note(original);
  await expect(stays.applyAccommodation(saved.tripId, saved.versionNumber, "d1-hotel", preview.previewToken)).rejects.toThrow(/修订|变化/);
});

it("M4-06 replan candidate stores edit revision and is invalidated by a lightweight edit", async () => {
  const original = await seed();
  const candidate = await replan.previewReplan({ tripId: original.tripId, expectedPlanVersion: original.versionNumber, expectedEditRevision: original.editRevision,
    expectedRequestRevision: original.requestRevision, reason: "调整备注" }, { completion: async () => ({ ok: true, content: JSON.stringify({ requirementChange: null, edits: [{ eventId: "d2-rest", remove: false, fields: { note: "合成候选备注" } }] }) }) });
  expect(candidate.editRevision).toBe(original.editRevision);
  const saved = await note(original);
  await expect(replan.applyReplan(saved.tripId, candidate.id, candidate.revision)).rejects.toThrow(/修订|变化/);
  expect((await replan.getReplanState(saved.tripId)).candidate).toBeNull();
});

it("M4-06 signed place selection is tied to edit revision and cannot be relabeled by a newer page", async () => {
  const original = await seed();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify([{ place_id: 1, osm_type: "node", osm_id: 1, lat: "28.19", lon: "112.97", name: "合成博物馆", display_name: "合成博物馆,长沙市,湖南省,中国", type: "museum", class: "tourism", address: { city: "长沙市", country_code: "cn" } }]))));
  const candidates = await maps.searchPlanPlaces(original.tripId, original.versionNumber, { eventId: "d1-activity", city: "长沙", keywords: "合成博物馆", expectedEditRevision: original.editRevision });
  expect(candidates).toHaveLength(1);
  const saved = await note(original);
  await expect(maps.confirmPlanPlace(saved.tripId, saved.versionNumber, { eventId: "d1-activity", selectionToken: candidates[0].selectionToken, precision: "poi", expectedEditRevision: saved.editRevision })).rejects.toThrow(/修订/);
});
