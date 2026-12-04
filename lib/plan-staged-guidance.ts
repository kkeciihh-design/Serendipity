import { planEventDurationSeconds, planEventEnd, planEventStart, type PlanContent, type PlanEvent } from "./plan";

const internalTerms = /冻结节点|冻结锚点|冻结边界|骨架节点|系统提示词|分日生成|coreAnchors|anchorNotes|系统自动归一化/;
const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
const clock = (value: number) => `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;

export function cleanPlanningNote(note: string) {
  const cleaned = note.replace(/系统自动归一化\s*[：:]?\s*/g, "").replace(new RegExp(internalTerms.source, "g"), "行程安排")
    .replace(/该段不是返程城际交通，费用仅为市内接驳估算[。；]?/g, "")
    .replace(/以当天公告为准，未核验预约要求[。；]?/g, "出行前查询开放及预约信息。")
    .trim();
  const sentences = cleaned.match(/[^。！？\n]+[。！？]?/g) ?? [];
  return [...new Set(sentences.map(sentence => sentence.trim()).filter(Boolean))].join("");
}

/** Only generated, unfrozen city transfers may move; ticket/global boundaries stay fixed. */
export function normalizeStagedGuidance(input: PlanContent, frozenIds: Set<string>) {
  const plan = structuredClone(input), warnings: string[] = [];
  for (const event of plan.events) {
    if ([event.title, event.locationName ?? "", event.note ?? "", ...(event.generatedCosts ?? []).map(cost => cost.basis)].some(text => internalTerms.test(text))) {
      warnings.push(`「${cleanPlanningNote(event.title)}」的内部规划术语已清理，请复核行程说明。`);
    }
    event.note = cleanPlanningNote(event.note ?? "") || null;
    event.title = cleanPlanningNote(event.title);
    if (event.locationName) event.locationName = cleanPlanningNote(event.locationName);
    event.generatedCosts = event.generatedCosts?.map(cost => ({ ...cost, basis: cleanPlanningNote(cost.basis) || "具体费用请按现场或官方信息确认。" }));
  }
  for (const returning of plan.events.filter(event => event.type === "return_transport")) {
    const depart = minutes(returning.startTime);
    const sameDay = plan.events.filter(event => event.date === returning.date && event.id !== returning.id)
      .sort((a, b) => +planEventStart(a) - +planEventStart(b));
    const wait = sameDay.find(event => /候车|进站准备/.test(event.title) && ["rest", "preparation"].includes(event.type)
      && (!event.endDate || event.endDate === event.date) && !!returning.locationName && event.locationName?.includes(returning.locationName)
      && +planEventEnd(event) <= +planEventStart(returning));
    if (wait && /高铁|铁路|火车|南站|北站|东站|西站/.test(`${returning.title} ${returning.locationName}`)) {
      const allowance = depart - minutes(wait.startTime);
      if (allowance > 75 || allowance < 45) {
        const transfer = sameDay.find(event => event.type === "local_transport" && event.endTime === wait.startTime
          && event.locationName?.includes(returning.locationName ?? "\u0000"));
        const targetArrival = depart - 60;
        const duration = transfer ? minutes(transfer.endTime) - minutes(transfer.startTime) : 0;
        const canMove = transfer && (!transfer.endDate || transfer.endDate === transfer.date) && duration > 0
          && !frozenIds.has(wait.id) && !frozenIds.has(transfer.id) && targetArrival - duration >= 0
          && sameDay.filter(event => event.id !== wait.id && event.id !== transfer.id)
            .every(event => minutes(event.endTime) <= targetArrival - duration || minutes(event.startTime) >= depart);
        if (canMove) {
          transfer.startTime = clock(targetArrival - duration); transfer.endTime = clock(targetArrival);
          wait.startTime = clock(targetArrival); wait.endTime = clock(depart - 15);
          warnings.push(`第 ${returning.dayNumber} 天前往车站的接驳已调整为 ${transfer.startTime}–${transfer.endTime}，预留 60 分钟进站候车，请按实际车票复核。`);
        } else warnings.push(`第 ${returning.dayNumber} 天车站候车预留 ${allowance} 分钟，建议按实际车票调整至 45–75 分钟。`);
      }
    }
    const departureMinutes = minutes(returning.startTime), arrivalMinutes = (returning.endDate && returning.endDate > returning.date ? 1440 : 0) + minutes(returning.endTime);
    const crossingDinner = departureMinutes < 20 * 60 && arrivalMinutes > 18 * 60;
    const hasDinner = sameDay.some(event => event.type === "meal" && minutes(event.startTime) >= 16 * 60
      && /晚餐|晚饭|晚间简餐|外带晚餐/.test(`${event.title} ${event.note ?? ""}`)
      && +planEventEnd(event) <= +planEventStart(returning)) || /(?:晚餐|晚饭).{0,25}(?:外带|简餐|车上|途中)|(?:外带|简餐|车上|途中).{0,25}(?:晚餐|晚饭)/.test(returning.note ?? "");
    if (crossingDinner && !hasDinner) {
      const dinnerWindow = `${clock(Math.max(18 * 60, departureMinutes))}–${clock(Math.min(20 * 60, arrivalMinutes))}`;
      returning.note = `${returning.note ?? ""} 发车前购买简餐外带，${dinnerWindow} 途中用作晚餐；按需自理，费用未计入。`.trim();
      warnings.push(`第 ${returning.dayNumber} 天已补充返程途中外带晚餐安排，餐费未计入，需另留预算。`);
    }
  }
  for (const event of plan.events) {
    event.suggestedDurationSeconds = planEventDurationSeconds(event);
    if ((event.note?.length ?? 0) > 160) warnings.push(`「${event.title}」的说明仍较长（${event.note!.length} 字），建议精简至约 80–120 字。`);
  }
  // Shared practical notices belong in the checklist, not repeated at every node.
  plan.pendingItems = plan.pendingItems.map(item => ({ ...item,
    title: cleanPlanningNote(item.title), reason: cleanPlanningNote(item.reason).replace(/日期较远，天气尚无法确定[；;，,]?/g, "出行前查询天气预报；") }));
  return { plan, warnings };
}

export function stagedCostWarnings(events: PlanEvent[]) {
  return events.flatMap(event => {
    const unknown = event.generatedCosts?.some(cost => cost.amount.minCents === null);
    const unpricedOption = /寄存|补水|咖啡|茶饮|出租车|网约车|打车|观光车|购买食品/.test(event.note ?? "")
      && (event.costDraftCents === 0 || /另计|自理|未计入/.test(event.note ?? ""));
    return unknown ? [`「${event.title}」费用未定，按需自理、未计入合计；请另留预算。`]
      : unpricedOption ? [`「${event.title}」按当前主安排计费；寄存、饮食或备选交通等按需消费未完整计入。`] : [];
  });
}
