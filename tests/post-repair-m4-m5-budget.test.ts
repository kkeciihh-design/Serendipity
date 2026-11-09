import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { isolatedDatabase } from "./helpers/test-database";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";
import { validatePlan } from "../lib/plan";
import { coordinateBudgetPolicy, readBudgetPolicy, withBudgetTarget } from "../lib/budget-policy";
import type { RequestContingency } from "../lib/activity-conditions";

let database: ReturnType<typeof isolatedDatabase>, db: PrismaClient;
let trips: typeof import("../lib/trips"), requests: typeof import("../lib/trip-request-service"), plans: typeof import("../lib/plan-service"), adoption: typeof import("../lib/budget-adoption-service");
beforeAll(async () => {
  database = isolatedDatabase("post-review-m4-m5-budget");
  db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  trips = await import("../lib/trips"); requests = await import("../lib/trip-request-service"); plans = await import("../lib/plan-service"); adoption = await import("../lib/budget-adoption-service");
});
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime("2026-11-06T04:00:00.000Z"); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
afterAll(async () => { await Promise.all([trips?.closeTripStore(), requests?.closeTripRequestStore(), plans?.closePlanStore(), adoption?.closeBudgetAdoptionStore(), db?.$disconnect()]); database?.cleanup(); });

it("preserves M5 contingency bytes on budget-only adoption and rejects a budget mixed with contingency edits", async () => {
  const condition: RequestContingency = { version: 1, id: "review-rain", trigger: "rain", targetDate: "2026-11-21", dayNumber: 2,
    eventIds: ["d2-activity"], action: "indoor_replacement", quote: "第二天下雨改室内", status: "pending", source: { kind: "user_confirmed", quote: "第二天下雨改室内" } };
  const trip = await trips.createTrip({ originalRequest: "独立审查合成：长沙两天" });
  const snapshot = requestFixture(2, { startDate: "2026-11-20", endDate: "2026-11-21", budgetAmountCents: 300000, contingencies: [condition] });
  const first = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1, request: snapshot });
  await requests.confirmRequest(trip.id, { expectedRequestRevision: first.requestRevision });
  const capture = await plans.getPlanGenerationContext(trip.id, first.requestRevision), content = planFixture(capture.requestSnapshot);
  const before = await plans.savePlanVersion({ capture, plan: content, validationResults: validatePlan(content, capture.requestSnapshot) });
  const change = async (amount: number, modified: boolean) => {
    const record = await requests.getTripRequestRecord(trip.id);
    const next = withBudgetTarget(record.extractedRequest!, amount, "total");
    next.budgetPolicy = coordinateBudgetPolicy(readBudgetPolicy(next), "keep_separate");
    if (modified) next.contingencies = [{ ...condition, status: "disabled" }];
    const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: record.requestRevision, request: next });
    await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
  };
  await change(400000, false);
  // Confirming a new request intentionally marks the current plan stale.
  // Capture after that separate operation to test the adoption's immutability.
  const raw = await db.planVersion.findUniqueOrThrow({ where: { id: before.id } });
  const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Review budget adoption must stay offline"));
  const preview = await adoption.previewBudgetAdoption(trip.id, before.versionNumber, before.editRevision);
  expect(preview.canApply).toBe(true);
  const saved = await adoption.adoptBudget(trip.id, preview.capture);
  await plans.closePlanStore();
  const reopened = await plans.getPlanVersion(trip.id, saved.versionNumber);
  expect(reopened.requestSnapshot.contingencies).toEqual([condition]);
  expect(JSON.stringify(reopened.requestSnapshot.contingencies)).toBe(JSON.stringify(before.requestSnapshot.contingencies));
  for (const field of ["events", "costs", "tickets", "places", "routeLegs", "pendingItems"] as const) expect(reopened[field]).toEqual(before[field]);
  expect(await db.planVersion.findUniqueOrThrow({ where: { id: before.id } })).toEqual(raw);
  await change(450000, true);
  const mixed = await adoption.previewBudgetAdoption(trip.id, reopened.versionNumber, reopened.editRevision);
  expect(mixed.canApply).toBe(false);
  expect(mixed.diff.disallowedFields).toContain("contingencies");
  await expect(adoption.adoptBudget(trip.id, mixed.capture)).rejects.toThrow("正常行程审核");
  expect((await plans.getPlanVersion(trip.id, reopened.versionNumber)).requestSnapshot.contingencies).toEqual([condition]);
  expect(await db.planVersion.count({ where: { tripId: trip.id } })).toBe(2);
  expect(network).not.toHaveBeenCalled();
  fs.writeFileSync(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, "review-m4-m5-budget-contingencies.json"), JSON.stringify({ before, preview, reopened, mixed }, null, 2));
});
