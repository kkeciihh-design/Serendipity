import { planValidationStatus } from "./plan-review-level";
import { normalizeGeneratedChineseText } from "./ai-normalizer";
import { isScheduleReviewWarning } from "./plan-schedule-review";
import { observeRuntimeStep, timedRuntimeStep, updateOperation, withRuntimeOperation } from "./ai-diagnostics";
import { businessOperation, businessTransaction, capturedGeneration, assertCapturedGeneration } from "./business-guard";
import crypto from "node:crypto";
import { deriveGeneratedPlanCosts } from "./generated-costs";
import { syncPlanChecklist } from "./checklist-store";
import { executionEventChangeConflict, parseExecution } from "./execution";
import { Prisma } from "@prisma/client";
import { invalidateActivityConditions } from "./activity-conditions";
import { z } from "zod";
import {
  applyPlanCostEdit,
  isBaseTransportCost,
  CostEditValidationError,
  budgetFactorsFromSnapshot,
  costItemLineTotals,
  derivePlanCosts,
  formatMoneyRange,
  hasProtectedCostFact,
  planCostItemSchema,
  validatePlanCosts,
  type PlanCostEditInput,
  type PlanCostItem,
} from "./budget";
import { getPrismaClient, closePrismaClients } from "./prisma";
import { evidenceFieldSchema } from "./evidence";
import { evidenceTarget, evidenceTargetSignature } from "./evidence-evaluation";
import {
  planEventSchema,
  planPendingItemSchema,
  planValidationResultsSchema,
  preparePlanForStorage,
  planEventEnd,
  formatPlanDate,
  sortPlanEvents,
  planEveningReturnGaps,
  normalizePlanOutput,
  normalizePlanChineseCopy,
  validateGeneratedPlan,
  validatePlan,
  type PlanContent,
  type PlanCapture,
  type PlanEvent,
  type PlanPendingItem,
  type PlanValidationResults,
} from "./plan";
import {
  applyPlanEventEdit,
  planEventEditHasChanges,
  PlanEventFixedError,
  PlanEventLockedError,
  PlanEventEditValidationError,
  type PlanEventEditInput,
} from "./plan-edit";
import { requestSnapshotSchema, type RequestSnapshot } from "./trip-request";
import { placeSchema, placeIdentity, validatePlaceReferences, type Place, type PlaceCandidate } from "./places";
import { isAreaCandidate } from "./place-resolution";
import { synchronizeConfirmedPlace } from "./place-reference";
import { invalidateRouteReference, routeConflict, routeCostPricingUnit, routeLegSchema, routeModeLabels, type RouteLeg } from "./routes";
import { cityRouteOriginIssue, propagateRouteOrigins, routeMatchesTicketOrigin } from "./route-origin";
import { isRoutePair, routeDayEvents, routeTransportCoverage } from "./route-day";
import { bindRouteInputs, routeCoverageMatches, routeInputFingerprint } from "./route-impact";
import {
  activeTicketCoreSchema,
  activateTicket,
  applyTicketsToEvents,
  cancelTicket,
  createDraftTicket,
  isActiveTicket,
  replaceTicket,
  ticketActionSchema,
  ticketSchema,
  updateTicketDetails,
  validateTickets,
  type Ticket,
  type TicketAction,
  type TicketCostAllocation,
} from "./tickets";
import { ticketDuplicateHints } from "./ticket-import";
import type { PlanVersionSummaryClient } from "./plan-history";
import { planEditInclude, projectRevisionRow, currentRevisionSnapshot, revisionSnapshotFingerprint, businessEqual, type RevisionPlanRow } from "./plan-revision";
import { getPlanEvidenceFacts } from "./evidence-plan";

export class PlanValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlanValidationError";
  }
}

export class PlanConflictError extends Error {
  readonly status = 409;
  constructor(
    message = "行程状态已经变化，本次生成结果不能提交，请基于当前状态重试。",
  ) {
    super(message);
    this.name = "PlanConflictError";
  }
}

export class PlanNotFoundError extends Error {
  constructor() {
    super("没有找到这个计划版本。");
    this.name = "PlanNotFoundError";
  }
}

/** Legacy requests are accepted only for untouched revision-zero plans. This
 * compatibility path ends when that content version receives its first edit. */
export function assertPlanEditRevision(plan: { editRevision?: number }, expected?: number) {
  if (!Number.isInteger(expected ?? 0) || (expected ?? 0) < 0 || (plan.editRevision ?? 0) !== (expected ?? 0)) {
    throw new PlanConflictError("计划编辑修订已变化，请重新读取当前计划后重试。");
  }
}

export type PlanVersionRecord = {
  id: string;
  tripId: string;
  versionNumber: number;
  editRevision: number;
  mutationStatus?: "changed" | "unchanged";
  requestRevision: number;
  requestSnapshot: RequestSnapshot;
  events: PlanEvent[];
  costs: PlanCostItem[];
  places: Place[];
  routeLegs: RouteLeg[];
  tickets: Ticket[];
  pendingItems: PlanPendingItem[];
  validationResults: PlanValidationResults;
  requirementUpToDate: boolean;
  isCurrent: boolean;
  createdAt: string;
  updatedAt: string;
};

type PlanVersionRow = Prisma.PlanVersionGetPayload<{
  include: { trip: { select: { currentPlanVersionId: true } } };
}> & Pick<RevisionPlanRow, "editRevisions">;

function parseSnapshot(value: string): RequestSnapshot {
  try {
    return requestSnapshotSchema.parse(JSON.parse(value));
  } catch {
    throw new PlanValidationError("已保存的需求快照无法读取。");
  }
}

function parseStoredCosts(value: string, events: PlanEvent[]): PlanCostItem[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new PlanValidationError("计划费用数据无法读取。");
  }

  // 阶段09前创建的计划版本没有费用 JSON；读取时从事件草稿派生，保证旧计划可核算。
  if (Array.isArray(parsed) && parsed.length === 0) {
    return derivePlanCosts(events);
  }

  const result = z.array(planCostItemSchema).safeParse(parsed);
  if (!result.success) {
    throw new PlanValidationError("计划费用数据无法读取。");
  }
  return result.data;
}

function parseStoredTickets(value: string | null | undefined): Ticket[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value ?? "[]");
  } catch {
    throw new PlanValidationError("计划票据数据无法读取。");
  }
  const result = z.array(ticketSchema).safeParse(parsed);
  if (!result.success) {
    throw new PlanValidationError("计划票据数据无法读取。");
  }
  return result.data;
}

function validationWithTickets(
  validation: PlanValidationResults,
  tickets: Ticket[],
  events: PlanEvent[],
): PlanValidationResults {
  const ticketValidation = validateTickets(tickets, events);
  const errors = [...validation.errors, ...ticketValidation.errors];
  const warnings = [...validation.warnings, ...ticketValidation.warnings];
  return {
    ...validation,
    errors,
    warnings,
    status: planValidationStatus(errors, warnings),
  };
}

export function serializePlan(original: PlanVersionRow, selectedEditRevision?: number, currentEditRevision?: number): PlanVersionRecord {
  try {
    const latestRevision = original.editRevisions?.[0]?.revision ?? 0;
    const useRevision = selectedEditRevision !== undefined ? selectedEditRevision > 0 : original.trip.currentPlanVersionId === original.id;
    if (selectedEditRevision !== undefined && selectedEditRevision > 0 && selectedEditRevision !== latestRevision) throw new Error("没有找到指定编辑修订。");
    const record = projectRevisionRow(original, useRevision);
    const editRevision = useRevision ? latestRevision : 0;
    const { events, pendingItems } = normalizePlanChineseCopy({
      events: z.array(planEventSchema).parse(JSON.parse(record.events)),
      pendingItems: z.array(planPendingItemSchema).parse(JSON.parse(record.pendingItems)),
    });
    const places = z.array(placeSchema).parse(JSON.parse(record.places));
    const storedRoutes = z.array(routeLegSchema).parse(JSON.parse(record.routeLegs ?? "[]"));
    const tickets = parseStoredTickets(record.tickets);
    const isCurrent = record.trip.currentPlanVersionId === record.id && (selectedEditRevision === undefined || selectedEditRevision === (currentEditRevision ?? latestRevision));
    const storedCosts = parseStoredCosts(record.costs, events).filter((cost) =>
      !isCurrent || !cost.eventRemoved || hasProtectedCostFact(cost),
    ).map(cost => cost.source !== "ai_draft" || hasProtectedCostFact(cost) ? cost : {
      ...cost, note: cost.note == null ? cost.note : normalizeGeneratedChineseText(cost.note),
      ...(cost.generation ? { generation: { ...cost.generation, input: { ...cost.generation.input,
        basis: normalizeGeneratedChineseText(cost.generation.input.basis) || "具体费用请按现场或官方信息确认。" } } } : {}),
    });
    const coverageProjection = safeStoredRouteCoverage(storedRoutes, events, places, storedCosts, isCurrent);
    const { routeLegs, costs, routeWarnings } = safeCityRouteOrigins(coverageProjection.routeLegs, events, coverageProjection.costs, isCurrent);
    const requestSnapshot = parseSnapshot(record.requestSnapshot);
    const storedValidation = planValidationResultsSchema.parse(JSON.parse(record.validationResults));
    // Re-evaluate old plans under current rules using their own snapshot. A
    // previously saved success must not hide a newly detected timing conflict.
    // This projection never rewrites historical facts or stored validation.
    const currentValidation = validatePlan({ events, pendingItems }, requestSnapshot, costs, storedValidation.scope);
    // Derived display metadata may be refreshed without rewriting historical
    // snapshots. Preserve any non-budget findings from the stored validation.
    const warnings = [...new Set([
      ...storedValidation.warnings.filter((warning) => !isScheduleReviewWarning(warning) && !/^(当前费用(?:草稿合计|合计|区间)|确认预算非常低)/.test(warning)),
      ...currentValidation.warnings,
      ...routeWarnings,
      ...coverageProjection.warnings,
    ])];
    const errors = [...new Set([...storedValidation.errors, ...currentValidation.errors])];
    const validationResults: PlanValidationResults = {
      ...storedValidation,
      errors,
      warnings,
      status: planValidationStatus(errors, warnings),
    };
    validatePlaceReferences(events, places);
    return {
      id: record.id,
      tripId: record.tripId,
      versionNumber: record.versionNumber,
      editRevision,
      requestRevision: record.requestRevision,
      requestSnapshot,
      events,
      places,
      routeLegs,
      tickets,
      costs,
      pendingItems,
      validationResults,
      requirementUpToDate: record.requirementUpToDate,
      isCurrent,
      createdAt: record.createdAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  } catch {
    throw new PlanValidationError("计划版本数据无法读取。");
  }
}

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

/** M3 capture contract. M4 may add an edit revision without weakening this basis. */
export function planMutationFingerprint(plan: PlanVersionRecord) {
  return crypto.createHash("sha256").update(JSON.stringify({ id: plan.id, version: plan.versionNumber, editRevision: plan.editRevision,
    requestRevision: plan.requestRevision, requestSnapshot: plan.requestSnapshot, requirementUpToDate: plan.requirementUpToDate,
    events: plan.events, places: plan.places, routes: plan.routeLegs, costs: plan.costs, tickets: plan.tickets,
    pendingItems: plan.pendingItems })).digest("hex");
}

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

function assertPlanMutationActive(signal?: AbortSignal) {
  if (signal?.aborted) throw new PlanConflictError("本次修改已取消，当前计划保持不变。");
}

function assertPlanMutationBasis(current: PlanVersionRecord, fingerprint: string) {
  if (planMutationFingerprint(current) !== fingerprint) throw new PlanConflictError("计划内容已变化，旧路线结果不能提交，请重试。");
}

/** Query outside the write transaction; the caller must recheck the captured basis. */
export async function preparePlanRouteChange(before: PlanVersionRecord, proposed: PlanVersionRecord,
  options: { signal?: AbortSignal; mode?: RouteLeg["mode"]; now?: string; confirmedTicketIds?: string[]; forceEventIds?: string[] } = {}) {
  assertPlanMutationActive(options.signal);
  const events = propagateRouteOrigins(before, proposed, { confirmedTicketIds: options.confirmedTicketIds });
  const next = { ...proposed, events };
  const { prepareRouteImpact } = await import("./route-impact");
  const impact = await prepareRouteImpact(before, next, options);
  impact.changedRoutes = impact.changedRoutes.map(route => preserveRouteFinancialReferences(route, before.routeLegs, before.events, before.costs));
  impact.routeLegs = [...impact.unchangedRoutes, ...impact.changedRoutes];
  let costs = next.costs;
  for (const removed of impact.removedRoutes) {
    const id = routeCostId(removed.fromEventId, removed.toEventId);
    const unprovenLegacy = (removed.applicability === "unproven" || cityRouteOriginIssue(before.events.find(event => event.id === removed.fromEventId))) && [removed.fromEventId, removed.toEventId].every(id => events.some(event => event.id === id));
    costs = costs.filter((cost) => cost.id !== id || hasProtectedCostFact(cost) || unprovenLegacy);
  }
  for (const route of impact.changedRoutes) costs = applyRouteCost(route, events, costs, next.tickets, next.places);
  costs = restoreReleasedTransportCosts(before.routeLegs, impact.routeLegs, events, costs, before.events, next.requestSnapshot);
  assertPlanMutationActive(options.signal);
  return { ...next, routeLegs: impact.routeLegs, costs, routeImpact: impact };
}

async function assertExecutionPreserved(transaction: Prisma.TransactionClient, tripId: string, before: PlanEvent[], after: PlanEvent[], expectedRevision?: number) {
  const execution = await transaction.executionState.findUnique({ where: { tripId } });
  if (expectedRevision !== undefined && (execution?.revision ?? 0) !== expectedRevision) throw new PlanConflictError("旅行执行进度或位置已经变化，旧预览不能应用，请重新预览。");
  const conflict = executionEventChangeConflict(before, after, parseExecution(execution?.payload));
  if (conflict) throw new PlanConflictError(conflict);
}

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

function assertRegenerationPreservesFacts(current: { events: string; costs: string; tickets?: string } | null) {
  if (!current) return;
  const events = z.array(planEventSchema).parse(JSON.parse(current.events));
  const costs = parseStoredCosts(current.costs, events);
  const protectedEvents = events.filter((event) => event.locked || event.status === "confirmed" || event.costStatus === "user_confirmed");
  const protectedCosts = costs.filter((cost) => cost.certainty === "user_confirmed" || cost.source === "user_confirmed" || cost.paymentStatus !== "not_paid");
  if (protectedEvents.length || protectedCosts.length || events.some((event) => event.placeId) || parseStoredTickets(current.tickets).some((ticket) => ticket.confirmedAt)) {
    throw new PlanConflictError(
      `当前计划包含锁定、已确认安排／地点或金额及支付事实。重新生成可能覆盖这些事实，已保留当前计划。请在日程、地图或预算中逐项修改；误锁定的安排可先解锁。`,
    );
  }
}

type SavePlanInput = {
  capture: PlanCapture;
  plan: PlanContent;
  validationResults: PlanValidationResults;
  abortSignal?: AbortSignal;
};

export const savePlanVersion = businessOperation((input: SavePlanInput) =>
  withRuntimeOperation(() => saveGeneratedPlan(input)));

async function saveGeneratedPlan(input: SavePlanInput) {
  const prisma = await getPrismaClient();
  const { capture } = input;
  updateOperation({ tripId: capture.tripId, requestRevision: capture.expectedRequestRevision,
    targetPlanVersion: (capture.expectedPlanVersion ?? 0) + 1 });
  if (input.abortSignal?.aborted) {
    throw new PlanConflictError("本次生成已取消，结果不会保存。");
  }
  if (input.validationResults.errors.length > 0) {
    throw new PlanValidationError(input.validationResults.errors[0]);
  }

  assertCapturedGeneration(capture.dataGeneration);
  // Generations cross the model boundary; human edits use separate entry points.
  // Keep model titles, detailed notes, estimates and illustration coordinates for
  // every destination. Catalog matches and manual place confirmation are separate
  // enhancements, never prerequisites for saving a useful generated itinerary.
  const { plan, validation } = observeRuntimeStep("plan.persist.validate", () => {
    const plan = normalizePlanOutput(input.plan);
    const validation = validateGeneratedPlan(plan, capture.requestSnapshot);
    if (validation.errors.length) throw new PlanValidationError(validation.errors[0]);
    validation.warnings = [...new Set([...input.validationResults.warnings, ...validation.warnings])];
    validation.status = planValidationStatus(validation.errors, validation.warnings);
    return { plan, validation };
  });
  const costs = observeRuntimeStep("plan.costs.normalize", () => {
    const costs = deriveGeneratedPlanCosts(plan.events, capture.requestSnapshot);
    const errors = validatePlanCosts(costs, plan.events);
    if (errors.length) throw new PlanValidationError(errors[0]);
    return costs;
  });
  validation.warnings = [...new Set([...validation.warnings, ...costs.flatMap(cost => cost.generation?.diagnostics ?? [])])];
  validation.status = planValidationStatus(validation.errors, validation.warnings);
  try {
    return await timedRuntimeStep("plan.persist", () => businessTransaction(prisma, async (transaction) => {
      if (input.abortSignal?.aborted) {
        throw new PlanConflictError("本次生成已取消，结果不会保存。");
      }

      const trip = await transaction.trip.findUnique({
        where: { id: capture.tripId },
        include: { request: true, currentPlanVersion: { include: planEditInclude }, checklist: true, execution: true },
      });
      if (!trip?.request) {
        throw new PlanConflictError("没有找到这趟旅行或需求记录。");
      }
      if (
        trip.request.requestRevision !== capture.expectedRequestRevision ||
        trip.request.confirmedRevision !== capture.expectedRequestRevision ||
        !trip.request.confirmedRequest ||
        JSON.stringify(capture.requestSnapshot) !==
          trip.request.confirmedRequest
      ) {
        throw new PlanConflictError(
          "需求修订或确认状态已经变化，旧生成结果不能提交。",
        );
      }

      const currentPlanVersion = trip.currentPlanVersion?.versionNumber ?? null;
      assertPlanEditRevision({ editRevision: trip.currentPlanVersion?.editRevisions[0]?.revision ?? 0 }, capture.expectedEditRevision);
      if (currentPlanVersion !== capture.expectedPlanVersion) {
        throw new PlanConflictError(
          "当前计划版本已经变化，旧生成结果不能提交。",
        );
      }
      assertRegenerationPreservesFacts(trip.currentPlanVersion && projectRevisionRow(trip.currentPlanVersion, true));
      if ((trip.execution?.revision ?? 0) !== capture.expectedExecutionRevision || parseExecution(trip.execution?.payload).startedAt) throw new PlanConflictError("旅行执行进度已经变化，旧生成结果不能提交，请重新读取。");
      if ((trip.checklist?.revision ?? 0) < capture.expectedChecklistRevision) {
        throw new PlanConflictError("清单版本已变化，请重新读取后生成。");
      }
      // Newer checklist edits are merged from this transaction's latest state
      // by syncPlanChecklist below; never write the captured progress back.

      const versionNumber = (capture.expectedPlanVersion ?? 0) + 1;
      const inheritedTickets = parseStoredTickets(trip.currentPlanVersion?.tickets)
        .filter((ticket) => plan.events.some((event) => event.id === ticket.eventId));
      const created = await transaction.planVersion.create({
        data: {
          tripId: trip.id,
          versionNumber,
          requestRevision: capture.expectedRequestRevision,
          requestSnapshot: JSON.stringify(capture.requestSnapshot),
          events: JSON.stringify(plan.events),
          costs: JSON.stringify(costs),
          routeLegs: "[]",
          tickets: JSON.stringify(inheritedTickets),
          pendingItems: JSON.stringify(plan.pendingItems),
          validationResults: JSON.stringify(validationWithTickets(validation, inheritedTickets, plan.events)),
          requirementUpToDate: true,
        },
      });

      await transaction.trip.update({
        where: { id: trip.id },
        data: {
          currentPlanVersionId: created.id,
          status:
            validationWithTickets(validation, inheritedTickets, plan.events).status !== "valid"
              ? "plan_needs_review"
              : "planned",
        },
      });

      const row = await transaction.planVersion.findUnique({
        where: { id: created.id },
        include: { ...planEditInclude, trip: { select: { currentPlanVersionId: true } } },
      });
      if (!row) {
        throw new PlanConflictError();
      }
      const result = serializePlan(row);
      await syncPlanChecklist(transaction, result);
      // Cancellation can arrive during any awaited write, including checklist
      // synchronization. Throw before the transaction exits to roll everything back.
      if (input.abortSignal?.aborted) throw new PlanConflictError("本次生成已取消，结果不会保存。");
      return result;
    }), saved => ({ savedPlanVersion: saved.versionNumber }), input.abortSignal);
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      throw new PlanConflictError(
        "当前计划版本已经变化，旧生成结果不能提交。",
      );
    }
    throw error;
  }
}

export async function copyEvidenceFacts(
  transaction: Prisma.TransactionClient,
  sourcePlanVersionId: string,
  destinationPlanVersionId: string,
  source: { events: PlanEvent[]; costs: PlanCostItem[] },
  destination: { events: PlanEvent[]; costs: PlanCostItem[] },
) {
  const sourceRow = await transaction.planVersion.findUniqueOrThrow({ where: { id: sourcePlanVersionId }, include: { ...planEditInclude, trip: { select: { currentPlanVersionId: true } } } });
  const facts = await getPlanEvidenceFacts(transaction, { ...serializePlan(sourceRow), ...source });
  const copies = facts
    .filter((fact) => destination.events.some((event) => event.id === fact.targetId))
    .map((fact) => {
      const { id, createdAt, updatedAt, ...payload } = fact;
      void id;
      void createdAt;
      void updatedAt;
      const field = evidenceFieldSchema.safeParse(fact.field);
      const before = source.events.find((event) => event.id === fact.targetId);
      const after = destination.events.find((event) => event.id === fact.targetId)!;
      const targetChanged = !before || before.placeId !== after.placeId || !field.success ||
        evidenceTargetSignature(evidenceTarget(before, source.costs), field.data) !==
        evidenceTargetSignature(evidenceTarget(after, destination.costs), field.data);
      const needsReview = targetChanged || fact.lastRefreshStatus === "refreshing";
      const sourceSignature = fact.targetSignature ?? (field.success && before ? evidenceTargetSignature(evidenceTarget(before, source.costs), field.data) : null);
      return {
        ...payload,
        planVersionId: destinationPlanVersionId,
        editRevision: 0,
        evidenceRevision: 0,
        targetSignature: sourceSignature,
        ...(needsReview ? {
          lastRefreshStatus: "needs_review",
          lastRefreshError: null,
          conflictReason: [fact.conflictReason, targetChanged
            ? "当前安排或对应费用已变化，继承的来源必须重新核验。"
            : "创建本版本时旧来源仍在复核；旧请求的结果不适用于本版本，请重新核验。"].filter(Boolean).join(" "),
        } : {}),
      };
    });
  if (copies.length > 0) {
    await transaction.evidenceFact.createMany({ data: copies });
  }
}

/** Explicit maintenance operation: append suggested hotel returns without regenerating any facts. */
export const repairPlanEveningReturns = businessOperation(async function repairPlanEveningReturns(input: {
  tripId: string;
  expectedPlanVersion: number; expectedEditRevision?: number;
  expectedExecutionRevision: number;
  dryRun?: boolean;
}) {
  const prisma = await getPrismaClient();
  if (!Number.isInteger(input.expectedPlanVersion) || input.expectedPlanVersion < 1 ||
    !Number.isInteger(input.expectedExecutionRevision) || input.expectedExecutionRevision < 0) {
    throw new PlanValidationError("请提供当前计划版本与执行进度版本。");
  }
  try {
    return await businessTransaction(prisma, async (transaction) => {
      const trip = await transaction.trip.findUnique({
        where: { id: input.tripId }, include: { currentPlanVersion: { include: planEditInclude }, execution: true },
      });
      const row = trip?.currentPlanVersion;
      if (!row) throw new PlanNotFoundError();
      if (row.versionNumber !== input.expectedPlanVersion) throw new PlanConflictError("当前计划版本已变化，请重新读取后补全酒店休息安排。");
      if ((trip.execution?.revision ?? 0) !== input.expectedExecutionRevision) throw new PlanConflictError("旅行执行进度已变化，请重新读取后补全酒店休息安排。");
      if (parseExecution(trip.execution?.payload).startedAt) throw new PlanConflictError("旅行已经开始，请使用重新规划调整剩余安排，保留实际进度。");
      const current = serializePlan({ ...row, trip: { currentPlanVersionId: trip.currentPlanVersionId } });
      assertPlanEditRevision(current, input.expectedEditRevision);
      // Validate the original JSON, then keep it verbatim in the new snapshot.
      // In particular, do not normalize old titles, times, locks or order values.
      const originalEvents = current.events;
      z.array(planEventSchema).parse(originalEvents);
      const pendingItems = z.array(planPendingItemSchema).parse(JSON.parse(row.pendingItems));
      const costs = parseStoredCosts(row.costs, originalEvents);
      const gaps = planEveningReturnGaps({ events: originalEvents, pendingItems }, current.requestSnapshot);
      if (!gaps.length) return { outcome: "unchanged" as const, plan: current, addedEvents: [] as PlanEvent[] };
      if (originalEvents.length + gaps.length > 64) throw new PlanValidationError("日程节点已达上限，请整理后再补全酒店休息安排。");
      const highestOrder = Math.max(0, ...originalEvents.map((event) => event.order ?? 0));
      const addedEvents = gaps.map(({ dayNumber, stay, after }, index) => {
        const start = planEventEnd(after);
        if (formatPlanDate(start) !== stay.date) throw new PlanValidationError(`第 ${dayNumber} 天的游览已跨午夜，请手动安排回酒店时间。`);
        const end = new Date(start.getTime() + 30 * 60_000);
        const localTime = (date: Date) => new Date(date.getTime() + 8 * 3600_000).toISOString().slice(11, 16);
        const locationName = (stay.locationName ?? stay.title).slice(0, 160);
        const id = `hotel-return-${crypto.createHash("sha256").update(`${trip.id}:${stay.id}`).digest("hex").slice(0, 24)}`;
        if (originalEvents.some((event) => event.id === id)) throw new PlanConflictError("酒店休息节点已被编辑，请手动核对现有安排。");
        return planEventSchema.parse({
          id, dayNumber, date: stay.date, endDate: formatPlanDate(end),
          startTime: localTime(start), endTime: localTime(end), type: "rest",
          title: `返回酒店休息 · ${locationName}`, locationName,
          latitude: stay.latitude, longitude: stay.longitude, coordinateSystem: stay.coordinateSystem,
          placeId: stay.placeId, order: highestOrder + index + 1,
          status: "suggested", locked: false, suggestedDurationSeconds: 1800,
          costDraftCents: 0, costStatus: "estimated",
          note: "当天游览结束后，返回已安排的住宿休息。回店时段为建议，可按酒店位置调整；住宿费用沿用当晚已有预算，此节点不重复计费。",
        });
      });
      const events = sortPlanEvents([...originalEvents, ...addedEvents]);
      await assertExecutionPreserved(transaction, trip.id, originalEvents, events, input.expectedExecutionRevision);
      const validation = validationWithTickets(validatePlan({ events, pendingItems }, current.requestSnapshot, costs, current.validationResults.scope), current.tickets, events);
      const errors = [...validation.errors, ...validatePlanCosts(costs, events)];
      if (errors.length) throw new PlanValidationError(errors[0]);
      validatePlaceReferences(events, current.places);
      const validationResults: PlanValidationResults = {
        ...validation,
        warnings: [...new Set([...current.validationResults.warnings, ...validation.warnings])],
      };
      validationResults.status = planValidationStatus(validationResults.errors, validationResults.warnings);
      if (input.dryRun) return { outcome: "preview" as const, plan: current, addedEvents };
      const created = await transaction.planVersion.create({ data: {
        tripId: trip.id, versionNumber: row.versionNumber + 1,
        requestRevision: row.requestRevision, requestSnapshot: row.requestSnapshot,
        events: JSON.stringify(events), costs: row.costs, places: row.places,
        routeLegs: row.routeLegs, tickets: row.tickets, pendingItems: row.pendingItems,
        validationResults: JSON.stringify(validationResults), requirementUpToDate: row.requirementUpToDate,
      } });
      await copyEvidenceFacts(transaction, row.id, created.id, { events: originalEvents, costs }, { events, costs });
      await transaction.trip.update({ where: { id: trip.id }, data: {
        currentPlanVersionId: created.id,
        status: !row.requirementUpToDate ? "plan_needs_update" : validationResults.status === "valid" ? "planned" : "plan_needs_review",
      } });
      const saved = serializePlan({ ...created, trip: { currentPlanVersionId: created.id } });
      await syncPlanChecklist(transaction, saved);
      return { outcome: "repaired" as const, plan: saved, addedEvents };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new PlanConflictError("当前计划已变化，酒店休息补全未提交；请重新读取。");
    }
    throw error;
  }
});

export const savePlanEventEdit = businessOperation(async function savePlanEventEdit(input: {
  tripId: string;
  expectedPlanVersion: number; expectedEditRevision?: number;
  edit: PlanEventEditInput;
  abortSignal?: AbortSignal;
}) {
  const prisma = await getPrismaClient();
  try {
    assertPlanMutationActive(input.abortSignal);
    const capture = await capturePlanRouteState(input.tripId, input.expectedPlanVersion, input.expectedEditRevision);
    const source = capture.plan;
    if (source.tickets.some((ticket) => isActiveTicket(ticket) && ticket.eventId === input.edit.eventId)) {
      throw new PlanConflictError("这项交通受当前有效票约束，请通过票面入口记录真实退票或替换；不能直接解锁或改动票面时刻。");
    }
    const unchanged = !planEventEditHasChanges(source, input.edit);
    if (unchanged) return await businessTransaction(prisma, async transaction => {
      const row = await transaction.planVersion.findUnique({ where: { id: source.id }, include: { ...planEditInclude, trip: { select: { currentPlanVersionId: true } } } });
      if (!row || row.trip.currentPlanVersionId !== source.id) throw new PlanConflictError();
      const current = serializePlan(row);
      assertPlanEditRevision(current, input.expectedEditRevision);
      assertPlanMutationBasis(current, capture.inputFingerprint);
      await assertExecutionPreserved(transaction, source.tripId, current.events, current.events, capture.expectedExecutionRevision);
      assertPlanMutationActive(input.abortSignal);
      return { ...current, mutationStatus: "unchanged" as const };
    });
    const content = preparePlanForStorage(applyPlanEventEdit(source, input.edit));
    const initialCosts = source.costs.filter((cost) => !input.edit.remove || cost.linkedEventId !== input.edit.eventId || hasProtectedCostFact(cost))
      .map((cost) => input.edit.remove && cost.linkedEventId === input.edit.eventId ? { ...cost, eventRemoved: true } : cost);
    const initialValidation = validatePlan(content, source.requestSnapshot, initialCosts, source.validationResults.scope);
    if (initialValidation.errors.length) throw new PlanValidationError(initialValidation.errors[0]);
    const prepared = await preparePlanRouteChange(source, { ...source, ...content, costs: initialCosts }, { signal: input.abortSignal });
    return await businessTransaction(prisma, async (transaction) => {
      assertPlanMutationActive(input.abortSignal);
      const row = await transaction.planVersion.findUnique({
        where: {
          tripId_versionNumber: {
            tripId: input.tripId,
            versionNumber: input.expectedPlanVersion,
          },
        },
        include: { ...planEditInclude, trip: { select: { currentPlanVersionId: true } } },
      });
      if (!row) {
        throw new PlanNotFoundError();
      }
      if (row.trip.currentPlanVersionId !== row.id) {
        throw new PlanConflictError("只能编辑当前计划版本；历史版本保持只读。");
      }

      const currentPlan = serializePlan(row);
      assertPlanEditRevision(currentPlan, input.expectedEditRevision);
      assertPlanMutationBasis(currentPlan, capture.inputFingerprint);
      if (currentPlan.tickets.some((ticket) => isActiveTicket(ticket) && ticket.eventId === input.edit.eventId)) {
        throw new PlanConflictError("这项交通受当前有效票约束，请通过票面入口记录真实退票或替换；不能直接解锁或改动票面时刻。");
      }
      const sourcePlan: PlanContent = {
        events: currentPlan.events,
        pendingItems: currentPlan.pendingItems,
      };
      if (!planEventEditHasChanges(sourcePlan, input.edit)) {
        throw new PlanValidationError("本次没有需要保存的修改。");
      }

      const editedPlan = { events: prepared.events, pendingItems: prepared.pendingItems };
      await assertExecutionPreserved(transaction, row.tripId, currentPlan.events, editedPlan.events, capture.expectedExecutionRevision);
      const editedRoutes = prepared.routeLegs, editedCosts = prepared.costs;
      const costErrors = validatePlanCosts(editedCosts, editedPlan.events);
      if (costErrors.length > 0) {
        throw new PlanValidationError(costErrors[0]);
      }
      const validationResults = validationWithTickets(validatePlan(
        editedPlan,
        currentPlan.requestSnapshot,
        editedCosts,
        currentPlan.validationResults.scope,
      ), currentPlan.tickets, editedPlan.events);
      if (validationResults.errors.length > 0) {
        throw new PlanValidationError(validationResults.errors[0]);
      }
      validationResults.warnings = [...new Set([...validationResults.warnings, ...prepared.routeImpact.warnings])];
      validationResults.status = planValidationStatus(validationResults.errors, validationResults.warnings);
      if (input.edit.releaseProtection) {
        const released = currentPlan.events.find(event => event.id === input.edit.eventId)!;
        validationResults.protectionReleases = [{ eventId: released.id, sourceContentVersionId: currentPlan.id,
          sourceEditRevision: currentPlan.editRevision, at: new Date().toISOString(), reason: "user_release_and_edit",
          previousLocked: released.locked ?? false, previousStatus: released.status ?? "suggested", removed: input.edit.remove }];
      }
      assertPlanMutationActive(input.abortSignal);
      const beforeEvent = currentPlan.events.find(event => event.id === input.edit.eventId)!;
      const afterEvent = editedPlan.events.find(event => event.id === input.edit.eventId);
      const lightEdit = !input.edit.remove && !input.edit.releaseProtection && afterEvent &&
        JSON.stringify([beforeEvent.exposure, beforeEvent.exposureSource, beforeEvent.effort]) === JSON.stringify([afterEvent.exposure, afterEvent.exposureSource, afterEvent.effort]) &&
        beforeEvent.startTime === afterEvent.startTime && planEventEnd(beforeEvent).getTime() === planEventEnd(afterEvent).getTime() &&
        (beforeEvent.status ?? "suggested") === (afterEvent.status ?? "suggested");
      if (lightEdit) {
        // Start from the raw persisted anchor. Read-time compatibility projections
        // must never rewrite costs, routes or old fields through a note edit.
        const beforeSnapshot = currentRevisionSnapshot(row);
        const snapshot = { ...beforeSnapshot, events: beforeSnapshot.events.map(event => event.id === afterEvent.id ?
          { ...event, note: afterEvent.note ?? null, locked: afterEvent.locked ?? false } : event), validationResults };
        const noteChanged = (beforeEvent.note ?? null) !== (afterEvent.note ?? null);
        const lockChanged = (beforeEvent.locked ?? false) !== (afterEvent.locked ?? false);
        const operation = noteChanged && lockChanged ? "note_and_lock" : noteChanged ? "note" : afterEvent.locked ? "lock" : "unlock";
        const revision = await transaction.planEditRevision.create({ data: {
          planVersionId: row.id, revision: currentPlan.editRevision + 1, schemaVersion: 1, operation,
          requestIdentity: crypto.randomUUID(), beforeSnapshot: JSON.stringify(beforeSnapshot), snapshot: JSON.stringify(snapshot),
          beforeFingerprint: revisionSnapshotFingerprint(beforeSnapshot), afterFingerprint: revisionSnapshotFingerprint(snapshot),
        } });
        const result = { ...serializePlan({ ...row, editRevisions: [revision, ...row.editRevisions] }), mutationStatus: "changed" as const };
        await syncPlanChecklist(transaction, result);
        assertPlanMutationActive(input.abortSignal);
        return result;
      }
      const created = await transaction.planVersion.create({
        data: {
          tripId: row.tripId,
          versionNumber: row.versionNumber + 1,
          requestRevision: row.requestRevision,
          requestSnapshot: row.requestSnapshot,
          events: JSON.stringify(editedPlan.events),
          costs: JSON.stringify(editedCosts),
          places: JSON.stringify(currentPlan.places.filter((place) => editedPlan.events.some((event) => event.placeId === place.id))),
          routeLegs: JSON.stringify(editedRoutes),
          tickets: JSON.stringify(currentPlan.tickets),
          pendingItems: JSON.stringify(editedPlan.pendingItems),
          validationResults: JSON.stringify(validationResults),
          requirementUpToDate: row.requirementUpToDate,
        },
      });

      await copyEvidenceFacts(
        transaction,
        row.id,
        created.id,
        currentPlan,
        { events: editedPlan.events, costs: editedCosts },
      );

      await transaction.trip.update({
        where: { id: row.tripId },
        data: {
          currentPlanVersionId: created.id,
          status: !row.requirementUpToDate
            ? "plan_needs_update"
            : planValidationStatus(validationResults.errors, validationResults.warnings) !== "valid"
              ? "plan_needs_review"
              : "planned",
        },
      });

      const saved = await transaction.planVersion.findUnique({
        where: { id: created.id },
        include: { ...planEditInclude, trip: { select: { currentPlanVersionId: true } } },
      });
      if (!saved) {
        throw new PlanConflictError();
      }
      const result = { ...serializePlan(saved), mutationStatus: "changed" as const };
      await syncPlanChecklist(transaction, result);
      assertPlanMutationActive(input.abortSignal);
      return result;
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      ["P2002", "P2034", "P2028"].includes(error.code)
    ) {
      throw new PlanConflictError(
        "当前计划版本已经变化，本次编辑不能提交，请刷新后重试。",
      );
    }
    if (
      error instanceof PlanEventLockedError ||
      error instanceof PlanEventFixedError
    ) {
      throw new PlanConflictError(error.message);
    }
    if (error instanceof PlanEventEditValidationError) throw new PlanValidationError(error.message);
    throw error;
  }
});

export const savePlanCostEdit = businessOperation(async function savePlanCostEdit(input: {
  tripId: string;
  expectedPlanVersion: number; expectedEditRevision?: number;
  edit: PlanCostEditInput;
}) {
  const prisma = await getPrismaClient();
  try {
    return await businessTransaction(prisma, async (transaction) => {
      const row = await transaction.planVersion.findUnique({
        where: {
          tripId_versionNumber: {
            tripId: input.tripId,
            versionNumber: input.expectedPlanVersion,
          },
        },
        include: { ...planEditInclude, trip: { select: { currentPlanVersionId: true } } },
      });
      if (!row) {
        throw new PlanNotFoundError();
      }
      if (row.trip.currentPlanVersionId !== row.id) {
        throw new PlanConflictError("只能编辑当前计划版本；历史版本保持只读。");
      }

      const currentPlan = serializePlan(row);
      assertPlanEditRevision(currentPlan, input.expectedEditRevision);
      let editedCosts: PlanCostItem[];
      const editedCost = currentPlan.costs.find((cost) => cost.id === input.edit.costId);
      if (editedCost && currentPlan.events.find((event) => event.id === editedCost.linkedEventId)?.accommodationSelection && input.edit.nightCount !== undefined && input.edit.nightCount !== 1) throw new PlanValidationError("已关联入住的住宿费用每行仅计一晚；日期和房数请在住宿推荐修改。");
      try {
        editedCosts = applyPlanCostEdit(currentPlan.costs, input.edit, currentPlan.events, currentPlan.requestSnapshot);
      } catch (error) {
        if (error instanceof CostEditValidationError) {
          throw new PlanValidationError(error.message);
        }
        throw error;
      }
      if (businessEqual(editedCosts, currentPlan.costs)) return { ...currentPlan, mutationStatus: "unchanged" as const };
      const costErrors = validatePlanCosts(
        editedCosts,
        currentPlan.events,
      );
      if (costErrors.length > 0) {
        throw new PlanValidationError(costErrors[0]);
      }

      const sourcePlan: PlanContent = preparePlanForStorage({
        events: currentPlan.events,
        pendingItems: currentPlan.pendingItems,
      });
      const validationResults = validationWithTickets(validatePlan(
        sourcePlan,
        currentPlan.requestSnapshot,
        editedCosts,
        currentPlan.validationResults.scope,
      ), currentPlan.tickets, sourcePlan.events);
      // A ticket can reveal an existing timing conflict. Money already paid
      // or refunded remains recordable while that schedule is being repaired.

      const created = await transaction.planVersion.create({
        data: {
          tripId: row.tripId,
          versionNumber: row.versionNumber + 1,
          requestRevision: row.requestRevision,
          requestSnapshot: row.requestSnapshot,
          events: JSON.stringify(sourcePlan.events),
          costs: JSON.stringify(editedCosts),
          places: JSON.stringify(currentPlan.places),
          routeLegs: JSON.stringify(currentPlan.routeLegs),
          tickets: JSON.stringify(currentPlan.tickets),
          pendingItems: row.pendingItems,
          validationResults: JSON.stringify(validationResults),
          requirementUpToDate: row.requirementUpToDate,
        },
      });

      await copyEvidenceFacts(
        transaction,
        row.id,
        created.id,
        currentPlan,
        { events: sourcePlan.events, costs: editedCosts },
      );

      await transaction.trip.update({
        where: { id: row.tripId },
        data: {
          currentPlanVersionId: created.id,
          status: !row.requirementUpToDate
            ? "plan_needs_update"
            : planValidationStatus(validationResults.errors, validationResults.warnings) !== "valid"
              ? "plan_needs_review"
              : "planned",
        },
      });

      const saved = await transaction.planVersion.findUnique({
        where: { id: created.id },
        include: { ...planEditInclude, trip: { select: { currentPlanVersionId: true } } },
      });
      if (!saved) {
        throw new PlanConflictError();
      }
      const result = { ...serializePlan(saved), mutationStatus: "changed" as const };
      await syncPlanChecklist(transaction, result);
      return result;
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      throw new PlanConflictError(
        "当前计划版本已经变化，本次费用修改不能提交，请刷新后重试。",
      );
    }
    throw error;
  }
});

type PlanPlaceEditInput = {
  tripId: string; expectedPlanVersion: number; expectedEditRevision?: number; eventId: string;
  candidate: PlaceCandidate | null; precision: Place["precision"];
  resolution?: "source_resolved" | "user_confirmed"; abortSignal?: AbortSignal;
};

function preparePlaceChange(current: PlanVersionRecord, input: PlanPlaceEditInput) {
      const event = current.events.find((item) => item.id === input.eventId);
      if (!event) throw new PlanValidationError("没有找到对应日程。");
      if (event.accommodationSelection) throw new PlanConflictError("此住宿已关联入住资料，请从住宿推荐确认酒店或区域，以便一起重算费用和交通。");
      if (event.locked || event.status === "confirmed") throw new PlanConflictError("这项安排已锁定或确认，请先在时间轴解除后再修改地点。");
      const candidate = input.candidate;
      const precision = input.precision;
      if (candidate && isAreaCandidate(candidate) && precision !== "area_reference") throw new PlanValidationError("区域类地点只能保存为区域参考点。");
      let place = candidate ? placeSchema.parse({ ...candidate,
        id: placeIdentity(candidate, precision), precision, confirmation: input.resolution ?? "user_confirmed",
        confirmedAt: input.resolution === "source_resolved" ? null : new Date().toISOString(), source: candidate.provider === "amap" ? "高德地图地点搜索" : "OpenStreetMap / Nominatim",
      }) : null;
      const previousPlace = current.places.find((item) => item.id === event.placeId);
      if (input.resolution === "source_resolved" && previousPlace?.confirmation === "user_confirmed") throw new PlanValidationError("已确认地点不能由来源解析覆盖，请明确核对并确认新的地点。");
      const existingPlace = current.places.find((item) => item.id === place?.id);
      if (place && existingPlace) {
        const identityFields = ["name", "city", "district", "longitude", "latitude", "coordinateSystem", "branchName", "entranceName"] as const;
        if (identityFields.some((field) => existingPlace[field] !== place![field])) throw new PlanConflictError("同一来源地点的名称、入口或坐标发生变化，不能覆盖其他安排共享的地点，请重新核对来源。");
        if (existingPlace.confirmation === "user_confirmed" || place.confirmation === "source_resolved") place = existingPlace;
        else {
          const otherVisits = current.events.filter((item) => item.id !== event.id && item.placeId === existingPlace.id);
          if (otherVisits.some((item) => item.date !== event.date || item.locked || item.status === "confirmed" || item.ticketManaged || item.accommodationSelection)) {
            throw new PlanConflictError("此来源地点还被其他日期或受保护安排引用，不能一起改写其确认状态。");
          }
          place = { ...existingPlace, confirmation: "user_confirmed", confirmedAt: new Date().toISOString() };
        }
      }
      if ((event.placeId ?? null) === (place?.id ?? null) && previousPlace?.confirmation === place?.confirmation) throw new PlanValidationError("这项安排的地点没有变化。");
      const reusableEvents = current.events.map((item) => item.id !== event.id && current.costs.some((cost) =>
        (cost.linkedEventId === item.id || cost.generation?.input.coverage.eventIds.includes(item.id)) && hasProtectedCostFact(cost)) ? { ...item, locked: true } : item);
      const events = synchronizeConfirmedPlace(reusableEvents, event, place).map((item, index) =>
        reusableEvents[index] !== current.events[index] ? current.events[index] :
          (item.placeId ?? null) !== (current.events[index].placeId ?? null) &&
          (current.events[index].placeId || item.locationName !== current.events[index].locationName)
            ? { ...item, ...invalidateActivityConditions() } : item);
      const places = current.places.filter((item) => events.some((event) => event.placeId === item.id));
      const existingPlaceIndex = places.findIndex((item) => item.id === place?.id);
      if (place && existingPlaceIndex < 0) places.push(place);
      else if (place && existingPlaceIndex >= 0) places[existingPlaceIndex] = place;
      validatePlaceReferences(events, places);
  return { ...current, events, places };
}

export const savePlanPlaceEdit = businessOperation(async function savePlanPlaceEdit(input: PlanPlaceEditInput) {
  const prisma = await getPrismaClient();
  try {
    assertPlanMutationActive(input.abortSignal);
    const capture = await capturePlanRouteState(input.tripId, input.expectedPlanVersion, input.expectedEditRevision);
    const proposed = preparePlaceChange(capture.plan, input);
    const prepared = await preparePlanRouteChange(capture.plan, proposed, { signal: input.abortSignal });
    return await businessTransaction(prisma, async (transaction) => {
      if (input.abortSignal?.aborted) throw new PlanConflictError("本次定位已取消。");
      const row = await transaction.planVersion.findUnique({
        where: { tripId_versionNumber: { tripId: input.tripId, versionNumber: input.expectedPlanVersion } },
        include: { ...planEditInclude, trip: { select: { currentPlanVersionId: true } } },
      });
      if (!row) throw new PlanNotFoundError();
      if (row.trip.currentPlanVersionId !== row.id) throw new PlanConflictError("计划版本已变化，请刷新后重新搜索；历史版本保持只读。");
      const current = serializePlan(row);
      assertPlanEditRevision(current, input.expectedEditRevision);
      assertPlanMutationBasis(current, capture.inputFingerprint);
      const { events, places, routeLegs, costs } = prepared;
      await assertExecutionPreserved(transaction, row.tripId, current.events, events, capture.expectedExecutionRevision);
      const costErrors = validatePlanCosts(costs, events);
      if (costErrors.length > 0) throw new PlanValidationError(costErrors[0]);
      const validationResults = validationWithTickets(
        validatePlan({ events, pendingItems: current.pendingItems }, current.requestSnapshot, costs, current.validationResults.scope),
        current.tickets,
        events,
      );
      if (validationResults.errors.length > 0) throw new PlanValidationError(validationResults.errors[0]);
      validationResults.warnings = [...new Set([...validationResults.warnings, ...prepared.routeImpact.warnings])];
      validationResults.status = planValidationStatus(validationResults.errors, validationResults.warnings);
      assertPlanMutationActive(input.abortSignal);
      const created = await transaction.planVersion.create({ data: {
        tripId: row.tripId, versionNumber: row.versionNumber + 1,
        requestRevision: row.requestRevision, requestSnapshot: row.requestSnapshot,
        events: JSON.stringify(events), places: JSON.stringify(places), costs: JSON.stringify(costs),
        routeLegs: JSON.stringify(routeLegs),
        tickets: JSON.stringify(current.tickets),
        pendingItems: row.pendingItems, validationResults: JSON.stringify(validationResults),
        requirementUpToDate: row.requirementUpToDate,
      } });
      await copyEvidenceFacts(transaction, row.id, created.id, current, { events, costs });
      if (input.abortSignal?.aborted) throw new PlanConflictError("本次定位已取消。");
      await transaction.trip.update({ where: { id: row.tripId }, data: {
        currentPlanVersionId: created.id,
        status: !row.requirementUpToDate ? "plan_needs_update" : planValidationStatus(validationResults.errors, validationResults.warnings) !== "valid" ? "plan_needs_review" : "planned",
      } });
      const saved = await transaction.planVersion.findUnique({ where: { id: created.id }, include: { ...planEditInclude, trip: { select: { currentPlanVersionId: true } } } });
      if (!saved) throw new PlanConflictError();
      const result = { ...serializePlan(saved), mutationStatus: "changed" as const };
      await syncPlanChecklist(transaction, result);
      if (input.abortSignal?.aborted) throw new PlanConflictError("本次定位已取消。");
      return result;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new PlanConflictError("计划已变化，请刷新后重试。");
    throw error;
  }
});

function routeCostId(fromEventId: string, toEventId: string) {
  return `route-${crypto.createHash("sha256").update(`${fromEventId}\n${toEventId}`).digest("hex").slice(0, 24)}`;
}

function safeCityRouteOrigins(routeLegs: RouteLeg[], events: PlanEvent[], originalCosts: PlanCostItem[], isCurrent: boolean) {
  let costs = originalCosts;
  const routeWarnings: string[] = [];
  const routes = routeLegs.map((route) => {
    const from = events.find((event) => event.id === route.fromEventId);
    const issue = cityRouteOriginIssue(from);
    if (!issue || !from) return route;
    const warning = `${isCurrent ? "原路线起点不适用" : "历史路线起点不适用，仅保留历史费用记录"}：${from.title}。${issue}`;
    routeWarnings.push(warning);
    const id = routeCostId(route.fromEventId, route.toEventId);
    if (isCurrent) costs = costs.map((cost) => cost.id === id && !hasProtectedCostFact(cost) ? {
      ...cost, unitAmountCents: null, unitAmountMaxCents: null, certainty: "pending_confirmation" as const,
      note: "原路线使用了主交通的出发站作为到站后起点，费用需重新核对。",
    } : cost);
    return { ...invalidateRouteReference(route, route.date, route.departureTime),
      scheduleBasis: warning, conflict: issue };
  });
  return { routeLegs: routes, costs, routeWarnings };
}

function safeStoredRouteCoverage(routeLegs: RouteLeg[], events: PlanEvent[], places: Place[], storedCosts: PlanCostItem[], isCurrent: boolean) {
  let costs = storedCosts;
  const warnings: string[] = [];
  const routes = routeLegs.map((route) => {
    const coverage = routeTransportCoverage(events, route.fromEventId, route.toEventId, route.date);
    if (coverage && routeCoverageMatches(route, events) && (!route.inputFingerprint || route.inputFingerprint === routeInputFingerprint({ events, places }, route))) return route;
    const warning = "旧路线未能证明覆盖完整相邻行程，原路径与耗时不再适用；交通费用待核对。";
    warnings.push(warning);
    if (isCurrent) {
      const routeCost = routeCostId(route.fromEventId, route.toEventId);
      costs = costs.map((cost) => cost.id === routeCost && !hasProtectedCostFact(cost)
        ? { ...cost, unitAmountCents: null, unitAmountMaxCents: null, certainty: "pending_confirmation" as const, note: warning } : cost);
      const ordered = routeDayEvents(events, route.date), from = ordered.findIndex((event) => event.id === route.fromEventId), to = ordered.findIndex((event) => event.id === route.toEventId);
      const possiblyOmitted = new Set([...(route.transportEventIds ?? []), ...(from >= 0 && to > from ? ordered.slice(from, to + 1).filter((event) => event.type === "local_transport").map((event) => event.id) : [])]);
      for (const event of events.filter((event) => possiblyOmitted.has(event.id) && event.type === "local_transport")) {
        if (costs.some((cost) => cost.linkedEventId === event.id || cost.generation?.input.coverage.eventIds.includes(event.id))) continue;
        costs = [...costs, { ...derivePlanCosts([event])[0], unitAmountCents: null, unitAmountMaxCents: null,
          certainty: "pending_confirmation" as const, note: warning }];
      }
    }
    return { ...invalidateRouteReference(route, route.date, route.departureTime), applicability: "unproven" as const, sourceStatus: "unknown" as const, scheduleBasis: warning };
  });
  return { routeLegs: routes, costs, warnings };
}

function routeTransportEventIds(route: RouteLeg, events: PlanEvent[]) {
  return routeTransportCoverage(events, route.fromEventId, route.toEventId, route.date)?.transportEventIds ?? [];
}

function preserveRouteFinancialReferences(route: RouteLeg, previousRoutes: RouteLeg[], previousEvents: PlanEvent[], costs: PlanCostItem[]): RouteLeg {
  const prior = previousRoutes.find(item => item.fromEventId === route.fromEventId && item.toEventId === route.toEventId && item.date === route.date);
  // Only a proven old adjacency may carry its protected payment references.
  // These exact cost IDs do not authorize replacing any current draft estimate.
  const covered = prior && routeCoverageMatches(prior, previousEvents) ? new Set(routeTransportEventIds(prior, previousEvents)) : new Set<string>();
  const ids = prior && routeCoverageMatches(prior, previousEvents) ? costs.filter(cost => !cost.id.startsWith("route-") && hasProtectedCostFact(cost) &&
    (prior.protectedCostIds?.includes(cost.id) || covered.has(cost.linkedEventId) ||
      cost.category === "local_transport" && cost.generation?.input.coverage.eventIds.some(id => covered.has(id)))).map(cost => cost.id) : [];
  const { protectedCostIds: ignored, ...current } = route;
  void ignored;
  return ids.length ? { ...current, protectedCostIds: [...new Set(ids)] } : current;
}

function protectedRouteCostNote(cost: PlanCostItem, route: RouteLeg, possibleDuplicate = false) {
  const unit = route.manualReference?.fareBasis === "total" ? "one_time" : routeCostPricingUnit(route.mode);
  if (!possibleDuplicate && cost.unit === unit && cost.unitAmountCents === route.cost.minCents &&
    (cost.unitAmountMaxCents ?? cost.unitAmountCents) === (route.cost.maxCents ?? route.cost.minCents)) return cost;
  const reference = route.status === "unavailable" ? "无可用路线" :
    `${formatMoneyRange(route.cost.minCents, route.cost.maxCents)}${unit === "per_person" ? "/人（全程含换乘）" : "/全程"}`;
  return {
    ...cost,
    note: `${(cost.note ?? "").replace(/；(?:路线参考核对：|该段另有已确认).*$/, "").slice(0, 100)}；路线参考核对：${reference}；${possibleDuplicate ? "该段另有确认或付款记录，可能重复；" : ""}原确认或付款金额保留，请核对差额及计价口径。`.slice(0, 240),
  };
}

export function applyRouteCost(route: RouteLeg, events: PlanEvent[], costs: PlanCostItem[], tickets: Ticket[] = [], places: Place[] = []): PlanCostItem[] {
  const coverage = routeTransportCoverage(events, route.fromEventId, route.toEventId, route.date);
  // A direct alternative cannot pay for a skipped visit or its transfers.
  if (!coverage || !routeCoverageMatches(route, events)) return costs;
  const id = routeCostId(route.fromEventId, route.toEventId);
  const existing = costs.find((cost) => cost.id === id);
  const currentTransportIds = new Set(routeTransportEventIds(route, events));
  // Historical protected costs prevent double charging after a transport moves.
  // Current coverage alone controls replacement of unconfirmed estimates.
  const relatedCosts = costs.filter((cost) => !cost.id.startsWith("route-") &&
    ((cost.transferSide === "access" && cost.linkedEventId === route.toEventId && tickets.some(ticket =>
      isActiveTicket(ticket) && ticket.eventId === route.toEventId && cost.id === ticketTransferCostId(ticket, "access") &&
      routeMatchesTicketOrigin({ events, places, tickets }, ticket, route.fromEventId, route.date))) ||
      currentTransportIds.has(cost.linkedEventId) || hasProtectedCostFact(cost) && route.protectedCostIds?.includes(cost.id) ||
      cost.category === "local_transport" && cost.generation?.input.coverage.eventIds.some((eventId) => currentTransportIds.has(eventId))));
  const partialCoverage = relatedCosts.filter((cost) => !hasProtectedCostFact(cost) && cost.generation &&
    cost.generation.input.coverage.eventIds.some((eventId) => !currentTransportIds.has(eventId)));
  // An indivisible structured estimate spanning other legs is not a fare for
  // this route. Keep that estimate once until the user separates its scope.
  if (partialCoverage.length) return costs.filter(cost => cost.id !== id || hasProtectedCostFact(cost));
  const transportCosts = relatedCosts.filter((cost) => !partialCoverage.includes(cost));
  if (!existing && route.durationSeconds === null && transportCosts.some((cost) => !hasProtectedCostFact(cost))) return costs;
  const protectedTransport = transportCosts.filter(hasProtectedCostFact);
  const draftIds = new Set(transportCosts.filter((cost) => !hasProtectedCostFact(cost)).map((cost) => cost.id));
  if (existing && hasProtectedCostFact(existing)) {
    return costs.filter((cost) => !draftIds.has(cost.id)).map((cost) => cost.id === id
      ? protectedRouteCostNote(cost, route, protectedTransport.length > 0) : cost);
  }
  const base = costs.filter((cost) => cost.id !== id && !draftIds.has(cost.id)).map((cost) =>
    protectedTransport.some((fact) => fact.id === cost.id) ? protectedRouteCostNote(cost, route) : cost,
  );
  const unresolvedRemainder = partialCoverage.length > 0 || protectedTransport.length > 0 && events.some((event) =>
    currentTransportIds.has(event.id) && !protectedTransport.some((cost) => cost.linkedEventId === event.id || cost.generation?.input.coverage.eventIds.includes(event.id)),
  );
  if (protectedTransport.length > 0 && !unresolvedRemainder) return base;
  if (!unresolvedRemainder && route.mode === "walking" && route.durationSeconds !== null && route.cost.minCents === 0 && route.status !== "unavailable") return base;

  // The route fare is a whole-journey price, even if it includes several
  // transfers. Replace all pure estimates once and use the route's unit.
  // Partial paid records cannot safely be subtracted from that price, so the
  // unconfirmed remainder stays unknown instead of counting the full fare twice.
  const amountKnown = !unresolvedRemainder && route.cost.minCents !== null;
  return [...base, planCostItemSchema.parse({
    id,
    linkedEventId: route.toEventId,
    category: "local_transport",
    currency: "CNY",
    unit: route.manualReference?.fareBasis === "total" ? "one_time" : routeCostPricingUnit(route.mode),
    unitAmountCents: unresolvedRemainder ? null : route.cost.minCents,
    unitAmountMaxCents: unresolvedRemainder ? null : route.cost.maxCents,
    quantity: null,
    certainty: amountKnown && route.status !== "pending_confirmation" ? "estimated" : "pending_confirmation",
    paymentStatus: "not_paid",
    source: "ai_draft",
    eventRemoved: false,
    note: unresolvedRemainder
      ? "该段已有部分确认或付款记录；全程参考票价不能再次全部计入，剩余费用需核对。"
      : `${routeModeLabels[route.mode]}：${route.cost.basis}；该路段全程票价只计一次，包含关联交通及换乘。`.slice(0, 240),
  })];
}

function adjacentRoutePair(events: PlanEvent[], fromEventId: string, toEventId: string) {
  return isRoutePair(events, fromEventId, toEventId);
}

function routeRelevantEventChanged(before: PlanEvent | undefined, after: PlanEvent, endpoint: "from" | "to") {
  return !before || before.date !== after.date ||
    (endpoint === "from" ? planEventEnd(before).getTime() !== planEventEnd(after).getTime() : before.startTime !== after.startTime) ||
    before.placeId !== after.placeId || before.locationName !== after.locationName || before.type !== after.type;
}

function routeTransportChanged(before: PlanEvent | undefined, after: PlanEvent | undefined) {
  return !before || !after || before.date !== after.date || before.startTime !== after.startTime ||
    planEventEnd(before).getTime() !== planEventEnd(after).getTime() || before.type !== after.type ||
    before.placeId !== after.placeId || before.locationName !== after.locationName;
}

function restoreReleasedTransportCosts(
  previousRoutes: RouteLeg[], currentRoutes: RouteLeg[], events: PlanEvent[],
  costs: PlanCostItem[], previousEvents = events, snapshot?: RequestSnapshot,
) {
  const previouslyCovered = new Set(previousRoutes.flatMap((route) => route.transportEventIds ?? routeTransportEventIds(route, previousEvents)));
  const currentlyCovered = new Set(currentRoutes.filter((route) => adjacentRoutePair(events, route.fromEventId, route.toEventId))
    .flatMap((route) => routeTransportEventIds(route, events)));
  const released = events.filter((event) => event.type === "local_transport" && previouslyCovered.has(event.id) &&
    !currentlyCovered.has(event.id) && !costs.some((cost) => !cost.id.startsWith("route-") && (cost.linkedEventId === event.id || cost.generation?.input.coverage.eventIds.includes(event.id))));
  if (!released.length) return costs;
  const estimates = snapshot ? deriveGeneratedPlanCosts(events, snapshot) : derivePlanCosts(events);
  const restored = estimates.filter(cost => released.some(event => cost.linkedEventId === event.id || cost.generation?.input.coverage.eventIds.includes(event.id)))
    .filter(cost => !costs.some(existing => existing.id === cost.id)).map((cost) => ({
      ...cost, unitAmountCents: null, unitAmountMaxCents: null, certainty: "pending_confirmation" as const,
      note: "原路线已不再覆盖这项交通安排，费用需重新确认。",
    }));
  return restored.length > 0 ? [...costs, ...restored] : costs;
}

export function updateRoutesAfterEventChange(routeLegs: RouteLeg[], events: PlanEvent[], originalCosts: PlanCostItem[], changedEventId: string, previousEvents?: PlanEvent[]) {
  let costs = originalCosts;
  const routes: RouteLeg[] = [];
  for (const leg of routeLegs) {
    const oldTransportIds = leg.transportEventIds ?? routeTransportEventIds(leg, previousEvents ?? events);
    const currentTransportIds = routeTransportEventIds(leg, events);
    const associated = preserveRouteFinancialReferences({ ...leg, coverage: routeTransportCoverage(events, leg.fromEventId, leg.toEventId, leg.date) ?? undefined, transportEventIds: currentTransportIds }, routeLegs, previousEvents ?? events, originalCosts);
    const from = events.find((event) => event.id === leg.fromEventId);
    const to = events.find((event) => event.id === leg.toEventId);
    if (!from || !to || !adjacentRoutePair(events, leg.fromEventId, leg.toEventId)) {
      const id = routeCostId(leg.fromEventId, leg.toEventId);
      costs = costs.filter((cost) => cost.id !== id || hasProtectedCostFact(cost))
        .map((cost) => cost.id === id ? { ...cost, note: `${(cost.note ?? "").slice(0, 170)}；原路线已不再适用，保留已确认或已支付金额，请在预算中核对。` } : cost);
      continue;
    }
    const changedEndpoint = changedEventId === from.id ? from : changedEventId === to.id ? to : undefined;
    const endpointChanged = changedEndpoint && (!previousEvents || routeRelevantEventChanged(previousEvents.find((event) => event.id === changedEndpoint.id), changedEndpoint, changedEndpoint.id === from.id ? "from" : "to"));
    const transportChanged = [...oldTransportIds, ...currentTransportIds].includes(changedEventId) && (
      oldTransportIds.includes(changedEventId) !== currentTransportIds.includes(changedEventId) ||
      routeTransportChanged(previousEvents?.find((event) => event.id === changedEventId), events.find((event) => event.id === changedEventId))
    );
    if (endpointChanged || transportChanged) {
      const departure = routeDayEvents(events, to.date).find((event) => event.id === from.id) ?? from;
      const invalidated = invalidateRouteReference(associated, departure.date, departure.endTime);
      routes.push(invalidated);
      costs = applyRouteCost(invalidated, events, costs);
    } else {
      routes.push(associated);
      costs = applyRouteCost(associated, events, costs);
    }
  }
  return { routeLegs: routes, costs: restoreReleasedTransportCosts(routeLegs, routes, events, costs, previousEvents ?? events) };
}

export const savePlanRouteEdit = businessOperation(async function savePlanRouteEdit(input: {
  tripId: string;
  expectedPlanVersion: number; expectedEditRevision?: number;
  expectedExecutionRevision?: number;
  expectedInputFingerprint?: string;
  route: RouteLeg;
  abortSignal?: AbortSignal;
}) {
  const prisma = await getPrismaClient();
  try {
    return await businessTransaction(prisma, async (transaction) => {
      if (input.abortSignal?.aborted) throw new PlanConflictError("本次路线查询已取消。");
      const row = await transaction.planVersion.findUnique({
        where: { tripId_versionNumber: { tripId: input.tripId, versionNumber: input.expectedPlanVersion } },
        include: { ...planEditInclude, trip: { select: { currentPlanVersionId: true } } },
      });
      if (!row) throw new PlanNotFoundError();
      if (row.trip.currentPlanVersionId !== row.id) throw new PlanConflictError("计划已变化，请刷新后重新查询路线；历史版本保持只读。");
      const current = serializePlan(row);
      assertPlanEditRevision(current, input.expectedEditRevision);
      if (input.expectedInputFingerprint !== undefined) assertPlanMutationBasis(current, input.expectedInputFingerprint);
      await assertExecutionPreserved(transaction, row.tripId, current.events, current.events, input.expectedExecutionRevision);
      const from = routeDayEvents(current.events, input.route.date).find((event) => event.id === input.route.fromEventId);
      const to = current.events.find((event) => event.id === input.route.toEventId);
      if (!from || !to) throw new PlanValidationError("路线关联的日程不存在，请刷新后重试。");
      const originIssue = cityRouteOriginIssue(from);
      if (originIssue) throw new PlanValidationError(originIssue);
      if (from.date !== input.route.date || to.date !== input.route.date) throw new PlanValidationError("城市路线只能连接同一天的两个地点。");
      if (!adjacentRoutePair(current.events, from.id, to.id)) throw new PlanValidationError("只能按日程顺序记录当天相邻两个已确认地点的路线。");
      if (planEventEnd(from).getTime() > Date.parse(`${input.route.date}T${input.route.departureTime}:00+08:00`)) throw new PlanValidationError("出发时刻不能早于上一项结束时间。");

      const route = preserveRouteFinancialReferences(bindRouteInputs({ ...input.route, transportEventIds: routeTransportEventIds(input.route, current.events), conflict: input.route.status === "unavailable" ? null : routeConflict({
        route: input.route,
        earliestDate: to.date,
        earliestStartTime: to.startTime,
      }) }, current), current.routeLegs, current.events, current.costs);
      const routeLegs = [
        ...current.routeLegs.filter((leg) => leg.fromEventId !== route.fromEventId || leg.toEventId !== route.toEventId),
        routeLegSchema.parse(route),
      ];
      const costs = restoreReleasedTransportCosts(current.routeLegs, routeLegs, current.events,
        applyRouteCost(routeLegSchema.parse(route), current.events, current.costs, current.tickets, current.places), current.events, current.requestSnapshot);
      const costErrors = validatePlanCosts(costs, current.events);
      if (costErrors.length > 0) throw new PlanValidationError(costErrors[0]);
      const validationResults = validationWithTickets(
        validatePlan({ events: current.events, pendingItems: current.pendingItems }, current.requestSnapshot, costs, current.validationResults.scope),
        current.tickets,
        current.events,
      );
      if (validationResults.errors.length > 0) throw new PlanValidationError(validationResults.errors[0]);

      const created = await transaction.planVersion.create({ data: {
        tripId: row.tripId,
        versionNumber: row.versionNumber + 1,
        requestRevision: row.requestRevision,
        requestSnapshot: row.requestSnapshot,
        events: JSON.stringify(current.events),
        costs: JSON.stringify(costs),
        places: row.places,
        routeLegs: JSON.stringify(routeLegs),
        tickets: JSON.stringify(current.tickets),
        pendingItems: row.pendingItems,
        validationResults: JSON.stringify(validationResults),
        requirementUpToDate: row.requirementUpToDate,
      } });
      if (input.abortSignal?.aborted) throw new PlanConflictError("本次路线查询已取消。");
      await copyEvidenceFacts(transaction, row.id, created.id, current, { events: current.events, costs });
      await transaction.trip.update({ where: { id: row.tripId }, data: {
        currentPlanVersionId: created.id,
        status: !row.requirementUpToDate ? "plan_needs_update" : planValidationStatus(validationResults.errors, validationResults.warnings) !== "valid" ? "plan_needs_review" : "planned",
      } });
      const saved = await transaction.planVersion.findUnique({ where: { id: created.id }, include: { ...planEditInclude, trip: { select: { currentPlanVersionId: true } } } });
      if (!saved) throw new PlanConflictError();
      const result = { ...serializePlan(saved), mutationStatus: "changed" as const };
      await syncPlanChecklist(transaction, result);
      assertPlanMutationActive(input.abortSignal);
      return result;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw new PlanConflictError("计划已变化，请刷新后重试。");
    throw error;
  }
});

// Shared short transaction for a reviewed venue choice. External reads finish
// before this commit, which rechecks identity, version and protected facts.
export const savePlanRecommendationEdit = businessOperation(async function savePlanRecommendationEdit(input: {
  tripId: string; expectedPlanVersion: number; expectedEditRevision?: number; expectedExecutionRevision: number; eventId: string;
  expectedInputFingerprint?: string;
  targetType: "activity" | "meal" | "accommodation"; action: "keep" | "replace" | "adjust"; event: PlanEvent; places: Place[];
  relatedEvents?: PlanEvent[];
  routeLegs: RouteLeg[]; costs: PlanCostItem[]; pendingItems: PlanPendingItem[];
  warnings: string[]; abortSignal?: AbortSignal;
}) {
  const prisma = await getPrismaClient();
  try {
    return await businessTransaction(prisma, async (transaction) => {
      const assertActive = () => { if (input.abortSignal?.aborted) throw new PlanConflictError("本次推荐选择已取消，旧计划保持不变。"); };
      assertActive();
      const row = await transaction.planVersion.findUnique({
        where: { tripId_versionNumber: { tripId: input.tripId, versionNumber: input.expectedPlanVersion } },
        include: { ...planEditInclude, trip: { select: { currentPlanVersionId: true } } },
      });
      if (!row) throw new PlanNotFoundError();
      if (row.trip.currentPlanVersionId !== row.id) throw new PlanConflictError("计划已变化，请重新打开推荐预览；历史版本保持只读。");
      const current = serializePlan(row);
      assertPlanEditRevision(current, input.expectedEditRevision);
      if (input.expectedInputFingerprint) assertPlanMutationBasis(current, input.expectedInputFingerprint);
      const before = current.events.find((event) => event.id === input.eventId);
      if (!before || before.type !== input.targetType || input.event.type !== input.targetType || input.event.id !== before.id) throw new PlanValidationError("没有找到对应推荐活动。");
      const edits = input.targetType === "accommodation" ? [input.event, ...(input.relatedEvents ?? [])] : [input.event];
      const originals = edits.map((edit) => current.events.find((e) => e.id === edit.id));
      if (new Set(edits.map((e) => e.id)).size !== edits.length || originals.some((e) => !e || e.type !== input.targetType)) throw new PlanValidationError("关联住宿事件不完整。");
      if (input.action !== "keep" && (originals.some((e) => e!.locked || e!.status === "confirmed") ||
        current.tickets.some((ticket) => isActiveTicket(ticket) && edits.some((e) => e.id === ticket.eventId)))) {
        throw new PlanConflictError("当前活动已锁定、确认或受有效票据约束，不能替换。");
      }
      if (input.action !== "keep" && current.costs.some((cost) => edits.some((e) => e.id === cost.linkedEventId || cost.generation?.input.coverage.eventIds.includes(e.id)) && !cost.id.startsWith("route-") && hasProtectedCostFact(cost))) {
        throw new PlanConflictError("原活动有已确认或已支付费用，请先核对原费用，不能自动改成新推荐费用。");
      }
      if (input.action !== "keep" && current.costs.some((cost) => !cost.id.startsWith("route-") &&
        cost.generation?.input.coverage.eventIds.some((id) => edits.some((event) => event.id === id)) &&
        cost.generation.input.coverage.eventIds.some((id) => !edits.some((event) => event.id === id)))) {
        throw new PlanConflictError("原费用覆盖多个安排，请先在预算中拆分费用或选择全部覆盖范围，不能只替换其中一项并重复计费。");
      }
      const event = planEventSchema.parse(input.action === "keep" ? { ...before, attractionSelection: input.event.attractionSelection } : input.event);
      let events = current.events.map((item) => item.id === event.id ? event :
        input.targetType === "accommodation" && edits.some((e) => e.id === item.id) ? planEventSchema.parse(edits.find((e) => e.id === item.id)) : item);
      // Read and validate progress in the same SQLite snapshot as the write.
      // A concurrent progress write invalidates this snapshot's write upgrade.
      if (!Number.isInteger(input.expectedExecutionRevision) || input.expectedExecutionRevision < 0) throw new PlanConflictError("推荐预览缺少执行进度版本，请重新预览。");
      await assertExecutionPreserved(transaction, row.tripId, current.events, events, input.expectedExecutionRevision);
      const places = input.action === "keep" ? current.places : z.array(placeSchema).parse(input.places);
      events = propagateRouteOrigins(current, { ...current, events, places });
      const costs = input.action === "keep" ? current.costs : z.array(planCostItemSchema).parse(input.costs);
      const routeLegs = input.action === "keep" ? current.routeLegs : z.array(routeLegSchema).parse(input.routeLegs);
      const pendingItems = input.action === "keep" ? current.pendingItems : z.array(planPendingItemSchema).max(24).parse(input.pendingItems);
      validatePlaceReferences(events, places);
      const costErrors = validatePlanCosts(costs, events);
      if (costErrors.length) throw new PlanValidationError(costErrors[0]);
      // Confirmed and paid route facts may receive a caution note, never new amounts.
      for (const cost of current.costs.filter(hasProtectedCostFact)) {
        const after = costs.find((item) => item.id === cost.id);
        if (!after || ["unit", "unitAmountCents", "unitAmountMaxCents", "quantity", "dinerCount", "roomCount", "nightCount", "certainty", "paymentStatus", "source"].some((key) =>
          after[key as keyof PlanCostItem] !== cost[key as keyof PlanCostItem])) throw new PlanConflictError("已确认或已支付费用必须保留。");
      }
      const sameBusiness = businessEqual(
        { events: current.events, costs: current.costs, places: current.places, routeLegs: current.routeLegs, tickets: current.tickets, pendingItems: current.pendingItems, requestSnapshot: current.requestSnapshot },
        { events, costs, places, routeLegs, tickets: current.tickets, pendingItems, requestSnapshot: current.requestSnapshot },
      );
      if (sameBusiness) { assertActive(); return { ...current, mutationStatus: "unchanged" as const }; }
      const validationResults = validationWithTickets(validatePlan({ events, pendingItems }, current.requestSnapshot, costs, current.validationResults.scope), current.tickets, events);
      if (input.action !== "keep" && validationResults.errors.length) throw new PlanValidationError(validationResults.errors[0]);
      validationResults.warnings = [...new Set([...validationResults.warnings, ...input.warnings])];
      validationResults.status = planValidationStatus(validationResults.errors, validationResults.warnings);
      assertActive();
      const created = await transaction.planVersion.create({ data: {
        tripId: row.tripId, versionNumber: row.versionNumber + 1, requestRevision: row.requestRevision, requestSnapshot: row.requestSnapshot,
        events: JSON.stringify(events), places: JSON.stringify(places), costs: JSON.stringify(costs), routeLegs: JSON.stringify(routeLegs),
        tickets: JSON.stringify(current.tickets), pendingItems: JSON.stringify(pendingItems), validationResults: JSON.stringify(validationResults), requirementUpToDate: row.requirementUpToDate,
      } });
      await copyEvidenceFacts(transaction, row.id, created.id, current, { events, costs });
      assertActive();
      await transaction.trip.update({ where: { id: row.tripId }, data: {
        currentPlanVersionId: created.id, status: !row.requirementUpToDate ? "plan_needs_update" : validationResults.status !== "valid" ? "plan_needs_review" : "planned",
      } });
      const saved = await transaction.planVersion.findUnique({ where: { id: created.id }, include: { ...planEditInclude, trip: { select: { currentPlanVersionId: true } } } });
      if (!saved) throw new PlanConflictError();
      assertActive();
      const result = { ...serializePlan(saved), mutationStatus: "changed" as const };
      await syncPlanChecklist(transaction, result);
      assertActive();
      return result;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034", "P2028"].includes(error.code)) throw new PlanConflictError("计划已变化，请重新预览后重试。");
    throw error;
  }
});

export function savePlanAttractionEdit(input: Omit<Parameters<typeof savePlanRecommendationEdit>[0], "targetType" | "action"> & { action: "keep" | "replace" }) {
  return savePlanRecommendationEdit({ ...input, targetType: "activity" });
}

function ticketEventForAction(events: PlanEvent[], eventId: string, direction: "departure" | "return") {
  const event = events.find((item) => item.id === eventId);
  if (!event) throw new PlanValidationError("票据关联的去程或返程日程不存在。");
  const expectedType = direction === "departure" ? "departure_transport" : "return_transport";
  if (event.type !== expectedType) {
    throw new PlanValidationError("票据方向必须关联到对应的去程或返程日程。");
  }
  return event;
}

function preserveTicketCostReference(cost: PlanCostItem, referenceTotalCents: number | null, referenceLabel: string, snapshot: RequestSnapshot) {
  const totals = costItemLineTotals(cost, budgetFactorsFromSnapshot(snapshot));
  const marker = "；票面金额核对：";
  const baseNote = (cost.note ?? "").split(marker)[0];
  if (referenceTotalCents !== null && totals.minCents === referenceTotalCents && totals.maxCents === referenceTotalCents) {
    return cost.note?.includes(marker) ? { ...cost, note: baseNote || null } : cost;
  }
  const difference = referenceTotalCents !== null && totals.minCents !== null && totals.minCents === totals.maxCents
    ? referenceTotalCents - totals.minCents : null;
  const differenceNote = difference === null ? "差额待核对" : `参考比预算记录${difference >= 0 ? "高" : "低"} ${formatMoneyRange(Math.abs(difference), null)}`;
  return { ...cost, note: `${baseNote.slice(0, 70)}${marker}${referenceLabel}；预算原记录 ${formatMoneyRange(totals.minCents, totals.maxCents)}；${differenceNote}。原金额及付款/退款状态保留，差额可能涉及退款或手续费，请在预算中另行核对。`.slice(0, 240) };
}

function ticketBaseCost(costs: PlanCostItem[], eventId: string) {
  return costs.find((cost) => isBaseTransportCost(cost, eventId) && hasProtectedCostFact(cost));
}

function confirmTicketCostAllocation(costs: PlanCostItem[], eventId: string, allocation?: TicketCostAllocation): TicketCostAllocation {
  const base = ticketBaseCost(costs, eventId);
  const selected: TicketCostAllocation = allocation ?? { kind: base ? "pending" : "separate" };
  if (selected.kind === "existing" && (!base || base.id !== selected.costId)) {
    throw new PlanValidationError("只能关联本次主交通日程当前有效、已确认的既有基础费用，请刷新后重新核对。");
  }
  return selected;
}

function applyTicketCosts(tickets: Ticket[], events: PlanEvent[], costs: PlanCostItem[], snapshot: RequestSnapshot) {
  let result = [...costs];

  for (const ticket of tickets) {
    if (!ticket.confirmedAt || ticket.status === "draft") continue;
    const id = `ticket-${ticket.id}`;
    const existing = result.find((cost) => cost.id === id);
    const ticketTotal = ticket.fareCents === null ? null : ticket.fareCents * ticket.passengerCount;
    const referenceLabel = `主票每人 ${formatMoneyRange(ticket.fareCents, null)} × ${ticket.passengerCount} 人，合计 ${formatMoneyRange(ticketTotal, null)}`;
    if (ticket.costAllocation?.kind === "existing") {
      const base = ticketBaseCost(result, ticket.eventId);
      if (!base || base.id !== ticket.costAllocation.costId) throw new PlanValidationError("已关联的主票费用不存在或已不适用，请核对预算。");
      if (existing && hasProtectedCostFact(existing)) throw new PlanValidationError("这张票已有独立的已确认费用，不能通过关联删除付款或退款事实，请先在预算中核对。");
      result = result.filter((cost) => cost.id !== id).map((cost) => cost.id === base.id
        ? { ...cost, note: `${(cost.note ?? "").split("；票面金额核对：")[0].split("；票据归属核对：")[0].slice(0, 140)}；票据归属核对：用户已确认关联票据包含在本笔费用中；不重复计费，付款与退款仍在预算中另行确认。` }
        : cost);
      continue;
    }
    if (ticket.costAllocation?.kind === "pending") {
      if (!existing) result.push(planCostItemSchema.parse({
        id, linkedEventId: ticket.eventId, category: "transport", currency: "CNY", unit: "per_ticket",
        unitAmountCents: null, unitAmountMaxCents: null, quantity: ticket.passengerCount,
        certainty: "pending_confirmation", paymentStatus: "not_paid", source: "ai_draft", eventRemoved: false,
        note: `主票费用归属待核对；${referenceLabel}。请在交通票据中确认是否已包含在既有费用，未决时不重复加入票面金额。`,
      }));
      continue;
    }
    // The budget editor owns payment and refund facts after initial creation.
    // Never restore a refunded amount or reset paid/refund_pending here.
    const unresolvedPlaceholder = existing && !hasProtectedCostFact(existing) && existing.unitAmountCents === null &&
      existing.note?.startsWith("主票费用归属待核对");
    if (existing && !unresolvedPlaceholder && (existing.unitAmountCents !== null || hasProtectedCostFact(existing) || ticket.fareCents === null)) {
      result = result.map((cost) => cost.id === id ? preserveTicketCostReference(cost, ticketTotal, referenceLabel, snapshot) : cost);
      continue;
    }
    const protectedBase = ticketBaseCost(result, ticket.eventId);
    const firstConfirmedTicket = tickets.find((item) => item.eventId === ticket.eventId && item.confirmedAt && item.status !== "draft");
    if (!ticket.costAllocation && protectedBase && firstConfirmedTicket?.id === ticket.id) {
      // The first ticket may already be represented by a confirmed event cost.
      // Legacy snapshots did not record this binding. Preserve the old amount
      // until the user explicitly resolves it; never reinterpret old payments.
      result = result.map((cost) => cost.id === protectedBase.id ? preserveTicketCostReference(cost, ticketTotal, referenceLabel, snapshot) : cost);
      continue;
    }
    const item = {
      id,
      linkedEventId: ticket.eventId,
      category: "transport" as const,
      currency: "CNY" as const,
      unit: "per_ticket" as const,
      unitAmountCents: ticket.fareCents,
      unitAmountMaxCents: null,
      quantity: ticket.passengerCount,
      certainty: ticket.fareCents === null ? "pending_confirmation" as const : "user_confirmed" as const,
      paymentStatus: "not_paid" as const,
      source: ticket.fareCents === null ? "ai_draft" as const : "user_confirmed" as const,
      eventRemoved: false,
      note: ticket.status === "active"
        ? "用户确认的票面金额；退改签或退款后请在预算中另行确认。"
        : "历史票面金额保留；退票/替换不自动归零，退款到账需另行确认。",
    };
    result = existing ? result.map((cost) => cost.id === id ? planCostItemSchema.parse(item) : cost) : [...result, planCostItemSchema.parse(item)];
  }

  const ticketCostEvents = new Set(
    tickets.filter((ticket) => ticket.confirmedAt && ticket.status !== "draft").map((ticket) => ticket.eventId),
  );
  return result.filter((cost) =>
    cost.id.startsWith("ticket-") ||
    cost.id.startsWith("route-") ||
    !ticketCostEvents.has(cost.linkedEventId) ||
    !isBaseTransportCost(cost, cost.linkedEventId) ||
    hasProtectedCostFact(cost)
  );
}

export function ticketTransferCostId(ticket: Ticket, side: "access" | "egress") {
  const mode = side === "access" ? ticket.accessMode : ticket.egressMode;
  const identity = side === "access"
    ? [ticket.eventId, side, ticket.date, ticket.departureTime, ticket.chainOriginName, ticket.fromName, ticket.fromDetail, mode]
    : [ticket.eventId, side, ticket.arrivalDate, ticket.arrivalTime, ticket.toName, ticket.toDetail, ticket.chainDestinationName, mode];
  return `ticket-transfer-${crypto.createHash("sha256").update(JSON.stringify(identity)).digest("hex").slice(0, 24)}`;
}

function applyTicketTransferCosts(tickets: Ticket[], routes: RouteLeg[], costs: PlanCostItem[], snapshot: RequestSnapshot, events: PlanEvent[], places: Place[] = []) {
  const applicable = new Set<string>();
  let result = [...costs];
  for (const ticket of tickets.filter(isActiveTicket)) {
    for (const side of ["access", "egress"] as const) {
      const mode = side === "access" ? ticket.accessMode : ticket.egressMode;
      if (!mode) continue;
      const fare = side === "access" ? ticket.accessFareCents : ticket.egressFareCents;
      const referenceLabel = `${side === "access" ? "出发" : "到达"}接驳全段参考 ${formatMoneyRange(fare, null)}`;
      // The same city segment may already carry an expense. Keep confirmed or
      // paid facts; replace only disposable route estimates with this record.
      const routeCostIds = new Set(routes.filter((route) => side === "access" && route.toEventId === ticket.eventId &&
        routeCoverageMatches(route, events) && routeMatchesTicketOrigin({ events, places, tickets }, ticket, route.fromEventId, route.date))
        .map((route) => routeCostId(route.fromEventId, route.toEventId)));
      if (side === "access") {
        for (const event of events.filter((event) => event.ticketAccessForEventId === ticket.eventId)) {
          for (const cost of result.filter((cost) => cost.linkedEventId === event.id && cost.category === "local_transport")) routeCostIds.add(cost.id);
        }
      }
      if (result.some((cost) => routeCostIds.has(cost.id) && (hasProtectedCostFact(cost) || fare === null))) {
        result = result.map((cost) => routeCostIds.has(cost.id) && (hasProtectedCostFact(cost) || fare === null)
          ? preserveTicketCostReference(cost, fare, referenceLabel, snapshot) : cost);
        continue;
      }
      result = result.filter((cost) => !routeCostIds.has(cost.id));
      const id = ticketTransferCostId(ticket, side);
      // Shared travelers reuse one segment expense. Do not let a later ticket
      // erase the first reference's discrepancy note for that same segment.
      if (applicable.has(id)) continue;
      applicable.add(id);
      const existing = result.find((cost) => cost.id === id);
      if (existing && (existing.unitAmountCents !== null || hasProtectedCostFact(existing) || fare === null)) {
        result = result.map((cost) => cost.id === id ? preserveTicketCostReference(cost, fare, referenceLabel, snapshot) : cost);
        continue;
      }
      const item = planCostItemSchema.parse({
        id, linkedEventId: ticket.eventId, category: "local_transport", currency: "CNY", unit: "one_time",
        unitAmountCents: fare, unitAmountMaxCents: null, quantity: null, transferSide: side,
        certainty: fare === null ? "pending_confirmation" : "user_confirmed", paymentStatus: "not_paid",
        source: fare === null ? "ai_draft" : "user_confirmed", eventRemoved: false,
        note: `${ticket.direction === "departure" ? "去程" : "返程"}${side === "access" ? "出发" : "到达"}接驳全段费用，只计一次；多人同段共享，退款及金额变化请在预算中另行确认。`,
      });
      result = existing ? result.map((cost) => cost.id === id ? item : cost) : [...result, item];
    }
  }
  result = result.filter((cost) => !cost.id.startsWith("ticket-transfer-") || applicable.has(cost.id) || hasProtectedCostFact(cost));
  return result;
}

function prepareTicketChange(current: PlanVersionRecord, action: TicketAction) {
      const activatingDraft = action.action === "activate_draft" ? current.tickets.find((ticket) => ticket.id === action.ticketId) : undefined;
      const importSource = "importSource" in action ? action.importSource : activatingDraft?.importSource;
      if (importSource) {
        const core = action.action === "replace" ? action.replacement : "ticket" in action ? action.ticket : activatingDraft!;
        const duplicates = ticketDuplicateHints(current.tickets, core, importSource, activatingDraft?.id);
        const documentKind = importSource.confirmedDocumentKind ?? importSource.documentKind;
        if (core.mode !== "train") throw new PlanValidationError("截图导入仅支持火车票。");
        if (documentKind === "refund") throw new PlanValidationError("退票资料不能作为有效新票，请确认指定原票的退票事实。");
        if (documentKind === "change" && action.action !== "replace") throw new PlanValidationError("改签资料必须指定原票并确认替换。");
        const resolution = "importResolution" in action ? action.importResolution : undefined;
        if (action.action === "replace" && resolution !== "replacement") throw new PlanValidationError("请核对指定替换关系。");
        if (action.action !== "replace" && resolution === "replacement") throw new PlanValidationError("请使用指定原票的替换入口。");
        if (duplicates.length && action.action !== "replace" && resolution !== "companion") {
          throw new PlanValidationError("发现疑似重复票，请选择同一张票（不重复保存）、同行者的新票或指定替换。");
        }
      }
      const now = new Date();
      let tickets: Ticket[];
      let actionEventId: string;
      if (action.action === "resolve_cost") {
        const target = current.tickets.find((ticket) => ticket.id === action.ticketId && ticket.confirmedAt);
        if (!target) throw new PlanValidationError("请先确认票面有效，再核对费用归属。");
        const allocation = confirmTicketCostAllocation(current.costs, target.eventId, action.costAllocation);
        const existing = current.costs.find((cost) => cost.id === `ticket-${target.id}`);
        if (existing && hasProtectedCostFact(existing) && allocation.kind !== "separate" && target.costAllocation?.kind !== allocation.kind) {
          throw new PlanValidationError("这张票已有独立的已确认费用，不能通过关联删除付款或退款事实，请先在预算中核对。");
        }
        tickets = current.tickets.map((ticket) => ticket.id === target.id ? { ...ticket, costAllocation: allocation, updatedAt: now.toISOString() } : ticket);
        actionEventId = target.eventId;
      } else if (action.action === "update_redline") {
        const target = current.tickets.find((ticket) => ticket.id === action.ticketId && isActiveTicket(ticket));
        if (!target) throw new PlanValidationError("只能调整当前有效票的红线条件。");
        tickets = current.tickets.map((ticket) => ticket.id === target.id
          ? { ...ticket, redlinePreferences: action.preferences, bufferMinutes: action.preferences.extraBufferSeconds / 60, updatedAt: now.toISOString() } : ticket);
        actionEventId = target.eventId;
      } else if (action.action === "create_draft") {
        ticketEventForAction(current.events, action.ticket.eventId, action.ticket.direction);
        tickets = [...current.tickets, { ...createDraftTicket(action.ticket, now), ...(action.importSource ? { importSource: action.importSource } : {}) }];
        actionEventId = action.ticket.eventId;
      } else if (action.action === "activate") {
        ticketEventForAction(current.events, action.ticket.eventId, action.ticket.direction);
        tickets = [...current.tickets, { ...activateTicket(action.ticket, now), costAllocation: confirmTicketCostAllocation(current.costs, action.ticket.eventId, action.costAllocation), ...(action.importSource ? { importSource: action.importSource } : {}) }];
        actionEventId = action.ticket.eventId;
      } else if (action.action === "cancel") {
        const target = current.tickets.find((ticket) => ticket.id === action.ticketId);
        if (!target) throw new PlanValidationError("没有找到要确认退票的指定票据。");
        if (target.status !== "active") throw new PlanValidationError("只能对当前有效票确认退票事实。");
        tickets = current.tickets.map((ticket) => ticket.id === target.id ? cancelTicket(ticket, now) : ticket);
        actionEventId = target.eventId;
      } else if (action.action === "activate_draft") {
        const target = current.tickets.find((ticket) => ticket.id === action.ticketId);
        if (!target) throw new PlanValidationError("没有找到要确认的草稿票面。");
        if (target.status !== "draft") throw new PlanValidationError("只有草稿票面可以确认有效。");
        const { id, status, confirmedAt, cancelledAt, replacedAt, replacedByTicketId, createdAt, updatedAt, ...core } = target;
        void id;
        void status;
        void confirmedAt;
        void cancelledAt;
        void replacedAt;
        void replacedByTicketId;
        void createdAt;
        void updatedAt;
        activeTicketCoreSchema.parse(core);
        tickets = current.tickets.map((ticket) => ticket.id === target.id ? {
          ...ticket,
          status: "active" as const,
          costAllocation: confirmTicketCostAllocation(current.costs, target.eventId, action.costAllocation),
          confirmedAt: now.toISOString(),
          updatedAt: now.toISOString(),
        } : ticket);
        actionEventId = target.eventId;
      } else if (action.action === "update_details") {
        const target = current.tickets.find((ticket) => ticket.id === action.ticketId);
        if (!target) throw new PlanValidationError("没有找到要补充资料的票面。");
        ticketEventForAction(current.events, action.ticket.eventId, action.ticket.direction);
        let updated: Ticket;
        try { updated = updateTicketDetails(target, action.ticket, now); }
        catch (error) { throw new PlanValidationError(error instanceof Error ? error.message : "票面资料不能更新。"); }
        tickets = current.tickets.map((ticket) => ticket.id === target.id ? updated : ticket);
        actionEventId = target.eventId;
      } else {
        const target = current.tickets.find((ticket) => ticket.id === action.ticketId);
        if (!target) throw new PlanValidationError("没有找到要替换的指定原票。");
        if (target.status !== "active") throw new PlanValidationError("只能替换当前有效票。");
        if (target.eventId !== action.replacement.eventId || target.direction !== action.replacement.direction) {
          throw new PlanValidationError("替换票必须关联同一方向和同一主交通日程。");
        }
        ticketEventForAction(current.events, action.replacement.eventId, action.replacement.direction);
        const { replaced, replacement } = replaceTicket(target, action.replacement, now);
        if (action.importSource) replacement.importSource = action.importSource;
        replacement.costAllocation = confirmTicketCostAllocation(current.costs, replacement.eventId, action.costAllocation);
        tickets = [...current.tickets.map((ticket) => ticket.id === target.id ? replaced : ticket), replacement];
        actionEventId = target.eventId;
      }

      const draftOnly = action.action === "update_redline" || action.action === "create_draft" || action.action === "update_details" &&
        current.tickets.find((ticket) => ticket.id === action.ticketId)?.status === "draft";
      const unchangedEvents = draftOnly || action.action === "resolve_cost";
      const planAfterTickets = preparePlanForStorage({
        events: unchangedEvents ? current.events : applyTicketsToEvents(current.events, tickets, current.tickets),
        pendingItems: current.pendingItems,
      });
      const unchangedRoutes = current.routeLegs.filter(route => routeCoverageMatches(route, planAfterTickets.events) &&
        routeInputFingerprint(current, route) === routeInputFingerprint({ ...current, ...planAfterTickets }, route));
      const ticketCosts = draftOnly ? current.costs : applyTicketTransferCosts(
        tickets, unchangedRoutes, applyTicketCosts(tickets, planAfterTickets.events, current.costs, current.requestSnapshot), current.requestSnapshot, planAfterTickets.events, current.places,
      );

      const confirmedTicketIds = ["activate", "activate_draft", "update_details", "replace"].includes(action.action)
        ? tickets.filter((ticket) => ticket.status === "active" && ticket.eventId === actionEventId &&
          (!current.tickets.some((old) => old.id === ticket.id) || "ticketId" in action && ticket.id === action.ticketId)).map((ticket) => ticket.id) : [];
      const routeTicketBasis = (items: Ticket[]) => JSON.stringify(items.filter(ticket => isActiveTicket(ticket) && ticket.eventId === actionEventId).map(ticket => ({
        id: ticket.id, date: ticket.date, departureTime: ticket.departureTime, arrivalDate: ticket.arrivalDate, arrivalTime: ticket.arrivalTime,
        fromName: ticket.fromName, fromDetail: ticket.fromDetail, toName: ticket.toName, toDetail: ticket.toDetail,
        chainOriginName: ticket.chainOriginName, accessOriginBinding: ticket.accessOriginBinding, accessMode: ticket.accessMode,
        accessDurationMinutes: ticket.accessDurationMinutes, accessNote: ticket.accessNote,
      })));
      const forceEventIds = unchangedEvents || routeTicketBasis(current.tickets) === routeTicketBasis(tickets) ? [] : [actionEventId];
      return { proposed: { ...current, ...planAfterTickets, tickets, costs: ticketCosts }, confirmedTicketIds, forceEventIds };
}

export const savePlanTicketEdit = businessOperation(async function savePlanTicketEdit(input: {
  tripId: string;
  expectedPlanVersion: number; expectedEditRevision?: number;
  action: TicketAction;
  abortSignal?: AbortSignal;
}) {
  const prisma = await getPrismaClient();
  const action = ticketActionSchema.parse(input.action);
  try {
    assertPlanMutationActive(input.abortSignal);
    const capture = await capturePlanRouteState(input.tripId, input.expectedPlanVersion, input.expectedEditRevision);
    const change = prepareTicketChange(capture.plan, action);
    const prepared = await preparePlanRouteChange(capture.plan, change.proposed, { signal: input.abortSignal, confirmedTicketIds: change.confirmedTicketIds, forceEventIds: change.forceEventIds });
    return await businessTransaction(prisma, async (transaction) => {
      assertPlanMutationActive(input.abortSignal);
      const row = await transaction.planVersion.findUnique({
        where: {
          tripId_versionNumber: {
            tripId: input.tripId,
            versionNumber: input.expectedPlanVersion,
          },
        },
        include: { ...planEditInclude, trip: { select: { currentPlanVersionId: true } } },
      });
      if (!row) throw new PlanNotFoundError();
      if (row.trip.currentPlanVersionId !== row.id) {
        throw new PlanConflictError("计划已变化，请刷新后重新确认票面；历史版本保持只读。");
      }

      const current = serializePlan(row);
      assertPlanEditRevision(current, input.expectedEditRevision);
      assertPlanMutationBasis(current, capture.inputFingerprint);
      const planAfterTickets = { events: prepared.events, pendingItems: prepared.pendingItems };
      const tickets = prepared.tickets, routeLegs = prepared.routeLegs, ticketCosts = prepared.costs;
      await assertExecutionPreserved(transaction, row.tripId, current.events, prepared.events, capture.expectedExecutionRevision);
      const costErrors = validatePlanCosts(ticketCosts, planAfterTickets.events);
      if (costErrors.length > 0) throw new PlanValidationError(costErrors[0]);
      const ticketValidation = validateTickets(tickets, planAfterTickets.events);
      if (ticketValidation.errors.length > 0) throw new PlanValidationError(ticketValidation.errors[0]);
      const validationResults = validationWithTickets(
        validatePlan(planAfterTickets, current.requestSnapshot, ticketCosts, current.validationResults.scope),
        tickets,
        planAfterTickets.events,
      );

      validationResults.warnings = [...new Set([...validationResults.warnings, ...prepared.routeImpact.warnings])];
      validationResults.status = planValidationStatus(validationResults.errors, validationResults.warnings);
      assertPlanMutationActive(input.abortSignal);
      const created = await transaction.planVersion.create({
        data: {
          tripId: row.tripId,
          versionNumber: row.versionNumber + 1,
          requestRevision: row.requestRevision,
          requestSnapshot: row.requestSnapshot,
          events: JSON.stringify(planAfterTickets.events),
          costs: JSON.stringify(ticketCosts),
          places: row.places,
          routeLegs: JSON.stringify(routeLegs),
          tickets: JSON.stringify(tickets),
          pendingItems: row.pendingItems,
          validationResults: JSON.stringify(validationResults),
          requirementUpToDate: row.requirementUpToDate,
        },
      });
      await copyEvidenceFacts(
        transaction,
        row.id,
        created.id,
        current,
        { events: planAfterTickets.events, costs: ticketCosts },
      );
      await transaction.trip.update({
        where: { id: row.tripId },
        data: {
          currentPlanVersionId: created.id,
          status: !row.requirementUpToDate || planValidationStatus(validationResults.errors, validationResults.warnings) !== "valid"
            ? (!row.requirementUpToDate ? "plan_needs_update" : "plan_needs_review")
            : "planned",
        },
      });

      const saved = await transaction.planVersion.findUnique({
        where: { id: created.id },
        include: { ...planEditInclude, trip: { select: { currentPlanVersionId: true } } },
      });
      if (!saved) throw new PlanConflictError();
      const result = { ...serializePlan(saved), mutationStatus: "changed" as const };
      await syncPlanChecklist(transaction, result);
      assertPlanMutationActive(input.abortSignal);
      return result;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new PlanConflictError("计划已变化，票面确认不能提交；请刷新后重试。");
    }
    throw error;
  }
});

export async function markCurrentPlanStale(
  transaction: Prisma.TransactionClient,
  tripId: string,
) {
  const trip = await transaction.trip.findUnique({
    where: { id: tripId },
    select: { currentPlanVersionId: true },
  });
  if (!trip) {
    return;
  }

  await transaction.planVersion.updateMany({
    where: { tripId, requirementUpToDate: true },
    data: { requirementUpToDate: false },
  });
  await transaction.trip.update({
    where: { id: tripId },
    data: {
      status: trip.currentPlanVersionId
        ? "plan_needs_update"
        : "requirement_pending",
    },
  });
}

export async function closePlanStore() {
  await closePrismaClients();
}
