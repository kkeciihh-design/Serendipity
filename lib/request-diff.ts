import type { RequestSnapshot } from "./trip-request";
import { readBudgetPolicy } from "./budget-policy";

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(",")}}`;
  return JSON.stringify(value);
}

// Only whole, unambiguous budget clauses may disappear from itinerary review.
// A sentence mixing budget with dates, destinations or other requirements stays.
const budgetOnly = /^(?:(?:人均|每人|全团|全程)?(?:总预算|预算|总费用))\s*(?:(?:目标|上限|不超过|不能超过|最多|至多|控制在|为|是|：|:)\s*)*\d+(?:\.\d{1,2})?\s*元(?:以内|以下|左右)?[。！!]?$/;
export function budgetOnlyRequestDiff(before: RequestSnapshot, after: RequestSnapshot) {
  const project = (snapshot: RequestSnapshot) => {
    const { budgetAmountCents: _amount, budgetScope: _scope, budgetPolicy: _policy, fieldSources, ...other } = snapshot;
    const { budgetAmountCents: _amountSource, budgetScope: _scopeSource, constraints: _constraintsSource, ...sources } = fieldSources;
    return { ...other, constraints: snapshot.constraints.filter((value) => !budgetOnly.test(value.trim())), fieldSources: sources };
  };
  const oldProjection = project(before), newProjection = project(after);
  const disallowedFields = [...new Set([...Object.keys(oldProjection), ...Object.keys(newProjection)])].filter((key) => stable(oldProjection[key as keyof typeof oldProjection]) !== stable(newProjection[key as keyof typeof newProjection]));
  const budget = (snapshot: RequestSnapshot) => {
    const policy = readBudgetPolicy(snapshot);
    return { target: policy.target && { amountCents: policy.target.amountCents, scope: policy.target.scope }, hardLimit: policy.hardLimit && { amountCents: policy.hardLimit.amountCents, scope: policy.hardLimit.scope }, legacyConflicts: policy.legacyConflicts };
  };
  return { budgetChanged: stable(budget(before)) !== stable(budget(after)), disallowedFields, allowed: disallowedFields.length === 0 };
}
