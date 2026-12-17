import { planValidationStatus } from "../plan-review-level";
import { observeRuntimeStep, timedRuntimeStep, updateOperation, withRuntimeOperation } from "../ai-diagnostics";
import { businessOperation, businessTransaction, assertCapturedGeneration } from "../business-guard";
import crypto from "node:crypto";
import { deriveGeneratedPlanCosts } from "../generated-costs";
import { syncPlanChecklist } from "../checklist-store";
import { parseExecution } from "../execution";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { validatePlanCosts, type PlanCostItem } from "../budget";
import { getPrismaClient, closePrismaClients } from "../prisma";
import { evidenceFieldSchema } from "../evidence";
import { evidenceTarget, evidenceTargetSignature } from "../evidence-evaluation";
import { planEventSchema, planPendingItemSchema, planEventEnd, formatPlanDate, sortPlanEvents, planEveningReturnGaps, normalizePlanOutput, validateGeneratedPlan, validatePlan, type PlanContent, type PlanCapture, type PlanEvent, type PlanValidationResults } from "../plan";
import { validatePlaceReferences } from "../places";
import { planEditInclude, projectRevisionRow } from "../plan-revision";
import { getPlanEvidenceFacts } from "../evidence-plan";
import { PlanConflictError, PlanNotFoundError, PlanValidationError, assertExecutionPreserved, assertPlanEditRevision, parseStoredCosts, parseStoredTickets, serializePlan, validationWithTickets } from "./types";


export function assertRegenerationPreservesFacts(current: { events: string; costs: string; tickets?: string } | null) {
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
