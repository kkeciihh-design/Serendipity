import { businessOperation, businessTransaction, capturedGeneration } from "../business-guard";
import { parseExecution } from "../execution";
import { getPrismaClient } from "../prisma";
import { type PlanCapture } from "../plan";
import type { PlanVersionSummaryClient } from "../plan-history";
import { planEditInclude, projectRevisionRow } from "../plan-revision";
import { PlanConflictError, PlanNotFoundError, type PlanVersionRecord, assertPlanEditRevision, parseSnapshot, planMutationFingerprint, serializePlan } from "./types";
import { assertRegenerationPreservesFacts } from "./persistence";


export const listPlanVersions = businessOperation(async function listPlanVersions(tripId: string) {
  const prisma = await getPrismaClient();
  const rows = await prisma.planVersion.findMany({
    where: { tripId },
    include: { ...planEditInclude, trip: { select: { currentPlanVersionId: true } } },
    orderBy: { versionNumber: "desc" },
  });
  return rows.map(row => serializePlan(row));
});


export const getPlanPageVersions = businessOperation(async function getPlanPageVersions(
  tripId: string,
  requestedVersionNumber: number | null = null,
): Promise<{ plans: PlanVersionRecord[]; planHistory: PlanVersionSummaryClient[]; selectedVersionNumber: number | null }> {
  const prisma = await getPrismaClient();
  return prisma.$transaction(async (transaction) => {
    const summaries = await transaction.planVersion.findMany({
      where: { tripId },
      select: {
        id: true,
        versionNumber: true,
        createdAt: true,
        editRevisions: { orderBy: { revision: "desc" }, take: 1, select: { revision: true } },
        trip: { select: { currentPlanVersionId: true } },
      },
      orderBy: { versionNumber: "desc" },
    });
    const planHistory = summaries.map((plan) => ({
      id: plan.id,
      versionNumber: plan.versionNumber,
      editRevision: plan.trip.currentPlanVersionId === plan.id ? (plan.editRevisions[0]?.revision ?? 0) : 0,
      isCurrent: plan.trip.currentPlanVersionId === plan.id,
      createdAt: plan.createdAt.toISOString(),
    }));
    const selected = Number.isInteger(requestedVersionNumber)
      ? planHistory.find((plan) => plan.versionNumber === requestedVersionNumber)
      : undefined;
    const current = planHistory.find((plan) => plan.isCurrent) ?? planHistory[0];
    const ids = [...new Set([current?.id, selected?.id].filter((id): id is string => Boolean(id)))];
    const rows = ids.length ? await transaction.planVersion.findMany({
      where: { tripId, id: { in: ids } },
      include: { ...planEditInclude, trip: { select: { currentPlanVersionId: true } } },
      orderBy: { versionNumber: "desc" },
    }) : [];
    return { plans: rows.map(row => serializePlan(row)), planHistory, selectedVersionNumber: selected?.versionNumber ?? null };
  });
});


export const getPlanVersion = businessOperation(async function getPlanVersion(
  tripId: string,
  versionNumber: number,
  editRevision?: number,
) {
  const prisma = await getPrismaClient();
  return prisma.$transaction(async (transaction) => {
    const row = await transaction.planVersion.findUnique({
      where: { tripId_versionNumber: { tripId, versionNumber } },
      include: { ...planEditInclude, trip: { select: { currentPlanVersionId: true } } },
    });
    if (!row) throw new PlanNotFoundError();
    const latestRevision = row.editRevisions[0]?.revision ?? 0;
    if (editRevision !== undefined && (!Number.isInteger(editRevision) || editRevision < 0 || editRevision > latestRevision)) throw new PlanNotFoundError();
    const anchored = editRevision !== undefined && editRevision > 0 ? { ...row, editRevisions: row.editRevisions.filter(revision => revision.revision <= editRevision) } : row;
    return serializePlan(anchored, editRevision, latestRevision);
  });
});


export const getPlanExecutionCapture = businessOperation(async function getPlanExecutionCapture(tripId: string, expectedPlanVersion: number, expectedEditRevision?: number) {
  const prisma = await getPrismaClient();
  return businessTransaction(prisma, async (transaction) => {
    const trip = await transaction.trip.findUnique({ where: { id: tripId }, include: { currentPlanVersion: { include: planEditInclude }, execution: true } });
    if (trip?.currentPlanVersion?.versionNumber !== expectedPlanVersion) throw new PlanConflictError("计划已变化，请回到当前计划重新预览；历史版本保持只读。");
    const editRevision = trip.currentPlanVersion.editRevisions[0]?.revision ?? 0;
    assertPlanEditRevision({ editRevision }, expectedEditRevision);
    return { revision: trip.execution?.revision ?? 0, editRevision, progress: parseExecution(trip.execution?.payload) };
  });
});


export const capturePlanRouteState = businessOperation(async function capturePlanRouteState(tripId: string, expectedPlanVersion: number, expectedEditRevision?: number) {
  const prisma = await getPrismaClient();
  return businessTransaction(prisma, async (transaction) => {
    const trip = await transaction.trip.findUnique({ where: { id: tripId }, include: { currentPlanVersion: { include: planEditInclude }, execution: true } });
    if (!trip?.currentPlanVersion) throw new PlanNotFoundError();
    if (trip.currentPlanVersion.versionNumber !== expectedPlanVersion) throw new PlanConflictError("计划已变化，请基于当前版本重试。");
    const plan = serializePlan({ ...trip.currentPlanVersion, trip: { currentPlanVersionId: trip.currentPlanVersionId } });
    assertPlanEditRevision(plan, expectedEditRevision);
    return { plan, expectedExecutionRevision: trip.execution?.revision ?? 0,
      inputFingerprint: planMutationFingerprint(plan), dataGeneration: capturedGeneration() };
  });
});


export const getPlanGenerationContext = businessOperation(async function getPlanGenerationContext(
  tripId: string,
  expectedRequestRevision: number,
): Promise<PlanCapture> {
  const prisma = await getPrismaClient();
  const trip = await prisma.trip.findUnique({
    where: { id: tripId },
    include: { request: true, currentPlanVersion: { include: planEditInclude }, checklist: true, execution: true },
  });
  if (!trip) {
    throw new PlanConflictError("没有找到这趟旅行。");
  }
  if (!trip.request) {
    throw new PlanConflictError("没有找到这趟旅行的需求记录。");
  }
  if (trip.request.requestRevision !== expectedRequestRevision) {
    throw new PlanConflictError(
      "需求已修改，请刷新后基于当前修订重新生成计划。",
    );
  }
  if (
    trip.request.confirmedRevision !== expectedRequestRevision ||
    !trip.request.confirmedRequest
  ) {
    throw new PlanConflictError("只有当前已确认的需求修订才能生成计划。");
  }
  assertRegenerationPreservesFacts(trip.currentPlanVersion && projectRevisionRow(trip.currentPlanVersion, true));
  if (parseExecution(trip.execution?.payload).startedAt) throw new PlanConflictError("旅行已经开始，请使用 AI 重新规划调整剩余安排，保留实际进度。");

  return {
    tripId,
    dataGeneration: capturedGeneration(),
    expectedRequestRevision,
    expectedPlanVersion: trip.currentPlanVersion?.versionNumber ?? null,
    expectedEditRevision: trip.currentPlanVersion?.editRevisions[0]?.revision ?? 0,
    expectedChecklistRevision: trip.checklist?.revision ?? 0,
    expectedExecutionRevision: trip.execution?.revision ?? 0,
    requestSnapshot: parseSnapshot(trip.request.confirmedRequest),
    originalRequest: trip.request.originalRequest,
  };
});
