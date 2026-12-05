import { nextPlanDate } from "./plan";
import { compactCostRange, type GeneratedPlanDay } from "./plan-generation-contract";
import { skeletonAnchors, type PlanningSkeletonV1 } from "./plan-skeleton";
import type { RequestSnapshot } from "./trip-request";

/** Cross-day invariants only; never copy another day's prose or full nodes. */
export function protectedDayContext(days: GeneratedPlanDay[], dayNumber: number, skeleton: PlanningSkeletonV1, snapshot: RequestSnapshot) {
  const others = days.filter(day => day.dayNumber !== dayNumber);
  const qualify = (key: string, owner: number) => /^(d\d+\.|anchor:)/.test(key) ? key : `d${owner}.${key}`;
  const anchors = skeletonAnchors(skeleton, snapshot);
  const references = others.map(day => ({
    dayNumber: day.dayNumber, eventKeys: day.output.events.map(event => `d${day.dayNumber}.${event.key}`),
    transportLegIds: day.output.events.flatMap(event => event.transportLegId ? [event.transportLegId] : []),
  }));
  const bills = others.flatMap(day => day.output.events.flatMap(event => event.generatedCosts.flatMap(cost => {
    const coverage = cost.coverage;
    if (!coverage?.key && !coverage?.segmentKey && !coverage?.eventKeys?.some(key => /^d\d+\./.test(key))) return [];
    return [{ owner: `d${day.dayNumber}.${event.key}`, dayNumber: day.dayNumber, category: cost.category,
      key: coverage.key, segmentKey: coverage.segmentKey,
      eventKeys: (coverage.eventKeys ?? [event.key]).map(key => qualify(key, day.dayNumber)),
      unit: cost.unit, amount: cost.amount, totalRangeCents: compactCostRange(cost, snapshot) }];
  })));
  const adjacent = others.filter(day => Math.abs(day.dayNumber - dayNumber) === 1).map(day => {
    const date = skeleton.days[day.dayNumber - 1].date;
    const nodes = [
      ...day.output.events.map(event => ({ ...event, ref: `d${day.dayNumber}.${event.key}` })),
      ...anchors.filter(anchor => anchor.dayNumber === day.dayNumber).map(anchor => ({ ...anchor, ref: `anchor:${anchor.key}` })),
    ].map(event => ({ ref: event.ref, title: event.title, type: event.type, date,
      startTime: event.startTime, endDate: event.endsNextDay ? nextPlanDate(date) : date, endTime: event.endTime }));
    const first = [...nodes].sort((a, b) => a.startTime.localeCompare(b.startTime))[0];
    const last = [...nodes].sort((a, b) => `${b.endDate}T${b.endTime}`.localeCompare(`${a.endDate}T${a.endTime}`))[0];
    return { dayNumber: day.dayNumber, first, last };
  });
  const separatorLength = "\n次日退房衔接：".length;
  const accommodationNotes = anchors.filter(anchor => anchor.type === "accommodation" &&
    (anchor.dayNumber === dayNumber - 1 || anchor.dayNumber === dayNumber)).map(anchor => {
    const previousNote = days.find(day => day.dayNumber === anchor.dayNumber)?.output.anchorNotes.find(note => note.key === anchor.key)?.note ?? anchor.note;
    const checkoutNote = days.find(day => day.dayNumber === anchor.dayNumber + 1)?.output.anchorNotes.find(note => note.key === anchor.key)?.note;
    const isCheckout = anchor.dayNumber < dayNumber;
    return { key: anchor.key, role: isCheckout ? "previousNightCheckout" : "currentNight",
      protectedNoteChars: isCheckout ? previousNote.length : checkoutNote?.length ?? 0,
      maxNoteChars: Math.max(0, 6000 - (isCheckout ? previousNote.length + separatorLength : checkoutNote ? checkoutNote.length + separatorLength : 0)) };
  });
  return {
    rule: "保留其它天的引用与交通关联；仍被其它天账单引用的本日 key 不得删除或重命名。账单 key/segmentKey 按声明日隔离，同名跨日不表示同一账单。不得改动相邻时刻；住宿与退房说明合计最多6000字。",
    references, bills, adjacent, accommodationNotes,
  };
}
