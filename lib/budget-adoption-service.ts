import { planValidationStatus } from "./plan-review-level";
import { createHash } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { businessOperation, businessTransaction, capturedGeneration, assertCapturedGeneration } from "./business-guard";
import { getDatabaseUrl } from "./data-directory";
import { assertPlanEditRevision, copyEvidenceFacts, serializePlan, planMutationFingerprint } from "./plan-service";
import { planEditInclude } from "./plan-revision";
import { requestSnapshotSchema } from "./trip-request";
import { budgetOnlyRequestDiff } from "./request-diff";
import { budgetPolicyIssues, persistBudgetPolicy, readBudgetPolicy } from "./budget-policy";
import { calculateBudgetSummary } from "./budget";
import { confirmedRequestBudgetLimit } from "./budget-limit";
import { validatePlan } from "./plan";
import { syncPlanChecklist } from "./checklist-store";

const shared = globalThis as typeof globalThis & { serendipityBudgetAdoptionPrisma?: PrismaClient };
const prisma = shared.serendipityBudgetAdoptionPrisma ?? new PrismaClient({ datasources: { db: { url: getDatabaseUrl() } } });
if (process.env.NODE_ENV !== "production") shared.serendipityBudgetAdoptionPrisma = prisma;
export class BudgetAdoptionError extends Error {
  constructor(message: string, public status = 409) { super(message); this.name = "BudgetAdoptionError"; }
}
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const budgetAdoptionCaptureSchema = z.object({
  dataGeneration: z.string().min(1), planId: z.string().min(1), expectedPlanVersion: z.number().int().min(1),
  expectedEditRevision: z.number().int().min(0), expectedRequestRevision: z.number().int().min(1),
  expectedExecutionRevision: z.number().int().min(0), expectedChecklistRevision: z.number().int().min(0),
  expectedAdvisoryRevision: z.number().int().min(0), evidenceBasis: z.string(), requestBasis: z.string(), planBasis: z.string(),
});
export type BudgetAdoptionCapture = z.infer<typeof budgetAdoptionCaptureSchema>;
async function readContext(tx: Prisma.TransactionClient, tripId: string) {
  const trip = await tx.trip.findUnique({ where: { id: tripId }, include: {
    request: true, currentPlanVersion: { include: planEditInclude }, execution: true, checklist: true, advisories: true,
  } });
  if (!trip?.currentPlanVersion || !trip.request) throw new BudgetAdoptionError("请先确认需求并保存计划。", 400);
  if (trip.request.requestRevision !== trip.request.confirmedRevision || !trip.request.confirmedRequest) throw new BudgetAdoptionError("请先保存并确认最新预算需求。", 422);
  const plan = serializePlan({ ...trip.currentPlanVersion, trip: { currentPlanVersionId: trip.currentPlanVersionId } });
  const snapshot = requestSnapshotSchema.parse(JSON.parse(trip.request.confirmedRequest));
  const facts = await tx.evidenceFact.findMany({ where: { planVersionId: plan.id }, orderBy: { id: "asc" } });
  const capture: BudgetAdoptionCapture = {
    dataGeneration: capturedGeneration(), planId: plan.id, expectedPlanVersion: plan.versionNumber,
    expectedEditRevision: plan.editRevision, expectedRequestRevision: trip.request.requestRevision,
    expectedExecutionRevision: trip.execution?.revision ?? 0, expectedChecklistRevision: trip.checklist?.revision ?? 0,
    expectedAdvisoryRevision: trip.advisories?.revision ?? 0, evidenceBasis: hash(facts),
    requestBasis: hash(trip.request.confirmedRequest), planBasis: planMutationFingerprint(plan),
  };
  return { plan, snapshot, capture };
}
function checkCapture(expected: BudgetAdoptionCapture, current: BudgetAdoptionCapture) {
  assertCapturedGeneration(expected.dataGeneration);
  if (Object.keys(current).some((key) => expected[key as keyof BudgetAdoptionCapture] !== current[key as keyof BudgetAdoptionCapture])) {
    throw new BudgetAdoptionError("计划、需求、执行或核验状态已变化，请重新检查预算后采纳。");
  }
}
function review(ctx: Awaited<ReturnType<typeof readContext>>) {
  const diff = budgetOnlyRequestDiff(ctx.plan.requestSnapshot, ctx.snapshot);
  const summary = calculateBudgetSummary(ctx.plan.costs, ctx.snapshot);
  const limit = confirmedRequestBudgetLimit(ctx.snapshot);
  const errors = budgetPolicyIssues(ctx.snapshot);
  if (!diff.allowed) errors.push(`最新需求还修改了 ${diff.disallowedFields.join("、")}，请使用正常行程审核。`);
  if (limit !== null && summary.totalMaxCents > limit) errors.push(`已知费用区间上限 ${summary.totalMaxCents / 100} 元超过不可超过上限 ${limit / 100} 元，请先核对费用或调整硬上限。`);
  return { capture: ctx.capture, before: readBudgetPolicy(ctx.plan.requestSnapshot), after: readBudgetPolicy(ctx.snapshot),
    diff, summary, errors, canApply: diff.budgetChanged && errors.length === 0 };
}
export const previewBudgetAdoption = businessOperation(async function previewBudgetAdoption(tripId: string, expectedPlanVersion: number, expectedEditRevision: number) {
  return businessTransaction(prisma, async (tx) => {
    const ctx = await readContext(tx, tripId);
    if (ctx.plan.versionNumber !== expectedPlanVersion) throw new BudgetAdoptionError("计划版本已变化，请回到当前计划。");
    assertPlanEditRevision(ctx.plan, expectedEditRevision);
    return review(ctx);
  });
});
export type BudgetAdoptionPreview = Awaited<ReturnType<typeof previewBudgetAdoption>>;

export const adoptBudget = businessOperation(async function adoptBudget(tripId: string, raw: unknown, signal?: AbortSignal) {
  const expected = budgetAdoptionCaptureSchema.parse(raw);
  signal?.throwIfAborted();
  assertCapturedGeneration(expected.dataGeneration);
  try {
    return await businessTransaction(prisma, async (tx) => {
      signal?.throwIfAborted();
      const ctx = await readContext(tx, tripId);
      checkCapture(expected, ctx.capture);
      const checked = review(ctx);
      if (checked.errors.length) throw new BudgetAdoptionError(checked.errors[0], 422);
      if (!checked.diff.budgetChanged) return { ...ctx.plan, mutationStatus: "unchanged" as const };
      const snapshot = persistBudgetPolicy(ctx.snapshot);
      const checkedValidation = validatePlan(ctx.plan, snapshot, ctx.plan.costs, ctx.plan.validationResults.scope);
      const errors = [...new Set([...ctx.plan.validationResults.errors, ...checkedValidation.errors])];
      const warnings = [...new Set([...ctx.plan.validationResults.warnings.filter((warning) =>
        !/^(当前费用(?:草稿合计|合计|区间)|确认预算非常低)/.test(warning)), ...checkedValidation.warnings])];
      const validation = { ...checkedValidation, errors, warnings,
        status: planValidationStatus(errors, warnings) };
      // Capture the effective state. No generation, price normalization, route query or event mutation.
      const created = await tx.planVersion.create({ data: {
        tripId, versionNumber: ctx.plan.versionNumber + 1, requestRevision: expected.expectedRequestRevision,
        requestSnapshot: JSON.stringify(snapshot), events: JSON.stringify(ctx.plan.events), costs: JSON.stringify(ctx.plan.costs),
        places: JSON.stringify(ctx.plan.places), routeLegs: JSON.stringify(ctx.plan.routeLegs), tickets: JSON.stringify(ctx.plan.tickets),
        pendingItems: JSON.stringify(ctx.plan.pendingItems), validationResults: JSON.stringify(validation), requirementUpToDate: true,
      } });
      await copyEvidenceFacts(tx, ctx.plan.id, created.id, ctx.plan, ctx.plan);
      const changed = await tx.trip.updateMany({ where: { id: tripId, currentPlanVersionId: expected.planId }, data: {
        currentPlanVersionId: created.id, status: validation.status === "valid" ? "planned" : "plan_needs_review",
      } });
      if (changed.count !== 1) throw new BudgetAdoptionError("当前计划已变化，本次预算没有保存。");
      const saved = serializePlan({ ...created, trip: { currentPlanVersionId: created.id } });
      await syncPlanChecklist(tx, saved);
      signal?.throwIfAborted();
      return { ...saved, mutationStatus: "changed" as const };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code)) throw new BudgetAdoptionError("当前计划已变化，请重新检查预算。");
    throw error;
  }
});
export async function closeBudgetAdoptionStore() { await prisma.$disconnect(); }
