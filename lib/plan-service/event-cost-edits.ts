import { planValidationStatus } from "../plan-review-level";
import { businessOperation, businessTransaction } from "../business-guard";
import crypto from "node:crypto";
import { syncPlanChecklist } from "../checklist-store";
import { Prisma } from "@prisma/client";
import { invalidateActivityConditions } from "../activity-conditions";
import { z } from "zod";
import { applyPlanCostEdit, CostEditValidationError, hasProtectedCostFact, planCostItemSchema, validatePlanCosts, type PlanCostEditInput, type PlanCostItem } from "../budget";
import { getPrismaClient } from "../prisma";
import { planEventSchema, planPendingItemSchema, preparePlanForStorage, planEventEnd, validatePlan, type PlanContent, type PlanEvent, type PlanPendingItem } from "../plan";
import { applyPlanEventEdit, planEventEditHasChanges, PlanEventFixedError, PlanEventLockedError, PlanEventEditValidationError, type PlanEventEditInput } from "../plan-edit";
import { placeSchema, placeIdentity, validatePlaceReferences, type Place, type PlaceCandidate } from "../places";
import { isAreaCandidate } from "../place-resolution";
import { synchronizeConfirmedPlace } from "../place-reference";
import { routeLegSchema, type RouteLeg } from "../routes";
import { propagateRouteOrigins } from "../route-origin";
import { isActiveTicket } from "../tickets";
import { planEditInclude, currentRevisionSnapshot, revisionSnapshotFingerprint, businessEqual } from "../plan-revision";
import { PlanConflictError, PlanNotFoundError, PlanValidationError, type PlanVersionRecord, assertExecutionPreserved, assertPlanEditRevision, assertPlanMutationActive, assertPlanMutationBasis, serializePlan, validationWithTickets } from "./types";
import { capturePlanRouteState } from "./queries";
import { preparePlanRouteChange } from "./route-edits";
import { copyEvidenceFacts } from "./persistence";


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
