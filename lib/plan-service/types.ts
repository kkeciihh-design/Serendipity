import { planValidationStatus } from "../plan-review-level";
import { normalizeGeneratedChineseText } from "../ai-normalizer";
import { isScheduleReviewWarning, planScheduleWarnings } from "../plan-schedule-review";
import crypto from "node:crypto";
import { executionEventChangeConflict, parseExecution } from "../execution";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { derivePlanCosts, hasProtectedCostFact, planCostItemSchema, type PlanCostItem } from "../budget";
import { planEventSchema, planPendingItemSchema, planValidationResultsSchema, normalizePlanChineseCopy, validatePlan, type PlanEvent, type PlanPendingItem, type PlanValidationResults } from "../plan";
import { requestSnapshotSchema, type RequestSnapshot } from "../trip-request";
import { placeSchema, validatePlaceReferences, type Place } from "../places";
import { invalidateRouteReference, routeLegSchema, type RouteLeg } from "../routes";
import { cityRouteOriginIssue } from "../route-origin";
import { routeDayEvents, routeTransportCoverage } from "../route-day";
import { routeCoverageMatches, routeInputFingerprint } from "../route-impact";
import { ticketSchema, validateTickets, type Ticket } from "../tickets";
import { projectRevisionRow, type RevisionPlanRow } from "../plan-revision";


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


export function parseSnapshot(value: string): RequestSnapshot {
  try {
    return requestSnapshotSchema.parse(JSON.parse(value));
  } catch {
    throw new PlanValidationError("已保存的需求快照无法读取。");
  }
}


export function parseStoredCosts(value: string, events: PlanEvent[]): PlanCostItem[] {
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


export function parseStoredTickets(value: string | null | undefined): Ticket[] {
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


export function validationWithTickets(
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
    const scheduleWarnings = planScheduleWarnings(events, { pace: requestSnapshot.pace });
    // Derived display metadata may be refreshed without rewriting historical
    // snapshots. Preserve any non-budget findings from the stored validation.
    const warnings = [...new Set([
      ...storedValidation.warnings.filter((warning) => !isScheduleReviewWarning(warning) && !/^(当前费用(?:草稿合计|合计|区间)|确认预算非常低)/.test(warning)),
      ...currentValidation.warnings,
      ...scheduleWarnings,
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


/** M3 capture contract. M4 may add an edit revision without weakening this basis. */
export function planMutationFingerprint(plan: PlanVersionRecord) {
  return crypto.createHash("sha256").update(JSON.stringify({ id: plan.id, version: plan.versionNumber, editRevision: plan.editRevision,
    requestRevision: plan.requestRevision, requestSnapshot: plan.requestSnapshot, requirementUpToDate: plan.requirementUpToDate,
    events: plan.events, places: plan.places, routes: plan.routeLegs, costs: plan.costs, tickets: plan.tickets,
    pendingItems: plan.pendingItems })).digest("hex");
}


export function assertPlanMutationActive(signal?: AbortSignal) {
  if (signal?.aborted) throw new PlanConflictError("本次修改已取消，当前计划保持不变。");
}


export function assertPlanMutationBasis(current: PlanVersionRecord, fingerprint: string) {
  if (planMutationFingerprint(current) !== fingerprint) throw new PlanConflictError("计划内容已变化，旧路线结果不能提交，请重试。");
}


export async function assertExecutionPreserved(transaction: Prisma.TransactionClient, tripId: string, before: PlanEvent[], after: PlanEvent[], expectedRevision?: number) {
  const execution = await transaction.executionState.findUnique({ where: { tripId } });
  if (expectedRevision !== undefined && (execution?.revision ?? 0) !== expectedRevision) throw new PlanConflictError("旅行执行进度或位置已经变化，旧预览不能应用，请重新预览。");
  const conflict = executionEventChangeConflict(before, after, parseExecution(execution?.payload));
  if (conflict) throw new PlanConflictError(conflict);
}


export function routeCostId(fromEventId: string, toEventId: string) {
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


export function ticketTransferCostId(ticket: Ticket, side: "access" | "egress") {
  const mode = side === "access" ? ticket.accessMode : ticket.egressMode;
  const identity = side === "access"
    ? [ticket.eventId, side, ticket.date, ticket.departureTime, ticket.chainOriginName, ticket.fromName, ticket.fromDetail, mode]
    : [ticket.eventId, side, ticket.arrivalDate, ticket.arrivalTime, ticket.toName, ticket.toDetail, ticket.chainDestinationName, mode];
  return `ticket-transfer-${crypto.createHash("sha256").update(JSON.stringify(identity)).digest("hex").slice(0, 24)}`;
}
