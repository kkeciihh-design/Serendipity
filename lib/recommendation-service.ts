import { formatPlanDate, planEventStart, type PlanEvent } from "./plan";
import { PlanConflictError, preparePlanRouteChange, type PlanVersionRecord } from "./plan-service";
import { candidateSearchContext, candidateKindMatches, candidateCatalogConflict, sourceCandidateId, type CandidateKind } from "./candidate-source";
import { candidateMatchesEventContext } from "./destination-context";
import { placeCandidateSchema } from "./places";


export function occupiedEnd(event: PlanEvent, minutes: number) {
  const end = new Date(planEventStart(event).getTime() + minutes * 60_000);
  return { endDate: formatPlanDate(end), endTime: new Date(end.getTime() + 8 * 3600_000).toISOString().slice(11, 16), suggestedDurationSeconds: minutes * 60 };
}

export async function replacementRoutes(plan: PlanVersionRecord, proposed: PlanVersionRecord, eventId: string, signal?: AbortSignal) {
  void eventId;
  const updated = await preparePlanRouteChange(plan, proposed, { signal });
  return { events: updated.events, routeLegs: updated.routeLegs, costs: updated.costs, warnings: updated.routeImpact.warnings };
}

// Only explicit UI search calls this adapter. It delegates provider limits,
// cache and cancellation to the existing map service; GET never geocodes.
export async function searchSourceCandidates(plan: PlanVersionRecord, event: PlanEvent, kind: CandidateKind, input: { keywords: string; city?: string }, signal?: AbortSignal) {
  const { searchPlanPlaces } = await import("./map-service");
  const { createSignedPayload } = await import("./security");
  const { capturedGeneration } = await import("./business-guard");
  const { PlanValidationError } = await import("./plan-service");
  const context = candidateSearchContext(plan, event);
  const city = input.city?.trim() || context.city;
  if (!city || context.ambiguous) throw new PlanValidationError("请先明确这项安排所属的城市或行程段，再搜索候选。");
  const places = await searchPlanPlaces(plan.tripId, plan.versionNumber, { expectedEditRevision: plan.editRevision, eventId: event.id, city, keywords: input.keywords }, signal);
  return places.filter((candidate) => candidateKindMatches(candidate, kind) && !candidateCatalogConflict(candidate, kind) && candidateMatchesEventContext(plan, event, candidate)).map((candidate) => ({
    candidate: placeCandidateSchema.parse(candidate),
    selectionToken: createSignedPayload({ scope: `recommendation-${kind}`, dataGeneration: capturedGeneration(), tripId: plan.tripId, version: plan.versionNumber, editRevision: plan.editRevision,
      eventId: event.id, candidate: placeCandidateSchema.parse(candidate), exp: Date.now() + 10 * 60_000 }),
  }));
}

export async function readSourceCandidate(plan: PlanVersionRecord, event: PlanEvent, kind: CandidateKind, candidateId: string, selectionToken?: string) {
  const { verifySignedPayload } = await import("./security");
  const { assertCapturedGeneration } = await import("./business-guard");
  const { PlanConflictError, PlanValidationError } = await import("./plan-service");
  const token = selectionToken ? verifySignedPayload(selectionToken) : null;
  if (!token || token.scope !== `recommendation-${kind}` || token.tripId !== plan.tripId || token.version !== plan.versionNumber || token.eventId !== event.id || typeof token.exp !== "number" || token.exp <= Date.now()) {
    throw new PlanConflictError("来源候选已过期或不属于当前安排，请重新搜索。");
  }
  assertCapturedGeneration(token.dataGeneration);
  const { assertPlanEditRevision } = await import("./plan-service");
  assertPlanEditRevision(plan, typeof token.editRevision === "number" ? token.editRevision : undefined);
  const candidate = placeCandidateSchema.safeParse(token.candidate);
  if (!candidate.success || sourceCandidateId(candidate.data) !== candidateId || !candidateKindMatches(candidate.data, kind) || candidateCatalogConflict(candidate.data, kind) || !candidateMatchesEventContext(plan, event, candidate.data)) {
    throw new PlanValidationError("来源候选的实体、类别或所属区域不匹配。");
  }
  return candidate.data;
}

/** Reuses only locally saved, licensed photos; reading cards never searches images. */
export async function addSavedCandidatePhotos(cards: { location: import("./places").PlaceCandidate | null; sourcePhoto?: import("./destination-photo").SavedPlacePhoto }[]) {
  const located = cards.filter((card): card is typeof card & { location: import("./places").PlaceCandidate } => card.location !== null);
  if (!located.length) return;
  const { getSavedPlacePhotos } = await import("./gallery-service");
  const photos = await getSavedPlacePhotos(located.map((card) => card.location));
  located.forEach((card, index) => { card.sourcePhoto = photos[index] ?? undefined; });
}
