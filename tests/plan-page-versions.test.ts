import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { derivePlanCosts } from "../lib/budget";
import { preparePlanForStorage, validatePlan } from "../lib/plan";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";
import { isolatedDatabase } from "./helpers/test-database";

const previousDirectory = process.env.SERENDIPITY_DATA_DIR;
const previousDatabaseUrl = process.env.DATABASE_URL;
let database: ReturnType<typeof isolatedDatabase>;
let prisma: PrismaClient;
let plans: typeof import("../lib/plan-service");
let evidence: typeof import("../lib/evidence-service");

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-06T04:00:00Z"));
  database = isolatedDatabase("unit-plan-page-versions");
  prisma = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  plans = await import("../lib/plan-service");
  evidence = await import("../lib/evidence-service");
});
afterAll(async () => {
  try { await Promise.all([plans?.closePlanStore(), evidence?.closeEvidenceStore(), prisma?.$disconnect()]); }
  finally {
    database?.cleanup();
    vi.useRealTimers();
    if (previousDirectory === undefined) delete process.env.SERENDIPITY_DATA_DIR;
    else process.env.SERENDIPITY_DATA_DIR = previousDirectory;
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
  }
});

async function seed(withUnreadableHistory = false) {
  const trip = await prisma.trip.create({ data: { title: "按需读取版本", originalRequest: "去杭州慢慢走两天" } });
  const snapshot = requestFixture(2, { destination: "杭州" });
  const plan = preparePlanForStorage(planFixture(snapshot));
  const costs = derivePlanCosts(plan.events);
  const rows = [];
  for (let versionNumber = 1; versionNumber <= 3; versionNumber++) {
    rows.push(await prisma.planVersion.create({ data: {
      tripId: trip.id,
      versionNumber,
      requestRevision: 1,
      requestSnapshot: JSON.stringify(snapshot),
      events: withUnreadableHistory && versionNumber === 2 ? "unreadable old content" : JSON.stringify(plan.events),
      costs: JSON.stringify(costs),
      pendingItems: JSON.stringify(plan.pendingItems),
      validationResults: JSON.stringify(validatePlan(plan, snapshot, costs)),
    } }));
  }
  await prisma.trip.update({ where: { id: trip.id }, data: { currentPlanVersionId: rows[2].id } });
  for (const row of rows) {
    await prisma.evidenceFact.create({ data: {
      tripId: trip.id, planVersionId: row.id, targetType: "event", targetId: "d1-activity", field: "opening_hours",
      status: withUnreadableHistory && row.versionNumber === 2 ? "unreadable old status" : "unverified",
      sourceTitle: "历史来源", sourceUrl: "https://example.com/museum", sourcePublisher: "Example", extractedValue: "待核对",
      searchProvider: "manual", searchQuery: "营业时间", retrievedAt: new Date(), contentQuote: "待核对",
    } });
  }
  return { trip, rows };
}

describe("trip page version projection", () => {
  it("reads only the current plan while retaining metadata for every historical version", async () => {
    const { trip, rows } = await seed(true);
    const page = await plans.getPlanPageVersions(trip.id);
    expect(page.plans.map((plan) => plan.id)).toEqual([rows[2].id]);
    expect(page.planHistory.map((plan) => plan.versionNumber)).toEqual([3, 2, 1]);
    expect(page.planHistory.map((plan) => plan.isCurrent)).toEqual([true, false, false]);
    expect(Object.keys(page.planHistory[0]).sort()).toEqual(["createdAt", "editRevision", "id", "isCurrent", "versionNumber"]);
    expect(page.planHistory.map((plan) => plan.editRevision)).toEqual([0, 0, 0]);
    expect(page.selectedVersionNumber).toBeNull();
    expect((await evidence.listEvidenceFacts(trip.id, page.plans.map((plan) => plan.id))).map((fact) => fact.planVersionId)).toEqual([rows[2].id]);
  });

  it("loads the selected history alongside the current plan, including only those versions' evidence", async () => {
    const { trip, rows } = await seed(true);
    const page = await plans.getPlanPageVersions(trip.id, 1);
    expect(page.plans.map((plan) => plan.versionNumber)).toEqual([3, 1]);
    expect(page.selectedVersionNumber).toBe(1);
    expect((await evidence.listEvidenceFacts(trip.id, page.plans.map((plan) => plan.id))).map((fact) => fact.planVersionId).sort()).toEqual([rows[0].id, rows[2].id].sort());
    await expect(plans.getPlanPageVersions(trip.id, 2)).rejects.toThrow("计划版本数据无法读取。");
  });

  it.each([999, 0, -1, 1.5, Number.NaN])("falls back to the current plan for an invalid selection %s", async (version) => {
    const { trip } = await seed();
    const page = await plans.getPlanPageVersions(trip.id, version);
    expect(page.plans.map((plan) => plan.versionNumber)).toEqual([3]);
    expect(page.selectedVersionNumber).toBeNull();
  });

  it("keeps complete-history callers compatible and handles a trip without a plan", async () => {
    const { trip } = await seed();
    expect((await plans.listPlanVersions(trip.id)).map((plan) => plan.versionNumber)).toEqual([3, 2, 1]);
    expect(await evidence.listEvidenceFacts(trip.id)).toHaveLength(3);
    expect(await evidence.listEvidenceFacts(trip.id, [])).toEqual([]);
    const empty = await prisma.trip.create({ data: { title: "还未规划", originalRequest: "先存下想法" } });
    expect(await plans.getPlanPageVersions(empty.id, 1)).toEqual({ plans: [], planHistory: [], selectedVersionNumber: null });
  });
});
