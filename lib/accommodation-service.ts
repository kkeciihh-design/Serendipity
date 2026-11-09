import { businessOperation, capturedGeneration, assertCapturedGeneration } from "./business-guard";
import crypto from "node:crypto";
import { invalidateActivityConditions } from "./activity-conditions";
import { buildStayRecommendations, nightsBetween, stayConditionChecks, stayEvents, stayHotelGeography, stayInputIssues, stayInputSchema, stayPointDistance, type StayInput, type StayPreview } from "./accommodations";
import { calculateBudgetSummary, derivePlanCosts, hasProtectedCostFact, planCostItemSchema } from "./budget";
import { confirmedBudgetLimit } from "./attractions";
import { validatePlan } from "./plan";
import { preparePlanRouteChange, assertPlanEditRevision, getPlanExecutionCapture, planMutationFingerprint, getPlanVersion, PlanConflictError, PlanValidationError, savePlanRecommendationEdit, type PlanVersionRecord } from "./plan-service";
import { placeCandidateSchema, placeIdentity, placeSchema, type Place } from "./places";
import { verifySignedPayload } from "./security";
import { buildPlanRedlines } from "./redline-service";
import { executionProtectedIds } from "./execution";

type Edit = Parameters<typeof savePlanRecommendationEdit>[0];
type Cached = { dataGeneration: string; tripId: string; version: number; eventId: string; expires: number; result: StayPreview; edit: Edit };
const globalCache = globalThis as typeof globalThis & { stayPreviews?: Map<string, Cached> };
const previews = globalCache.stayPreviews ??= new Map<string, Cached>();
function active(signal?: AbortSignal) { if (signal?.aborted) throw new PlanConflictError("住宿预览已取消，请重新操作。"); }
export const getPlanAccommodations = businessOperation(async function getPlanAccommodations(tripId: string, version: number, eventId: string) {
  const plan = await getPlanVersion(tripId, version);
  if (!plan.events.some((e) => e.id === eventId && e.type === "accommodation")) throw new PlanValidationError("没有找到住宿安排。");
  return buildStayRecommendations(plan, eventId);
});
function hotelPlace(plan: PlanVersionRecord, eventId: string, token: string | null): Place {
  const event = plan.events.find((e) => e.id === eventId)!;
  if (!token && event.accommodationSelection?.kind === "hotel") {
    const existing = plan.places.find((p) => p.id === event.placeId && p.precision === "poi");
    if (existing) return existing;
  }
  const data = token ? verifySignedPayload(token) : null;
  if (!data || data.scope !== "place-selection" || data.tripId !== plan.tripId || data.version !== plan.versionNumber || data.eventId !== eventId || typeof data.exp !== "number" || data.exp <= Date.now()) throw new PlanConflictError("请先搜索并选择本次入住的具体酒店；候选过期后需重新搜索。");
  assertCapturedGeneration(data.dataGeneration);
  assertPlanEditRevision(plan, typeof data.editRevision === "number" ? data.editRevision : undefined);
  const candidate = placeCandidateSchema.parse(data.candidate);
  if (/boundary:|place:|地名地址|行政地名/.test(candidate.category) || !/hotel|hostel|guest_house|motel|酒店|宾馆|旅馆|住宿/i.test(candidate.category)) throw new PlanValidationError("请选择地图中明确标为酒店或旅馆的具体地点，区域中点不能作为实际酒店。");
  return placeSchema.parse({ ...candidate, id: placeIdentity(candidate, "poi"), precision: "poi", confirmation: "user_confirmed", confirmedAt: new Date().toISOString(), source: candidate.provider === "osm" ? "OpenStreetMap / Nominatim" : "高德地图地点搜索" });
}

export const previewAccommodation = businessOperation(async function previewAccommodation(tripId: string, version: number, eventId: string, raw: StayInput, signal?: AbortSignal, expectedEditRevision?: number): Promise<StayPreview> {
  active(signal);
  const input = stayInputSchema.parse(raw), plan = await getPlanVersion(tripId, version);
  assertPlanEditRevision(plan, expectedEditRevision);
  const execution = await getPlanExecutionCapture(tripId, version, plan.editRevision);
  const data = buildStayRecommendations(plan, eventId), area = data.areas.find((a) => a.id === input.areaId);
  if (!area) throw new PlanValidationError("住宿区域已变化，请重新比较。");
  const issues = stayInputIssues(plan, eventId, input);
  if (issues.length) throw new PlanConflictError(issues[0]);
  const originals = stayEvents(plan, input.checkIn, input.checkOut), ids = new Set(originals.map((e) => e.id));
  let place: Place | null = null;
  if (input.kind === "hotel") place = hotelPlace(plan, eventId, input.hotelToken);
  else if (area.reference) place = { ...area.reference, id: placeIdentity(area.reference, "area_reference"), precision: "area_reference", name: `${area.name.slice(0, 130)}（区域参考点）`, confirmation: "user_confirmed", confirmedAt: new Date().toISOString() };
  const geography = input.kind === "hotel" ? originals.map(event => stayHotelGeography(plan, event, place!, area)) : [];
  const mismatch = geography.find(result => !result.allowed);
  if (mismatch) throw new PlanValidationError(mismatch.reason);
  const geographyByEvent = new Map(geography.map(({ kind, city, district, reason }, index) => [originals[index].id, { kind, city, district, reason: reason.slice(0, 500) }]));
  const name = input.kind === "hotel" ? place!.name : `${area.name.slice(0, 130)}（区域参考点）`;
  const selectedAt = new Date().toISOString(), stayId = `stay-${originals[0].id}`.slice(0, 80);
  const events = plan.events.map((event) => ids.has(event.id) ? { ...event, ...(event.locationName !== name || event.placeId !== place?.id ? invalidateActivityConditions() : {}), generatedCosts: undefined, title: input.kind === "hotel" ? `入住 · ${name}`.slice(0, 120) : "住宿区域参考", locationName: name, placeId: place?.id ?? null,
    accommodationSelection: { stayId, areaId: area.id, areaName: area.name, kind: input.kind, checkIn: input.checkIn, checkOut: input.checkOut,
      roomCount: input.roomCount, nightCount: nightsBetween(input.checkIn, input.checkOut), morningDepartureTime: input.morningDepartureTime,
      checkInFrom: input.checkInFrom, checkOutBy: input.checkOutBy, luggageStorage: input.luggageStorage, conditionNote: input.conditionNote, selectedAt,
      ...(input.kind === "hotel" ? { geographyBasis: geographyByEvent.get(event.id)! } : {}) },
    note: "仅记录住宿选择，未预订；价格、房态和入住/寄存条件分别核对。" } : event);
  const places = plan.places.filter((p) => events.some((e) => e.placeId === p.id));
  if (place && !places.some((p) => p.id === place.id)) places.push(place);
  const costs = plan.costs.filter((c) => !(ids.has(c.linkedEventId) && c.category === "accommodation" && !c.eventRemoved));
  for (const e of originals) {
    const old = plan.costs.find((c) => c.linkedEventId === e.id && c.category === "accommodation" && !c.eventRemoved) ?? derivePlanCosts([e])[0];
    costs.push(planCostItemSchema.parse({ ...old, generation: undefined, estimateBasis: undefined, unit: "per_room_per_night", roomCount: input.roomCount, nightCount: 1, quantity: null,
      unitAmountCents: input.minCents, unitAmountMaxCents: input.maxCents, certainty: input.minCents === null ? "pending_confirmation" : "estimated", paymentStatus: "not_paid", source: "ai_draft",
      note: `${e.date}入住的一晚，${input.roomCount}房；此行只计1晚，整次入住${nightsBetween(input.checkIn, input.checkOut)}晚按日分行。手填预算不是酒店报价或订房凭证。` }));
  }
  const conditions = stayConditionChecks(originals, input), warnings = [...conditions.warnings, ...geography.map(result => result.reason)], conflicts = [...conditions.conflicts];
  const protectedIds = executionProtectedIds(execution.progress);
  if (originals.some((event) => protectedIds.has(event.id))) conflicts.push("本次入住包含当前、已到达或已完成的住宿，不能改写其地点、日期或入住资料。");
  const areaDistance = stayPointDistance(place, area.reference);
  if (input.kind === "hotel" && areaDistance !== null && areaDistance > 3000) warnings.push(`具体酒店距所选区域参考点直线约${(areaDistance / 1000).toFixed(1)}公里；位置取舍以实际酒店及重算路线为准。`);
  const pendingId = `stay-${originals[0].id}`.slice(0, 80);
  const pendingItems = plan.pendingItems.filter((p) => p.id !== pendingId);
  if (pendingItems.length < 24) pendingItems.push({ id: pendingId, category: "accommodation", title: "核对住宿房态与入住条件", reason: "确认具体酒店、实际房价、房型容量、入住/退房及寄存条件；应用只记录选择，不执行预订。", requiredBefore: input.checkIn });
  let proposed: PlanVersionRecord = { ...plan, events, places, costs, pendingItems };
  const refreshed = await preparePlanRouteChange(plan, proposed, { signal, mode: input.routeMode, forceEventIds: originals.map(event => event.id) });
  proposed = refreshed;
  warnings.push(...refreshed.routeImpact.warnings);
  for (const route of refreshed.routeImpact.changedRoutes) if (route.durationSeconds !== null && route.conflict) conflicts.push(route.conflict);
  const validation = validatePlan({ events, pendingItems }, plan.requestSnapshot, proposed.costs, plan.validationResults.scope);
  conflicts.push(...validation.errors); warnings.push(...validation.warnings);
  const afterBudget = calculateBudgetSummary(proposed.costs, plan.requestSnapshot), hardBudget = confirmedBudgetLimit(plan);
  if (hardBudget !== null && afterBudget.totalMaxCents !== null && afterBudget.totalMaxCents > hardBudget) conflicts.push("住宿调整后已知费用上界超过明确预算上限。");
  const walking = plan.requestSnapshot.constraints.join("；").match(/(?:每日|每天)?步行(?:距离)?(?:上限|不超过|最多)\s*(\d+(?:\.\d+)?)\s*(公里|千米|km|米)/i);
  if (walking) {
    const limit = Number(walking[1]) * (walking[2] === "米" ? 1 : 1000);
    for (const date of new Set(proposed.routeLegs.map((r) => r.date))) if (proposed.routeLegs.filter((r) => r.date === date && r.mode === "walking").reduce((s, r) => s + (r.distanceMeters ?? 0), 0) > limit) conflicts.push(`${date}已知步行距离超过明确的每日步行上限。`);
    warnings.push("未定位或未查询的步行距离仍未知，不能保证满足步行上限。");
  }
  if (input.routeMode === "driving" && plan.requestSnapshot.constraints.some((c) => /不自驾/.test(c))) warnings.push("驾车路线仅作乘车路径参考；不安排自驾，打车候车时间与车费未知。");
  const [afterLines, beforeLines] = await Promise.all([buildPlanRedlines(proposed), buildPlanRedlines(plan)]);
  for (const line of afterLines) {
    warnings.push(...line.input.blockers);
    for (const message of line.conflicts) {
      if (line.suggestedAt && message.startsWith("上一项结束于") && !beforeLines.find((l) => l.input.id === line.input.id)?.conflicts.includes(message)) conflicts.push(`固定交通红线：${message}`);
      else warnings.push(`固定交通红线：${message}`);
    }
    const incoming = proposed.routeLegs.find((r) => r.toEventId === line.input.eventId && ids.has(r.fromEventId));
    if (incoming && line.suggestedAt && Date.parse(`${incoming.date}T${incoming.departureTime}:00+08:00`) > Date.parse(line.suggestedAt)) conflicts.push("计划离店时刻晚于返程红线，请提前离店并重新查询路线。");
  }
  for (const old of plan.costs.filter(hasProtectedCostFact)) if (!proposed.costs.some((c) => c.id === old.id)) proposed.costs.push(old);
  active(signal);
  if ((await getPlanExecutionCapture(tripId, version, plan.editRevision)).revision !== execution.revision) throw new PlanConflictError("旅行执行进度或位置已经变化，请重新预览。");
  const now = Date.now();
  for (const [key, value] of previews) if (value.expires <= now) previews.delete(key);
  if (previews.size >= 100) previews.delete(previews.keys().next().value!);
  const previewToken = crypto.randomBytes(32).toString("base64url"), expires = now + 10 * 60_000;
  const result: StayPreview = { previewToken, expiresAt: new Date(expires).toISOString(), beforeBudget: calculateBudgetSummary(plan.costs, plan.requestSnapshot), afterBudget,
    changes: [`${input.kind === "hotel" ? "确认实际酒店" : "选择区域偏好"}：${name}。`, `${input.checkIn} 入住 → ${input.checkOut} 离店，共${nightsBetween(input.checkIn, input.checkOut)}晚、${input.roomCount}房；预算按每晚分别计一次。`,
      `次日${input.morningDepartureTime}从住宿出发；相邻路线、费用和红线按同一版本重新计算。`, "只确认地点与入住资料，不表示已预订、有房或已付款；实际酒店价格、房态需分别核对。"],
    warnings: [...new Set(warnings)], conflicts: [...new Set(conflicts)], canApply: conflicts.length === 0,
    routes: proposed.routeLegs.filter((r) => ids.has(r.fromEventId) || ids.has(r.toEventId)).map((r) => ({ label: `${events.find((e) => e.id === r.fromEventId)?.locationName} → ${events.find((e) => e.id === r.toEventId)?.locationName}`, date: r.date, durationSeconds: r.durationSeconds, source: r.scheduleBasis })) };
  previews.set(previewToken, { dataGeneration: capturedGeneration(), tripId, version, eventId, expires, result, edit: { tripId, expectedPlanVersion: version, expectedEditRevision: plan.editRevision, expectedInputFingerprint: planMutationFingerprint(plan), expectedExecutionRevision: execution.revision, eventId, targetType: "accommodation", action: "replace",
    event: events.find((e) => e.id === eventId)!, relatedEvents: events.filter((e) => ids.has(e.id) && e.id !== eventId), places, costs: proposed.costs, routeLegs: proposed.routeLegs, pendingItems, warnings: result.warnings } });
  return result;
});
export const applyAccommodation = businessOperation(async function applyAccommodation(tripId: string, version: number, eventId: string, token: string, signal?: AbortSignal) {
  active(signal);
  const cached = previews.get(token);
  if (cached) assertCapturedGeneration(cached.dataGeneration);
  if (!cached || cached.tripId !== tripId || cached.version !== version || cached.eventId !== eventId || cached.expires <= Date.now()) throw new PlanConflictError("住宿预览已过期或不属于本计划，请重新预览。");
  if (!cached.result.canApply) throw new PlanValidationError(cached.result.conflicts[0]);
  const ids = new Set([cached.eventId, ...(cached.edit.relatedEvents ?? []).map((e) => e.id)]);
  if (cached.edit.routeLegs.some((r) => (ids.has(r.fromEventId) || ids.has(r.toEventId)) && r.durationSeconds !== null && Date.now() - Date.parse(r.retrievedAt) > 15 * 60_000)) throw new PlanConflictError("路线已过期，请重新预览。");
  const saved = await savePlanRecommendationEdit({ ...cached.edit, abortSignal: signal });
  previews.delete(token);
  return saved;
});
