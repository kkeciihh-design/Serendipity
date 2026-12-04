import crypto from "node:crypto";
import type { PlanEvent } from "./plan";
import type { Place } from "./places";
import { eventPlaceResolution } from "./place-resolution";
import { routeAdjacentPairs, routeDayEvents, routeTransportCoverage } from "./route-day";
import { cityRouteOriginIssue } from "./route-origin";
import { invalidateRouteReference, routeConflict, type RouteLeg, type RouteMode } from "./routes";

export type RoutePlanInput = { tripId: string; events: PlanEvent[]; places: Place[]; routeLegs: RouteLeg[] };
type RoutePair = ReturnType<typeof routeAdjacentPairs>[number];
const digest = (value: unknown) => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
const pairKey = (from: string, to: string, date: string) => `${date}:${from}:${to}`;

function placeInput(event: PlanEvent, places: Place[]) {
  const resolution = eventPlaceResolution(event, places);
  const place = resolution.place;
  return place ? { id: place.id, provider: place.provider, poiId: place.poiId, precision: place.precision,
    coordinateSystem: place.coordinateSystem, latitude: place.latitude, longitude: place.longitude,
    city: place.city, name: place.name, branchName: place.branchName, entranceName: place.entranceName }
    : { id: event.placeId ?? null, resolution: resolution.state };
}

/** Only route inputs participate: notes, locks, payment facts and confirmation copy do not. */
export function routeInputFingerprint(plan: Pick<RoutePlanInput, "events" | "places">,
  input: { fromEventId: string; toEventId: string; mode: RouteMode; departureTime: string; date?: string }) {
  const to = plan.events.find((event) => event.id === input.toEventId);
  const from = to && routeDayEvents(plan.events, to.date).find((event) => event.id === input.fromEventId);
  const coverage = routeTransportCoverage(plan.events, input.fromEventId, input.toEventId, input.date);
  return digest({ version: 1, mode: input.mode, departureTime: input.departureTime,
    from: from ? { id: from.id, date: from.date, endDate: from.endDate, endTime: from.endTime, type: from.type,
      place: placeInput(from, plan.places), accommodationKind: from.accommodationSelection?.kind } : null,
    to: to ? { id: to.id, date: to.date, startTime: to.startTime, type: to.type,
      place: placeInput(to, plan.places), accommodationKind: to.accommodationSelection?.kind } : null,
    coverage,
    transportInputs: plan.events.filter((event) => coverage?.transportEventIds.includes(event.id)).map((event) => ({
      id: event.id, date: event.date, endDate: event.endDate, startTime: event.startTime, endTime: event.endTime,
      transportLegId: event.transportLegId, place: placeInput(event, plan.places),
    })),
  });
}

export function routeCoverageMatches(route: RouteLeg, events: PlanEvent[]) {
  const expected = routeTransportCoverage(events, route.fromEventId, route.toEventId, route.date);
  if (!expected) return false;
  if (route.transportEventIds && digest([...route.transportEventIds].sort()) !== digest([...expected.transportEventIds].sort())) return false;
  if (route.coverage && digest(route.coverage) !== digest(expected)) return false;
  return true;
}

export function bindRouteInputs(route: RouteLeg, plan: Pick<RoutePlanInput, "events" | "places">): RouteLeg {
  const coverage = routeTransportCoverage(plan.events, route.fromEventId, route.toEventId, route.date);
  if (!coverage) return { ...invalidateRouteReference(route, route.date, route.departureTime), applicability: "unproven" };
  return { ...route, coverage, transportEventIds: coverage.transportEventIds, inputFingerprint: routeInputFingerprint(plan, route),
    sourceStatus: route.sourceStatus ?? (route.status === "unavailable" ? "unknown" : route.durationSeconds !== null ? "valid_reference" : "unknown"),
    applicability: route.applicability ?? "applicable" };
}

function changedEventIds(before: RoutePlanInput, proposed: RoutePlanInput) {
  const fields = (event: PlanEvent, plan: RoutePlanInput) => ({ id: event.id, date: event.date, endDate: event.endDate,
    startTime: event.startTime, endTime: event.endTime, type: event.type, transportLegId: event.transportLegId,
    place: placeInput(event, plan.places), accommodationSelection: event.accommodationSelection ? {
      kind: event.accommodationSelection.kind, morningDepartureTime: event.accommodationSelection.morningDepartureTime,
    } : null });
  const original = new Map(before.events.map((event) => [event.id, digest(fields(event, before))]));
  const changed = proposed.events.filter((event) => original.get(event.id) !== digest(fields(event, proposed))).map((event) => event.id);
  return [...new Set([...changed, ...before.events.filter((event) => !proposed.events.some((next) => next.id === event.id)).map((event) => event.id)])];
}

export function classifyRouteImpact(before: RoutePlanInput, proposed: RoutePlanInput, options: { defaultMode?: RouteMode; mode?: RouteMode; now?: string; forceEventIds?: string[] } = {}) {
  const affectedEventIds = [...new Set([...changedEventIds(before, proposed), ...options.forceEventIds ?? []])];
  const beforePairs = routeAdjacentPairs(before.events);
  const pairs = routeAdjacentPairs(proposed.events);
  const pairKeys = new Set(pairs.map((pair) => pairKey(pair.from.id, pair.to.id, pair.date)));
  const removedRoutes = before.routeLegs.filter((route) => !pairKeys.has(pairKey(route.fromEventId, route.toEventId, route.date)));
  const unchangedRoutes: RouteLeg[] = [];
  const changes: { pair: RoutePair; prior?: RouteLeg; mode: RouteMode; departureTime: string; fingerprint: string; dateMismatch?: boolean; forceRefresh?: boolean }[] = [];
  for (const pair of pairs) {
    if (cityRouteOriginIssue(pair.from)) continue;
    const prior = before.routeLegs.find((route) => pairKey(route.fromEventId, route.toEventId, route.date) === pairKey(pair.from.id, pair.to.id, pair.date));
    const nextRoute = proposed.routeLegs.find((route) => pairKey(route.fromEventId, route.toEventId, route.date) === pairKey(pair.from.id, pair.to.id, pair.date));
    const oldPair = beforePairs.find((old) => pairKey(old.from.id, old.to.id, old.date) === pairKey(pair.from.id, pair.to.id, pair.date));
    const coverage = routeTransportCoverage(proposed.events, pair.from.id, pair.to.id, pair.date);
    if (!coverage) continue;
    if (!prior && [pair.from, pair.to].some((event) => !eventPlaceResolution(event, proposed.places).suitableForRouteEstimate || event.accommodationSelection?.kind === "area")) continue;
    const involvedChange = [pair.from.id, pair.to.id, ...coverage.transportEventIds].some((id) => affectedEventIds.includes(id));
    const forced = [pair.from.id, pair.to.id, ...coverage.transportEventIds].some((id) => options.forceEventIds?.includes(id));
    const mode = (involvedChange || !oldPair ? options.mode : undefined) ?? nextRoute?.mode ?? prior?.mode ?? options.defaultMode ?? "driving";
    let departureTime = oldPair?.from.endTime === pair.from.endTime && prior?.departureTime && prior.departureTime >= pair.from.endTime ? prior.departureTime : pair.from.endTime;
    const now = options.now ? Date.parse(options.now) : NaN;
    const future = Date.parse(`${pair.to.date}T${pair.to.startTime}:00+08:00`) > now;
    const delayed = future && Date.parse(`${pair.date}T${departureTime}:00+08:00`) < now;
    const stale = Boolean(prior && future && mode !== "walking" && now - Date.parse(prior.retrievedAt) >= 60_000);
    let dateMismatch = false;
    if (delayed) {
      const localNow = new Date(Math.ceil(now / 60_000) * 60_000 + 8 * 3600_000).toISOString();
      departureTime = localNow.slice(11, 16);
      dateMismatch = localNow.slice(0, 10) !== pair.date;
    }
    const input = { fromEventId: pair.from.id, toEventId: pair.to.id, date: pair.date, mode, departureTime };
    const fingerprint = routeInputFingerprint(proposed, input);
    if (prior && oldPair && !forced && !delayed && !stale && routeCoverageMatches(prior, proposed.events) &&
      fingerprint === routeInputFingerprint(before, { ...prior, mode: prior.mode })) {
      unchangedRoutes.push(prior);
    } else if (prior || (affectedEventIds.length > 0 && (!oldPair || involvedChange))) {
      changes.push({ pair, prior, mode, departureTime, fingerprint, dateMismatch, forceRefresh: delayed || stale });
    }
  }
  return { affectedEventIds, unchangedRoutes, changes, removedRoutes,
    inputFingerprint: digest({ version: 1, changes: changes.map(({ fingerprint }) => fingerprint), removed: removedRoutes.map((route) => route.id) }) };
}

function pendingRoute(plan: RoutePlanInput, change: ReturnType<typeof classifyRouteImpact>["changes"][number], reason: string): RouteLeg {
  const { pair, prior, mode, departureTime, fingerprint } = change;
  const seed: RouteLeg = prior ?? { id: `route-${fingerprint.slice(0, 48)}`, fromEventId: pair.from.id, toEventId: pair.to.id,
    date: pair.date, departureTime, validFromTime: departureTime, validUntilTime: departureTime,
    arrivalDate: null, arrivalTime: null, mode, status: "pending_confirmation", distanceMeters: null, durationSeconds: null,
    includedTimes: [], polyline: [], coordinateSystem: "WGS84", steps: [], futureQueryCapability: false,
    candidateRecheck: { attempts: 1, status: "not_applicable", requestedDepartureTime: departureTime, finalDepartureTime: departureTime, reason },
    scheduleBasis: reason, cost: { minCents: null, maxCents: null, basis: "路线尚待核对，费用未知", source: "行程邻接推导" },
    cacheKey: fingerprint, source: "行程邻接推导", retrievedAt: new Date().toISOString(), conflict: null };
  // Unknown duration cannot prove a timing collision. Keep the missing-route
  // warning and unknown fare, while a known departure-date mismatch still blocks.
  return bindRouteInputs({ ...invalidateRouteReference(seed, pair.date, departureTime), mode,
    scheduleBasis: reason.slice(0, 240), conflict: change.dateMismatch ? reason : null }, plan);
}

/** Network preparation only. The caller owns capture, CAS, costs and the single commit transaction. */
export async function prepareRouteImpact(before: RoutePlanInput, proposed: RoutePlanInput,
  options: { signal?: AbortSignal; defaultMode?: RouteMode; mode?: RouteMode; now?: string; forceEventIds?: string[] } = {}) {
  const assertActive = () => { if (options.signal?.aborted) throw new DOMException("路线更新已取消。", "AbortError"); };
  assertActive();
  const impact = classifyRouteImpact(before, proposed, options);
  const changedRoutes: RouteLeg[] = new Array(impact.changes.length);
  const warnings: string[] = [];
  let index = 0;
  const { queryPlanRoute } = await import("./route-service");
  await Promise.all(Array.from({ length: Math.min(3, impact.changes.length) }, async () => {
    while (index < impact.changes.length) {
      const currentIndex = index++;
      const change = impact.changes[currentIndex];
      assertActive();
      const { pair, prior, mode, departureTime } = change;
      let route: RouteLeg;
      const reason = change.dateMismatch ? "当前出发日期与行程边不符，原参考已失效；请核对行程日期与接驳。" :
        prior?.manualReference && mode === prior.mode ? "日程或地点已变化，人工参考需按新端点与出发时刻重新核对。" :
        [pair.from, pair.to].some((event) => !eventPlaceResolution(event, proposed.places).suitableForRouteEstimate || event.accommodationSelection?.kind === "area")
          ? "正式邻站尚有未解析或区域地点，不能跳过它查询直达路线；请确认具体入口。" : null;
      if (reason) route = pendingRoute(proposed, change, reason);
      else {
        try {
          route = await queryPlanRoute(proposed, { fromEventId: pair.from.id, toEventId: pair.to.id, mode, departureTime, forceRefresh: change.forceRefresh }, options.signal);
          route = { ...route, conflict: route.durationSeconds === null ? null : routeConflict({ route, earliestDate: pair.to.date, earliestStartTime: pair.to.startTime }) };
        } catch {
          assertActive();
          route = pendingRoute(proposed, change, "未取得适用当前端点和时刻的新路线，旧路径、耗时及未确认路线价格已失效；可重试或填写人工参考。");
        }
      }
      if (route.sourceStatus !== "valid_reference") warnings.push(`${pair.from.title} → ${pair.to.title}：${route.scheduleBasis}`);
      if (!prior && mode === "driving") warnings.push(`${pair.from.title} → ${pair.to.title} 暂按驾车道路预估；未确认打车报价，可在地图切换方式。`);
      changedRoutes[currentIndex] = route;
    }
  }));
  assertActive();
  return { ...impact, routeLegs: [...impact.unchangedRoutes, ...changedRoutes], changedRoutes, warnings };
}
