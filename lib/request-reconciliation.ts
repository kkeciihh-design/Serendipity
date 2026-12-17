import { readBudgetPolicy } from "./budget-policy";
import { normalizeRequestSnapshot, emptyRequestSnapshot, type RequestQuestion, type RequestSnapshot } from "./trip-request";

// The existing questions and draft travel together through backup and restore.
export const extractionPending: RequestQuestion = {
  id: "awaiting-extraction", field: "destination", question: "新想法还在等待整理。", reason: "上一次整理的内容已失效。",
};
export const isFieldReview = (item: RequestQuestion) => item.id.startsWith("review-edit-");

const labels = {
  destination: "目的地", startDate: "出发日期", endDate: "返程日期", travelerCount: "出行人数",
  pace: "节奏", budgetAmountCents: "预算目标", budgetScope: "预算口径",
};
type Editable = keyof typeof labels;
const fields = Object.keys(labels) as Editable[];

export function pendingEdits(edited: RequestSnapshot | null, previous: RequestSnapshot | null, continuing: boolean) {
  if (!edited) return null;
  const draft = emptyRequestSnapshot();
  for (const field of fields) {
    if (edited.fieldSources[field] !== "user_confirmed") continue;
    if (!continuing && previous?.fieldSources[field] === "user_confirmed" && previous[field] === edited[field]) continue;
    Object.assign(draft, { [field]: edited[field] });
    draft.fieldSources[field] = "user_confirmed";
  }
  const policy = readBudgetPolicy(edited);
  if (draft.fieldSources.budgetAmountCents === "user_confirmed" || draft.fieldSources.budgetScope === "user_confirmed") {
    draft.budgetAmountCents = edited.budgetAmountCents;
    draft.budgetScope = edited.budgetScope;
    draft.fieldSources.budgetAmountCents = draft.fieldSources.budgetScope = "user_confirmed";
    draft.budgetPolicy = policy;
  } else if (policy.hardLimit) {
    draft.budgetPolicy = { ...policy, target: null, coordination: undefined };
  }
  return draft.budgetPolicy || fields.some(field => draft.fieldSources[field] === "user_confirmed") ? normalizeRequestSnapshot(draft) : null;
}

function describe(field: Editable, value: string | number) {
  if (field === "budgetAmountCents") return Number(value) / 100 + " 元";
  const names: Record<string, string> = { total: "全程", per_person: "人均", relaxed: "轻松", balanced: "均衡", packed: "紧凑" };
  return names[value] ?? String(value);
}

export function reconcileExtraction(extracted: RequestSnapshot, edited: RequestSnapshot | null) {
  const reviews: RequestQuestion[] = [];
  if (!edited) return { snapshot: extracted, reviews };
  const snapshot = { ...extracted, fieldSources: { ...extracted.fieldSources } };
  for (const field of fields) {
    if (edited.fieldSources[field] !== "user_confirmed") continue;
    const value = extracted[field];
    if (value !== null && value !== edited[field] && extracted.fieldSources[field] !== "default_assumption") {
      reviews.push({
        id: "review-edit-" + field, field, reason: "新想法和手填内容不同。",
        question: labels[field] + "整理为“" + describe(field, value) + "”，确认采用表单中的" + labels[field] + "。",
      });
    }
    Object.assign(snapshot, { [field]: edited[field] });
    snapshot.fieldSources[field] = "user_confirmed";
  }
  const oldPolicy = readBudgetPolicy(edited);
  const fresh = readBudgetPolicy(extracted);
  const target = edited.fieldSources.budgetAmountCents === "user_confirmed" ? oldPolicy : fresh;
  if (oldPolicy.hardLimit || target.target || fresh.hardLimit) {
    snapshot.budgetPolicy = { ...target, hardLimit: oldPolicy.hardLimit ?? fresh.hardLimit };
    const cap = fresh.hardLimit;
    if (cap && oldPolicy.hardLimit && (cap.amountCents !== oldPolicy.hardLimit.amountCents || cap.scope !== oldPolicy.hardLimit.scope)) {
      reviews.push({ id: "review-edit-cap", field: "budgetAmountCents", reason: "原有上限仍受保护。",
        question: "新想法中的上限为" + describe("budgetScope", cap.scope) + cap.amountCents / 100 + " 元，请核对预算上限。" });
    }
  }
  return { snapshot, reviews };
}
