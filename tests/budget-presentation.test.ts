import { expect, it } from "vitest";
import { calculateBudgetSummary, derivePlanCosts } from "../lib/budget";
import { presentBudgetSummary, presentCostAmounts, presentEventCost, travelBudgetCategories } from "../lib/budget-presentation";
import { budgetMatrix, budgetMatrixFixture, mountainBudgetFixture } from "./helpers/budget-fixtures";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";

it("combines intercity and local fares while keeping the visible categories equal to the trip total", () => {
  const snapshot = requestFixture(2, { travelerCount: 2 });
  const costs = derivePlanCosts(planFixture(snapshot).events);
  costs[0] = { ...costs[0], category: "local_transport", unitAmountCents: 3500 };
  costs[1] = { ...costs[1], category: "meal", unit: "per_person", unitAmountCents: 7000 };
  const summary = calculateBudgetSummary(costs, snapshot);
  const categories = travelBudgetCategories(summary);
  expect(categories.slice(0, 4).map((item) => item.label)).toEqual(["交通", "门票", "餐饮", "住宿"]);
  expect(categories[0].minTotalCents).toBe(summary.categories.filter((item) => ["transport", "local_transport"].includes(item.category)).reduce((sum, item) => sum + item.minTotalCents, 0));
  expect(categories.reduce((sum, item) => sum + item.minTotalCents, 0)).toBe(summary.totalMinCents);
  expect(summary.perPersonMinCents).toBe(Math.round(summary.totalMinCents / 2));
});

it.each(budgetMatrix)("presents $name consistently", (row) => {
  const plan = budgetMatrixFixture(row);
  const before = JSON.stringify(plan);
  const summary = calculateBudgetSummary(plan.costs, plan.requestSnapshot);
  const display = presentBudgetSummary(summary);
  expect(display.total).toMatchObject({ state: row.state, amountText: row.amount });
  expect(display.comparison).toMatchObject({ status: row.status, tone: row.tone });
  if (row.state === "partial") {
    expect(display.total.text).toBe(`已知小计 ${row.amount}；另 ${row.unknown} 项未计入（金额待确认）`);
    expect(display.perPerson.text).toContain(`另 ${row.unknown} 项未计入`);
  }
  if (row.min === null) expect(display.perPerson.amountText).not.toContain("0 元");
  expect(presentCostAmounts(plan.costs, summary.factors)).toEqual(display.total);
  expect(JSON.stringify(plan)).toBe(before);
});

it("preserves nine unknowns, all-unknown tickets and the known mountain-trip range", () => {
  const plan = mountainBudgetFixture();
  const display = presentBudgetSummary(calculateBudgetSummary(plan.costs, plan.requestSnapshot));
  expect(display.total.text).toBe("已知小计 560–800 元；另 9 项未计入（金额待确认）");
  expect(display.comparison.description).toBe("未设置预算，暂无法比较");
  expect(display.categories.find((c) => c.category === "ticket")?.amount.text).toBe("金额待确认；3 项金额待确认");
  const categories = travelBudgetCategories(calculateBudgetSummary(plan.costs, plan.requestSnapshot));
  expect(categories[0].amount.text).toBe("已知小计 180–260 元；另 3 项未计入（金额待确认）");
});

it("keeps a confirmed zero in Other and a partial event without hiding its known amount", () => {
  const plan = mountainBudgetFixture();
  plan.costs = [{ ...plan.costs[0], category: "other", unitAmountCents: 0, unitAmountMaxCents: 0 }];
  const categories = travelBudgetCategories(calculateBudgetSummary(plan.costs, plan.requestSnapshot));
  expect(categories.find((c) => c.category === "other")?.amount.amountText).toBe("0 元");
  expect(presentEventCost({ knownItemCount: 1, unknownItemCount: 1, minTotalCents: 0, maxTotalCents: 0 })).toBe("已知小计 0 元；另 1 项未计入（金额待确认）");
  expect(presentEventCost({ knownItemCount: 0, unknownItemCount: 1, minTotalCents: null, maxTotalCents: null })).toBe("金额待确认");
});
