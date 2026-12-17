import { planValidationStatus } from "../plan-review-level";
import { businessOperation, businessTransaction } from "../business-guard";
import { syncPlanChecklist } from "../checklist-store";
import { Prisma } from "@prisma/client";
import { isBaseTransportCost, budgetFactorsFromSnapshot, costItemLineTotals, formatMoneyRange, hasProtectedCostFact, planCostItemSchema, validatePlanCosts, type PlanCostItem } from "../budget";
import { getPrismaClient } from "../prisma";
import { preparePlanForStorage, validatePlan, type PlanEvent } from "../plan";
import { type RequestSnapshot } from "../trip-request";
import { type Place } from "../places";
import { type RouteLeg } from "../routes";
import { routeMatchesTicketOrigin } from "../route-origin";
import { routeCoverageMatches, routeInputFingerprint } from "../route-impact";
import { activeTicketCoreSchema, activateTicket, applyTicketsToEvents, cancelTicket, createDraftTicket, isActiveTicket, replaceTicket, ticketActionSchema, updateTicketDetails, validateTickets, type Ticket, type TicketAction, type TicketCostAllocation } from "../tickets";
import { ticketDuplicateHints } from "../ticket-import";
import { planEditInclude } from "../plan-revision";
import { PlanConflictError, PlanNotFoundError, PlanValidationError, type PlanVersionRecord, assertExecutionPreserved, assertPlanEditRevision, assertPlanMutationActive, assertPlanMutationBasis, routeCostId, serializePlan, ticketTransferCostId, validationWithTickets } from "./types";
import { capturePlanRouteState } from "./queries";
import { preparePlanRouteChange } from "./route-edits";
import { copyEvidenceFacts } from "./persistence";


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
