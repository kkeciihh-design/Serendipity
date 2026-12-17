import { describe, expect, it } from "vitest";
import fixture from "./fixtures/staged-fifth-report.json";
import { normalizePlanChineseCopy, normalizePlanOutput, planContentSchema, planPendingItemSchema, type PlanEvent, type PlanPendingItem } from "../lib/plan";
import { planValidationStatus, planWarningLevel } from "../lib/plan-review-level";
import { isScheduleReviewWarning, planScheduleWarnings } from "../lib/plan-schedule-review";
import { normalizeStagedGuidance } from "../lib/plan-staged-guidance";
import { mergeStagedPending } from "../lib/plan-staged-pending";
import { finalizeStagedPlan } from "../lib/plan-generation-merge";
import { planDayOutputSchema } from "../lib/plan-generation-contract";
import { freezePlanningSkeleton } from "../lib/plan-skeleton";
import { deriveGeneratedPlanCosts } from "../lib/generated-costs";
import type { RequestSnapshot } from "../lib/trip-request";

const snapshot = fixture.requestSnapshot as RequestSnapshot;
const saved = () => planContentSchema.parse(fixture.savedPlan);
const replay = () => finalizeStagedPlan({ requestSnapshot: snapshot, targetVersion: 1, requestRevision: 2,
  skeleton: freezePlanningSkeleton(fixture.rawSkeleton, snapshot),
  days: fixture.rawDays.map((day, index) => ({ dayNumber: index + 1, attempts: 1, output: planDayOutputSchema.parse(day) })) });
const pending = (category: PlanPendingItem["category"], title: string, reason = title): Omit<PlanPendingItem, "id"> => ({ category, title, reason, requiredBefore: null });
const event = (id: string, type: PlanEvent["type"], startTime: string, endTime: string, extra: Partial<PlanEvent> = {}): PlanEvent => ({
  ...saved().events[0], id, type, date: "2026-12-06", endDate: "2026-12-06", dayNumber: 2, startTime, endTime,
  title: "接驳", locationName: "长沙南站", ...extra,
});

describe("fifth report final code-only replay", () => {
  it("keeps all seven real routine notices visible without requiring review", () => {
    expect(fixture.provenance.traceId).toBe("ee2b32e7-777d-423f-bccc-656d16dc5bc5");
    const warnings = fixture.savedPlan.validationResults.warnings;
    expect(warnings).toHaveLength(7);
    expect(warnings.every(warning => planWarningLevel(warning) === "notice")).toBe(true);
    expect(planValidationStatus([], warnings)).toBe("valid");
    expect(planValidationStatus([], [...warnings, "第 2 天核心安排未匹配（DAY_CORE_ANCHOR_SOFT_MISMATCH）。"])).toBe("needs_review");
    expect(planValidationStatus(["时间重叠"], warnings)).toBe("invalid");
    expect(planWarningLevel("尚未分类的真实问题")).toBe("review");
  });

  it.each(["房间尚未确认，按1人暂估1间房", "寄存、饮食或备选交通等按需消费未完整计入", "费用未定，按需自理"])("accepts routine wording %s", warning => {
    expect(planWarningLevel(warning)).toBe("notice");
    expect(planWarningLevel(`${warning}；核心安排未匹配`)).toBe("review");
  });

  it("detects the actual 13:15 arrival / 18:30 departure regardless of waiting copy", () => {
    const input = saved(), before = structuredClone(input);
    const warnings = planScheduleWarnings(input.events);
    expect(warnings.filter(w => w.includes("SCHEDULE_DAY_GAP"))).toHaveLength(2);
    expect(warnings).toContainEqual(expect.stringContaining("13:15–18:30 相邻安排之间空白 315 分钟"));
    expect(warnings).toContainEqual(expect.stringContaining("13:15 到达长沙南站，距 18:30 发车/起飞提前 315 分钟"));
    expect(planValidationStatus([], [...fixture.savedPlan.validationResults.warnings, ...warnings])).toBe("needs_review");
    expect(input).toEqual(before);
    input.events.forEach(e => { e.title = "行程节点"; e.note = null; });
    expect(planScheduleWarnings(input.events)).toEqual(warnings);
  });

  it.each([["14:00", false], ["14:01", true]] as const)("uses strict >120 minutes at %s", (start, warned) => {
    const warnings = planScheduleWarnings([event("a", "activity", "10:00", "12:00"), event("b", "meal", start, "15:00")]);
    expect(warnings.some(w => w.includes("SCHEDULE_DAY_GAP"))).toBe(warned);
  });

  it.each([["17:00", false], ["16:59", true]] as const)("uses strict >90 minutes at %s", (arrival, warned) => {
    const warnings = planScheduleWarnings([event("a", "local_transport", "16:00", arrival), event("b", "return_transport", "18:30", "22:00")]);
    expect(warnings.some(w => w.includes("SCHEDULE_EARLY_ARRIVAL"))).toBe(warned);
  });

  it("warns when relaxed-pace local transport exceeds a one-way or daily limit", () => {
    const single = [event("ride", "local_transport", "08:00", "09:31")];
    expect(planScheduleWarnings(single, { pace: "relaxed" }).join("\n")).toContain("单程市内/周边通勤 91 分钟");
    const daily = [event("ride-a", "local_transport", "08:00", "09:20"), event("ride-b", "local_transport", "10:00", "11:11")];
    expect(planScheduleWarnings(daily, { pace: "relaxed" }).join("\n")).toContain("通勤累计 151 分钟");
    expect(planScheduleWarnings(single, { pace: "balanced" }).some(w => w.includes("SCHEDULE_LONG_COMMUTE"))).toBe(false);
    expect(isScheduleReviewWarning("长途通勤与轻松节奏不符。(SCHEDULE_LONG_COMMUTE)")).toBe(true);
  });

  it("recognizes a matching station preparation before the return train", () => {
    const warnings = planScheduleWarnings([
      event("station-prep", "preparation", "14:00", "14:30", { title: "长沙南站取行李", locationName: "长沙南站" }),
      event("return", "return_transport", "18:30", "22:00", { locationName: "长沙南站" }),
    ]);
    expect(warnings).toContainEqual(expect.stringContaining("14:00 到达长沙南站"));
    expect(warnings.some(w => w.includes("SCHEDULE_EARLY_ARRIVAL"))).toBe(true);
    const unrelated = planScheduleWarnings([
      event("hotel-prep", "preparation", "14:00", "14:30", { title: "酒店整理行李", locationName: "" }),
      event("return", "return_transport", "18:30", "22:00", { locationName: "长沙南站" }),
    ]);
    expect(unrelated.some(w => w.includes("SCHEDULE_EARLY_ARRIVAL"))).toBe(false);
  });

  it("handles a flight after midnight and terminal aliases with actual timestamps", () => {
    const warnings = planScheduleWarnings([
      event("a", "local_transport", "22:00", "23:00", { title: "乘车前往黄花机场T2航站楼", locationName: "酒店" }),
      event("b", "departure_transport", "00:31", "02:00", { date: "2026-12-07", endDate: "2026-12-07", locationName: "黄花机场" }),
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("提前 91 分钟");
  });

  it("does not confuse another station, leaving the station or unknown ticket placeholders with arrival", () => {
    const departure = event("b", "return_transport", "18:30", "22:00");
    expect(planScheduleWarnings([event("a", "local_transport", "12:00", "13:15", { locationName: "长沙站" }), departure]).filter(w => w.includes("EARLY_ARRIVAL"))).toEqual([]);
    expect(planScheduleWarnings([event("a", "local_transport", "12:00", "13:15", { title: "长沙南站至五一广场", locationName: "长沙南站" }), departure]).filter(w => w.includes("EARLY_ARRIVAL"))).toEqual([]);
    expect(planScheduleWarnings([event("a", "local_transport", "12:00", "13:15"), { ...departure, ticketTimingPending: true }])).toEqual([]);
    const unknown = event("unknown", "departure_transport", "14:00", "15:00", { ticketTimingPending: true });
    expect(planScheduleWarnings([event("a", "activity", "12:00", "13:15"), unknown, departure])).toEqual([]);
  });

  it("uses the final station visit and does not turn an overnight break into a daytime gap", () => {
    const warnings = planScheduleWarnings([
      event("first", "local_transport", "12:00", "13:15"),
      event("leave", "local_transport", "14:00", "14:30", { title: "长沙南站至五一广场" }),
      event("final", "local_transport", "17:00", "17:30", { title: "五一广场至长沙南站" }),
      event("b", "return_transport", "18:30", "22:00"),
    ]);
    expect(warnings.some(w => w.includes("EARLY_ARRIVAL"))).toBe(false);
    expect(planScheduleWarnings([event("a", "rest", "20:00", "22:00"), event("b", "meal", "08:00", "09:00", { date: "2026-12-07", endDate: "2026-12-07" })])).toEqual([]);
  });

  it("removes internal copy and aligns unknown legacy costs in normalization and old-plan projection", () => {
    for (const plan of [normalizePlanOutput(saved()), normalizePlanChineseCopy(saved())]) {
      expect(JSON.stringify(plan)).not.toContain("系统自动归一化");
      const unknown = plan.events.filter(e => e.generatedCosts?.some(cost => cost.amount.minCents === null));
      expect(unknown).toHaveLength(3);
      expect(unknown.every(e => e.costDraftCents === null && e.costStatus === "pending_confirmation")).toBe(true);
      expect(plan.events.filter(e => e.generatedCosts?.some(cost => cost.amount.minCents === 0)).every(e => e.costDraftCents === 0)).toBe(true);
      expect(JSON.stringify(deriveGeneratedPlanCosts(plan.events, snapshot))).not.toContain("系统自动归一化");
    }
  });

  it("blacklists the internal phrase in titles, notes, locations, costs and pending copy", () => {
    const plan = saved(), prefix = "系统自动归一化：";
    for (const e of plan.events) { e.title = prefix + e.title; e.locationName = prefix + e.locationName; e.note = prefix + e.note; }
    plan.pendingItems.forEach(p => { p.title = prefix + p.title; p.reason = prefix + p.reason; });
    const result = normalizeStagedGuidance(plan, new Set(plan.events.map(e => e.id)));
    expect(result.warnings.some(w => w.includes("内部规划术语已清理"))).toBe(true);
    expect(JSON.stringify(result)).not.toContain("系统自动归一化");
  });

  it("replays the raw fifth skeleton and days through merge, normalize and validate without a model", () => {
    const result = replay();
    expect(result.validation.errors).toEqual([]);
    expect(result.validation.status).toBe("needs_review");
    expect(result.validation.warnings.join("\n")).toContain("SCHEDULE_DAY_GAP");
    expect(result.validation.warnings.join("\n")).toContain("SCHEDULE_EARLY_ARRIVAL");
    expect(result.plan.pendingItems).toHaveLength(6);
    expect(JSON.stringify(result)).not.toContain("系统自动归一化");
    const transfer = result.plan.events.find(e => e.id === "v1.r2.d02.e06")!;
    const returning = result.plan.events.find(e => e.type === "return_transport")!;
    expect([transfer.endTime, returning.startTime]).toEqual(["13:15", "18:30"]);
    expect(result.plan.events.filter(e => e.generatedCosts?.some(c => c.amount.minCents === null)).every(e => e.costDraftCents === null)).toBe(true);
  });
});

describe("standard pending buckets and normalized entities", () => {
  it.each(["persisted", "raw"] as const)("converges the real %s pending items to exactly six groups in either order", source => {
    const items = source === "persisted" ? saved().pendingItems : fixture.rawPending.map((item, i) => planPendingItemSchema.parse({ ...item, id: `raw-${i}` }));
    expect(items).toHaveLength(source === "persisted" ? 13 : 14);
    for (const order of [items, [...items].reverse(), [...items.slice(4), ...items.slice(0, 4)]]) {
      const merged = mergeStagedPending(order, "replay");
      expect(merged).toHaveLength(6);
      expect(new Set(merged.map(p => p.title)).size).toBe(6);
      for (const item of items) {
        const matches = merged.filter(p => p.reason.includes(item.reason));
        expect(matches).toHaveLength(1);
        if (item.requiredBefore) expect(matches[0].requiredBefore! <= item.requiredBefore).toBe(true);
      }
      if (source === "persisted") for (const expected of fixture.expectedGroups) {
        const originals = items.filter(p => expected.sourceIds.includes(p.id));
        const group = merged.filter(p => originals.every(item => p.reason.includes(item.reason)));
        expect(group).toHaveLength(1);
        expect(group[0].requiredBefore).toBe(expected.requiredBefore);
      }
      expect(mergeStagedPending(merged, "replay")).toEqual(merged);
    }
  });

  it("merges same-venue hours, ticketing and reservations across categories without mixing venues", () => {
    const merged = mergeStagedPending([
      pending("opening_hours", "核对橘子洲景区开放时间", "开放要求"),
      pending("reservation", "预约橘子洲", "预约要求"),
      pending("price", "确认橘子洲景区门票", "门票要求"),
      pending("opening_hours", "确认岳麓山景区开放时间", "另一个景区"),
    ], "x");
    expect(merged).toHaveLength(2);
    expect(merged[0].reason).toBe("开放要求；预约要求；门票要求");
  });

  it("keeps distinct routes, modes, cities, hotel bases and indoor venues separate", () => {
    const merged = mergeStagedPending([
      pending("transport_ticket", "深圳至长沙高铁车票"), pending("transport_ticket", "长沙至深圳返程车票"),
      pending("transport_ticket", "深圳至长沙机票"), pending("transport_ticket", "深圳至北京高铁车票"),
      pending("weather", "长沙首日天气"), pending("weather", "北京次日天气"),
      pending("accommodation", "五一广场周边住宿"), pending("accommodation", "火车站附近住宿"),
      pending("accommodation", "住宿退房与行李寄存"),
      pending("opening_hours", "雨天备选湖南博物院"), pending("opening_hours", "雨天备选长沙博物馆"),
    ], "x");
    // Generic train/flight wording is ambiguous when both exist: keep it separate.
    expect(merged).toHaveLength(11);
  });

  it("keeps unparsed named rail corridors distinct and merges same indoor venue across wording", () => {
    expect(mergeStagedPending([pending("transport_ticket", "购买京沪高铁车票"), pending("transport_ticket", "购买沪杭高铁车票")], "x")).toHaveLength(2);
    const items = [pending("opening_hours", "雨天备选湖南博物院", "雨天替代"), pending("reservation", "预约湖南博物院", "确认名额")];
    expect(mergeStagedPending(items, "x")).toMatchObject([{ title: "湖南博物院雨天室内备选", reason: "雨天替代；确认名额" }]);
    expect(mergeStagedPending([pending("weather", "核实长沙第二天天气"), pending("weather", "长沙首日天气")], "x")).toHaveLength(1);
  });

  it("preserves every reason and earliest deadline, and rejects overflow without truncating", () => {
    const first = { ...pending("weather", "长沙天气", "带雨具"), requiredBefore: "2026-12-05" };
    const next = { ...pending("weather", "长沙次日天气", "留意大风"), requiredBefore: "2026-12-04" };
    expect(mergeStagedPending([first, next, first], "x")[0]).toMatchObject({ reason: "带雨具；留意大风", requiredBefore: "2026-12-04" });
    expect(() => mergeStagedPending([{ ...first, reason: "甲".repeat(130) }, { ...next, reason: "乙".repeat(130) }], "x")).toThrow(/不能截断/);
    expect(() => mergeStagedPending(Array.from({ length: 25 }, (_, i) => pending("other", `独立事项${i}`)), "x")).toThrow(/不能截尾/);
  });
});
