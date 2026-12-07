import { planValidationStatus } from "./plan-review-level";
import { createHash } from "node:crypto";
import { calculateBudgetSummary } from "./budget";
import { confirmedRequestBudgetLimit } from "./budget-limit";
import { generatedCostToPlanCost, normalizeGeneratedCostDraft, structuredGeneratedCosts, type GeneratedCostDTO } from "./generated-cost-contract";
import { aiPlanOutputSchema, nextPlanDate, normalizePlanOutput, planEventDurationSeconds, planEventEnd, planEventStart, validateGeneratedPlan, type PlanContent, type PlanEvent } from "./plan";
import { normalizeGeneratedQuality } from "./planning-quality";
import { calibrateSuggestedCoordinates } from "./place-reference";
import type { RequestSnapshot } from "./trip-request";
import { compactCostRange, planningCountError, planningValidationError as invalid, type CompactEvent, type GeneratedPlanDay } from "./plan-generation-contract";
import { skeletonAnchors, type FrozenPlanningAnchor, type PlanningSkeletonV1 } from "./plan-skeleton";
import { coversCore } from "./plan-day-generation";
import { normalizeStagedGuidance, stagedCostWarnings } from "./plan-staged-guidance";
import { mergeStagedPending } from "./plan-staged-pending";

type MergeInput = {
  skeleton: PlanningSkeletonV1; days: GeneratedPlanDay[]; requestSnapshot: RequestSnapshot;
  targetVersion: number; requestRevision: number;
};
type Node = { draft: CompactEvent; dayNumber: number; id: string; anchor?: FrozenPlanningAnchor };
const pad = (value: number) => String(value).padStart(2, "0");

function costId(eventId: string, index: number) {
  const normal = `c.${eventId}.${pad(index)}`;
  // A preserved fact may already use all 80 characters. Keep the event ID intact;
  // shorten only this derived cost identity, retaining a collision-resistant hash.
  // Leave room for the existing persisted PlanCostItem "generated-" prefix too.
  return normal.length <= 70 ? normal : `c.${eventId.slice(0, 45)}.${createHash("sha256").update(eventId).digest("hex").slice(0, 16)}.${pad(index)}`;
}

export function assertStrictPlanReferences(plan: PlanContent) {
  const ids = new Set(plan.events.map(event => event.id));
  if (ids.size !== plan.events.length) throw invalid("MERGE_DUPLICATE_EVENT_ID", "合并后的事件 ID 冲突。", "events.id");
  const costs = new Set<string>();
  for (const [eventIndex, event] of plan.events.entries()) for (const [costIndex, cost] of (event.generatedCosts ?? []).entries()) {
    const field = `events.${eventIndex}.generatedCosts.${costIndex}`;
    if (costs.has(cost.id)) throw invalid("MERGE_DUPLICATE_COST_ID", "合并后的费用 ID 冲突。", `${field}.id`, event.dayNumber);
    costs.add(cost.id);
    if (!cost.coverage.eventIds.includes(event.id) || cost.coverage.eventIds.some(id => !ids.has(id))) {
      throw invalid("MERGE_DANGLING_REF", `费用 ${cost.id} 存在悬空引用或缺少所属事件。`, `${field}.coverage.eventIds`, event.dayNumber);
    }
  }
}

export function mergeGeneratedPlanDays(input: MergeInput): { plan: PlanContent; frozen: PlanEvent[] } {
  for (const value of [input.targetVersion, input.requestRevision]) if (!Number.isSafeInteger(value) || value < 1) throw invalid("MERGE_INVALID_VERSION", "版本与修订号无效。", "version");
  const prefix = `v${input.targetVersion}.r${input.requestRevision}`;
  const ordered = [...input.days].sort((a, b) => a.dayNumber - b.dayNumber);
  if (ordered.length !== input.skeleton.days.length || ordered.some((day, index) => day.dayNumber !== index + 1)) throw invalid("MERGE_MISSING_DAYS", "每日结果缺失或重复，不能保存残缺版本。", "days", undefined, { actual: ordered.length, limit: input.skeleton.days.length });
  const nodes: Node[] = [];
  const references = new Map<string, string>();
  const anchors = skeletonAnchors(input.skeleton, input.requestSnapshot);
  for (const day of ordered) {
    const dailyAnchors = anchors.filter(anchor => anchor.dayNumber === day.dayNumber);
    for (const [index, anchor] of dailyAnchors.entries()) {
      const id = anchor.preservedEventId ?? `${prefix}.d${pad(day.dayNumber)}.a${pad(index + 1)}`;
      const advice = day.output.anchorNotes.find(item => item.key === anchor.key);
      const checkoutAdvice = anchor.type === "accommodation" ? ordered[day.dayNumber]?.output.anchorNotes.find(item => item.key === anchor.key) : undefined;
      // Only explicitly allowed location hints and prose may override a planning base.
      const draft: CompactEvent = { ...anchor, ...(advice ? { note: advice.note,
        latitude: advice.latitude ?? anchor.latitude, longitude: advice.longitude ?? anchor.longitude,
        destinationContext: advice.destinationContext ?? anchor.destinationContext } : {}) };
      if (checkoutAdvice) {
        draft.note = `${draft.note}\n次日退房衔接：${checkoutAdvice.note}`;
        if (draft.note.length > 6000) throw invalid("MERGE_NOTE_TOO_LONG", "前夜攻略与退房补充合并后超过6000字；请精简次日退房补充，保留必要衔接信息。",
          `days.${day.dayNumber}.anchorNotes.note`, day.dayNumber + 1, { actual: draft.note.length, limit: 6000 });
      }
      nodes.push({ draft, dayNumber: day.dayNumber, id, anchor });
      references.set(`anchor:${anchor.key}`, id);
    }
    const localKeys = day.output.events.map(event => event.key);
    if (new Set(localKeys).size !== localKeys.length) throw invalid("MERGE_DUPLICATE_KEY", "日内局部 key 重复，拒绝自动添加后缀。", `days.${day.dayNumber - 1}.events.key`, day.dayNumber);
    for (const [index, draft] of day.output.events.entries()) {
      const id = `${prefix}.d${pad(day.dayNumber)}.e${pad(index + 1)}`;
      references.set(`d${day.dayNumber}.${draft.key}`, id);
      nodes.push({ draft, dayNumber: day.dayNumber, id });
    }
  }
  if (nodes.length > 240) throw planningCountError("全程事件不能截尾保存", "events", nodes.length, 240);
  const events = nodes.map(({ draft, dayNumber, id, anchor }, nodeIndex): PlanEvent => {
    const date = input.skeleton.days[dayNumber - 1].date;
    const event: PlanEvent = {
      id, dayNumber, date, endDate: draft.endsNextDay ? nextPlanDate(date) : date,
      startTime: draft.startTime, endTime: draft.endTime, type: draft.type, title: draft.title,
      locationName: draft.locationName, latitude: draft.latitude, longitude: draft.longitude, coordinateSystem: "WGS84",
      destinationContext: draft.destinationContext, note: draft.note,
      ...(draft.type.endsWith("transport") ? { transportLegId: anchor?.transportLegId ?? draft.transportLegId ?? `t.${id}` } : {}),
      exposure: draft.exposure ?? "unknown", exposureSource: { kind: "model_suggested", quote: draft.exposureQuote ?? null },
      effort: { ...draft.effort, version: 1, source: { kind: "model_suggested", quote: draft.effort?.quote ?? null } },
      suggestedDurationSeconds: 1, costDraftCents: null, costStatus: "pending_confirmation", status: "suggested", locked: false,
    };
    event.suggestedDurationSeconds = planEventDurationSeconds(event);
    event.generatedCosts = draft.generatedCosts.map((cost, index): GeneratedCostDTO => {
      const field = `events.${nodeIndex}.generatedCosts.${index}.coverage.eventKeys`;
      const cid = costId(id, index + 1);
      const coverage = cost.coverage;
      const keys = anchor?.stayCoverage?.anchorKeys.map(key => `anchor:${key}`) ?? coverage?.eventKeys;
      const covered = keys?.map(key => {
        if (!anchor && key.startsWith("anchor:")) throw invalid("MERGE_FROZEN_COST_REF", "日内费用不得再次覆盖全局住宿或交通。", field, dayNumber);
        const reference = key.startsWith("anchor:") || /^d\d+\./.test(key) ? key : `d${dayNumber}.${key}`;
        const resolved = references.get(reference);
        if (!resolved) throw invalid("MERGE_DANGLING_REF", `第 ${dayNumber} 天费用引用 ${key} 不存在；请改为已生成的事件 key。`, field, dayNumber);
        if (!anchor && nodes.some(node => node.id === resolved && node.anchor)) throw invalid("MERGE_FROZEN_COST_REF", "日内费用不得再次覆盖全局住宿或交通。", field, dayNumber);
        return resolved;
      }) ?? [id];
      return { ...cost, version: 1, id: cid, currency: "CNY",
        coverage: {
          id: coverage?.key ? `${prefix}.d${pad(dayNumber)}.bill.${coverage.key}` : `cover.${cid}`,
          eventIds: [...new Set(covered)],
          ...(coverage?.segmentKey ? { segmentId: `${prefix}.d${pad(dayNumber)}.segment.${coverage.segmentKey}` }
            : draft.type.endsWith("transport") && !coverage?.key ? { segmentId: `segment.${cid}` } : {}),
          ...(anchor?.stayCoverage ? { checkIn: anchor.stayCoverage.checkIn, checkOut: anchor.stayCoverage.checkOut } : {}),
        },
      };
    });
    return event;
  });
  const pendingItems = mergeStagedPending([...input.skeleton.pendingItems, ...ordered.flatMap(day => day.output.pendingItems)], prefix);
  const plan = { events, pendingItems };
  const legs = new Set<string>();
  for (const [index, event] of events.entries()) if (event.transportLegId) {
    if (legs.has(event.transportLegId)) throw invalid("MERGE_DUPLICATE_TRANSPORT_REF", "不同实际移动不能复用同一交通关联。", `events.${index}.transportLegId`, event.dayNumber);
    legs.add(event.transportLegId);
  }
  // Crucially before any tolerant cost normalizer can discard unknown references.
  assertStrictPlanReferences(plan);
  // Canonicalize only equal shared day bills before the legacy cost collector's
  // representation comparison. Preserve unique bills and frozen nightly pricing.
  const sharedBills = new Map<string, { cost: GeneratedCostDTO; field: string }>();
  for (const [eventIndex, event] of events.entries()) {
    const costs = event.generatedCosts!;
    for (const [costIndex, cost] of costs.entries()) {
      const field = `events.${eventIndex}.generatedCosts.${costIndex}`;
      if (!nodes[eventIndex].anchor) {
        if (["per_night", "per_room_per_night"].includes(cost.unit)) throw invalid("MERGE_COST_INVALID", "日内费用不能按晚计价；请使用实际每人、每票或一次性计价。", `${field}.unit`, event.dayNumber);
        const key = `${cost.category}:${cost.coverage.segmentId ?? cost.coverage.id}`;
        const previous = sharedBills.get(key);
        if (previous) {
          if (JSON.stringify(compactCostRange(previous.cost, input.requestSnapshot)) !== JSON.stringify(compactCostRange(cost, input.requestSnapshot))) {
            throw invalid("MERGE_COST_CONFLICT", "共享费用折算后的金额区间冲突；请统一实际消费金额。", [previous.field, field], event.dayNumber);
          }
          cost.unit = previous.cost.unit;
          cost.amount = { ...previous.cost.amount };
        } else sharedBills.set(key, { cost, field });
      }
      try { cost.quantity = generatedCostToPlanCost(cost, event, events, input.requestSnapshot).generation!.derivedQuantity; }
      catch (error) { throw invalid("MERGE_COST_INVALID", error instanceof Error ? error.message : "费用计价无效。", field, event.dayNumber); }
    }
    event.costDraftCents = !costs.length || costs.some(cost => cost.amount.minCents === null) ? null
      : costs.reduce((sum, cost) => sum + (cost.amount.maxCents ?? cost.amount.minCents ?? 0) * (cost.amount.kind === "total" ? 1 : cost.quantity!), 0);
    event.costStatus = event.costDraftCents === null ? "pending_confirmation" : "estimated";
  }
  const frozenIds = new Set(nodes.filter(node => node.anchor).map(node => node.id));
  return { plan, frozen: events.filter(event => frozenIds.has(event.id)) };
}

export function assertFrozenPlanBoundaries(plan: PlanContent, frozen: PlanEvent[], skeleton: PlanningSkeletonV1, snapshot: RequestSnapshot) {
  for (const [index, anchor] of frozen.entries()) {
    const event = plan.events.find(item => item.id === anchor.id);
    if (!event || ["date", "startTime", "endTime", "type", "transportLegId"].some(key => event[key as keyof PlanEvent] !== anchor[key as keyof PlanEvent]) ||
      +planEventEnd(event) !== +planEventEnd(anchor)) throw invalid("MERGE_FROZEN_BOUNDARY_CHANGED", `第 ${anchor.dayNumber} 天冻结锚点被改动。`, `anchors.${index}`, anchor.dayNumber);
  }
  const frozenIds = new Set(frozen.map(event => event.id));
  let costs;
  try { costs = structuredGeneratedCosts(plan.events, snapshot); }
  catch (error) { throw invalid("MERGE_COST_INVALID", error instanceof Error ? error.message : "结构化费用无效。", "generatedCosts"); }
  const hardLimit = confirmedRequestBudgetLimit(snapshot);
  const total = calculateBudgetSummary(costs, snapshot).totalMaxCents;
  if (hardLimit !== null && total > hardLimit) throw invalid("MERGE_BUDGET_EXCEEDED", "合并后的全程费用区间上限超过用户硬预算。", "generatedCosts", undefined, { actual: total, limit: hardLimit });
  for (const day of skeleton.days) {
    const local = plan.events.filter(e => e.dayNumber === day.dayNumber && !frozenIds.has(e.id));
    if (local.some(e => e.startTime < day.startTime || e.endTime > day.endTime || (e.endDate ?? e.date) !== day.date)) throw invalid("MERGE_INVALID_BOUNDARY", "归一化后的事件超出冻结边界。", `days.${day.dayNumber - 1}.events`, day.dayNumber);
    const dailyCosts = costs.filter(c => local.some(e => e.id === c.linkedEventId));
    const spent = calculateBudgetSummary(dailyCosts, snapshot).totalMaxCents;
    if (hardLimit !== null && spent > day.budgetCents) throw invalid("MERGE_BUDGET_EXCEEDED", "合并后的费用超过日内预算。", `days.${day.dayNumber - 1}.budgetCents`, day.dayNumber, { actual: spent, limit: day.budgetCents });
  }
}

export function normalizeStagedPlan(input: MergeInput, assembled: ReturnType<typeof mergeGeneratedPlanDays>) {
  const normalizedCosts = normalizeGeneratedCostDraft(assembled.plan.events);
  const parsed = aiPlanOutputSchema.parse({ ...assembled.plan, events: normalizedCosts.events });
  for (const event of parsed.events) {
    const costs = (event.generatedCosts ?? []).map(cost => generatedCostToPlanCost(cost, event, parsed.events, input.requestSnapshot));
    event.costDraftCents = !costs.length || costs.some(cost => cost.unitAmountCents === null) ? null
      : costs.reduce((sum, cost) => sum + (cost.unitAmountMaxCents ?? cost.unitAmountCents ?? 0) * (cost.generation!.input.amount.kind === "total" ? 1 : cost.generation!.derivedQuantity), 0);
    event.costStatus = event.costDraftCents === null ? "pending_confirmation" : "estimated";
  }
  // Wait for the full new plan: an overnight arrival's luggage advice can live
  // in the following day's events. Never normalize stored historical versions.
  const guidance = normalizeStagedGuidance(normalizeGeneratedQuality(parsed, input.requestSnapshot), new Set(assembled.frozen.map(event => event.id)));
  const plan = normalizePlanOutput(guidance.plan);
  plan.events = calibrateSuggestedCoordinates(plan.events, input.requestSnapshot.destination);
  plan.events = plan.events.map(event => ({ ...event, suggestedDurationSeconds: planEventDurationSeconds(event) }));
  return { plan, frozen: assembled.frozen, warnings: guidance.warnings };
}

export function validateStagedPlan(input: MergeInput, normalized: ReturnType<typeof normalizeStagedPlan>) {
  const { plan, frozen } = normalized;
  assertStrictPlanReferences(plan);
  assertFrozenPlanBoundaries(plan, frozen, input.skeleton, input.requestSnapshot);
  // Detect cross-day overlaps before the whole-trip validator, with an unambiguous owner.
  const sorted = [...plan.events].sort((a, b) => +planEventStart(a) - +planEventStart(b));
  for (let index = 1; index < sorted.length; index++) if (+planEventStart(sorted[index]) < +planEventEnd(sorted[index - 1])) {
    throw invalid("MERGE_TIME_OVERLAP", `合并后的「${sorted[index - 1].title}」与「${sorted[index].title}」存在时间冲突；调整新增节点，保留冻结时刻。`,
      [sorted[index - 1], sorted[index]].map(event => `events.${plan.events.indexOf(event)}`), sorted[index].dayNumber);
  }
  const validation = validateGeneratedPlan(plan, input.requestSnapshot);
  // Re-evaluate against the final nodes so resolved daily warnings disappear and
  // unresolved ones survive normalization, retries and the persistence boundary.
  const coreWarnings = input.skeleton.days.flatMap(day => {
    const fields = plan.events.filter(event => event.dayNumber === day.dayNumber).flatMap(event => [event.title, event.locationName ?? "", event.note ?? ""]);
    return day.coreAnchors.flatMap(core => coversCore(core, fields) ? [] : [`第 ${day.dayNumber} 天核心安排「${core.slice(0, 160)}」未匹配，请复核（DAY_CORE_ANCHOR_SOFT_MISMATCH）。`]);
  });
  const costWarnings = structuredGeneratedCosts(plan.events, input.requestSnapshot).flatMap(cost => cost.generation?.diagnostics ?? []);
  validation.warnings = [...new Set([...validation.warnings, ...coreWarnings, ...normalized.warnings, ...costWarnings, ...stagedCostWarnings(plan.events)])];
  validation.status = planValidationStatus(validation.errors, validation.warnings);
  if (validation.errors.length) {
    const owners = validation.errors.map(message => {
      if (/中午到达/.test(message)) {
        const arrival = plan.events.find(e => e.type === "departure_transport")!;
        return input.skeleton.days.find(day => day.date === (arrival.endDate ?? arrival.date))?.dayNumber;
      }
      const explicit = message.match(/第\s*(\d+)\s*天/);
      if (explicit) return Number(explicit[1]);
      const days = new Set(plan.events.filter(e => message.includes(e.id) || message.includes(e.title)).map(e => e.dayNumber));
      return days.size === 1 ? [...days][0] : undefined;
    });
    const dayNumber = owners.every(day => day !== undefined && day === owners[0]) ? owners[0] : undefined;
    throw invalid("MERGE_BUSINESS_RULE_FAILED", validation.errors.join("；"), "events", dayNumber, { actual: validation.errors.length });
  }
  return { plan, validation };
}

export function finalizeStagedPlan(input: MergeInput) {
  return validateStagedPlan(input, normalizeStagedPlan(input, mergeGeneratedPlanDays(input)));
}
