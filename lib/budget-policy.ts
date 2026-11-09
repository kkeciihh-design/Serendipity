import { z } from "zod";

const amountSchema = z.object({
  amountCents: z.number().int().min(0).max(2_000_000_000),
  scope: z.enum(["total", "per_person"]),
  source: z.object({
    kind: z.enum(["user_confirmed", "ai_extracted", "program_derived", "default_assumption", "legacy_field", "legacy_text"]),
    quote: z.string().max(1000),
  }),
});
export const budgetPolicySchema = z.object({
  version: z.literal(1),
  currency: z.literal("CNY"),
  target: amountSchema.nullable(),
  hardLimit: amountSchema.nullable(),
  coordination: z.enum(["keep_separate", "sync_target", "needs_confirmation"]).optional(),
  legacyConflicts: z.array(z.string().max(1000)).max(24).optional(),
});
export type BudgetPolicy = z.infer<typeof budgetPolicySchema>;
export type BudgetAmount = NonNullable<BudgetPolicy["target"]>;
type BudgetSnapshot = {
  budgetAmountCents: number | null; budgetScope: "total" | "per_person" | null;
  travelerCount: number | null; constraints: string[]; budgetPolicy?: BudgetPolicy;
};

/** The only text adapter. It never changes the input or grants user authority. */
export function adaptLegacyBudgetPolicy(snapshot: BudgetSnapshot): BudgetPolicy {
  const caps: BudgetAmount[] = [];
  const clauses = snapshot.constraints.flatMap((value) => value.split(/[。；;！？!?\r\n，,]+|(?<!\d)\.|\.(?!\d)/));
  for (const clause of clauses) {
    if (/左右|尽量|最好|大约|大概|争取/.test(clause)) continue;
    const match = clause.match(/((?:人均|每人|全团|全程)?(?:总预算|预算|总费用))\s*(?:(?:上限|不超过|不能超过|最多|至多)\s*[为是：:]?\s*(\d+(?:\.\d{1,2})?)\s*元|(?:控制在)?\s*[为是：:]?\s*(\d+(?:\.\d{1,2})?)\s*元\s*(?:以内|以下))/);
    if (!match) continue;
    // A bare 预算 follows the old explicit field only at this compatibility boundary.
    const scope = /人均|每人/.test(match[1]) || (!/总|全团|全程/.test(match[1]) && snapshot.budgetScope === "per_person") ? "per_person" : "total";
    caps.push({ amountCents: Math.round(Number(match[2] ?? match[3]) * 100), scope, source: { kind: "legacy_text", quote: clause.trim() } });
  }
  const identities = new Set(caps.map((cap) => `${cap.scope}:${cap.amountCents}`));
  return {
    version: 1, currency: "CNY",
    target: snapshot.budgetAmountCents === null || !snapshot.budgetScope ? null : {
      amountCents: snapshot.budgetAmountCents, scope: snapshot.budgetScope,
      source: { kind: "legacy_field", quote: `原数字预算 ${snapshot.budgetAmountCents / 100} 元；${snapshot.budgetScope === "per_person" ? "人均" : "全程"}` },
    },
    hardLimit: identities.size === 1 ? caps[0] : null,
    ...(identities.size > 1 ? { legacyConflicts: caps.map((cap) => cap.source.quote) } : {}),
  };
}

export function readBudgetPolicy(snapshot: BudgetSnapshot): BudgetPolicy {
  return snapshot.budgetPolicy ?? adaptLegacyBudgetPolicy(snapshot);
}

export function budgetAmountTotal(amount: BudgetAmount | null, travelers: number | null): number | null {
  if (!amount || (amount.scope === "per_person" && travelers === null)) return null;
  return amount.amountCents * (amount.scope === "per_person" ? travelers! : 1);
}

export function budgetPolicyIssues(snapshot: BudgetSnapshot): string[] {
  const policy = readBudgetPolicy(snapshot);
  const issues: string[] = [];
  if (policy.legacyConflicts?.length) issues.push("旧预算上限存在冲突，请核对后明确填写不可超过金额及口径。");
  if (policy.coordination === "needs_confirmation") issues.push("预算目标与不可超过上限不同，请选择同步上限或保留独立上限。");
  if (snapshot.budgetPolicy && (policy.target?.amountCents !== (snapshot.budgetAmountCents ?? undefined) || policy.target?.scope !== (snapshot.budgetScope ?? undefined))) {
    issues.push("预算目标字段与结构化口径不一致，请刷新需求后重新保存。");
  }
  return issues;
}

/** New writes crystallize the legacy interpretation; reads never rewrite old snapshots. */
export function persistBudgetPolicy<T extends BudgetSnapshot>(snapshot: T): T {
  return { ...snapshot, budgetPolicy: readBudgetPolicy(snapshot) };
}

export function withBudgetTarget<T extends BudgetSnapshot>(snapshot: T, amountCents: number | null, scope: "total" | "per_person" | null): T {
  const previous = readBudgetPolicy(snapshot);
  const target: BudgetAmount | null = amountCents === null || !scope ? null : {
    amountCents, scope, source: { kind: "user_confirmed", quote: `用户填写目标 ${amountCents / 100} 元；${scope === "per_person" ? "人均" : "全程"}` },
  };
  const changed = snapshot.budgetAmountCents !== amountCents || snapshot.budgetScope !== scope;
  return { ...snapshot, budgetAmountCents: amountCents, budgetScope: amountCents === null ? null : scope,
    budgetPolicy: { ...previous, target, ...(changed && previous.hardLimit ? { coordination: "needs_confirmation" as const } : {}) } };
}

export function coordinateBudgetPolicy(policy: BudgetPolicy, choice: "keep_separate" | "sync_target"): BudgetPolicy {
  return { ...policy, coordination: choice,
    ...(choice === "sync_target" ? { hardLimit: policy.target ? { ...policy.target, source: { kind: "user_confirmed" as const, quote: "用户明确将不可超过上限同步为预算目标" } } : null, legacyConflicts: undefined } : {}),
  };
}
