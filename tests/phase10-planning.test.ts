import { describe, expect, it } from "vitest";
import { emptyRequestSnapshot, explicitTripDays, resolveRelativeDates } from "../lib/trip-request";
import { completeAutoPlanningRequest } from "../lib/trip-auto-planning";
import { normalizeGeneratedQuality, validateVisitHours } from "../lib/planning-quality";
import { sanitizeTravelerText } from "../lib/content-sanitizer";
import { normalizePlanChineseCopy, type PlanEvent } from "../lib/plan";
import { isScheduleReviewWarning, planScheduleWarnings } from "../lib/plan-schedule-review";
import { planningSkeletonPrompt } from "../lib/plan-generation-prompts";
import { planValidationStatus } from "../lib/plan-review-level";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";

const request = requestFixture(3, { destination: "泉州", startDate: "2026-12-25", endDate: "2026-12-27" });
const event = (extra: Partial<PlanEvent> = {}): PlanEvent => ({ ...planFixture(request).events[0], type: "activity", ...extra });

describe("Phase 10 Friday leave and weekend dates", () => {
  it.each(["请一天假", "请假两天", "休3天假", "调休一天", "倒休一天", "补班2天", "补休三天"])("excludes %s from the trip duration", leave => {
    expect(explicitTripDays(`下周五想${leave}连着周末去泉州玩3天`)).toBe(3);
    expect(explicitTripDays(leave)).toBeNull();
  });

  it("uses Shanghai calendar dates across host time zones", () => {
    const previous = process.env.TZ;
    try {
      for (const zone of ["Asia/Shanghai", "UTC", "America/Los_Angeles", "Asia/Tokyo"]) {
        process.env.TZ = zone;
        const result = completeAutoPlanningRequest("下周五想请一天假连着周末去泉州玩3天", emptyRequestSnapshot(), new Date("2026-12-20T16:30:00Z"));
        expect([result.startDate, result.endDate]).toEqual(["2027-01-01", "2027-01-03"]);
      }
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });

  it.each([
    "2026-12-18T12:00:00+08:00",
    "2026-12-18T04:00:00Z",
    "2026-12-17T20:00:00-08:00",
    "2026-12-19T00:30:00+09:00",
  ])("keeps Friday through Sunday for the same Shanghai week at %s", instant => {
    for (const text of ["下周五想请一天假连着周末去泉州玩3天", "下周五想请一天假连着周末去泉州", "下周五请一天假加周末去泉州"]) {
      for (const resolve of [resolveRelativeDates, completeAutoPlanningRequest]) {
        const result = resolve(text, emptyRequestSnapshot(), new Date(instant));
        expect([result.startDate, result.endDate]).toEqual(["2026-12-25", "2026-12-27"]);
        expect(result.factDiagnostics?.some(item => item.code === "duration_conflict")).toBe(false);
      }
    }
  });

  it("preserves explicit travel durations and real duration conflicts", () => {
    expect(explicitTripDays("请一天假，去泉州玩2天或3天")).toBeNull();
    expect(explicitTripDays("请一天假，去泉州玩2到3天")).toBeNull();
    const result = resolveRelativeDates("下周五请一天假连着周末去泉州玩4天", emptyRequestSnapshot(), new Date("2026-12-18T04:00:00Z"));
    expect([result.startDate, result.endDate]).toEqual(["2026-12-25", "2026-12-28"]);
  });
});

describe("Phase 10 traveller-facing visit guidance", () => {
  it.each([
    ["开元寺周边茶馆慢喝", "开元寺附近"], ["喝茶", "开元寺山门外"],
    ["咖啡与小吃", "泉州博物馆门口"], ["夜市闲逛", "古迹一带"], ["散步漫步", "承天寺周边"],
  ])("leaves nearby leisure intact for %s", (title, locationName) => {
    const input = { events: [event({ title, locationName, startTime: "17:00", endTime: "19:00" })], pendingItems: [] };
    expect(normalizeGeneratedQuality(input, request)).toEqual(input);
    expect(validateVisitHours(input.events, request)).toEqual([]);
  });

  it("retains the cutoff for an actual temple visit that also mentions coffee", () => {
    const input = event({ title: "参观开元寺后在附近喝咖啡", locationName: "开元寺", startTime: "17:00", endTime: "19:00" });
    expect(normalizeGeneratedQuality({ events: [input], pendingItems: [] }, request).events[0]).toMatchObject({ endTime: "18:00" });
    expect(validateVisitHours([input], request)[0]).toContain("建议不晚于 18:00");
    expect(validateVisitHours([input], request)[0]).not.toContain("内部");
  });

  it.each([false, true])("cleans historical copy without changing stored facts, locked=%s", locked => {
    const note = "按内部日间规划边界，建议在18:00前结束参观；实际开放时间尚未核实，请以场馆当日公告为准。";
    const input = { events: [event({ note, locked })], pendingItems: [] }, before = structuredClone(input);
    const cleaned = normalizePlanChineseCopy(input);
    expect(cleaned.events[0].note).toBe(sanitizeTravelerText(note));
    expect(cleaned.events[0].note).toMatch(/^建议在18:00/);
    expect(JSON.stringify(cleaned)).not.toContain("内部日间规划边界");
    expect(input).toEqual(before);
    expect(normalizePlanChineseCopy(cleaned)).toEqual(cleaned);
  });
});

describe("Phase 10 lunch schedule review", () => {
  const morning = event({ id: "morning", startTime: "10:00", endTime: "12:00" });
  const afternoon = event({ id: "afternoon", startTime: "14:00", endTime: "17:00" });
  const missingLunch = (events: PlanEvent[]) => planScheduleWarnings(events).filter(isScheduleReviewWarning).filter(message => message.includes("MISSING_LUNCH"));

  it("emits one non-blocking warning per day without modifying the plan", () => {
    const events = [afternoon, morning], before = structuredClone(events);
    const warnings = missingLunch(events);
    expect(warnings).toEqual(["第 1 天 11:00–14:30 未安排午餐，请核对用餐衔接。(SCHEDULE_MISSING_LUNCH)"]);
    expect(planValidationStatus([], warnings)).toBe("needs_review");
    expect(events).toEqual(before);
  });

  it.each([["10:30", "11:15"], ["11:00", "12:00"], ["12:00", "13:00"], ["14:30", "15:00"]])("accepts a meal overlapping lunch at %s–%s", (startTime, endTime) => {
    expect(missingLunch([morning, afternoon, event({ type: "meal", startTime, endTime })])).toEqual([]);
  });

  it("ignores breakfast, dinner, another day's lunch and unknown ticket placeholders", () => {
    const events = [morning, afternoon, event({ type: "meal", startTime: "08:00", endTime: "09:00" }),
      event({ type: "meal", startTime: "18:00", endTime: "19:00" }),
      event({ type: "meal", date: "2026-12-26", dayNumber: 2, startTime: "12:00", endTime: "13:00" })];
    expect(missingLunch(events)).toHaveLength(1);
    expect(missingLunch([{ ...morning, ticketTimingPending: true }, afternoon])).toEqual([]);
    expect(missingLunch([{ ...morning, type: "accommodation" }, afternoon])).toEqual([]);
  });

  it("uses strict morning and afternoon boundaries and skips half days", () => {
    expect(missingLunch([morning])).toEqual([]);
    expect(missingLunch([afternoon])).toEqual([]);
    expect(missingLunch([{ ...morning, startTime: "11:30" }, afternoon])).toEqual([]);
    expect(missingLunch([morning, { ...afternoon, endTime: "14:30" }])).toEqual([]);
  });

  it("keeps lunch and cross-day variety guidance in the shared planning prompt", () => {
    const prompt = planningSkeletonPrompt(request, "泉州三天");
    expect(prompt).toContain("必须安排一顿午餐（meal）");
    expect(prompt).toContain("跨日行程避免重复游览同一条核心主街或同一景点");
  });
});
