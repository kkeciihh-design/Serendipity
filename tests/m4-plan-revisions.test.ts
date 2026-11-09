import { PrismaClient } from "@prisma/client";
import { beforeAll, afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { isolatedDatabase } from "./helpers/test-database";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";
import { validatePlan } from "../lib/plan";
import { budgetFactorsFromSnapshot, costItemLineTotals } from "../lib/budget";
import { projectAdvisories, weatherTarget } from "../lib/advisory-rules";
import { unknownWeatherRecord } from "../lib/weather";

let database: ReturnType<typeof isolatedDatabase>, db: PrismaClient;
let plans: typeof import("../lib/plan-service"), requests: typeof import("../lib/trip-request-service"), trips: typeof import("../lib/trips"), restaurants: typeof import("../lib/restaurant-service");
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-06T04:00:00Z"));
  database = isolatedDatabase("m4-plan-revisions");
  db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  plans = await import("../lib/plan-service"); requests = await import("../lib/trip-request-service"); trips = await import("../lib/trips"); restaurants = await import("../lib/restaurant-service");
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  await Promise.all([plans?.closePlanStore(), requests?.closeTripRequestStore(), trips?.closeTripStore(), db?.$disconnect(),
    import("../lib/evidence-service").then(m => m.closeEvidenceStore()), import("../lib/settings").then(m => m.closeSettingsStore()), import("../lib/map-settings").then(m => m.closeMapSettingsStore()),
    import("../lib/checklist-service").then(m => m.closeChecklistStore()), import("../lib/advisory-service").then(m => m.closeAdvisoryStore()), import("../lib/execution-service").then(m => m.closeExecutionStore())]);
  vi.useRealTimers(); // Keep the isolated database as evidence for reopen/backup checks.
});
async function fixture(reservation = false, mealAmountCents?: number) {
  const trip = await trips.createTrip({ originalRequest: "M4隔离合成：三人预算与编辑" });
  const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1, request: requestFixture(2, { travelerCount: 3, budgetAmountCents: 300000 }) });
  await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
  const capture = await plans.getPlanGenerationContext(trip.id, draft.requestRevision), content = planFixture(capture.requestSnapshot);
  if (reservation) content.events.find(event => event.id === "d1-activity")!.note = "需要提前预约。";
  if (mealAmountCents !== undefined) content.events.find(event => event.id === "d1-lunch")!.costDraftCents = mealAmountCents;
  return plans.savePlanVersion({ capture, plan: content, validationResults: validatePlan(content, capture.requestSnapshot) });
}
const editFor = (note: string | null, locked = false) => ({ eventId: "d1-rest", timeEdit: "preserve" as const, note, locked, status: "suggested" as const, remove: false });

describe("M4 immutable current edit revisions", () => {
  it("M4-01 second identical three-person meal preserves all seven business groups and checklist revision", async () => {
    const base = await fixture(), pricing = { dinerCount: 3, minCents: 3000, maxCents: 3000 };
    const first = await restaurants.previewRestaurantEdit(base.tripId, base.versionNumber, "d1-lunch", null, pricing);
    const saved = await restaurants.applyRestaurantEdit(base.tripId, base.versionNumber, "d1-lunch", first.previewToken);
    const checklist = await db.checklistState.findUniqueOrThrow({ where: { tripId: base.tripId } });
    const second = await restaurants.previewRestaurantEdit(saved.tripId, saved.versionNumber, "d1-lunch", null, pricing);
    const repeated = await restaurants.applyRestaurantEdit(saved.tripId, saved.versionNumber, "d1-lunch", second.previewToken);
    expect(repeated.id).toBe(saved.id);
    expect(repeated).toMatchObject({ mutationStatus: "unchanged", editRevision: 0 });
    for (const key of ["events", "costs", "places", "routeLegs", "tickets", "pendingItems", "requestSnapshot"] as const) expect(repeated[key]).toEqual(saved[key]);
    expect(await db.checklistState.findUniqueOrThrow({ where: { tripId: base.tripId } })).toEqual(checklist);
  });
  it("M4-04 note, lock and unlock append revisions while the content snapshot stays frozen", async () => {
    const base = await fixture(), row = await db.planVersion.findUniqueOrThrow({ where: { id: base.id } });
    const checklist = await db.checklistState.findUniqueOrThrow({ where: { tripId: base.tripId } });
    const changed = await plans.savePlanEventEdit({ tripId: base.tripId, expectedPlanVersion: base.versionNumber, edit: editFor("合成普通备注") });
    expect(changed.id).toBe(base.id); expect(changed).toMatchObject({ editRevision: 1 });
    const locked = await plans.savePlanEventEdit({ tripId: base.tripId, expectedPlanVersion: 1, expectedEditRevision: 1, edit: editFor("合成普通备注", true) });
    const unlocked = await plans.savePlanEventEdit({ tripId: base.tripId, expectedPlanVersion: 1, expectedEditRevision: 2, edit: editFor("合成普通备注") });
    expect(locked).toMatchObject({ id: base.id, editRevision: 2 }); expect(unlocked).toMatchObject({ id: base.id, editRevision: 3 });
    expect(await db.planVersion.findUniqueOrThrow({ where: { id: base.id } })).toEqual(row);
    expect(await db.checklistState.findUniqueOrThrow({ where: { tripId: base.tripId } })).toEqual(checklist);
    expect(await db.planVersion.count({ where: { tripId: base.tripId } })).toBe(1);
    expect((await db.planEditRevision.findMany({ where: { planVersionId: base.id }, orderBy: { revision: "asc" } })).map(revision => revision.operation)).toEqual(["note", "lock", "unlock"]);
    for (const [revision, expected] of [[0, base], [1, changed], [2, locked], [3, unlocked]] as const) {
      const reopened = await plans.getPlanVersion(base.tripId, 1, revision);
      expect(reopened.events).toEqual(expected.events); expect(reopened.isCurrent).toBe(revision === 3);
      for (const key of ["costs", "routeLegs", "tickets", "places"] as const) expect(reopened[key]).toEqual(base[key]);
    }
  });
  it("M4-02/03 same amount confirmation, payment and unit changes create facts, then identical facts are unchanged", async () => {
    const base = await fixture(false, 3000), cost = base.costs.find(item => item.linkedEventId === "d1-lunch")!;
    expect(cost.certainty).toBe("estimated");
    expect(cost.unitAmountCents).toBe(3000);
    const edit = { costId: cost.id, unit: cost.unit, unitAmountCents: cost.unitAmountCents, unitAmountMaxCents: cost.unitAmountMaxCents, quantity: cost.quantity, paymentStatus: cost.paymentStatus };
    const confirmed = await plans.savePlanCostEdit({ tripId: base.tripId, expectedPlanVersion: 1, expectedEditRevision: 0, edit });
    expect(confirmed).toMatchObject({ versionNumber: 2, editRevision: 0, mutationStatus: "changed" });
    expect(confirmed.costs.find(item => item.id === cost.id)).toMatchObject({ unitAmountCents: cost.unitAmountCents, source: "user_confirmed", certainty: "user_confirmed" });
    const paid = await plans.savePlanCostEdit({ tripId: base.tripId, expectedPlanVersion: 2, edit: { ...edit, paymentStatus: "paid" } });
    expect(paid.versionNumber).toBe(3);
    expect(cost.unit).toBe("one_time");
    const changedUnit = await plans.savePlanCostEdit({ tripId: base.tripId, expectedPlanVersion: 3, edit: { ...edit, paymentStatus: "paid", unit: "per_person" } });
    expect(changedUnit.versionNumber).toBe(4);
    expect(costItemLineTotals(changedUnit.costs.find(item => item.id === cost.id)!, budgetFactorsFromSnapshot(base.requestSnapshot)).quantity).toBe(3);
    expect(await plans.savePlanCostEdit({ tripId: base.tripId, expectedPlanVersion: 4, edit: { ...edit, paymentStatus: "paid", unit: "per_person" } })).toMatchObject({ id: changedUnit.id, mutationStatus: "unchanged" });
    expect((await plans.getPlanVersion(base.tripId, 1)).costs).toEqual(base.costs);
    expect((await plans.getPlanVersion(base.tripId, 3)).costs).toEqual(paid.costs);
  });
  it("M4-03 identical per-person amount with a new diner count is a real change", async () => {
    const base = await fixture();
    const a = await restaurants.previewRestaurantEdit(base.tripId, 1, "d1-lunch", null, { dinerCount: 3, minCents: 3000, maxCents: 3000 });
    const first = await restaurants.applyRestaurantEdit(base.tripId, 1, "d1-lunch", a.previewToken);
    const b = await restaurants.previewRestaurantEdit(base.tripId, first.versionNumber, "d1-lunch", null, { dinerCount: 2, minCents: 3000, maxCents: 3000 });
    const next = await restaurants.applyRestaurantEdit(base.tripId, first.versionNumber, "d1-lunch", b.previewToken);
    expect(next.versionNumber).toBe(first.versionNumber + 1);
    const meal = next.costs.find(item => item.linkedEventId === "d1-lunch")!;
    expect(costItemLineTotals(meal, budgetFactorsFromSnapshot(next.requestSnapshot))).toMatchObject({ quantity: 2, minCents: 6000, maxCents: 6000 });
  });
  it("M4-05 release and time edit commit atomically and failed validation retains both protections", async () => {
    const base = await fixture();
    const protectedPlan = await plans.savePlanEventEdit({ tripId: base.tripId, expectedPlanVersion: 1, edit: { ...editFor(null, true), status: "confirmed" } });
    const before = await db.planVersion.findUniqueOrThrow({ where: { id: protectedPlan.id } });
    await expect(plans.savePlanEventEdit({ tripId: base.tripId, expectedPlanVersion: 2, edit: { ...editFor(null), status: "suggested", timeEdit: "start_duration", startTime: "12:30", durationMinutes: 30, releaseProtection: true } })).rejects.toThrow();
    expect(await db.planVersion.findUniqueOrThrow({ where: { id: protectedPlan.id } })).toEqual(before);
    expect((await plans.getPlanVersion(base.tripId, 2)).events.find(event => event.id === "d1-rest")).toMatchObject({ locked: true, status: "confirmed", startTime: "14:00" });
    const released = await plans.savePlanEventEdit({ tripId: base.tripId, expectedPlanVersion: 2, edit: { ...editFor(null), timeEdit: "start_duration", startTime: "14:15", durationMinutes: 15, releaseProtection: true } });
    expect(released).toMatchObject({ versionNumber: 3, editRevision: 0 });
    expect(released.events.find(event => event.id === "d1-rest")).toMatchObject({ locked: false, status: "suggested", startTime: "14:15", lastProtectionRelease: { previousLocked: true, previousStatus: "confirmed" } });
    expect(released.validationResults.protectionReleases?.[0]).toMatchObject({ eventId: "d1-rest", sourceContentVersionId: protectedPlan.id, removed: false });
    expect(await db.planVersion.findUniqueOrThrow({ where: { id: protectedPlan.id } })).toEqual(before);
  });
  it("M4-05 confirmed time edits need explicit release, and a released deletion retains its audit", async () => {
    const base = await fixture();
    const confirmed = await plans.savePlanEventEdit({ tripId: base.tripId, expectedPlanVersion: 1, edit: { ...editFor(null), status: "confirmed" } });
    await expect(plans.savePlanEventEdit({ tripId: base.tripId, expectedPlanVersion: confirmed.versionNumber, edit: { ...editFor(null), status: "confirmed", timeEdit: "start_duration", startTime: "14:15", durationMinutes: 15 } })).rejects.toThrow("解除保护");
    const removed = await plans.savePlanEventEdit({ tripId: base.tripId, expectedPlanVersion: confirmed.versionNumber, edit: { ...editFor(null), remove: true, releaseProtection: true } });
    expect(removed.events.some(event => event.id === "d1-rest")).toBe(false);
    expect(removed.validationResults.protectionReleases?.[0]).toMatchObject({ eventId: "d1-rest", removed: true, previousStatus: "confirmed" });
  });
  it("M4-06 stale and absent revisions cannot bypass no-op, checklist or execution checks", async () => {
    const base = await fixture(), checklists = await import("../lib/checklist-service"), execution = await import("../lib/execution-service");
    const checklist = await checklists.getChecklist(base.tripId, 1), progress = await execution.getExecution(base.tripId);
    const current = await plans.savePlanEventEdit({ tripId: base.tripId, expectedPlanVersion: 1, edit: editFor("新备注") });
    for (const expectedEditRevision of [undefined, 0]) {
      await expect(plans.savePlanEventEdit({ tripId: base.tripId, expectedPlanVersion: 1, expectedEditRevision, edit: editFor("新备注") })).rejects.toMatchObject({ status: 409 });
      await expect(checklists.saveChecklist(base.tripId, { expectedPlanVersion: 1, expectedEditRevision, expectedRevision: checklist.revision, expectedBasis: checklist.basis, change: { action: "complete", id: "essential:phone", completed: true } })).rejects.toMatchObject({ status: 409 });
      await expect(execution.saveExecution(base.tripId, { expectedPlanVersion: 1, expectedEditRevision, expectedRevision: progress.execution.revision, change: { action: "start", eventId: "d1-activity" } })).rejects.toMatchObject({ status: 409 });
    }
    expect((await plans.getPlanVersion(base.tripId, 1)).events).toEqual(current.events);
    expect((await execution.getExecution(base.tripId)).execution).toEqual(progress.execution);
  });
  it("M4-08 relevant reservation notes reset only their checklist item and unrelated notes preserve known state", async () => {
    const base = await fixture(true), checklists = await import("../lib/checklist-service"), advisories = await import("../lib/advisory-service");
    let check = await checklists.getChecklist(base.tripId, 1);
    for (const id of ["reservation:d1-activity", "essential:phone"]) check = await checklists.saveChecklist(base.tripId, { expectedPlanVersion: 1, expectedEditRevision: 0, expectedRevision: check.revision, expectedBasis: check.basis, change: { action: "complete", id, completed: true } });
    const warning = await advisories.getAdvisories(base.tripId, 1), item = warning.items[0];
    const known = await advisories.saveAdvisories(base.tripId, { action: "acknowledge", expectedPlanVersion: 1, expectedEditRevision: 0, expectedRevision: warning.revision, advisoryId: item.id, signature: item.signature, acknowledged: true });
    const unrelated = await plans.savePlanEventEdit({ tripId: base.tripId, expectedPlanVersion: 1, edit: { ...editFor("需要提前预约。喜欢蓝色。"), eventId: "d1-activity" } });
    const preserved = await checklists.getChecklist(base.tripId, 1);
    expect(preserved.revision).toBe(check.revision); expect(preserved.items).toEqual(check.items);
    expect((await advisories.getAdvisories(base.tripId, 1)).items.find(entry => entry.id === item.id)).toEqual(known.items.find(entry => entry.id === item.id));
    await plans.savePlanEventEdit({ tripId: base.tripId, expectedPlanVersion: 1, expectedEditRevision: unrelated.editRevision, edit: { ...editFor("需要提前两天预约。喜欢蓝色。"), eventId: "d1-activity" } });
    const changed = await checklists.getChecklist(base.tripId, 1);
    expect(changed.revision).toBe(check.revision + 1);
    expect(changed.items.find(entry => entry.id === "reservation:d1-activity")?.completed).toBe(false);
    expect(changed.items.find(entry => entry.id === "essential:phone")?.completed).toBe(true);
    expect((await plans.getPlanVersion(base.tripId, 1, 0)).events).toEqual(base.events);
  });
  it("M4-08 weather note projection changes without rewriting stored content or unrelated acknowledgements", async () => {
    const base = await fixture(), activity = base.events.find(event => event.id === "d1-activity")!;
    const projection = { ...base, events: base.events.map(event => event.id === activity.id ? { ...event, locationName: "橘子洲", exposure: "outdoor" as const, exposureSource: { kind: "user_confirmed" as const, quote: "合成活动明确户外步道" } } : event) };
    const target = weatherTarget(projection, projection.events.find(event => event.id === activity.id)!)!;
    const weather = [{ ...unknownWeatherRecord({ ...target, status: "unknown", error: "合成天气" }), status: "fresh" as const, retrievedAt: new Date().toISOString(), weatherCode: 61, precipitationSumMm: 10 }];
    const initial = projectAdvisories({ plan: projection, checklist: [], facts: [], weather, previous: [] });
    expect(initial.some(item => item.id === "rain:d1-activity")).toBe(true);
    const known = initial.map(item => ({ ...item, acknowledged: true, acknowledgedAt: new Date().toISOString(), status: "known" as const }));
    const unrelated = projectAdvisories({ plan: { ...projection, events: projection.events.map(event => ({ ...event, note: "喜欢蓝色" })) }, checklist: [], facts: [], weather, previous: known });
    expect(unrelated.find(item => item.id === "rain:d1-activity")?.acknowledged).toBe(true);
    const indoor = projectAdvisories({ plan: { ...projection, events: projection.events.map(event => ({ ...event, note: "纯室内" })) }, checklist: [], facts: [], weather, previous: known });
    expect(indoor.some(item => item.id === "rain:d1-activity")).toBe(false);
    expect((await plans.getPlanVersion(base.tripId, 1)).events).toEqual(base.events);
  });
  it("M4-07 concurrent note edits from the same capture have exactly one winner", async () => {
    const base = await fixture();
    const results = await Promise.allSettled(["合成备注甲", "合成备注乙"].map(note => plans.savePlanEventEdit({ tripId: base.tripId, expectedPlanVersion: base.versionNumber, edit: editFor(note) })));
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(result => result.status === "rejected")).toHaveLength(1);
    expect((await plans.getPlanVersion(base.tripId, base.versionNumber)).events.find(event => event.id === "d1-rest")?.note).toMatch(/合成备注[甲乙]/);
  });
  it("M4-04 current reads validate the complete edit chain and reject a broken earlier anchor", async () => {
    const base = await fixture();
    await plans.savePlanEventEdit({ tripId: base.tripId, expectedPlanVersion: 1, edit: editFor("第一条") });
    await plans.savePlanEventEdit({ tripId: base.tripId, expectedPlanVersion: 1, expectedEditRevision: 1, edit: editFor("第二条") });
    await db.planEditRevision.update({ where: { planVersionId_revision: { planVersionId: base.id, revision: 1 } }, data: { beforeFingerprint: "0".repeat(64) } });
    await expect(plans.getPlanVersion(base.tripId, 1)).rejects.toThrow("无法读取");
    expect((await plans.getPlanVersion(base.tripId, 1, 0)).events).toEqual(base.events);
  });
});
