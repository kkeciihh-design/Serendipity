import { planValidationStatus } from "../plan-review-level";
import { businessOperation, businessTransaction } from "../business-guard";
import { deriveGeneratedPlanCosts } from "../generated-costs";
import { syncPlanChecklist } from "../checklist-store";
import { Prisma } from "@prisma/client";
import { derivePlanCosts, formatMoneyRange, hasProtectedCostFact, planCostItemSchema, validatePlanCosts, type PlanCostItem } from "../budget";
import { getPrismaClient } from "../prisma";
import { planEventEnd, validatePlan, type PlanEvent } from "../plan";
import { type RequestSnapshot } from "../trip-request";
import { type Place } from "../places";
import { invalidateRouteReference, routeConflict, routeCostPricingUnit, routeLegSchema, routeModeLabels, type RouteLeg } from "../routes";
import { cityRouteOriginIssue, propagateRouteOrigins, routeMatchesTicketOrigin } from "../route-origin";
import { isRoutePair, routeDayEvents, routeTransportCoverage } from "../route-day";
import { bindRouteInputs, routeCoverageMatches } from "../route-impact";
import { isActiveTicket, type Ticket } from "../tickets";
import { planEditInclude } from "../plan-revision";
import { PlanConflictError, PlanNotFoundError, PlanValidationError, type PlanVersionRecord, assertExecutionPreserved, assertPlanEditRevision, assertPlanMutationActive, assertPlanMutationBasis, routeCostId, serializePlan, ticketTransferCostId, validationWithTickets } from "./types";
import { copyEvidenceFacts } from "./persistence";


/** Query outside the write transaction; the caller must recheck the captured basis. */
export async function preparePlanRouteChange(before: PlanVersionRecord, proposed: PlanVersionRecord,
  options: { signal?: AbortSignal; mode?: RouteLeg["mode"]; now?: string; confirmedTicketIds?: string[]; forceEventIds?: string[] } = {}) {
  assertPlanMutationActive(options.signal);
  const events = propagateRouteOrigins(before, proposed, { confirmedTicketIds: options.confirmedTicketIds });
  const next = { ...proposed, events };
  const { prepareRouteImpact } = await import("../route-impact");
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
