import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, afterEach, expect, it, vi } from "vitest";
import { isolatedDatabase } from "./helpers/test-database";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";
import { ticketFixture } from "./helpers/ticket-fixtures";
import { validatePlan } from "../lib/plan";
import { calculateBudgetSummary } from "../lib/budget";
import { coordinateBudgetPolicy, readBudgetPolicy, withBudgetTarget } from "../lib/budget-policy";
import { requestSnapshotSchema } from "../lib/trip-request";
import { budgetOnlyRequestDiff } from "../lib/request-diff";

let database: ReturnType<typeof isolatedDatabase>, db: PrismaClient;
let trips: typeof import("../lib/trips"), requests: typeof import("../lib/trip-request-service"), plans: typeof import("../lib/plan-service"),
  adoption: typeof import("../lib/budget-adoption-service"), checklists: typeof import("../lib/checklist-service"), exports: typeof import("../lib/export-service");
beforeAll(async () => {
  database = isolatedDatabase("m4-budget-adoption"); db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  trips = await import("../lib/trips"); requests = await import("../lib/trip-request-service"); plans = await import("../lib/plan-service");
  adoption = await import("../lib/budget-adoption-service"); checklists = await import("../lib/checklist-service"); exports = await import("../lib/export-service");
});
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-06T04:00:00Z")); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
afterAll(async () => {
  await Promise.all([trips?.closeTripStore(), requests?.closeTripRequestStore(), plans?.closePlanStore(), adoption?.closeBudgetAdoptionStore(), checklists?.closeChecklistStore(), exports?.closeExportStore(), db?.$disconnect()]);
  database?.cleanup();
});
async function seed(facts = false) {
  const trip = await trips.createTrip({ originalRequest: "M4合成预算：3人到大同两天，总预算不超过3000元" });
  const snapshot = requestFixture(2, { destination: "大同", travelerCount: 3, startDate: "2026-11-20", endDate: "2026-11-21", budgetAmountCents: 300000, constraints: ["总预算不超过3000元", "不自驾"] });
  const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1, request: snapshot });
  await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
  const capture = await plans.getPlanGenerationContext(trip.id, draft.requestRevision), content = planFixture(capture.requestSnapshot);
  let plan = await plans.savePlanVersion({ capture, plan: content, validationResults: validatePlan(content, capture.requestSnapshot) });
  if (facts) {
    plan = await plans.savePlanCostEdit({ tripId: trip.id, expectedPlanVersion: plan.versionNumber, expectedEditRevision: plan.editRevision,
      edit: { costId: plan.costs.find(c => c.linkedEventId === "d1-lunch")!.id, unit: "per_person", unitAmountCents: 3000, unitAmountMaxCents: null, quantity: null, paymentStatus: "paid" } });
    plan = await plans.savePlanTicketEdit({ tripId: trip.id, expectedPlanVersion: plan.versionNumber, expectedEditRevision: plan.editRevision,
      action: { action: "activate", acknowledged: true, ticket: ticketFixture(snapshot.startDate!, { accessMode: null, egressMode: null }) } });
    const checklist = await checklists.getChecklist(trip.id, plan.versionNumber), item = checklist.items.find(item => /手机/.test(item.title)) ?? checklist.items[0];
    await checklists.saveChecklist(trip.id, { expectedPlanVersion: plan.versionNumber, expectedEditRevision: plan.editRevision, expectedRevision: checklist.revision, expectedBasis: checklist.basis, change: { action: "complete", id: item.id, completed: true } });
  }
  return plan;
}
async function changeBudget(plan: Awaited<ReturnType<typeof seed>>, amount: number, overrides = {}) {
  const record = await requests.getTripRequestRecord(plan.tripId);
  let next = withBudgetTarget(record.extractedRequest!, amount, "total");
  next = { ...next, ...overrides, budgetPolicy: coordinateBudgetPolicy(readBudgetPolicy(next), "keep_separate") };
  const draft = await requests.saveRequestDraft(plan.tripId, { expectedRequestRevision: record.requestRevision, request: next });
  return requests.confirmRequest(plan.tripId, { expectedRequestRevision: draft.requestRevision });
}
const preview = (plan: Awaited<ReturnType<typeof seed>>) => adoption.previewBudgetAdoption(plan.tripId, plan.versionNumber, plan.editRevision);
const artifact = (name: string, value: unknown) => fs.writeFileSync(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, name), JSON.stringify(value, null, 2));

it("M4-09/14/15 keeps paid cost, confirmed ticket, completed checklist and captured export through an edit then budget adoption", async () => {
  const before = await seed(true);
  const oldExport = await exports.createExport(before.tripId, { expectedPlanVersion: before.versionNumber, expectedEditRevision: before.editRevision, format: "plain-text", options: {} });
  const oldFile = await exports.getExportFile(before.tripId, oldExport.id);
  const event = before.events.find(event => event.id === "d2-activity")!;
  const edited = await plans.savePlanEventEdit({ tripId: before.tripId, expectedPlanVersion: before.versionNumber, expectedEditRevision: before.editRevision,
    edit: { eventId: event.id, note: "保留一段自由拍照时间", status: event.status ?? "suggested", locked: false, remove: false } });
  expect(edited.versionNumber).toBe(before.versionNumber); expect(edited.editRevision).toBe(before.editRevision + 1);
  await changeBudget(edited, 400000);
  const oldRow = await db.planVersion.findUniqueOrThrow({ where: { id: before.id } });
  const checklist = await checklists.getChecklist(before.tripId, before.versionNumber);
  const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("No network permitted for budget adoption"));
  const proposed = await preview(edited); expect(proposed.canApply).toBe(true);
  const saved = await adoption.adoptBudget(before.tripId, proposed.capture);
  const reread = await plans.getPlanVersion(saved.tripId, saved.versionNumber);
  expect(network).not.toHaveBeenCalled();
  expect(reread).toMatchObject({ versionNumber: edited.versionNumber + 1, editRevision: 0, requestRevision: proposed.capture.expectedRequestRevision });
  expect(reread.events).toEqual(edited.events); expect(reread.costs).toEqual(edited.costs); expect(reread.tickets).toEqual(edited.tickets);
  expect(reread.routeLegs).toEqual(edited.routeLegs); expect(reread.places).toEqual(edited.places);
  expect(calculateBudgetSummary(reread.costs, reread.requestSnapshot).budgetTargetCents).toBe(400000);
  expect((await plans.getPlanVersion(before.tripId, before.versionNumber)).requestSnapshot.budgetAmountCents).toBe(300000);
  expect(await db.planVersion.findUniqueOrThrow({ where: { id: before.id } })).toEqual(oldRow);
  const afterChecklist = await checklists.getChecklist(before.tripId, saved.versionNumber);
  expect(afterChecklist.items.filter(item => item.completed).map(item => item.id)).toEqual(checklist.items.filter(item => item.completed).map(item => item.id));
  expect(await exports.getExportFile(before.tripId, oldExport.id)).toEqual(oldFile);
  const nextExport = await exports.createExport(before.tripId, { expectedPlanVersion: saved.versionNumber, expectedEditRevision: saved.editRevision, format: "plain-text", options: {} });
  artifact("m4-budget-adoption-trajectory.json", { source: "synthetic fixed Beijing time; real services and temporary SQLite", before, edited, proposed, saved: reread, oldRow, checklist, afterChecklist, oldExport, nextExport });
});
it.each([{ destination: "北京" }, { travelerCount: 4 }, { endDate: "2026-11-22" }])("M4-10 rejects budget combined with itinerary differences %j", async (fields) => {
  const plan = await seed(); await changeBudget(plan, 400000, fields);
  const proposed = await preview(plan); expect(proposed.canApply).toBe(false); expect(proposed.diff.disallowedFields.length).toBeGreaterThan(0);
  await expect(adoption.adoptBudget(plan.tripId, proposed.capture)).rejects.toThrow(/正常行程审核/);
  expect(await db.planVersion.count({ where: { tripId: plan.tripId } })).toBe(1);
});
it("M4-11 rejects upper ranges above the hard cap but permits an explicit cap synchronization", async () => {
  let plan = await seed();
  await changeBudget(plan, 400000);
  // A synthetic imported cost range exercises the adoption guard without calling an AI or altering protected facts.
  const costs = plan.costs.map((cost, i) => ({ ...cost, unit: "one_time" as const, unitAmountCents: i === 0 ? 290000 : 0, unitAmountMaxCents: i === 0 ? 350000 : null }));
  await db.planVersion.update({ where: { id: plan.id }, data: { costs: JSON.stringify(costs) } });
  plan = await plans.getPlanVersion(plan.tripId, plan.versionNumber);
  const rejected = await preview(plan); expect(rejected.canApply).toBe(false);
  await expect(adoption.adoptBudget(plan.tripId, rejected.capture)).rejects.toThrow(/不可超过上限/);
  const record = await requests.getTripRequestRecord(plan.tripId), next = record.extractedRequest!;
  const saved = await requests.saveRequestDraft(plan.tripId, { expectedRequestRevision: record.requestRevision, request: { ...next, budgetPolicy: coordinateBudgetPolicy(readBudgetPolicy(next), "sync_target") } });
  await requests.confirmRequest(plan.tripId, { expectedRequestRevision: saved.requestRevision });
  const approved = await preview(plan); expect(approved.canApply).toBe(true);
  const applied = await adoption.adoptBudget(plan.tripId, approved.capture);
  expect(readBudgetPolicy(applied.requestSnapshot).hardLimit?.amountCents).toBe(400000);
});
it("M4-06/16 rejects a stale edit revision and a restored generation, preserving the new state", async () => {
  const plan = await seed(); await changeBudget(plan, 400000); const old = await preview(plan);
  const event = plan.events.find(e => e.id === "d2-activity")!;
  const edited = await plans.savePlanEventEdit({ tripId: plan.tripId, expectedPlanVersion: plan.versionNumber, expectedEditRevision: plan.editRevision,
    edit: { eventId: event.id, note: "稍后看展", status: "suggested", locked: false, remove: false } });
  await expect(adoption.adoptBudget(plan.tripId, old.capture)).rejects.toThrow(/已变化/);
  const next = await preview(edited); const state = await db.instanceState.findUniqueOrThrow({ where: { id: "singleton" } });
  await db.instanceState.update({ where: { id: "singleton" }, data: { dataGeneration: "m4-restored-generation" } });
  await expect(adoption.adoptBudget(plan.tripId, next.capture)).rejects.toThrow();
  await db.instanceState.update({ where: { id: "singleton" }, data: { dataGeneration: state.dataGeneration } });
  expect((await plans.getPlanVersion(plan.tripId, plan.versionNumber)).events).toEqual(edited.events);
});
it("rejects a newer confirmed request before accepting a budget capture", async () => {
  const plan = await seed(); await changeBudget(plan, 400000); const before = await preview(plan);
  await changeBudget(plan, 500000);
  await expect(adoption.adoptBudget(plan.tripId, before.capture)).rejects.toThrow(/已变化/);
});
it("returns unchanged when the effective budget matches and still checks the capture", async () => {
  const plan = await seed(), proposed = await preview(plan);
  expect(proposed.canApply).toBe(false);
  const saved = await adoption.adoptBudget(plan.tripId, proposed.capture);
  expect(saved.mutationStatus).toBe("unchanged"); expect(saved.id).toBe(plan.id);
  expect(await db.planVersion.count({ where: { tripId: plan.tripId } })).toBe(1);
  await expect(adoption.adoptBudget(plan.tripId, { ...proposed.capture, expectedEditRevision: 100 })).rejects.toThrow(/已变化/);
});
it("retains mixed date/budget prose in the normal review path", () => {
  const before = requestFixture(2), after = { ...before, budgetAmountCents: 400000, constraints: ["总预算不超过4000元，改为周日返回"] };
  expect(budgetOnlyRequestDiff(before, after).allowed).toBe(false);
  expect(requestSnapshotSchema.parse({ ...before, budgetPolicy: readBudgetPolicy(before) }).budgetPolicy).toEqual(readBudgetPolicy(before));
});
it.each([
  [100000, "per_person", 400000, "total"],
  [300000, "total", 120000, "per_person"],
] as const)("M4-13 persists and reopens independent policy sources and scopes (%i %s / %i %s)", async (target, scope, cap, capScope) => {
  const plan = await seed(), record = await requests.getTripRequestRecord(plan.tripId);
  const snapshot = withBudgetTarget(record.extractedRequest!, target, scope);
  snapshot.budgetPolicy = { ...readBudgetPolicy(snapshot), coordination: "keep_separate",
    hardLimit: { amountCents: cap, scope: capScope, source: { kind: "user_confirmed", quote: "合成用户独立硬限原话" } } };
  const draft = await requests.saveRequestDraft(plan.tripId, { expectedRequestRevision: record.requestRevision, request: snapshot });
  await requests.confirmRequest(plan.tripId, { expectedRequestRevision: draft.requestRevision });
  await requests.closeTripRequestStore();
  const reloaded = await requests.getTripRequestRecord(plan.tripId);
  expect(reloaded.confirmedRequest?.budgetPolicy).toEqual(snapshot.budgetPolicy);
  const proposed = await preview(plan); expect(proposed.canApply).toBe(true);
  const adopted = await adoption.adoptBudget(plan.tripId, proposed.capture);
  await plans.closePlanStore();
  expect((await plans.getPlanVersion(plan.tripId, adopted.versionNumber)).requestSnapshot.budgetPolicy).toEqual(snapshot.budgetPolicy);
});
it("rejects missing explicit coordination and missing policy on a new-schema draft", async () => {
  const plan = await seed(), record = await requests.getTripRequestRecord(plan.tripId);
  await expect(requests.saveRequestDraft(plan.tripId, { expectedRequestRevision: record.requestRevision,
    request: { ...record.extractedRequest!, budgetAmountCents: 400000 } })).rejects.toThrow(/同步上限|独立上限/);
  await changeBudget(plan, 400000);
  const latest = await requests.getTripRequestRecord(plan.tripId);
  const { budgetPolicy: _policy, ...legacy } = latest.extractedRequest!;
  await expect(requests.saveRequestDraft(plan.tripId, { expectedRequestRevision: latest.requestRevision, request: legacy })).rejects.toThrow(/旧请求不能删除硬上限/);
});


