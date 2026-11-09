import { describe, expect, it } from "vitest";
import { calculateBudgetSummary, costItemLineTotals, budgetFactorsFromSnapshot, planCostItemSchema, validatePlanCosts } from "../lib/budget";
import { deriveGeneratedPlanCosts } from "../lib/generated-costs";
import { parseAIPlanOutput, normalizePlanOutput } from "../lib/plan";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";
import { writeVerificationEvidence } from "./helpers/evidence-directory";

const request = requestFixture(10, { startDate: "2026-11-07", endDate: "2026-11-16", travelerCount: 3, destination: "大同", budgetAmountCents: 1000000 });
function event(id: string, type: "meal" | "accommodation" | "local_transport" = "meal") {
  return { ...planFixture(request).events.find((e) => e.type === type) ?? planFixture(request).events[0], id, type, note: "合成响应；不代表真实价格", costDraftCents: null };
}
function dto(id: string, eventIds: string[], overrides = {}) {
  return { version: 1, id, category: "meal", currency: "CNY", unit: "per_person", amount: { kind: "unit", minCents: 3000, maxCents: null }, coverage: { id: `coverage-${id}`, eventIds }, quantity: 99, basis: "合成测试估算", ...overrides };
}
function normalized(events: unknown[]) { return normalizePlanOutput(parseAIPlanOutput(JSON.stringify({ events, pendingItems: [] }), request)); }

describe("M1 structured generated costs (synthetic model response)", () => {
  it("retains unit prices, confirmed quantity factors, ranges and model disagreement through normalization", () => {
    const plan = normalized([
      { ...event("meal"), generatedCosts: [dto("meal-price", ["meal"])] },
      { ...event("stay", "accommodation"), generatedCosts: [dto("room-price", ["stay"], { category: "accommodation", unit: "per_room_per_night", amount: { kind: "unit", minCents: 20000, maxCents: null }, coverage: { id: "stay-7-9", eventIds: ["stay"], checkIn: "2026-11-07", checkOut: "2026-11-09" } })] },
      { ...event("taxi", "local_transport"), generatedCosts: [dto("taxi-price", ["taxi"], { category: "local_transport", unit: "one_time", amount: { kind: "total", minCents: 3000, maxCents: 5000 }, coverage: { id: "station-hotel-7", eventIds: ["taxi"], segmentId: "station-hotel-7" } })] },
    ]);
    const costs = deriveGeneratedPlanCosts(plan.events, request);
    const ordered = ["meal", "stay", "taxi"].map((id) => costs.find((cost) => cost.linkedEventId === id)!);
    const totals = ordered.map((cost) => costItemLineTotals(cost, budgetFactorsFromSnapshot(request)));
    expect(totals.map((line) => [line.minCents, line.maxCents])).toEqual([[9000, 9000], [80000, 80000], [3000, 5000]]);
    expect(ordered[0]).toMatchObject({ unit: "per_person", generation: { version: 1, derivedQuantity: 3 } });
    expect(ordered[0].generation?.diagnostics.length).toBeGreaterThan(0);
    expect(ordered[1]).toMatchObject({ unit: "per_room_per_night", roomCount: 2, nightCount: 2 });
    expect(costs.every((cost) => cost.certainty === "estimated" && cost.paymentStatus === "not_paid")).toBe(true);
    expect(validatePlanCosts(costs, plan.events)).toEqual([]);
    expect(costs.map((cost) => planCostItemSchema.parse(JSON.parse(JSON.stringify(cost))))).toEqual(costs);
  });

  it.each(["面线糊", "刀削面", "羊杂割"])("does not reparse %s or any narrative when a structured price exists", (dish) => {
    const original = { ...event("meal"), generatedCosts: [dto("meal-price", ["meal"], { quantity: 3 })] };
    const before = deriveGeneratedPlanCosts(normalized([original]).events, request);
    const after = deriveGeneratedPlanCosts(normalized([{ ...original, note: `打车300元。${dish}人均800元，酒店2000元/晚。` }]).events, request);
    expect(after).toEqual(before);
    expect(calculateBudgetSummary(after, request).totalMaxCents).toBe(9000);
  });

  it("deduplicates stable segment coverage while retaining a different nearby segment", () => {
    const transfer = dto("access", ["meal", "taxi"], { category: "local_transport", unit: "one_time", quantity: 1, coverage: { id: "arrival-access", eventIds: ["meal", "taxi"], segmentId: "arrival-access" } });
    const plan = normalized([
      { ...event("meal"), generatedCosts: [dto("food", ["meal"]), transfer] },
      { ...event("taxi", "local_transport"), generatedCosts: [{ ...transfer, id: "access-copy" }] },
      { ...event("taxi-next", "local_transport"), generatedCosts: [dto("next", ["taxi-next"], { category: "local_transport", unit: "one_time", quantity: 1, coverage: { id: "next-access", eventIds: ["taxi-next"], segmentId: "next-access" } })] },
    ]);
    const costs = deriveGeneratedPlanCosts(plan.events, request);
    expect(costs).toHaveLength(3);
    expect(costs.filter((cost) => cost.category === "local_transport")).toHaveLength(2);
    expect(costs.filter((cost) => cost.category === "local_transport").map((cost) => cost.generation?.input.coverage.segmentId).sort()).toEqual(["arrival-access", "next-access"]);
    expect(costs.find((cost) => cost.generation?.input.coverage.segmentId === "arrival-access")?.linkedEventId).toBe("taxi");
    expect(validatePlanCosts(costs, plan.events)).toEqual([]);
  });

  it("unions all event references when duplicate segment DTOs each describe their own event", () => {
    const transfer = { category: "local_transport", unit: "one_time", quantity: 1 };
    const plan = normalized([
      { ...event("meal"), generatedCosts: [dto("inline", ["meal"], { ...transfer, coverage: { id: "arrival", eventIds: ["meal"], segmentId: "arrival" } })] },
      { ...event("taxi", "local_transport"), generatedCosts: [dto("dedicated", ["taxi"], { ...transfer, coverage: { id: "arrival", eventIds: ["taxi"], segmentId: "arrival" } })] },
    ]);
    const [cost] = deriveGeneratedPlanCosts(plan.events, request);
    expect(cost.linkedEventId).toBe("taxi");
    expect(cost.generation?.input.coverage.eventIds).toEqual(["meal", "taxi"]);
    expect(validatePlanCosts([cost], plan.events)).toEqual([]);
  });

  it("keeps unknown null and total amounts unmultiplied; rejects malformed and missing-coverage new DTOs", () => {
    const unknown = dto("unknown", ["unknown"], { amount: { kind: "unit", minCents: null, maxCents: null } });
    const total = dto("total", ["total"], { amount: { kind: "total", minCents: 9000, maxCents: 12000 } });
    const costs = deriveGeneratedPlanCosts(normalized([{ ...event("unknown"), generatedCosts: [unknown] }, { ...event("total"), generatedCosts: [total] }]).events, request);
    expect(calculateBudgetSummary(costs, request)).toMatchObject({ unknownItemCount: 1, totalMinCents: 9000, totalMaxCents: 12000 });
    expect(() => normalized([{ ...event("meal"), generatedCosts: [dto("bad", ["meal"], { amount: { kind: "unit", minCents: -1, maxCents: null } })] }])).toThrow();
    expect(() => deriveGeneratedPlanCosts(normalized([{ ...event("meal"), generatedCosts: [dto("bad", ["missing"])] }]).events, request)).toThrow(/关联|覆盖/);
  });

  it("strips model payment/confirmation authority from both event and structured estimate", () => {
    const plan = normalized([{ ...event("meal"), status: "confirmed", locked: true, costStatus: "user_confirmed", generatedCosts: [{ ...dto("food", ["meal"]), certainty: "user_confirmed", paymentStatus: "paid", source: "user_confirmed" }] }]);
    expect(plan.events[0]).toMatchObject({ status: "suggested", locked: false });
    expect(plan.events[0].generatedCosts?.[0]).not.toHaveProperty("paymentStatus");
    expect(deriveGeneratedPlanCosts(plan.events, request)[0]).toMatchObject({ certainty: "estimated", paymentStatus: "not_paid", source: "ai_draft" });
  });

  it("retains explicit legacy compatibility and avoids double charging old fields alongside new DTOs", () => {
    const parsed = normalized([{ ...event("meal"), costDraftCents: 999999, generatedCosts: [dto("food", ["meal"])] }, { ...event("old"), costDraftCents: 1500 }]);
    const costs = deriveGeneratedPlanCosts(parsed.events, request);
    expect(costs).toHaveLength(2);
    expect(costs.find((cost) => cost.linkedEventId === "old")).toMatchObject({ estimateBasis: "legacy_amount", unitAmountCents: 1500 });
    expect(calculateBudgetSummary(costs, request).totalMaxCents).toBe(10500);
  });

  it("rejects conflicting prices for the same segment instead of silently choosing one", () => {
    const one = dto("one", ["taxi", "other"], { category: "local_transport", unit: "one_time", coverage: { id: "segment", eventIds: ["taxi", "other"], segmentId: "segment" } });
    const plan = normalized([{ ...event("taxi", "local_transport"), generatedCosts: [one] }, { ...event("other", "local_transport"), generatedCosts: [{ ...one, id: "two", amount: { kind: "unit", minCents: 5000, maxCents: null } }] }]);
    expect(() => deriveGeneratedPlanCosts(plan.events, request)).toThrow(/冲突/);
  });

  it("represents a shared multi-night bill once and requires empty-cost events to have explicit coverage", () => {
    const nights = dto("rooms", ["stay", "stay-next"], { category: "accommodation", unit: "per_room_per_night", amount: { kind: "unit", minCents: 20000, maxCents: null }, coverage: { id: "stay-range", eventIds: ["stay", "stay-next"], checkIn: "2026-11-07", checkOut: "2026-11-09" } });
    const plan = normalized([{ ...event("stay", "accommodation"), generatedCosts: [nights] }, { ...event("stay-next", "accommodation"), dayNumber: 2, date: "2026-11-08", costDraftCents: 99999, note: "999元/晚", generatedCosts: [] }]);
    const costs = deriveGeneratedPlanCosts(plan.events, request);
    expect(costs).toHaveLength(1);
    expect(calculateBudgetSummary(costs, request).totalMaxCents).toBe(80000);
    const protectedOwner = plan.events.map((item) => item.id === "stay" ? { ...item, locked: true } : item);
    expect(() => deriveGeneratedPlanCosts(protectedOwner, request)).not.toThrow();
    expect(() => deriveGeneratedPlanCosts(normalized([{ ...event("uncovered"), generatedCosts: [] }]).events, request)).toThrow(/覆盖/);
    const missingNight = normalized([
      { ...event("stay", "accommodation"), generatedCosts: [{ ...nights, coverage: { ...nights.coverage, eventIds: ["stay", "stay-next", "stay-third"] } }] },
      { ...event("stay-next", "accommodation"), dayNumber: 2, date: "2026-11-08", generatedCosts: [] },
      { ...event("stay-third", "accommodation"), dayNumber: 3, date: "2026-11-09", generatedCosts: [] },
    ]);
    expect(() => deriveGeneratedPlanCosts(missingNight.events, request)).toThrow(/每个住宿覆盖活动/);
  });

  it.each(["面线糊", "刀削面", "羊杂割"])("keeps generic meal labels out of legacy taxi prices for %s", (dish) => {
    for (const separator of ["，", "。"]) {
      for (const note of [`打车30元${separator}午餐${dish}人均20元`, `午餐${dish}人均20元${separator}打车30元`]) {
        expect(deriveGeneratedPlanCosts([{ ...event("old", "local_transport"), title: "打车到酒店", note, costDraftCents: 1800 }], request)[0].unitAmountCents).toBe(3000);
      }
      expect(deriveGeneratedPlanCosts([{ ...event("old", "local_transport"), title: "打车到酒店", note: `午餐${dish}人均20元${separator}房费200元`, costDraftCents: 1800 }], request)[0].unitAmountCents).toBe(1800);
    }
  });

  it("records the legacy bare-dish limitation separately from the structured fix", () => {
    const cases = ["面线糊", "刀削面", "羊杂割"].flatMap((dish) => [
      `打车到街区，${dish}人均30元`,
      `打车到街区，午餐${dish}人均30元`,
      `午餐${dish}人均30元，打车20元`,
      `打车20元。午餐${dish}人均30元。房费200元`,
    ].map((note) => ({ dish, note, result: deriveGeneratedPlanCosts([{ ...event("legacy", "local_transport"), title: "打车到街区", note, costDraftCents: 1800 }], request)[0] })));
    writeVerificationEvidence("m1-costs", "legacy-food-price-observations", { evidence: "synthetic component observations only; bare dish labels remain ambiguous in the explicit legacy path", cases });
    // The repair contract is the structured path. Observed compatibility
    // behavior above is diagnostic evidence, never an assertion of correctness.
    const structured = normalized([{ ...event("new", "local_transport"), note: "打车到街区，刀削面人均30元", generatedCosts: [dto("new-taxi", ["new"], { category: "local_transport", unit: "one_time", amount: { kind: "total", minCents: 1800, maxCents: null } })] }]);
    expect(deriveGeneratedPlanCosts(structured.events, request)[0].unitAmountCents).toBe(1800);
  });
});
