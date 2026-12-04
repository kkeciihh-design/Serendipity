import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import fixture from "./fixtures/staged-fifth-report.json";
import { isolatedDatabase } from "./helpers/test-database";
import { planContentSchema, normalizePlanOutput, validateGeneratedPlan } from "../lib/plan";
import { mergeStagedPending } from "../lib/plan-staged-pending";
import type { RequestSnapshot } from "../lib/trip-request";

let db: PrismaClient;
let trips: typeof import("../lib/trips"), requests: typeof import("../lib/trip-request-service"), plans: typeof import("../lib/plan-service");
beforeAll(async () => {
  const database = isolatedDatabase("staged-final-replay");
  db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  trips = await import("../lib/trips"); requests = await import("../lib/trip-request-service"); plans = await import("../lib/plan-service");
});
beforeEach(() => { vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("No network or model calls allowed")); });
afterEach(() => { expect(globalThis.fetch).not.toHaveBeenCalled(); vi.restoreAllMocks(); });
afterAll(async () => {
  await Promise.all([db.$disconnect(), trips.closeTripStore(), requests.closeTripRequestStore(), plans.closePlanStore()]);
  // Keep the allocated database and all diagnostics for this final acceptance.
});
async function capture() {
  const trip = await trips.createTrip({ originalRequest: "第五次报告本地数据回放" });
  const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1, request: fixture.requestSnapshot as RequestSnapshot });
  const confirmed = await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
  return plans.getPlanGenerationContext(trip.id, confirmed.requestRevision);
}

describe("final replay persistence without external calls", () => {
  it("keeps a usable plan planned with only room and optional-cost notices", async () => {
    const context = await capture();
    const plan = normalizePlanOutput(planContentSchema.parse(fixture.savedPlan));
    // Correct only the two known fixture gaps to isolate warning severity.
    plan.events.find(e => e.type === "accommodation")!.startTime = "20:00";
    const transfer = plan.events.find(e => e.id === "v1.r2.d02.e06")!;
    transfer.startTime = "16:15"; transfer.endTime = "17:30";
    const rest = structuredClone(plan.events.find(e => e.id === "v1.r2.d02.e05")!);
    Object.assign(rest, { id: "fixture-rest", type: "rest", title: "午后休息", startTime: "12:00", endTime: "16:15", generatedCosts: [], costDraftCents: 0 });
    plan.events.push(rest);
    const normalized = normalizePlanOutput(plan);
    const validation = validateGeneratedPlan(normalized, context.requestSnapshot);
    expect(validation.errors).toEqual([]); expect(validation.status).toBe("valid");
    validation.warnings.push(...fixture.savedPlan.validationResults.warnings);
    const saved = await plans.savePlanVersion({ capture: context, plan: normalized, validationResults: validation });
    expect(saved.validationResults.status).toBe("valid");
    expect(saved.validationResults.warnings).toEqual(expect.arrayContaining(fixture.savedPlan.validationResults.warnings));
    expect((await db.trip.findUniqueOrThrow({ where: { id: context.tripId } })).status).toBe("planned");
  });

  it("persists both real timing warnings and plan_needs_review while retaining notices", async () => {
    const context = await capture(), plan = normalizePlanOutput(planContentSchema.parse(fixture.savedPlan));
    plan.pendingItems = mergeStagedPending(plan.pendingItems, "replay");
    const saved = await plans.savePlanVersion({ capture: context, plan, validationResults: { status: "valid", errors: [], warnings: fixture.savedPlan.validationResults.warnings } });
    const row = await db.planVersion.findUniqueOrThrow({ where: { id: saved.id } });
    expect((await db.trip.findUniqueOrThrow({ where: { id: context.tripId } })).status).toBe("plan_needs_review");
    expect(saved.validationResults.status).toBe("needs_review");
    expect(row.validationResults).toContain("SCHEDULE_DAY_GAP");
    expect(row.validationResults).toContain("SCHEDULE_EARLY_ARRIVAL");
    expect(saved.validationResults.warnings).toEqual(expect.arrayContaining(fixture.savedPlan.validationResults.warnings));
    expect(JSON.stringify(saved)).not.toContain("系统自动归一化");
    expect(saved.events.filter(e => e.costStatus === "pending_confirmation").every(e => e.costDraftCents === null)).toBe(true);
    expect(JSON.parse(row.pendingItems)).toHaveLength(6);
    expect(JSON.stringify(JSON.parse(row.events))).not.toContain("系统自动归一化");
    expect(row.costs).not.toContain("系统自动归一化");
  });

  it("cleans legacy display projection without rewriting the old stored snapshot", async () => {
    const context = await capture();
    const record = await db.planVersion.create({ data: {
      tripId: context.tripId, versionNumber: 1, requestRevision: context.expectedRequestRevision,
      requestSnapshot: JSON.stringify(context.requestSnapshot), events: JSON.stringify(fixture.savedPlan.events),
      pendingItems: JSON.stringify(fixture.savedPlan.pendingItems), costs: JSON.stringify(fixture.savedPlan.costs),
      validationResults: JSON.stringify(fixture.savedPlan.validationResults), requirementUpToDate: true,
    } });
    await db.trip.update({ where: { id: context.tripId }, data: { currentPlanVersionId: record.id } });
    const result = await plans.getPlanVersion(context.tripId, 1);
    expect(JSON.stringify(result)).not.toContain("系统自动归一化");
    expect(result.events.filter(e => e.costStatus === "pending_confirmation").every(e => e.costDraftCents === null)).toBe(true);
    expect(result.validationResults.status).toBe("needs_review");
    expect(await db.planVersion.findUniqueOrThrow({ where: { id: record.id } })).toEqual(record);
  });
});
