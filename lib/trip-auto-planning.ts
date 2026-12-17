import { isFieldReview } from "./request-reconciliation";
import { newPlanningTraceId, planningHeaders, type PlanningActor } from "./planning-trace";
import {
  explicitTripDays,
  normalizeRequestSnapshot,
  requestToday,
  resolveRelativeDates,
  applyCalendarEdits,
  validateRequestSnapshot,
  type RequestSnapshot,
} from "./trip-request";
import type { TripRequestRecord } from "./trip-request-service";
import type { PlanVersionRecord } from "./plan-service";
import { chineseNumber } from "./request-time-facts";
import { preserveExplicitTransportTimes } from "./trip-hard-constraints";

export const AUTO_PLANNING_STAGES = [
  { id: "saving", label: "正在保存旅行想法..." },
  { id: "understanding", label: "正在理解你的旅行想法..." },
  { id: "preparing", label: "正在补齐日期与出行偏好..." },
  { id: "confirming", label: "正在确认本次旅行需求..." },
  { id: "planning", label: "正在为你排布每日行程..." },
] as const;

export type AutoPlanningStage = (typeof AUTO_PLANNING_STAGES)[number]["id"];

function addDays(value: string, days: number) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function suggestedStartDate(originalRequest: string, now: Date) {
  const today = requestToday(now);
  // Keep a stated approximate month instead of replacing it with next week.
  const monthPeriod = originalRequest.match(/(?:(\d{4})年)?(\d{1,2})\s*月\s*(初|上旬|中旬|中|下旬|底|末)/);
  if (monthPeriod) {
    const month = Number(monthPeriod[2]);
    if (month >= 1 && month <= 12) {
      const day = /初|上旬/.test(monthPeriod[3]) ? "01" : /中/.test(monthPeriod[3]) ? "15" : "25";
      let year = Number(monthPeriod[1] ?? today.slice(0, 4));
      let value = `${year}-${String(month).padStart(2, "0")}-${day}`;
      if (!monthPeriod[1] && value < today) {
        // If we are already in the requested period, use a nearby future day.
        if (value.slice(0, 7) === today.slice(0, 7)) return addDays(today, 1);
        year += 1;
        value = `${year}-${String(month).padStart(2, "0")}-${day}`;
      }
      return value;
    }
  }
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  return addDays(today, (8 - weekday) % 7 || 7);
}

/** Defaults are opt-in for one-click creation; manual draft validation stays strict. */
export function completeAutoPlanningRequest(
  originalRequest: string,
  extracted: RequestSnapshot,
  now = new Date(),
): RequestSnapshot {
  const snapshot = applyCalendarEdits(resolveRelativeDates(originalRequest, normalizeRequestSnapshot({
    ...extracted,
    fieldSources: { ...extracted.fieldSources },
  }), now), extracted);
  if (snapshot.factDiagnostics?.some((item) => item.code === "ambiguous_date")) return snapshot;
  const nights = originalRequest.match(/(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*(?:晚|夜)/)?.[1];
  const statedDays = explicitTripDays(originalRequest) ?? (nights ? chineseNumber(nights) + 1 : null);
  const days = statedDays ?? 2;

  if (!snapshot.startDate && !snapshot.endDate) {
    snapshot.startDate = suggestedStartDate(originalRequest, now);
    snapshot.endDate = addDays(snapshot.startDate, days - 1);
    snapshot.fieldSources.startDate = "default_assumption";
    snapshot.fieldSources.endDate = "default_assumption";
  } else if (snapshot.startDate && !snapshot.endDate) {
    snapshot.endDate = addDays(snapshot.startDate, days - 1);
    snapshot.fieldSources.endDate = statedDays === null ? "default_assumption" : "program_derived";
  } else if (!snapshot.startDate && snapshot.endDate) {
    snapshot.startDate = addDays(snapshot.endDate, -(days - 1));
    snapshot.fieldSources.startDate = statedDays === null ? "default_assumption" : "program_derived";
  }
  // No amount was provided: leave the optional budget genuinely unspecified.
  if (snapshot.budgetAmountCents === null) {
    snapshot.budgetScope = null;
    snapshot.fieldSources.budgetScope = "unspecified";
  }
  return preserveExplicitTransportTimes(snapshot, originalRequest);
}

export class AutoPlanningError extends Error {
  constructor(
    message: string,
    readonly tripId: string | null,
    readonly recoverInWorkspace: boolean,
  ) {
    super(message);
    this.name = "AutoPlanningError";
  }
}

export function autoPlanningRecoveryUrl(tripId: string, message: string) {
  const query = new URLSearchParams({ planningNotice: message });
  return `/trips/${encodeURIComponent(tripId)}?${query}`;
}

type PlanningFetch = (input: string, init?: RequestInit) => Promise<Response>;
const isAIStage = (stage: AutoPlanningStage) => stage === "understanding" || stage === "planning";

class PlanningRequestError extends AutoPlanningError {
  constructor(
    message: string,
    tripId: string | null,
    recoverInWorkspace: boolean,
    readonly retryable = false,
    readonly conflict = false,
    readonly reloadRequired = false,
  ) {
    super(message, tripId, recoverInWorkspace);
  }
}

async function planningRequest<T>(
  context: { fetcher: PlanningFetch; tripId: string | null; stage: AutoPlanningStage; traceId: string; actor: PlanningActor; frontendAttempt?: number; signal?: AbortSignal },
  url: string,
  method: string,
  body?: unknown,
): Promise<T> {
  let response: Response;
  try {
    response = await context.fetcher(url, {
      method,
      signal: context.signal,
      ...(method === "GET" ? { cache: "no-store" } : {}),
      headers: { ...planningHeaders(context.traceId, context.actor, context.frontendAttempt), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (error) {
    if (context.signal?.aborted) throw error;
    const transient = error instanceof TypeError || (error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name));
    const aiFailure = isAIStage(context.stage);
    throw new PlanningRequestError(
      aiFailure
        ? "本次 AI 连接中断，已停止等待。旅行想法已保存，你可以手动重试。"
        : context.tripId
          ? "旅行已保存，规划暂时中断。请重试，或打开已保存旅行继续；不会重复创建。"
          : "保存失败。你输入的内容没有丢，请稍后重试。",
      context.tripId, aiFailure, transient,
    );
  }
  const payload = await response.json().catch(() => null);
  context.signal?.throwIfAborted();
  if (!response.ok) {
    // Restore and revision conflicts always stop writes, including automatic retries.
    const interrupted = response.status === 409 || response.status === 423 || Boolean(payload?.reloadRequired);
    const generationInProgress = context.stage === "planning" && response.status === 409 &&
      payload?.category === "generation_in_progress" && !payload?.reloadRequired;
    const aiFailure = (!interrupted || generationInProgress) && isAIStage(context.stage);
    const detail = typeof payload?.error === "string" ? payload.error : `请求未完成（HTTP ${response.status}），请稍后重试。`;
    const timeout = payload?.category === "timeout" || (!payload?.category && [408, 504].includes(response.status));
    const connectionInterrupted = payload?.category === "network" || (!payload?.category && [502, 503].includes(response.status));
    const message = generationInProgress
      ? "旅行想法已保存，行程仍在生成中。稍后可以在这里查看或重试。"
      : aiFailure
      ? timeout
        ? "本次生成超时，已停止等待。旅行想法已保存，你可以手动重试。"
        : connectionInterrupted
          ? "本次 AI 连接中断，已停止等待。旅行想法已保存，你可以手动重试。"
        : payload?.category === "configuration"
        ? "旅行想法已保存。请先在设置中配置可用的 AI 服务，之后即可继续生成行程。"
        : `旅行想法已保存，AI 暂时未能完成规划。${detail} 稍后可以一键重试生成行程。`
      : detail;
    const retryable = !interrupted && (
      ["timeout", "network"].includes(payload?.category) ||
      (!payload?.category && [408, 502, 503, 504].includes(response.status)) || !payload
    );
    throw new PlanningRequestError(message, context.tripId, aiFailure, retryable, response.status === 409, response.status === 423 || Boolean(payload?.reloadRequired));
  }
  if (!payload) {
    // A truncated success response may already have committed its plan.
    throw new PlanningRequestError("本次服务响应未能读取，已停止等待。旅行想法已保存，你可以手动重试。", context.tripId, isAIStage(context.stage), true);
  }
  return payload as T;
}

export type PlanningExpectation = {
  expectedRequestRevision: number;
  expectedPlanVersion: number | null;
};

/** Only the next current version for this exact request can resolve an ambiguous write. */
export function findExpectedPlan<T extends Pick<PlanVersionRecord, "isCurrent" | "requirementUpToDate" | "requestRevision" | "versionNumber">>(plans: T[], expected: PlanningExpectation) {
  return plans.find(plan => plan.isCurrent && plan.requirementUpToDate &&
    plan.requestRevision === expected.expectedRequestRevision && plan.versionNumber === (expected.expectedPlanVersion ?? 0) + 1);
}

export type PlanningTrip = { id: string; title: string; status: string; createdAt: string; updatedAt: string };

/** One read of each resource; callers supply a fresh signal after canceling a write. */
export async function readPlanningState(input: { tripId: string; fetcher: PlanningFetch; signal: AbortSignal; traceId: string }) {
  const context = { ...input, actor: "system" as const, stage: "saving" as const };
  const [trip, request, plans] = await Promise.all([
    planningRequest<{ trip: PlanningTrip }>(context, `/api/trips/${input.tripId}`, "GET"),
    planningRequest<{ request: TripRequestRecord }>(context, `/api/trips/${input.tripId}/request`, "GET"),
    planningRequest<{ plans: PlanVersionRecord[] }>(context, `/api/trips/${input.tripId}/plans`, "GET"),
  ]);
  return { ...trip, ...request, ...plans };
}

/** One generation write per user operation, followed only by a read on an ambiguous failure. */
export async function generatePlanWithRetry(input: {
  tripId: string;
  expectedRequestRevision: number;
  expectedPlanVersion: number | null;
  expectedEditRevision?: number;
  fetcher: PlanningFetch;
  signal?: AbortSignal;
  traceId?: string;
  actor?: PlanningActor;
}): Promise<{ plan: PlanVersionRecord }> {
  const traceId = input.traceId ?? newPlanningTraceId();
  const context = { traceId, actor: "system" as const, fetcher: input.fetcher, tripId: input.tripId, stage: "planning" as const, signal: input.signal };
  const generate = () => planningRequest<{ plan: PlanVersionRecord }>({
    ...context, frontendAttempt: 1, actor: input.actor ?? (input.traceId ? "system" : "user"),
  }, `/api/trips/${input.tripId}/plans/generate`, "POST", {
    expectedRequestRevision: input.expectedRequestRevision,
    expectedPlanVersion: input.expectedPlanVersion,
    expectedEditRevision: input.expectedEditRevision ?? 0,
  });
  const completedPlan = async () => {
    input.signal?.throwIfAborted();
    try {
      const { plans } = await planningRequest<{ plans: PlanVersionRecord[] }>({ ...context, frontendAttempt: 1 }, `/api/trips/${input.tripId}/plans`, "GET");
      return Array.isArray(plans) ? findExpectedPlan(plans, input) : undefined;
    } catch (error) {
      if (input.signal?.aborted || !(error instanceof PlanningRequestError) || !error.retryable) throw error;
      // A failed read must never cause another generation write.
      return undefined;
    }
  };

  input.signal?.throwIfAborted();
  try {
    return await generate();
  } catch (error) {
    if (input.signal?.aborted || !(error instanceof PlanningRequestError) || !error.retryable) throw error;
    const saved = await completedPlan();
    if (saved) return { plan: saved };
    throw error;
  }
}

/** Each dependent write uses the revision actually returned by the previous write. */
export async function createTripWithPlan(input: {
  originalRequest: string;
  fetcher: PlanningFetch;
  onStage?: (stage: AutoPlanningStage) => void;
  onTripId?: (tripId: string) => void;
  onRequest?: (request: TripRequestRecord) => void;
  onPlan?: (plan: PlanVersionRecord) => void;
  now?: Date;
  existingTripId?: string;
  signal?: AbortSignal;
  traceId?: string;
  actor?: PlanningActor;
}) {
  let tripId: string | null = input.existingTripId ?? null;
  let stage: AutoPlanningStage = "saving";
  const changeStage = (next: AutoPlanningStage) => {
    stage = next;
    input.onStage?.(next);
  };
  const traceId = input.traceId ?? newPlanningTraceId();
  if (tripId) input.onTripId?.(tripId);
  let actor: PlanningActor = input.actor ?? (input.traceId ? "system" : "user");
  const api = <T>(url: string, method: string, body?: unknown) => {
    const request = planningRequest<T>({ fetcher: input.fetcher, tripId, stage, traceId, actor, signal: input.signal }, url, method, body);
    actor = "system";
    return request;
  };

  try {
    changeStage("saving");
    let record: TripRequestRecord | null = null;
    let revision: number;
    if (tripId) {
      const result = await api<{ request: TripRequestRecord }>(`/api/trips/${tripId}/request`, "GET");
      record = result.request;
      input.onRequest?.(record);
      if (record.originalRequest !== input.originalRequest) {
        throw new AutoPlanningError("这趟旅行的想法已修改，请打开已保存旅行查看最新内容。", tripId, false);
      }
      revision = record.requestRevision;
    } else {
      const result = await api<{ trip: { id: string; request: { requestRevision: number } } }>("/api/trips", "POST", { originalRequest: input.originalRequest });
      tripId = result.trip.id;
      input.onTripId?.(tripId);
      revision = result.trip.request.requestRevision;
    }

    if (!record?.extractedRequest) {
      changeStage("understanding");
      record = (await api<{ request: TripRequestRecord }>(`/api/trips/${tripId}/request/extract`, "POST", { expectedRequestRevision: revision })).request;
      input.onRequest?.(record);
    }
    if (!record.extractedRequest) {
      throw new AutoPlanningError("旅行想法已保存，但 AI 没有返回可用的需求。请在这里补充或重新理解原话。", tripId, true);
    }

    const conflict = record.pendingQuestions?.find(isFieldReview);
    if (conflict) throw new AutoPlanningError(conflict.question, tripId, true);
    changeStage("preparing");
    const request = completeAutoPlanningRequest(input.originalRequest, record.extractedRequest, input.now);
    if (request.fieldSources.travelerCount === "default_assumption" && request.factDiagnostics?.some((item) => item.code === "group_count_assumption")) {
      throw new AutoPlanningError("旅行想法已保存，请先核对同行总人数；当前多人数量只是估算。", tripId, true);
    }
    const errors = validateRequestSnapshot(request, input.now ?? new Date(), "confirmation");
    if (errors.length) {
      throw new AutoPlanningError(`旅行想法已保存，AI 整理的需求还需要核对：${errors[0]}`, tripId, true);
    }
    record = (await api<{ request: TripRequestRecord }>(`/api/trips/${tripId}/request`, "PATCH", {
      expectedRequestRevision: record.requestRevision,
      request,
    })).request;
    input.onRequest?.(record);

    changeStage("confirming");
    record = (await api<{ request: TripRequestRecord }>(`/api/trips/${tripId}/request/confirm`, "POST", {
      expectedRequestRevision: record.requestRevision,
    })).request;
    input.onRequest?.(record);
    if (record.confirmedRevision !== record.requestRevision || !record.confirmedRequest) {
      throw new AutoPlanningError("需求尚未确认成功，请打开已保存旅行查看当前修订。", tripId, false);
    }

    changeStage("planning");
    const result = await generatePlanWithRetry({
      traceId, tripId,
      expectedRequestRevision: record.requestRevision,
      expectedPlanVersion: null,
      fetcher: input.fetcher,
      signal: input.signal,
    });
    input.onPlan?.(result.plan);
    return tripId;
  } catch (error) {
    if (input.signal?.aborted) throw error;
    if (error instanceof AutoPlanningError) throw error;
    const aiFailure = isAIStage(stage);
    const message = aiFailure
      ? "旅行想法已保存，AI 连接暂时中断。稍后可以一键重试生成行程。"
      : tripId
        ? "旅行已保存，规划暂时中断。请重试，或打开已保存旅行继续；不会重复创建。"
        : "保存失败。你输入的内容没有丢，请稍后重试。";
    throw new AutoPlanningError(message, tripId, aiFailure);
  }
}
