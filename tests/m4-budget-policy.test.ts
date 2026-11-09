import { describe, expect, it } from "vitest";
import { calculateBudgetSummary, budgetTargetCentsFromSnapshot, derivePlanCosts } from "../lib/budget";
import { confirmedRequestBudgetLimit } from "../lib/budget-limit";
import { requestSnapshotSchema, validateRequestSnapshot } from "../lib/trip-request";
import { requestFixture, planFixture } from "./helpers/plan-fixtures";
import { coordinateBudgetPolicy, readBudgetPolicy, withBudgetTarget } from "../lib/budget-policy";
import { deriveGeneratedPlanCosts } from "../lib/generated-costs";

const source = (quote: string) => ({ kind: "user_confirmed" as const, quote });
const policy = (target: number, targetScope: "total" | "per_person", limit: number, limitScope: "total" | "per_person") => ({
  version: 1 as const, currency: "CNY" as const,
  target: { amountCents: target, scope: targetScope, source: source("合成用户目标") },
  hardLimit: { amountCents: limit, scope: limitScope, source: source("合成用户上限") },
});
describe("M4 independent structured budget policy", () => {
  it.each([
    [100000, "per_person", 400000, "total", 400000],
    [300000, "total", 120000, "per_person", 360000],
  ] as const)("preserves independently scoped target %i (%s) and hard limit %i (%s)", (amount, scope, cap, capScope, expectedLimit) => {
    const input = { ...requestFixture(2, { travelerCount: 3, budgetAmountCents: amount, budgetScope: scope }), budgetPolicy: policy(amount, scope, cap, capScope) };
    const parsed = requestSnapshotSchema.parse(input);
    expect(parsed).toHaveProperty("budgetPolicy", input.budgetPolicy);
    expect(budgetTargetCentsFromSnapshot(parsed)).toBe(300000);
    expect(confirmedRequestBudgetLimit(parsed)).toBe(expectedLimit);
  });
  it("uses structured policy instead of superseded narrative prices", () => {
    const input = { ...requestFixture(2, { budgetAmountCents: 400000, constraints: ["总预算不超过3000元"] }), budgetPolicy: policy(400000, "total", 400000, "total") };
    expect(confirmedRequestBudgetLimit(input)).toBe(400000);
  });
  it("retains conflicts in old hard-limit prose for confirmation instead of choosing the first", () => {
    const input = requestFixture(2, { constraints: ["总预算不超过3000元", "总预算不超过4000元"] });
    expect(validateRequestSnapshot(input, new Date("2026-11-06T04:00:00Z"), "confirmation").join(" ")).toMatch(/预算.*冲突|上限.*核对/);
  });
  it("a 2324 yuan itinerary above its 1500 target is not reported within budget", () => {
    const input = { ...requestFixture(2, { budgetAmountCents: 150000 }), budgetPolicy: policy(150000, "total", 300000, "total") };
    const costs = derivePlanCosts(planFixture(input).events);
    costs.forEach((cost, i) => { cost.unitAmountCents = i === 0 ? 232400 : 0; });
    const summary = calculateBudgetSummary(costs, input);
    expect(summary.overspendStatus).toBe("confirmed");
    expect(confirmedRequestBudgetLimit(input)).toBe(300000);
  });
  it("does not promise a final total when a structured price is unknown", () => {
    const input = { ...requestFixture(2, { budgetAmountCents: 300000 }), budgetPolicy: policy(300000, "total", 400000, "total") };
    const costs = derivePlanCosts(planFixture(input).events);
    costs.forEach((cost, i) => { cost.unitAmountCents = i === 0 ? null : 0; });
    const summary = calculateBudgetSummary(costs, input);
    expect(summary.unknownItemCount).toBe(1);
    expect(summary.overspendStatus).toBe("unknown_amounts");
  });
  it("requires an explicit choice after changing the target and keeps the original hard-limit source", () => {
    const before = requestFixture(2, { budgetAmountCents: 300000, constraints: ["总预算不超过3000元"] });
    const next = withBudgetTarget(before, 400000, "total");
    expect(readBudgetPolicy(next).hardLimit).toEqual(readBudgetPolicy(before).hardLimit);
    expect(validateRequestSnapshot(next, new Date("2026-11-06T04:00:00Z"), "confirmation").join(" ")).toMatch(/同步上限|独立上限/);
    const kept = { ...next, budgetPolicy: coordinateBudgetPolicy(readBudgetPolicy(next), "keep_separate") };
    expect(confirmedRequestBudgetLimit(kept)).toBe(300000);
    const synced = { ...next, budgetPolicy: coordinateBudgetPolicy(readBudgetPolicy(next), "sync_target") };
    expect(confirmedRequestBudgetLimit(synced)).toBe(400000);
    expect(synced.constraints).toEqual(before.constraints);
  });
  it("M4-17 consumes M1 structured per-person and room-night factors regardless of prose prices", () => {
    const input = requestFixture(3, { travelerCount: 3 });
    const content = planFixture(input), meal = content.events.find(event => event.type === "meal")!, stay = content.events.find(event => event.type === "accommodation")!;
    meal.generatedCosts = [{ version: 1, id: "m4-meal", category: "meal", currency: "CNY", unit: "per_person", amount: { kind: "unit", minCents: 3000, maxCents: null }, coverage: { id: "m4-meal", eventIds: [meal.id] }, quantity: 3, basis: "合成结构化餐费" }];
    meal.note = "另一商品20000元，不能覆盖本餐单价";
    stay.generatedCosts = [{ version: 1, id: "m4-stay", category: "accommodation", currency: "CNY", unit: "per_room_per_night", amount: { kind: "unit", minCents: 20000, maxCents: 25000 }, coverage: { id: "m4-stay", eventIds: [stay.id], checkIn: input.startDate!, checkOut: input.endDate! }, quantity: 4, basis: "合成结构化房晚" }];
    stay.note = "另售商品99元";
    const costs = deriveGeneratedPlanCosts(content.events, input);
    const mealCost = costs.find(cost => cost.generation?.input.id === "m4-meal")!;
    const stayCost = costs.find(cost => cost.generation?.input.id === "m4-stay")!;
    expect(mealCost).toMatchObject({ unit: "per_person", unitAmountCents: 3000, source: "ai_draft" });
    expect(stayCost).toMatchObject({ unit: "per_room_per_night", unitAmountCents: 20000, nightCount: 2, roomCount: 2 });
    const summary = calculateBudgetSummary([mealCost, stayCost], input);
    expect(summary.totalMinCents).toBe(89000); expect(summary.totalMaxCents).toBe(109000);
  });
});
