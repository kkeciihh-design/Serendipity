import { derivePlanCosts, type PlanCostItem } from "../../lib/budget";
import { planFixture, requestFixture } from "./plan-fixtures";

/** Synthetic equivalent of the mountain-trip case; no production sample IO. */
export function mountainBudgetFixture() {
  const requestSnapshot = requestFixture(2, {
    destination: "合成山城", startDate: "2027-01-10", endDate: "2027-01-11",
    budgetAmountCents: null, budgetScope: null,
  });
  const content = planFixture(requestSnapshot);
  const categories: PlanCostItem["category"][] = ["transport", "accommodation", "meal", "ticket", "ticket", "ticket", "meal", "meal", "transport", "local_transport", "local_transport", "other"];
  const costs = derivePlanCosts(content.events).slice(0, 12).map((cost, index): PlanCostItem => ({
    ...cost, category: categories[index], unitAmountCents: [18000, 32000, 6000][index] ?? null,
    unitAmountMaxCents: [26000, 44000, 10000][index] ?? null,
    certainty: index < 3 ? "estimated" : "pending_confirmation", note: "合成费用依据",
  }));
  return { ...content, requestSnapshot, costs };
}

export const budgetMatrix = [
  { name: "no target", target: null, min: 10000, max: 12000, unknown: 0, status: "no_target", tone: "neutral", amount: "100–120 元", state: "complete" },
  { name: "all unknown", target: 15000, min: null, max: null, unknown: 9, status: "unknown_amounts", tone: "neutral", amount: "金额待确认", state: "unknown" },
  { name: "partial below target", target: 15000, min: 10000, max: 12000, unknown: 2, status: "unknown_amounts", tone: "neutral", amount: "100–120 元", state: "partial" },
  { name: "explicit free", target: 15000, min: 0, max: 0, unknown: 0, status: "none", tone: "success", amount: "0 元", state: "complete" },
  { name: "free and unknown", target: 15000, min: 0, max: 0, unknown: 1, status: "unknown_amounts", tone: "neutral", amount: "0 元", state: "partial" },
  { name: "known overspend with unknown", target: 9000, min: 10000, max: 12000, unknown: 2, status: "confirmed", tone: "danger", amount: "100–120 元", state: "partial" },
  { name: "crossing target with unknown", target: 11000, min: 10000, max: 12000, unknown: 2, status: "possible", tone: "warning", amount: "100–120 元", state: "partial" },
  { name: "complete within target", target: 12000, min: 10000, max: 12000, unknown: 0, status: "none", tone: "success", amount: "100–120 元", state: "complete" },
  { name: "complete crossing target", target: 11000, min: 10000, max: 12000, unknown: 0, status: "possible", tone: "warning", amount: "100–120 元", state: "complete" },
  { name: "complete overspend", target: 9000, min: 10000, max: 12000, unknown: 0, status: "confirmed", tone: "danger", amount: "100–120 元", state: "complete" },
  { name: "zero target and zero cost", target: 0, min: 0, max: 0, unknown: 0, status: "none", tone: "success", amount: "0 元", state: "complete" },
  { name: "zero target and positive cost", target: 0, min: 1, max: 1, unknown: 0, status: "confirmed", tone: "danger", amount: "0.01 元", state: "complete" },
  { name: "no records", target: 10000, min: null, max: null, unknown: 0, status: "unknown_amounts", tone: "neutral", amount: "暂无费用记录", state: "empty" },
] as const;

export function budgetMatrixFixture(row: typeof budgetMatrix[number]) {
  const plan = mountainBudgetFixture();
  const base = plan.costs[0];
  plan.requestSnapshot.budgetAmountCents = row.target;
  plan.requestSnapshot.budgetScope = row.target === null ? null : "total";
  plan.costs = [
    ...(row.min === null ? [] : [{ ...base, unitAmountCents: row.min, unitAmountMaxCents: row.max, certainty: "user_confirmed" as const, source: "user_confirmed" as const, note: "用户确认的合成金额依据" }]),
    ...Array.from({ length: row.unknown }, (_, index) => ({ ...base, id: `unknown-${index}`, linkedEventId: plan.events[index + 1].id, unitAmountCents: null, unitAmountMaxCents: null })),
  ];
  return plan;
}
