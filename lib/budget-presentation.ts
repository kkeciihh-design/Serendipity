import { costItemLineTotals, formatMoneyRange, overspendStatusLabels, type BudgetFactors, type BudgetSummary, type CostCategory, type PlanCostItem } from "./budget";

type AmountSummary = {
  minTotalCents: number | null;
  maxTotalCents: number | null;
  knownItemCount: number;
  unknownItemCount: number;
};

/** Counts, not numeric truthiness, distinguish free, unknown and absent costs. */
export function presentBudgetAmount(amount: AmountSummary) {
  const state = amount.knownItemCount === 0
    ? amount.unknownItemCount > 0 ? "unknown" : "empty"
    : amount.unknownItemCount > 0 ? "partial" : "complete";
  const amountText = state === "empty" ? "暂无费用记录" : state === "unknown" ? "金额待确认"
    : formatMoneyRange(amount.minTotalCents, amount.maxTotalCents);
  const label = state === "partial" ? "已知小计" : "预计花费";
  const detail = state === "partial" ? `另 ${amount.unknownItemCount} 项未计入（金额待确认）`
    : state === "unknown" ? `${amount.unknownItemCount} 项金额待确认` : "";
  const valueText = state === "partial" ? `${label} ${amountText}` : amountText;
  return { state, label, amountText, detail, valueText, text: detail ? `${valueText}；${detail}` : valueText };
}

/** Compact timeline notation shares the same completeness rules as totals. */
export function presentEventCost(amount: AmountSummary) {
  const presentation = presentBudgetAmount(amount);
  if (presentation.state === "unknown") return "金额待确认";
  if (presentation.state !== "complete") return presentation.text;
  if (amount.minTotalCents === 0 && amount.maxTotalCents === 0) return "免费";
  return `¥${presentation.amountText.replace(/ 元$/, "")}`;
}

/** Uses the existing line calculator, including legacy lodging and quantities. */
export function presentCostAmounts(costs: PlanCostItem[], factors: BudgetFactors) {
  const lines = costs.map((cost) => costItemLineTotals(cost, factors));
  const known = lines.filter((line) => line.minCents !== null);
  return presentBudgetAmount({
    knownItemCount: known.length, unknownItemCount: lines.length - known.length,
    minTotalCents: known.reduce((sum, line) => sum + line.minCents!, 0),
    maxTotalCents: known.reduce((sum, line) => sum + line.maxCents!, 0),
  });
}

export function presentBudgetSummary(summary: BudgetSummary) {
  const knownItemCount = summary.categories.reduce((sum, category) => sum + category.knownItemCount, 0);
  const counts = { knownItemCount, unknownItemCount: summary.unknownItemCount };
  const total = presentBudgetAmount({ ...counts, minTotalCents: summary.totalMinCents, maxTotalCents: summary.totalMaxCents });
  const perPerson = presentBudgetAmount({ ...counts, minTotalCents: summary.perPersonMinCents, maxTotalCents: summary.perPersonMaxCents });
  // Check the target explicitly so older calculated summaries also display safely.
  const status = summary.budgetTargetCents === null ? "no_target" : knownItemCount === 0 ? "unknown_amounts" : summary.overspendStatus;
  const tone = status === "none" ? "success" : status === "confirmed" ? "danger" : status === "possible" ? "warning" : "neutral";
  const description = status === "no_target" ? "未设置预算，暂无法比较"
    : status === "unknown_amounts" ? "金额不完整，暂无法判断是否超预算" : overspendStatusLabels[status];
  return {
    total, perPerson,
    comparison: { status, tone, label: overspendStatusLabels[status], description },
    categories: summary.categories.map((category) => ({ ...category, amount: presentBudgetAmount(category) })),
  };
}

/** One travel-facing transport total includes intercity fares and local rides. */
export function travelBudgetCategories(summary: BudgetSummary) {
  const groups: { category: CostCategory; label: string; members: CostCategory[] }[] = [
    { category: "transport", label: "交通", members: ["transport", "local_transport"] },
    { category: "ticket", label: "门票", members: ["ticket"] },
    { category: "meal", label: "餐饮", members: ["meal"] },
    { category: "accommodation", label: "住宿", members: ["accommodation"] },
    { category: "other", label: "其他", members: ["other"] },
  ];
  return groups.map((group) => {
    const items = summary.categories.filter((item) => group.members.includes(item.category));
    const amount = {
      category: group.category, label: group.label,
      minTotalCents: items.reduce((total, item) => total + item.minTotalCents, 0),
      maxTotalCents: items.reduce((total, item) => total + item.maxTotalCents, 0),
      unknownItemCount: items.reduce((total, item) => total + item.unknownItemCount, 0),
      knownItemCount: items.reduce((total, item) => total + item.knownItemCount, 0),
    };
    return { ...amount, amount: presentBudgetAmount(amount) };
  }).filter((group) => group.category !== "other" || group.knownItemCount > 0 || group.unknownItemCount > 0);
}
