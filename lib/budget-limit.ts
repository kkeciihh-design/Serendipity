import type { RequestSnapshot } from "./trip-request";
import { adaptLegacyBudgetPolicy, budgetAmountTotal, readBudgetPolicy } from "./budget-policy";

export function confirmedRequestBudgetLimit(snapshot: RequestSnapshot) {
  return budgetAmountTotal(readBudgetPolicy(snapshot).hardLimit, snapshot.travelerCount);
}

/** Only used at original extraction; later confirmed edits remain authoritative. */
export function preserveExplicitBudgetCap(snapshot: RequestSnapshot, originalRequest: string): RequestSnapshot {
  const clauses = originalRequest.split(/[。；;！？!?\r\n，,]+/);
  const hard = clauses.filter((clause) => adaptLegacyBudgetPolicy({ ...snapshot, constraints: [clause] }).hardLimit !== null);
  if (!hard.length) return snapshot;
  const texts = hard.map((clause) => clause.trim().slice(0, 120));
  return { ...snapshot, constraints: [...texts, ...snapshot.constraints.filter((item) => !texts.includes(item))].slice(0, 12) };
}
