import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import fixture from "./fixtures/staged-fifth-report.json";
import { isolatedDatabase } from "./helpers/test-database";
import { planContentSchema, normalizePlanOutput, validateGeneratedPlan } from "../lib/plan";
import { mergeStagedPending } from "../lib/plan-staged-pending";
import { emptyRequestSnapshot, requestToday, type RequestSnapshot } from "../lib/trip-request";

const realDate = globalThis.Date;
// Replay the historical December 5–6 trip from December 4, noon in China.
const replayNow = new Date("2026-12-04T04:00:00.000Z");
let db: PrismaClient;
let trips: typeof import("../lib/trips"), requests: typeof import("../lib/trip-request-service"), plans: typeof import("../lib/plan-service");
beforeAll(async () => {
  const database = isolatedDatabase("staged-final-replay");
  db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  trips = await import("../lib/trips"); requests = await import("../lib/trip-request-service"); plans = await import("../lib/plan-service");
});
beforeEach(() => {
  expect(globalThis.Date).toBe(realDate);
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("No network or model calls allowed"));
});
afterEach(() => {
  try {
    expect(globalThis.fetch).not.toHaveBeenCalled();
  } finally {
    // Restore the clock even if the no-network assertion or a test fails.
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
  expect(globalThis.Date).toBe(realDate);
});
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
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(replayNow);
  });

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

describe("request expiry independently of the historical replay clock", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); });

  it.each([
    { name: "China midnight before UTC midnight", startDate: "2026-12-05", endDate: "2026-12-06",
      before: "2026-12-05T15:59:59.999Z", after: "2026-12-05T16:00:00.000Z", today: "2026-12-06" },
    { name: "December 7 regression", startDate: "2026-12-05", endDate: "2026-12-06",
      before: "2026-12-04T04:00:00.000Z", after: "2026-12-07T04:00:00.000Z", today: "2026-12-07" },
    { name: "year rollover", startDate: "2026-12-31", endDate: "2027-01-01",
      before: "2026-12-31T15:59:59.999Z", after: "2026-12-31T16:00:00.000Z", today: "2027-01-01" },
    { name: "leap day rollover", startDate: "2028-02-29", endDate: "2028-03-01",
      before: "2028-02-29T15:59:59.999Z", after: "2028-02-29T16:00:00.000Z", today: "2028-03-01" },
  ])("accepts current dates then rejects expired writes at $name", async ({ startDate, endDate, before, after, today }) => {
    // Use an independent request, not a changed or perpetually postponed fixture.
    const request = { ...emptyRequestSnapshot(), destination: "长沙", startDate, endDate };
    vi.setSystemTime(new Date(before));
    const trip = await trips.createTrip({ originalRequest: "独立日期校验" });
    const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1, request });
    const confirmed = await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
    expect(confirmed.confirmedRequest).toMatchObject({ startDate, endDate });
    const stored = await db.tripRequest.findUniqueOrThrow({ where: { tripId: trip.id } });
    const storedTrip = await db.trip.findUniqueOrThrow({ where: { id: trip.id } });

    vi.setSystemTime(new Date(after));
    expect(requestToday(new Date())).toBe(today);
    const expiredTrip = await trips.createTrip({ originalRequest: "过期需求不得保存" });
    const unsaved = await db.tripRequest.findUniqueOrThrow({ where: { tripId: expiredTrip.id } });
    await expect(requests.saveRequestDraft(expiredTrip.id, { expectedRequestRevision: 1, request }))
      .rejects.toThrow("出发日期已经过去，请修改为未来日期。");
    await expect(requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision }))
      .rejects.toThrow("出发日期已经过去，请修改为未来日期。");
    expect(await db.tripRequest.findUniqueOrThrow({ where: { tripId: expiredTrip.id } })).toEqual(unsaved);
    expect(await db.tripRequest.findUniqueOrThrow({ where: { tripId: trip.id } })).toEqual(stored);
    expect(await db.trip.findUniqueOrThrow({ where: { id: trip.id } })).toEqual(storedTrip);
  });
});
