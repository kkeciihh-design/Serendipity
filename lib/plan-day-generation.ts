import { nextPlanDate, planEventEnd, planEventStart } from "./plan";
import type { RequestSnapshot } from "./trip-request";
import { compactCostRange, compactCostUpperBound, parsePlanningSchema, planDayOutputSchema, planningCountError, planningValidationError, type GeneratedPlanDay, type PlanCompletion, type PlanDayOutput, type PlanningModelConfiguration, type PlanningTraceContext } from "./plan-generation-contract";
import type { AIValidationDiagnostic } from "./ai-diagnostics";
import { confirmedRequestBudgetLimit } from "./budget-limit";
import { anchorAsEvent, MAX_DAY_EVENTS, skeletonAnchors, type PlanDayBoundary, type PlanningSkeletonV1 } from "./plan-skeleton";
import { planningDayPrompt } from "./plan-generation-prompts";
import { generatePlanningStage } from "./plan-generation-stage";

export type GeneratePlanDayInput = {
  requestSnapshot: RequestSnapshot; originalRequest: string; skeleton: PlanningSkeletonV1;
  dayNumber: number; boundary: PlanDayBoundary; existingDay?: GeneratedPlanDay["output"];
  protectedContext?: unknown; feedback?: string; modelConfiguration?: PlanningModelConfiguration;
  completion?: PlanCompletion; signal?: AbortSignal; traceContext?: PlanningTraceContext;
};

function coreText(text: string) {
  // Narrow synonym normalization, never fuzzy character/bigram matching.
  return text.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, "")
    .replace(/行李寄存/g, "寄存行李");
}
function coreIntent(text: string) {
  return coreText(text.replace(/^(?:核心|建议|必游)\s*[:：]\s*/, ""))
    .replace(/^(?:建议|优先|必游|必去|核心锚点|核心景点|核心游览|上午|下午|傍晚|日间|步行游览|步行前往|游览|探访|漫步|慢逛|打卡|参观)+/g, "")
    .replace(/(?:周边街区|历史文化街区|街区|景区)?(?:日间步行游览|日间游览|步行游览|街区漫步|老街慢逛|慢逛体验|自由漫步|漫步|慢逛|游览|打卡|体验|停留|周边|附近|为主)+$/g, "")
    .replace(/(?:历史文化街区|周边街区)$/, "");
}
export function coversCore(core: string, fields: string[]) {
  const normalized = coreText(core);
  if (!normalized) return false;
  if (fields.some(text => coreText(text).includes(normalized))) return true;
  const simple = coreIntent(core);
  if (simple.length >= 2 && fields.some(text => coreText(text).includes(simple))) return true;
  // A compound anchor may be fulfilled by several real nodes, but every phrase
  // must be present. Never accept a lone destination from a composite intent.
  const phrases = core.normalize("NFKC").split(/以及|并且|随后|然后|接着|并|及|和|与|->|[→、/,，;；]/).map(coreIntent).filter(Boolean);
  return phrases.length > 0 && phrases.every(phrase => phrase.length >= 2 && fields.some(text => coreText(text).includes(phrase)));
}

/** Advisory lexical coverage, called by the stage only after all hard checks pass. */
export function planDayCoreWarnings(output: PlanDayOutput, input: Pick<GeneratePlanDayInput, "skeleton" | "dayNumber" | "boundary">): AIValidationDiagnostic[] {
  const cores = input.skeleton.days[input.dayNumber - 1].coreAnchors;
  const anchors = input.boundary.anchors.map(anchor => ({ ...anchor,
    note: output.anchorNotes.find(item => item.key === anchor.key)?.note ?? anchor.note }));
  const fields = [...output.events, ...anchors].flatMap(event => [event.title, event.locationName, event.note]);
  const missing = cores.flatMap((core, index) => coversCore(core, fields) ? [] : [index]);
  return missing.map(index => {
    const field = `days.${input.dayNumber - 1}.coreAnchors.${index}`;
    return { eventId: null, field, path: field, code: "DAY_CORE_ANCHOR_SOFT_MISMATCH", reason: "DAY_CORE_ANCHOR_SOFT_MISMATCH",
      matchedCount: cores.length - missing.length, totalCount: cores.length, unmatchedCoreAnchor: cores[index] };
  });
}

/** Local checks deliberately do not call the whole-trip validateGeneratedPlan. */
export function validatePlanDay(raw: unknown, input: Pick<GeneratePlanDayInput, "skeleton" | "dayNumber" | "boundary" | "requestSnapshot">) {
  const day = input.skeleton.days[input.dayNumber - 1];
  const fail = (code: Parameters<typeof planningValidationError>[0], field: string | string[], message: string, metrics?: { actual?: number; limit?: number }): never => {
    throw planningValidationError(code, `第 ${input.dayNumber} 天：${message}`, field, input.dayNumber, metrics);
  };
  if (!day || input.boundary.dayNumber !== input.dayNumber || input.boundary.date !== day.date ||
    input.boundary.startTime !== day.startTime || input.boundary.endTime !== day.endTime) fail("DAY_INVALID_BOUNDARY", "dayNumber", "日期边界不一致；使用本天冻结日期与可安排时段。");
  // Check the total before the DTO's defensive array cap, so even huge outputs
  // receive an actionable count without serializing any event content.
  const rawEvents = raw && typeof raw === "object" && "events" in raw ? raw.events : undefined;
  if (Array.isArray(rawEvents)) {
    const actual = rawEvents.length + input.boundary.anchors.length;
    if (actual > MAX_DAY_EVENTS) throw planningCountError(`第 ${input.dayNumber} 天事件（含冻结节点）`, "events", actual, MAX_DAY_EVENTS, input.dayNumber);
    if (rawEvents.length === 0) fail("DAY_EMPTY_ITINERARY", "events", "为空行程：除冻结交通/住宿外，至少需要 1 个合理的当日实质节点。", { actual: 0, limit: MAX_DAY_EVENTS });
  }
  const output = parsePlanningSchema(planDayOutputSchema, raw, "DAY_SCHEMA_INVALID", input.dayNumber);
  const localKeys = new Set<string>();
  for (const [index, event] of output.events.entries()) {
    if (localKeys.has(event.key)) fail("DAY_DUPLICATE_KEY", `events.${index}.key`, `events[${index}].key 与先前节点重复；为不同节点使用唯一 key 并更新费用引用。`);
    localKeys.add(event.key);
  }
  if (!output.events.some(e => ["activity", "meal", "local_transport"].includes(e.type))) fail("DAY_MISSING_SUBSTANCE", "events", "缺少实质活动；安排接驳、游览或餐饮，不能只有冻结交通/住宿、准备和休息。");
  const anchorKeys = new Set(input.boundary.anchors.map(a => a.key));
  const previous = input.boundary.previousNight;
  if (previous?.type === "accommodation") anchorKeys.add(previous.key);
  const frozenLegs = new Set(skeletonAnchors(input.skeleton, input.requestSnapshot).flatMap(a => a.transportLegId ? [a.transportLegId] : []));
  const noteKeys = new Set<string>();
  for (const [index, note] of output.anchorNotes.entries()) {
    if (!anchorKeys.has(note.key) || noteKeys.has(note.key)) fail("DAY_INVALID_ANCHOR_REF", `anchorNotes.${index}.key`, `anchorNotes[${index}] 引用不存在或重复；使用 boundary.anchors 中的 key，前夜退房补充只可使用 previousNight 的住宿 key。`);
    noteKeys.add(note.key);
  }
  const events = output.events.map((event, index) => {
    if (["accommodation", "departure_transport", "return_transport"].includes(event.type) || event.generatedCosts.some(c => c.category === "accommodation")) fail("DAY_DUPLICATE_FROZEN_EVENT", `events.${index}`, `events[${index}] 重复了全局住宿或往返交通；删除重复节点或住宿费，退房寄存请使用独立 preparation 节点。`);
    if (event.transportLegId && frozenLegs.has(event.transportLegId)) fail("DAY_DUPLICATE_FROZEN_EVENT", `events.${index}.transportLegId`, `events[${index}] 重复了冻结交通段；保留冻结交通，新接驳使用独立关联。`);
    if (event.endsNextDay || event.startTime < day.startTime || event.endTime > day.endTime || event.endTime <= event.startTime) fail("DAY_INVALID_TIME", `events.${index}.startTime`, `events[${index}]「${event.title}」超出当日可安排时段 ${day.startTime}–${day.endTime}，或结束不晚于开始；调整起止时刻，不得跨日。`);
    return { ...anchorAsEvent({ ...event, date: day.date, dayNumber: day.dayNumber }), id: `d${day.dayNumber}.${event.key}` };
  });
  const all = [...events.map((event, index) => ({ event, field: `events.${index}` })),
    ...input.boundary.anchors.map((anchor, index) => ({ event: anchorAsEvent(anchor), field: `anchors.${index}` }))]
    .sort((a, b) => +planEventStart(a.event) - +planEventStart(b.event));
  for (let index = 1; index < all.length; index++) {
    const left = all[index - 1], right = all[index];
    if (+planEventStart(right.event) < +planEventEnd(left.event)) fail("DAY_TIME_OVERLAP", [left.field, right.field],
      `${left.field}「${left.event.title}」(${left.event.startTime}–${left.event.endTime}) 与 ${right.field}「${right.event.title}」(${right.event.startTime}–${right.event.endTime}) 时间冲突；移动或缩短新增节点以消除重叠，不能改动冻结锚点。`);
  }
  if (previous?.endsNextDay) for (const [index, event] of events.entries()) {
    if (+planEventStart(event) < +planEventEnd(anchorAsEvent(previous))) fail("DAY_PREVIOUS_NIGHT_CONFLICT", [`events.${index}.startTime`, "previousNight.endTime"], `events[${index}] 早于前夜住宿或夜车释放时刻 ${previous.endTime}；请调整至释放之后。住宿退房截止不限制早餐或外出，按冻结的休息结束时间衔接。`);
  }
  let spent = 0;
  const bills = new Map<string, { price: string; field: string }>();
  const transportBills = new Map<string, number>();
  for (const [eventIndex, event] of output.events.entries()) for (const [index, cost] of event.generatedCosts.entries()) {
    const field = `events.${eventIndex}.generatedCosts.${index}`;
    const identity = `${cost.category}:${cost.coverage?.segmentKey ? `segment:${cost.coverage.segmentKey}` : cost.coverage?.key ? `bill:${cost.coverage.key}` : `${event.key}.${index}`}`;
    if (["per_night", "per_room_per_night"].includes(cost.unit)) fail("DAY_INVALID_COST_UNIT", `${field}.unit`, `${field} 按晚计价只适用于全局住宿；日内费用请使用实际每人、每票或一次性计价。`);
    const references = cost.coverage?.eventKeys;
    for (const [refIndex, key] of (references ?? []).entries()) {
      const refField = `${field}.coverage.eventKeys.${refIndex}`;
      if (key.startsWith("anchor:")) fail("DAY_INVALID_COST_REF", refField, `${refField}：日内费用不得再次覆盖全局住宿或交通；退房准备可描述前夜住宿，但不要重收住宿费。`);
      const match = key.match(/^(?:d([1-9]\d*)\.)?([A-Za-z0-9_-]{1,32})$/);
      if (!match) fail("DAY_INVALID_COST_REF", refField, `${refField} 引用格式无效；使用当日 key 或 dN.key。`);
      const refDay = match![1] ? Number(match![1]) : input.dayNumber;
      if (refDay > input.skeleton.days.length || (refDay === input.dayNumber && !localKeys.has(match![2]))) fail("DAY_DANGLING_REF", refField, `${refField} 引用不存在；改为实际事件 key，跨日引用须使用行程内的 dN.key。`);
    }
    if (references && !references.some(key => key === event.key || key === `d${input.dayNumber}.${event.key}`)) fail("DAY_COST_OWNER_MISSING", `${field}.coverage.eventKeys`, `${field} 的覆盖必须包含所属 events[${eventIndex}].key；同时保留真实共享的其他事件引用。`);
    if (event.type === "local_transport") {
      if (transportBills.has(identity) && transportBills.get(identity) !== eventIndex) fail("DAY_DUPLICATE_TRANSPORT_COST", [`events.${transportBills.get(identity)}.generatedCosts`, field], "不同实际交通移动不能复用同一费用覆盖；每次接驳使用独立 coverage.key/segmentKey。");
      transportBills.set(identity, eventIndex);
    }
    const price = JSON.stringify(compactCostRange(cost, input.requestSnapshot));
    const prior = bills.get(identity);
    if (prior) { if (prior.price !== price) fail("DAY_COST_CONFLICT", [prior.field, field], `${prior.field} 与 ${field} 共享费用的价格冲突；按实际人数折算后统一金额区间，不同消费改用独立覆盖。`); continue; }
    bills.set(identity, { price, field });
    spent += compactCostUpperBound(cost, input.requestSnapshot);
  }
  if (confirmedRequestBudgetLimit(input.requestSnapshot) !== null && spent > day.budgetCents) fail("DAY_BUDGET_EXCEEDED", "generatedCosts", `结构化费用区间上限 ${spent} 分超过当日额度 ${day.budgetCents} 分；在用户硬预算内调整实际消费，不得删除必要费用或改取区间中值。`, { actual: spent, limit: day.budgetCents });
  for (const [index, item] of output.pendingItems.entries()) if (item.requiredBefore && item.requiredBefore > nextPlanDate(input.skeleton.days.at(-1)!.date)) fail("DAY_INVALID_PENDING_DEADLINE", `pendingItems.${index}.requiredBefore`, `pendingItems[${index}] 待办期限超出行程；调整至行程内的办理日期。`);
  return output;
}

/** Pure orchestration: no settings store, database or persistence dependency. */
export async function generatePlanDay(input: GeneratePlanDayInput): Promise<GeneratedPlanDay> {
  const generated = await generatePlanningStage({ ...input, stage: `plan.day.${input.dayNumber}`,
    prompt: planningDayPrompt(input), maxTokens: 8_000,
    validate: value => validatePlanDay(value, input),
    warnings: value => planDayCoreWarnings(value, input),
  });
  return { dayNumber: input.dayNumber, output: generated.value, attempts: generated.attempts };
}
