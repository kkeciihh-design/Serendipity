import { z } from "zod";
import type { PlanEvent } from "./plan";
import type { PlanVersionRecord } from "./plan-service";
import { MAX_PLAN_EVENTS, parseTripDayNumber } from "./trip-range";
import { projectActivityExposure } from "./activity-conditions";
import { routeAdjacentPairs, routeTransportCoverage } from "./route-day";

/** Serializable user intent, shared by reminders, preview and application. */
export const replanGoalSchema = z.object({
  version: z.literal(1),
  kind: z.literal("indoor_replacement"),
  targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  eventIds: z.array(z.string().min(1).max(80)).max(MAX_PLAN_EVENTS),
  quote: z.string().trim().min(1).max(600),
  weatherBasis: z.object({ advisoryId: z.string().min(1).max(200), sourceSignature: z.string().regex(/^[a-f0-9]{64}$/) }).strict().optional(),
}).strict();
export type ReplanGoal = z.infer<typeof replanGoalSchema>;

export class ReplanGoalError extends Error {
  constructor(message: string, public status = 400, public clarificationRequired = false) { super(message); this.name = "ReplanGoalError"; }
}
export function reasonRequestsIndoor(reason: string) {
  const text = reason.replace(/(?:不要|不用|不需要|无需)(?:改成?|转为?|换成?)?室内/g, "");
  return /室内|避雨/.test(text) || /(?:替换|换成|换为|改成|改为|改去|转去).*(?:博物馆|展馆|文化馆|美术馆|工坊|剧院)/.test(text);
}
const normalizedVenue = (text: string) => text.replace(/（[^）]*）|\([^)]*\)|\s/g, "").replace(/洛迦寺/g, "洛伽寺");
const placeName = (event: PlanEvent) => normalizedVenue(event.locationName ?? "");
const minute = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

export function resolveReplanGoal(plan: PlanVersionRecord, reason: string, supplied?: ReplanGoal | null): ReplanGoal | null {
  if (!supplied && !reasonRequestsIndoor(reason)) return null;
  const goal = supplied ? replanGoalSchema.parse(supplied) : { version: 1 as const, kind: "indoor_replacement" as const,
    targetDate: null, eventIds: [], quote: reason };
  const days = new Set(plan.events.map((event) => event.date));
  const dayMatch = reason.match(/第\s*([0-9一二两三四五六七八九十]+)\s*[天日]/);
  const day = dayMatch ? parseTripDayNumber(dayMatch[1]) : null;
  if (dayMatch && (!day || !plan.events.some((event) => event.dayNumber === day))) throw new ReplanGoalError("替换目标日序不属于当前旅行。");
  const explicitDate = reason.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? null;
  const targetDate = goal.targetDate ?? explicitDate ?? (day ? plan.events.find((event) => event.dayNumber === day)!.date : null);
  if (targetDate && !days.has(targetDate)) throw new ReplanGoalError("替换目标日期不属于当前旅行。");
  if (goal.targetDate && (explicitDate && explicitDate !== goal.targetDate || day && plan.events.find((event) => event.dayNumber === day)!.date !== goal.targetDate)) {
    throw new ReplanGoalError("文字说明与已选替换日期冲突，请核对目标。", 400, true);
  }
  const eligible = plan.events.filter((event) => event.type === "activity" && (!targetDate || event.date === targetDate));
  const requestedTarget = reason.match(/(?:把|将)([^。；，,]{1,160}?)(?:替换|换成|换为|改成|改为|改去|改|转)/)?.[1] ?? reason;
  const named = eligible.filter((event) => [event.locationName, event.title].some((name) => name && name.length >= 2 && requestedTarget.includes(name)));
  if (goal.eventIds.length && named.some((event) => !goal.eventIds.includes(event.id))) throw new ReplanGoalError("文字说明与已选替换活动冲突，请核对目标。", 400, true);
  let eventIds = [...new Set(goal.eventIds.length ? goal.eventIds : named.map((event) => event.id))];
  if (!eventIds.length && targetDate) eventIds = eligible.filter((event) => projectActivityExposure(event).value !== "indoor").map((event) => event.id);
  if (!eventIds.length && eligible.length === 1) eventIds = [eligible[0].id];
  if (!eventIds.length) throw new ReplanGoalError("请明确需要改为室内的日期或活动，替换目标尚未确定。", 400, true);
  if (eventIds.some((id) => !eligible.some((event) => event.id === id))) throw new ReplanGoalError("替换目标活动已失效或不属于所选日期，请重新选择。", 409, true);
  const dates = [...new Set(eligible.filter((event) => eventIds.includes(event.id)).map((event) => event.date))];
  return { ...goal, eventIds, targetDate: targetDate ?? (dates.length === 1 ? dates[0] : null) };
}

export type ReplanGoalReview = { status: "satisfied" | "needs_confirmation"; replacementEventIds: string[]; confirmationEventIds: string[]; warnings: string[] };

/** Names and model claims alone never establish indoor activity conditions. */
export function evaluateReplanGoal(base: PlanVersionRecord, proposed: PlanVersionRecord, goal: ReplanGoal,
  grounded?: (event: PlanEvent) => boolean): ReplanGoalReview {
  const targets = goal.eventIds.map((id) => base.events.find((event) => event.id === id));
  if (targets.some((event) => !event || event.type !== "activity")) throw new ReplanGoalError("替换目标已失效，请重新生成。");
  const replacements = new Map<string, PlanEvent>();
  for (const target of targets as PlanEvent[]) {
    const oldName = placeName(target);
    const stillPresent = proposed.events.some((event) => event.type === "activity" && event.date === target.date &&
      (event.id === target.id && (!placeName(event) || placeName(event) === oldName) || oldName && placeName(event) === oldName));
    if (stillPresent) throw new ReplanGoalError(`替换目标未完成：“${target.title}”仍保留；不能只修改标题、环境标签或备注。`);
    const after = proposed.events.find((event) => event.id === target.id) ?? proposed.events.find((event) => event.type === "activity" &&
      !base.events.some((old) => old.id === event.id) && event.date === target.date &&
      minute(event.startTime) < minute(target.endTime) && minute(event.endTime) > minute(target.startTime));
    if (!after || after.type !== "activity" || after.date !== target.date || !placeName(after) || /^(?:室内|室内活动|室内场馆|活动|场馆|博物馆|非遗体验)$/.test(placeName(after))) {
      throw new ReplanGoalError("替换目标未完成：必须安排具体室内活动及地点，不能只删除原活动或修改备注。");
    }
    const exposure = projectActivityExposure(after);
    if (after.exposure !== "indoor" || exposure.status === "conflict" || !after.exposureSource?.quote || after.exposureSource.kind === "unknown") {
      throw new ReplanGoalError(`替换目标未完成：“${after.title}”的具体室内环境依据未知或冲突，请补充可核对的活动环境。`);
    }
    replacements.set(after.id, after);
  }
  const days = new Set((targets as PlanEvent[]).map((event) => event.date));
  const pairs = routeAdjacentPairs(proposed.events);
  for (const date of days) {
    const events = proposed.events.filter((event) => event.date === date && event.type !== "preparation").sort((a, b) => a.startTime.localeCompare(b.startTime));
    for (let i = 1; i < events.length; i++) {
      const from = events[i - 1], to = events[i];
      if (minute(to.startTime) - minute(from.endTime) > 120 && (targets as PlanEvent[]).some((target) => target.date === date && minute(target.startTime) < minute(to.startTime) && minute(target.endTime) > minute(from.endTime))) {
        throw new ReplanGoalError(`替换后 ${date} ${from.endTime}–${to.startTime} 留下过长空档，请补齐活动或接驳。`);
      }
    }
    for (const target of targets as PlanEvent[]) {
      const name = placeName(target);
      if (target.date === date && name && events.some((event) => event.type === "local_transport" && normalizedVenue(`${event.locationName ?? ""} ${event.title}`).includes(name))) {
        throw new ReplanGoalError(`接驳仍指向已移除的“${target.locationName}”，请核对新活动前后接驳。`);
      }
    }
    for (const replacement of [...replacements.values()].filter((event) => event.date === date)) {
      const incoming = pairs.find((pair) => pair.date === date && pair.to.id === replacement.id);
      const outgoing = pairs.find((pair) => pair.date === date && pair.from.id === replacement.id);
      const incomingIds = incoming ? routeTransportCoverage(proposed.events, incoming.from.id, incoming.to.id, date)?.transportEventIds ?? [] : [];
      const outgoingIds = outgoing ? routeTransportCoverage(proposed.events, outgoing.from.id, outgoing.to.id, date)?.transportEventIds ?? [] : [];
      const before = events.some((event) => incomingIds.includes(event.id) && minute(event.endTime) <= minute(replacement.startTime) && minute(replacement.startTime) - minute(event.endTime) <= 60);
      const after = events.some((event) => outgoingIds.includes(event.id) && minute(event.startTime) >= minute(replacement.endTime) && minute(event.startTime) - minute(replacement.endTime) <= 60);
      if (!before || !after) throw new ReplanGoalError(`“${replacement.title}”缺少前往或离开后的接驳安排，请补充交通节点（步行也可）。`);
    }
  }
  const confirmationEventIds = [...replacements.values()].filter((event) => !grounded?.(event)).map((event) => event.id);
  return { status: confirmationEventIds.length ? "needs_confirmation" : "satisfied", replacementEventIds: [...replacements.keys()], confirmationEventIds,
    warnings: confirmationEventIds.length ? ["替换活动的室内环境目前仍是建议，请逐项核对并明确确认；这不代表开放、预约或运营条件已经核验。"] : [] };
}
