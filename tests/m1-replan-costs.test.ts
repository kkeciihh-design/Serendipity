import { describe, expect, it } from "vitest";
import { applyReplanProposal, assertReplacementGoal } from "../lib/replan";
import { deriveGeneratedPlanCosts } from "../lib/generated-costs";
import { calculateBudgetSummary } from "../lib/budget";
import { preparePlanForStorage } from "../lib/plan";
import type { PlanVersionRecord } from "../lib/plan-service";
import type { GeneratedCostDTO } from "../lib/generated-cost-contract";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";

const now = "2026-11-05T04:00:00Z";
function fixture(): PlanVersionRecord {
  const requestSnapshot = requestFixture(10, { startDate: "2026-11-07", endDate: "2026-11-16", travelerCount: 3 });
  const content = preparePlanForStorage(planFixture(requestSnapshot));
  return { ...content, requestSnapshot, id: "p", tripId: "t", versionNumber: 1, editRevision: 0, requestRevision: 1, isCurrent: true, requirementUpToDate: true, createdAt: now, updatedAt: now,
    costs: deriveGeneratedPlanCosts(content.events, requestSnapshot), places: [], routeLegs: [], tickets: [], validationResults: { status: "valid", warnings: [], errors: [] } };
}
function dto(id: string, eventIds: string[], minCents = 3000): GeneratedCostDTO {
  return { version: 1, id, category: "meal", currency: "CNY", unit: "per_person", amount: { kind: "unit", minCents, maxCents: null }, coverage: { id: "shared-meal", eventIds }, quantity: 3, basis: "合成估算" };
}
function withSharedCost() {
  const base = fixture();
  for (const id of ["d1-lunch", "d2-lunch"]) base.events.find((e) => e.id === id)!.generatedCosts = [dto(`meal-${id}`, ["d1-lunch", "d2-lunch"])];
  base.costs = deriveGeneratedPlanCosts(base.events, base.requestSnapshot);
  return base;
}
describe("M1 replan consumes structured prices and long day ordinals", () => {
  it("keeps structured prices unchanged when only narrative prices change", () => {
    const base = withSharedCost();
    const next = applyReplanProposal(base, base.requestSnapshot, 1, { requirementChange: null, edits: [{ eventId: "d1-lunch", remove: false, fields: { note: "刀削面人均999元，打车800元" } }] }, now);
    expect(next.costs.filter((c) => c.generation)).toEqual(base.costs.filter((c) => c.generation));
  });
  it("validates shared estimates after all coordinated edits and counts the bill once", () => {
    const base = withSharedCost();
    const edits = ["d1-lunch", "d2-lunch"].map((eventId) => ({ eventId, remove: false, fields: { generatedCosts: [dto(`meal-${eventId}`, ["d1-lunch", "d2-lunch"], 4000)] } }));
    const next = applyReplanProposal(base, base.requestSnapshot, 1, { requirementChange: null, edits }, now);
    expect(next.costs.filter((c) => c.generation)).toHaveLength(1);
    expect(calculateBudgetSummary(next.costs.filter((c) => c.generation), next.requestSnapshot).totalMaxCents).toBe(12000);
  });
  it("assigns an added event's stable cost reference server-side and grants no authority", () => {
    const base = fixture();
    const next = applyReplanProposal(base, base.requestSnapshot, 1, { requirementChange: null, edits: [], additions: [{ type: "meal", dayNumber: 10, date: "2026-11-16", startTime: "15:00", endTime: "15:30", title: "下午茶", locationName: "待核对餐厅", costDraftCents: null, note: "合成", generatedCosts: [{ ...dto("tea", ["$self"]), coverage: { id: "$self", eventIds: ["$self"] } }] }] }, now);
    const added = next.events.find((e) => e.id === "replan-1-1-1")!;
    expect(added).toMatchObject({ locked: false, status: "suggested", generatedCosts: [{ coverage: { eventIds: [added.id] } }] });
    expect(next.costs.find((c) => c.linkedEventId === added.id)).toMatchObject({ source: "ai_draft", paymentStatus: "not_paid" });
  });
  it("protects every event covered by an already paid shared bill", () => {
    const base = withSharedCost();
    base.costs.find((c) => c.generation)!.paymentStatus = "paid";
    expect(() => applyReplanProposal(base, base.requestSnapshot, 1, { requirementChange: null, edits: [{ eventId: "d2-lunch", remove: false, fields: { note: "新备注" } }] }, now)).toThrow(/保留/);
  });
  it("gives separate new transport events different $self segment identities", () => {
    const base = fixture();
    const additions = ["15:00", "16:00"].map((startTime) => ({ type: "local_transport", dayNumber: 10, date: "2026-11-16", startTime, endTime: startTime.replace(":00", ":15"), title: "合成接驳", locationName: "车站", costDraftCents: null, note: "合成", generatedCosts: [{ ...dto("fare", ["$self"]), category: "local_transport", unit: "one_time", coverage: { id: "$self", segmentId: "$self", eventIds: ["$self"] } }] }));
    const next = applyReplanProposal(base, base.requestSnapshot, 1, { requirementChange: null, edits: [], additions }, now);
    const costs = next.costs.filter((c) => c.generation);
    expect(costs).toHaveLength(2);
    expect(new Set(costs.map((c) => c.generation?.input.coverage.segmentId)).size).toBe(2);
  });
  it.each(["locked", "confirmed"])("retains estimated structured costs on an %s event during unrelated changes", (protection) => {
    const base = withSharedCost();
    const protectedEvent = base.events.find((e) => e.id === "d1-lunch")!;
    if (protection === "locked") protectedEvent.locked = true;
    else protectedEvent.status = "confirmed";
    const next = applyReplanProposal(base, base.requestSnapshot, 1, { requirementChange: null, edits: [{ eventId: "d3-rest", remove: false, fields: { note: "合成休息说明" } }] }, now);
    expect(next.costs.filter((c) => c.generation)).toEqual(base.costs.filter((c) => c.generation));
    expect(calculateBudgetSummary(next.costs, next.requestSnapshot)).toEqual(calculateBudgetSummary(base.costs, base.requestSnapshot));
  });
  it("does not accept a different day's replacement for the tenth day", () => {
    const base = fixture();
    for (const event of base.events.filter((e) => e.type === "activity")) Object.assign(event, { title: "城墙游览", locationName: "城墙" });
    const changed = { ...base, events: base.events.map((e) => e.id === "d2-activity" ? { ...e, title: "室内非遗工坊", locationName: "室内非遗工坊" } : e) };
    expect(() => assertReplacementGoal(base, changed, "第十天把城墙改成室内非遗工坊")).toThrow(/替换/);
  });
});
