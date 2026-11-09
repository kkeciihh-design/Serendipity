import { businessOperation } from "./business-guard";
import crypto from "node:crypto";
import { z } from "zod";
import { getMapConfiguration } from "./map-settings";
import { getSettingsRecord } from "./settings";
import { capturePlanRouteState, PlanConflictError, PlanValidationError, savePlanRouteEdit, type PlanVersionRecord } from "./plan-service";
import { toGcj02, toWgs84 } from "./places";
import {
  arrivalForRoute,
  manualReferenceRoute,
  manualRouteEditSchema,
  parseAmapRoute,
  parseOsmRoute,
  queryRouteWithCandidateRecheck,
  readCachedRoute,
  routeLegSchema,
  routeCacheKey,
  routeModeSchema,
  writeCachedRoute,
  type RouteCandidateRecheck,
  type RouteLeg,
  type RouteMode,
} from "./routes";
import { planEventEnd, type PlanEvent } from "./plan";
import { cityRouteOriginIssue } from "./route-origin";
import { isRoutePair, routeDayEvents } from "./route-day";
import { eventPlaceResolution } from "./place-resolution";
import { bindRouteInputs, routeInputFingerprint } from "./route-impact";

export const routeQuerySchema = z.object({
  expectedEditRevision: z.number().int().nonnegative().optional(),
  fromEventId: z.string().min(1).max(80),
  toEventId: z.string().min(1).max(80),
  mode: routeModeSchema,
  departureTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  forceRefresh: z.boolean().optional(),
});

export class RouteServiceError extends Error {
  constructor(message: string, public status = 502) {
    super(message);
    this.name = "RouteServiceError";
  }
}

async function fetchRouteJsonUnshared(url: URL, signal?: AbortSignal) {
  const allowed = url.protocol === "https:" &&
    ["routing.openstreetmap.de", "restapi.amap.com"].includes(url.hostname) &&
    !url.port && !url.username && !url.password;
  if (!allowed) throw new RouteServiceError("路线请求地址不受支持。", 400);
  const timeout = AbortSignal.timeout(15_000);
  try {
    const response = await fetch(url, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: "error",
      cache: "no-store",
    });
    if (!response.ok || !response.body) throw new RouteServiceError("路线服务暂时不可用，请稍后重试。");
    const maxBytes = 2_000_000;
    if (Number(response.headers.get("content-length")) > maxBytes) {
      await response.body.cancel();
      throw new RouteServiceError("路线响应过大，请缩小范围后重试。");
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) throw new RouteServiceError("路线响应过大，请缩小范围后重试。");
        chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch (error) {
    if (error instanceof RouteServiceError) throw error;
    throw new RouteServiceError(timeout.aborted ? "路线查询超时，请重试。" : "路线服务连接失败，请检查网络后重试。");
  }
}

const inFlightRoutes = new Map<string, { controller: AbortController; promise: Promise<unknown>; subscribers: number }>();

/** Same provider request is shared, but each caller retains independent cancellation. */
export async function fetchRouteJson(url: URL, signal?: AbortSignal) {
  if (signal?.aborted) throw new PlanConflictError("本次路线查询已取消。");
  const key = url.href;
  let entry = inFlightRoutes.get(key);
  if (!entry) {
    const controller = new AbortController();
    entry = { controller, promise: fetchRouteJsonUnshared(url, controller.signal), subscribers: 0 };
    inFlightRoutes.set(key, entry);
    const current = entry;
    void entry.promise.then(() => { if (inFlightRoutes.get(key) === current) inFlightRoutes.delete(key); },
      () => { if (inFlightRoutes.get(key) === current) inFlightRoutes.delete(key); });
  }
  const shared = entry;
  shared.subscribers += 1;
  return new Promise<unknown>((resolve, reject) => {
    let done = false;
    const finish = (operation: () => void) => {
      if (done) return;
      done = true;
      signal?.removeEventListener("abort", abort);
      shared.subscribers -= 1;
      if (shared.subscribers === 0) {
        shared.controller.abort();
        if (inFlightRoutes.get(key) === shared) inFlightRoutes.delete(key);
      }
      operation();
    };
    const abort = () => finish(() => reject(new PlanConflictError("本次路线查询已取消。")));
    signal?.addEventListener("abort", abort, { once: true });
    shared.promise.then((result) => finish(() => resolve(result)), (error) => finish(() => reject(error)));
    if (signal?.aborted) abort();
  });
}

function assertAdjacentRoutePair(dayEvents: PlanEvent[], from: PlanEvent, to: PlanEvent) {
  const originIssue = cityRouteOriginIssue(from);
  if (originIssue) throw new PlanValidationError(originIssue);
  if (from.date !== to.date) throw new PlanValidationError("城市路线只能连接同一天的两个地点。");
  if (!isRoutePair(dayEvents, from.id, to.id)) {
    throw new PlanValidationError("只能按完整日程顺序查询当天相邻两个地点的路线，不能跳过未定位的活动。");
  }
}

function unavailableRoute(input: {
  id: string;
  fromEventId: string;
  toEventId: string;
  date: string;
  departureTime: string;
  mode: RouteMode;
  scheduleBasis: string;
  source: string;
  cacheKey: string;
  futureQueryCapability: boolean;
}): RouteLeg {
  const candidateRecheck: RouteCandidateRecheck = {
    attempts: 1,
    status: "not_applicable",
    requestedDepartureTime: input.departureTime,
    finalDepartureTime: input.departureTime,
    reason: "没有可用公共交通路线，未执行候选时刻复核。",
  };
  return {
    id: input.id,
    fromEventId: input.fromEventId,
    toEventId: input.toEventId,
    date: input.date,
    departureTime: input.departureTime,
    validFromTime: input.departureTime,
    validUntilTime: input.departureTime,
    arrivalDate: null,
    arrivalTime: null,
    mode: input.mode,
    status: "unavailable",
    sourceStatus: "unknown",
    applicability: "applicable",
    distanceMeters: null,
    durationSeconds: null,
    includedTimes: [],
    polyline: [],
    coordinateSystem: "WGS84",
    steps: [],
    futureQueryCapability: input.futureQueryCapability,
    candidateRecheck,
    scheduleBasis: input.scheduleBasis,
    cost: { minCents: null, maxCents: null, basis: "无可用路线，费用未知", source: input.source },
    cacheKey: input.cacheKey,
    source: input.source,
    retrievedAt: new Date().toISOString(),
    conflict: null,
  };
}

function routeIdentity(input: {
  tripId: string;
  fromEventId: string;
  toEventId: string;
  date: string;
  departureTime: string;
  mode: RouteMode;
  cacheKey: string;
}) {
  return crypto.createHash("sha256").update(JSON.stringify(input)).digest("hex").slice(0, 48);
}

export const searchAndSavePlanRoute = businessOperation(async function searchAndSavePlanRoute(tripId: string, version: number, input: unknown, signal?: AbortSignal) {
  const parsed = routeQuerySchema.parse(input);
  const captured = await capturePlanRouteState(tripId, version, parsed.expectedEditRevision);
  const plan = captured.plan;
  const route = await queryPlanRoute(plan, input, signal);
  return savePlanRouteEdit({ tripId, expectedPlanVersion: version, expectedEditRevision: captured.plan.editRevision, route, abortSignal: signal,
    expectedExecutionRevision: captured.expectedExecutionRevision, expectedInputFingerprint: captured.inputFingerprint });
});

// Read-only route adapter: replacement previews query their complete proposed
// snapshot before the single version transaction commits any state.
export async function queryPlanRoute(plan: Pick<PlanVersionRecord, "tripId" | "events" | "places">, input: unknown, signal?: AbortSignal): Promise<RouteLeg> {
  if (signal?.aborted) throw new PlanConflictError("本次路线查询已取消。");
  const parsed = routeQuerySchema.safeParse(input);
  if (!parsed.success) throw new PlanValidationError(parsed.error.issues[0]?.message ?? "路线查询格式不正确。");
  const tripId = plan.tripId;
  const to = plan.events.find((event) => event.id === parsed.data.toEventId);
  const dayEvents = to ? routeDayEvents(plan.events, to.date) : [];
  const from = dayEvents.find((event) => event.id === parsed.data.fromEventId);
  if (!from || !to) throw new PlanValidationError("没有找到路线连接的两个地点。");
  assertAdjacentRoutePair(dayEvents, from, to);
  const fromPlace = plan.places.find((place) => place.id === from.placeId);
  const toPlace = plan.places.find((place) => place.id === to.placeId);
  if (!fromPlace || !toPlace) throw new PlanValidationError("两个安排都必须先确认地点或选择来源地点。");
  if (![from, to].every((event) => eventPlaceResolution(event, plan.places).suitableForRouteEstimate)) throw new PlanValidationError("区域或歧义地点不适合作为精确路线端点，请先选择具体地点。");
  if ([from, to].some((event) => event.accommodationSelection?.kind === "area")) throw new PlanValidationError("住宿区域尚未确定具体酒店，请在住宿推荐确认酒店后查询精确路线。");
  const departureTime = parsed.data.departureTime ?? from.endTime;
  if (planEventEnd(from).getTime() > Date.parse(`${from.date}T${departureTime}:00+08:00`)) throw new PlanValidationError("出发时刻不能早于上一项结束时间。");

  const mode = parsed.data.mode;
  const settings = await getSettingsRecord();
  const provider = settings.mapProvider;
  const inputFingerprint = routeInputFingerprint(plan, { fromEventId: from.id, toEventId: to.id, mode, departureTime, date: from.date });
  const cacheKey = routeCacheKey({
    date: from.date,
    departureTime,
    mode,
    provider,
    coordinateSystem: `${fromPlace.coordinateSystem}:${toPlace.coordinateSystem}`,
    inputFingerprint,
    from: { longitude: fromPlace.longitude, latitude: fromPlace.latitude },
    to: { longitude: toPlace.longitude, latitude: toPlace.latitude },
  });
  const id = routeIdentity({ tripId, fromEventId: from.id, toEventId: to.id, date: from.date, departureTime, mode, cacheKey });
  const cached = parsed.data.forceRefresh ? null : readCachedRoute(cacheKey);
  if (cached && cached.fromEventId === from.id && cached.toEventId === to.id) {
    if (signal?.aborted) throw new PlanConflictError("本次路线查询已取消。");
    return bindRouteInputs(cached, plan);
  }

  const common = { id, fromEventId: from.id, toEventId: to.id, date: from.date, departureTime, mode, cacheKey };
  let route: RouteLeg;
  if (provider === "amap") {
    const configuration = await getMapConfiguration();
    const fromCoordinate = toGcj02(fromPlace, fromPlace.coordinateSystem);
    const toCoordinate = toGcj02(toPlace, toPlace.coordinateSystem);
    const url = new URL(mode === "public_transit"
      ? "https://restapi.amap.com/v3/direction/transit/integrated"
      : `https://restapi.amap.com/v3/direction/${mode === "walking" ? "walking" : "driving"}`);
    url.search = new URLSearchParams({
      key: configuration.webServiceKey,
      origin: `${fromCoordinate.longitude.toFixed(6)},${fromCoordinate.latitude.toFixed(6)}`,
      destination: `${toCoordinate.longitude.toFixed(6)},${toCoordinate.latitude.toFixed(6)}`,
      extensions: "all",
      output: "JSON",
      ...(mode === "public_transit" ? { city: fromPlace.city, cityd: toPlace.city, date: from.date, time: departureTime, strategy: "0" } : {}),
    }).toString();
    const result = await queryRouteWithCandidateRecheck(async () => {
      const payload = await fetchRouteJson(url, signal);
      const parsedRoute = parseAmapRoute(payload, mode);
      const arrival = arrivalForRoute(from.date, departureTime, parsedRoute.durationSeconds);
      return {
        route: {
          ...common,
          validFromTime: departureTime,
          validUntilTime: departureTime,
          arrivalDate: parsedRoute.available ? arrival.date : null,
          arrivalTime: parsedRoute.available ? arrival.time : null,
          status: !parsedRoute.available ? "unavailable" : mode === "public_transit" ? "pending_confirmation" : mode === "driving" ? "estimated" : "verified",
          sourceStatus: parsedRoute.available ? "valid_reference" : "unknown",
          applicability: "applicable",
          distanceMeters: parsedRoute.available ? parsedRoute.distanceMeters : null,
          durationSeconds: parsedRoute.available ? parsedRoute.durationSeconds : null,
          includedTimes: parsedRoute.includedTimes,
          polyline: parsedRoute.polyline,
          coordinateSystem: "GCJ-02",
          steps: parsedRoute.steps,
          futureQueryCapability: false,
          candidateRecheck: {
            attempts: 1,
            status: "converged",
            requestedDepartureTime: departureTime,
            finalDepartureTime: departureTime,
            reason: "首轮查询已返回适用出发时刻的路线。",
          },
          scheduleBasis: parsedRoute.scheduleBasis,
          cost: parsedRoute.cost,
          source: "高德路径规划 Web 服务",
          retrievedAt: new Date().toISOString(),
          conflict: null,
        } satisfies RouteLeg,
        needsCandidateRecheck: false,
      };
    }, departureTime);
    route = result.route;
  } else if (mode === "public_transit") {
    route = unavailableRoute({
      ...common,
      scheduleBasis: "当前免费地图方案没有公共交通路线服务；未虚构班次、耗时或票价。",
      source: "免费地图方案能力限制",
      futureQueryCapability: false,
    });
  } else {
    const fromCoordinate = toWgs84(fromPlace, fromPlace.coordinateSystem);
    const toCoordinate = toWgs84(toPlace, toPlace.coordinateSystem);
    const url = new URL(`https://routing.openstreetmap.de/routed-${mode === "walking" ? "foot" : "car"}/route/v1/driving/${fromCoordinate.longitude},${fromCoordinate.latitude};${toCoordinate.longitude},${toCoordinate.latitude}`);
    url.search = new URLSearchParams({ overview: "full", geometries: "polyline", steps: "true" }).toString();
    const payload = await fetchRouteJson(url, signal);
    const parsedRoute = parseOsmRoute(payload);
    const arrival = arrivalForRoute(from.date, departureTime, parsedRoute.durationSeconds);
    route = {
      ...common,
      validFromTime: departureTime,
      validUntilTime: departureTime,
      arrivalDate: arrival.date,
      arrivalTime: arrival.time,
      status: mode === "walking" ? "verified" : "estimated",
      sourceStatus: "valid_reference",
      applicability: "applicable",
      distanceMeters: parsedRoute.distanceMeters,
      durationSeconds: parsedRoute.durationSeconds,
      includedTimes: mode === "walking" ? ["walking"] : ["driving"],
      polyline: parsedRoute.polyline,
      coordinateSystem: "WGS84",
      steps: parsedRoute.steps,
      futureQueryCapability: false,
      candidateRecheck: {
        attempts: 1,
        status: "not_applicable",
        requestedDepartureTime: departureTime,
        finalDepartureTime: departureTime,
        reason: "步行/驾车道路查询不依赖班次候选，结果仅绑定本次出发时刻。",
      },
      scheduleBasis: mode === "walking"
        ? "按指定出发时刻查询的步行道路；耗时来自路线服务，未包含异常等待。"
        : "按指定出发时刻查询的驾车道路；未包含叫车等候、实时路况和停车时间。",
      cost: mode === "walking"
        ? { minCents: 0, maxCents: 0, basis: "步行无车费", source: "规则估算" }
        : { minCents: null, maxCents: null, basis: "OSRM 未返回打车计价费用；等候、起步价和堵车需另行确认", source: "OpenStreetMap / OSRM" },
      cacheKey,
      source: "OpenStreetMap / OSRM",
      retrievedAt: new Date().toISOString(),
      conflict: null,
    };
  }
  if ([fromPlace, toPlace].some((place) => place.confirmation === "source_resolved") && route.status !== "unavailable") {
    route = { ...route, status: route.status === "verified" ? "estimated" : route.status,
      scheduleBasis: `${route.scheduleBasis}；端点来自来源解析，具体入口尚未经用户核对。`.slice(0, 240) };
  }
  route = routeLegSchema.parse(bindRouteInputs(route, plan));
  if (signal?.aborted) throw new PlanConflictError("本次路线查询已取消。");
  writeCachedRoute(cacheKey, route);
  return route;
}

export const saveManualPlanRoute = businessOperation(async function saveManualPlanRoute(tripId: string, version: number, input: unknown, signal?: AbortSignal) {
  const parsed = manualRouteEditSchema.extend({ expectedEditRevision: z.number().int().nonnegative().optional() }).safeParse(input);
  if (!parsed.success) throw new PlanValidationError(parsed.error.issues[0]?.message ?? "人工路线记录格式不正确。");
  const captured = await capturePlanRouteState(tripId, version, parsed.data.expectedEditRevision);
  const plan = captured.plan;
  const to = plan.events.find((event) => event.id === parsed.data.toEventId);
  const dayEvents = to ? routeDayEvents(plan.events, to.date) : [];
  const from = dayEvents.find((event) => event.id === parsed.data.fromEventId);
  if (!from || !to) throw new PlanValidationError("没有找到路线连接的两个地点。");
  assertAdjacentRoutePair(dayEvents, from, to);
  if ([from, to].some((event) => event.accommodationSelection?.kind === "area")) throw new PlanValidationError("住宿区域尚未确定具体酒店，请先确认酒店再记录接驳。");
  if (!plan.places.some((place) => place.id === from.placeId) || !plan.places.some((place) => place.id === to.placeId)) {
    throw new PlanValidationError("两个安排都必须先确认地点。");
  }
  if (![from, to].every((event) => eventPlaceResolution(event, plan.places).suitableForRouteEstimate)) throw new PlanValidationError("请先核对具体入口，区域参考点不能保存精确接驳。");
  if (planEventEnd(from).getTime() > Date.parse(`${from.date}T${parsed.data.departureTime}:00+08:00`)) {
    throw new PlanValidationError("出发时刻不能早于上一项结束时间。");
  }
  const route = bindRouteInputs(manualReferenceRoute({ tripId, date: from.date, edit: parsed.data }), plan);
  return savePlanRouteEdit({ tripId, expectedPlanVersion: version, expectedEditRevision: captured.plan.editRevision, route, abortSignal: signal,
    expectedExecutionRevision: captured.expectedExecutionRevision, expectedInputFingerprint: captured.inputFingerprint });
});
