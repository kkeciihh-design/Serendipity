import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { isolatedDatabase } from "./helpers/test-database";
import { verificationEvidenceDirectory } from "./helpers/evidence-directory";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";
import { completeAutoPlanningRequest } from "../lib/trip-auto-planning";
import { calculateBudgetSummary, budgetFactorsFromSnapshot, costItemLineTotals } from "../lib/budget";
import type { PlanContent } from "../lib/plan";
import { dateAtDay, MAX_PLAN_EVENTS } from "../lib/trip-range";
import type { GeneratedCostDTO } from "../lib/generated-cost-contract";
import type { StayInput } from "../lib/accommodations";

const model = vi.hoisted(() => ({ completeText: vi.fn() }));
vi.mock("../lib/ai-adapter", async (importOriginal) => ({ ...await importOriginal<object>(), completeText: model.completeText }));
let database: ReturnType<typeof isolatedDatabase>, db: PrismaClient;
let trips: typeof import("../lib/trips"), requests: typeof import("../lib/trip-request-service"), plans: typeof import("../lib/plan-service"), generation: typeof import("../lib/plan-generation"), extraction: typeof import("../lib/requirement-extraction"), settings: typeof import("../lib/settings"), stays: typeof import("../lib/accommodation-service"), exports: typeof import("../lib/export-service");
const fixedNow = new Date("2026-11-05T04:00:00Z");
beforeAll(async () => {
  vi.stubEnv("SERENDIPITY_PLAN_ENGINE", "legacy"); // Existing full-plan DTO regression fixtures.
  database = isolatedDatabase("m1-services");
  db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(fixedNow);
  trips = await import("../lib/trips"); requests = await import("../lib/trip-request-service");
  plans = await import("../lib/plan-service"); settings = await import("../lib/settings");
  vi.spyOn(settings, "storedAIConfiguration").mockResolvedValue({ provider: "openai-chat-completions", baseUrl: "https://synthetic.invalid/v1", apiKey: "synthetic-only", model: "synthetic-fixture", basePrompt: "", systemPrompt: "" });
  generation = await import("../lib/plan-generation"); extraction = await import("../lib/requirement-extraction");
  stays = await import("../lib/accommodation-service"); exports = await import("../lib/export-service");
});
afterAll(async () => {
  await Promise.all([trips?.closeTripStore(), requests?.closeTripRequestStore(), plans?.closePlanStore(), settings?.closeSettingsStore(), exports?.closeExportStore(), db?.$disconnect()]);
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); database?.cleanup();
});
const snapshot = (days: number) => requestFixture(days, { destination: "大同", startDate: "2026-11-07", endDate: dateAtDay("2026-11-07", days), travelerCount: 3, budgetAmountCents: 2000000 });
function evidence(name: string, value: unknown) {
  const root = process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR ?? verificationEvidenceDirectory("m1-services");
  fs.mkdirSync(root, { recursive: true });
  const serialized = JSON.stringify(value, null, 2);
  fs.writeFileSync(path.join(root, `${name}.json`), serialized);
  fs.writeFileSync(path.join(root, `${name}.sha256`), createHash("sha256").update(serialized).digest("hex"));
}
async function confirmed(days: number) {
  const request = snapshot(days);
  const originalRequest = `${request.startDate}从北京出发去大同，${request.endDate}返程，共${days}天，我带父母共三人。`;
  const trip = await trips.createTrip({ originalRequest });
  model.completeText.mockResolvedValue({ ok: true, content: JSON.stringify({ request, openQuestions: [], defaultAssumptions: [] }) });
  const extracted = await extraction.extractTripRequest(trip.id, 1);
  const completed = completeAutoPlanningRequest(originalRequest, extracted.extractedRequest!, fixedNow);
  const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: extracted.requestRevision, request: completed });
  const result = await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
  evidence(`request-${days}-${trip.id}`, { originalRequest, model: request, extracted, completed, confirmed: result });
  return { trip, request, revision: result.requestRevision };
}
async function generate(input: Awaited<ReturnType<typeof confirmed>>, content = planFixture(input.request)) {
  const raw = JSON.stringify(content);
  const completion = vi.fn(async () => ({ ok: true as const, content: raw }));
  const saved = await generation.generatePlanVersion({ tripId: input.trip.id, expectedRequestRevision: input.revision, expectedPlanVersion: null, completion });
  evidence(`plan-${input.trip.id}`, { raw, rawSha256: createHash("sha256").update(raw).digest("hex"), saved, prompts: completion.mock.calls });
  return saved;
}
function cost(id: string, eventIds: string[], fields: Partial<GeneratedCostDTO> = {}): GeneratedCostDTO {
  return { version: 1, id, category: "meal", currency: "CNY", unit: "per_person", amount: { kind: "unit", minCents: 3000, maxCents: null }, coverage: { id, eventIds }, quantity: 3, basis: "固定合成估价，不是供应商报价", ...fields };
}

describe("M1 real services with temporary SQLite and synthetic model responses", () => {
  it.each([5, 10])("extracts, confirms, generates and reopens all %i days", async (days) => {
    const input = await confirmed(days), content = planFixture(input.request);
    if (days === 10) for (let day = 1; day <= 4; day++) content.events.push({ ...content.events.find((e) => e.id === `d${day}-rest`)!, id: `extra-${day}`, startTime: "15:00", endTime: "15:15", suggestedDurationSeconds: 900 });
    if (days === 10) expect(content.events).toHaveLength(65);
    const saved = await generate(input, content);
    await plans.closePlanStore();
    const reopened = await plans.getPlanVersion(input.trip.id, saved.versionNumber);
    expect(reopened.events.map((e) => e.id)).toEqual(saved.events.map((e) => e.id));
    expect(reopened.events).toHaveLength(content.events.length);
    expect(Math.max(...reopened.events.map((e) => e.dayNumber))).toBe(days);
    expect(reopened.requestSnapshot).toMatchObject({ startDate: input.request.startDate, endDate: input.request.endDate, travelerCount: 3 });
    expect((await db.trip.findUniqueOrThrow({ where: { id: input.trip.id } })).currentPlanVersionId).toBe(saved.id);
  });

  it("rejects more than the event resource quota without a partial version", async () => {
    const input = await confirmed(10), content = planFixture(input.request);
    while (content.events.length <= MAX_PLAN_EVENTS) content.events.push({ ...content.events[0], id: `overflow-${content.events.length}` });
    await expect(generate(input, content)).rejects.toThrow(/240|活动.*上限|最多/);
    expect(await plans.listPlanVersions(input.trip.id)).toEqual([]);
    expect((await db.trip.findUniqueOrThrow({ where: { id: input.trip.id } })).currentPlanVersionId).toBeNull();
  });

  it("saves an overnight train without fabricating or charging a first-night hotel", async () => {
    const input = await confirmed(10), content = planFixture(input.request);
    const night = content.events.find((e) => e.id === "d1-hotel")!;
    Object.assign(night, { type: "local_transport", title: "夜间卧铺列车", endTime: "06:00", endDate: "2026-11-08", suggestedDurationSeconds: 36000 });
    const saved = await generate(input, content);
    expect(saved.events.filter((e) => e.dayNumber === 1 && e.type === "accommodation")).toEqual([]);
    expect(saved.costs.filter((c) => c.category === "accommodation")).toHaveLength(8);
    expect((await plans.getPlanVersion(saved.tripId, 1)).events.find((e) => e.id === night.id)).toMatchObject({ endDate: "2026-11-08", type: "local_transport" });
  });

  it.each([4, 5])("saves and reopens %i hotel nights and rejects out-of-trip stays without saving", async (nights) => {
    const input = await confirmed(10), saved = await generate(input);
    const values: StayInput = { areaId: "today", kind: "area", hotelToken: null, routeMode: "public_transit", checkIn: "2026-11-07", checkOut: dateAtDay("2026-11-07", nights + 1), roomCount: 2, minCents: 20000, maxCents: 25000, morningDepartureTime: "07:00", checkInFrom: "14:00", checkOutBy: "12:00", luggageStorage: "unknown", conditionNote: "合成住宿输入", acknowledged: true };
    const preview = await stays.previewAccommodation(saved.tripId, 1, "d1-hotel", values);
    expect(preview.canApply, preview.conflicts.join()).toBe(true);
    const applied = await stays.applyAccommodation(saved.tripId, 1, "d1-hotel", preview.previewToken);
    const reopened = await plans.getPlanVersion(saved.tripId, applied.versionNumber);
    expect(reopened.events.filter((e) => e.accommodationSelection?.nightCount === nights)).toHaveLength(nights);
    expect(reopened.costs.filter((c) => c.roomCount === 2 && c.nightCount === 1)).toHaveLength(nights);
    const shortInput = await confirmed(4), shortPlan = await generate(shortInput);
    await expect(stays.previewAccommodation(shortPlan.tripId, 1, "d1-hotel", values)).rejects.toThrow(/日期.*内|范围/);
    expect(await plans.listPlanVersions(shortPlan.tripId)).toHaveLength(1);
  });

  it.each([4, 5])("accepts a %i-night bill within ten days but rejects it within four days", async (nightCount) => {
    for (const days of [10, 4]) {
      const input = await confirmed(days), saved = await generate(input);
      const target = saved.costs.find((c) => c.linkedEventId === "d1-hotel")!;
      const operation = plans.savePlanCostEdit({ tripId: saved.tripId, expectedPlanVersion: 1, edit: { costId: target.id, unit: "per_room_per_night", unitAmountCents: 20000, unitAmountMaxCents: null, quantity: null, nightCount, paymentStatus: "not_paid" } });
      if (days === 10) expect((await operation).costs.find((c) => c.id === target.id)?.nightCount).toBe(nightCount);
      else { await expect(operation).rejects.toThrow(/晚数|范围/); expect(await plans.listPlanVersions(saved.tripId)).toHaveLength(1); }
    }
  });

  it("persists structured price factors from raw AI output and leaves stored legacy history/export bytes untouched", async () => {
    const input = await confirmed(10), legacy = await generate(input);
    const file = await exports.createExport(legacy.tripId, { expectedPlanVersion: 1, format: "plain-text", options: {} });
    const oldFile = await exports.getExportFile(legacy.tripId, file.id);
    const oldRow = await db.planVersion.findUniqueOrThrow({ where: { id: legacy.id } });
    const content: PlanContent = planFixture(input.request);
    content.events.find((e) => e.id === "d1-lunch")!.generatedCosts = [cost("meal", ["d1-lunch"])];
    content.events.find((e) => e.id === "d1-hotel")!.generatedCosts = [cost("rooms", ["d1-hotel", "d2-hotel"], { category: "accommodation", unit: "per_room_per_night", amount: { kind: "unit", minCents: 20000, maxCents: null }, coverage: { id: "stay-7-9", eventIds: ["d1-hotel", "d2-hotel"], checkIn: "2026-11-07", checkOut: "2026-11-09" }, quantity: 4 })];
    // The second hotel is covered by the same bill, and carries no other charge.
    content.events.find((e) => e.id === "d2-hotel")!.generatedCosts = [];
    content.events.find((e) => e.id === "departure")!.generatedCosts = [cost("car", ["departure"], { category: "transport", unit: "one_time", amount: { kind: "total", minCents: 30000, maxCents: 50000 }, quantity: 1 })];
    const raw = JSON.stringify(content);
    const saved = await generation.generatePlanVersion({ tripId: input.trip.id, expectedRequestRevision: input.revision, expectedPlanVersion: 1, completion: async () => ({ ok: true, content: raw }) });
    const reopened = await plans.getPlanVersion(input.trip.id, saved.versionNumber), factors = budgetFactorsFromSnapshot(reopened.requestSnapshot);
    const generated = reopened.costs.filter((c) => c.generation);
    expect(generated.map((c) => costItemLineTotals(c, factors).minCents).sort((a, b) => a! - b!)).toEqual([9000, 30000, 80000]);
    expect(generated.find((c) => c.category === "accommodation")).toMatchObject({ roomCount: 2, nightCount: 2, generation: { version: 1 } });
    expect(calculateBudgetSummary(generated, reopened.requestSnapshot).totalMaxCents).toBe(139000);
    await plans.getPlanVersion(input.trip.id, 1);
    const afterRow = await db.planVersion.findUniqueOrThrow({ where: { id: legacy.id } });
    expect([afterRow.events, afterRow.costs, afterRow.requestSnapshot]).toEqual([oldRow.events, oldRow.costs, oldRow.requestSnapshot]);
    expect(await exports.getExportFile(legacy.tripId, file.id)).toEqual(oldFile);
    evidence("history-byte-invariance", { before: createHash("sha256").update(oldRow.costs + oldRow.requestSnapshot + oldFile.html).digest("hex"), after: createHash("sha256").update(afterRow.costs + afterRow.requestSnapshot + (await exports.getExportFile(legacy.tripId, file.id)).html).digest("hex"), raw, generated });
  });
});
