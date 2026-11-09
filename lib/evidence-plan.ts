import type { EvidenceFact, Prisma } from "@prisma/client";
import { evidenceFieldSchema } from "./evidence";
import { evidenceTarget, evidenceTargetSignature } from "./evidence-evaluation";
import { planEventSchema } from "./plan";
import { derivePlanCosts, planCostItemSchema } from "./budget";
import type { PlanVersionRecord } from "./plan-service";
import { z } from "zod";

/** A read projection: a note edit never overwrites the old verified evidence. */
export async function getPlanEvidenceFacts(tx: Prisma.TransactionClient, plan: PlanVersionRecord): Promise<EvidenceFact[]> {
  const rows = await tx.evidenceFact.findMany({ where: { planVersionId: plan.id, editRevision: { lte: plan.editRevision ?? 0 } }, orderBy: [{ evidenceRevision: "desc" }, { id: "asc" }] });
  const seen = new Set<string>();
  const facts = rows.filter(fact => {
    const key = JSON.stringify([fact.targetType, fact.targetId, fact.field]);
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
  const base = await tx.planVersion.findUniqueOrThrow({ where: { id: plan.id } });
  const events = z.array(planEventSchema).parse(JSON.parse(base.events));
  const stored = z.array(planCostItemSchema).parse(JSON.parse(base.costs));
  const costs = stored.length ? stored : derivePlanCosts(events);
  return facts.map(fact => {
    const field = evidenceFieldSchema.safeParse(fact.field), before = events.find(event => event.id === fact.targetId), after = plan.events.find(event => event.id === fact.targetId);
    const previousSignature = fact.targetSignature ?? (field.success && before ? evidenceTargetSignature(evidenceTarget(before, costs), field.data) : null);
    const currentSignature = field.success && after ? evidenceTargetSignature(evidenceTarget(after, plan.costs), field.data) : null;
    const staleRefresh = fact.lastRefreshStatus === "refreshing" && fact.editRevision !== (plan.editRevision ?? 0);
    if (previousSignature && previousSignature === currentSignature && !staleRefresh) return fact;
    return { ...fact, lastRefreshStatus: "needs_review", lastRefreshError: null,
      conflictReason: [fact.conflictReason, "当前安排的核验目标已变化；原来源事实保留，需重新核对适用性。"].filter(Boolean).join(" ") };
  });
}
