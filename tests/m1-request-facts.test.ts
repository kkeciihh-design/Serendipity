import { describe, expect, it } from "vitest";
import { completeAutoPlanningRequest } from "../lib/trip-auto-planning";
import { emptyRequestSnapshot, resolveRelativeDates, validateRequestSnapshot } from "../lib/trip-request";
import { getTripHardTimeConstraints, preserveExplicitTransportTimes, validateTripHardTimes } from "../lib/trip-hard-constraints";
import type { PlanEvent } from "../lib/plan";

const now = new Date("2026-11-05T04:00:00Z");
const snapshot = () => ({ ...emptyRequestSnapshot(), destination: "大同", startDate: "2026-11-07", endDate: "2026-11-09" });
const event = (id: string, dayNumber: number, type: PlanEvent["type"], startTime: string, title: string): PlanEvent => ({
  id, dayNumber, date: `2026-11-${String(6 + dayNumber).padStart(2, "0")}`, startTime, endTime: "19:00", type, title,
  locationName: title, suggestedDurationSeconds: 3600, costDraftCents: null, costStatus: "pending_confirmation", note: "合成测试活动",
});

describe("M1 request facts: synthetic contracts at fixed Beijing clock", () => {
  it("keeps the final return instead of the middle overnight train", () => {
    const result = resolveRelativeDates("2026-11-07从西安出发，2026-11-10夜车去敦煌，2026-11-16从张掖返程，共10天", { ...snapshot(), endDate: "2026-11-16" }, now);
    expect([result.startDate, result.endDate]).toEqual(["2026-11-07", "2026-11-16"]);
    const abbreviated = resolveRelativeDates("11-07出发、11-10夜车去敦煌、11-16返程共10日", emptyRequestSnapshot(), now);
    expect([abbreviated.startDate, abbreviated.endDate]).toEqual(["2026-11-07", "2026-11-16"]);
  });
  it("does not turn ticket booking tomorrow into travel tomorrow", () => {
    const result = resolveRelativeDates("下周去深圳玩两天；明天先订车票", { ...snapshot(), startDate: "2026-11-09", endDate: "2026-11-10" }, now);
    expect([result.startDate, result.endDate]).toEqual(["2026-11-09", "2026-11-10"]);
    expect(result.timeFacts).toEqual(expect.arrayContaining([expect.objectContaining({ role: "booking", date: "2026-11-06", time: null })]));
  });
  it.each([false, true])("resolves paired weekdays across the week and survives auto completion (model dates=%s)", (hasDates) => {
    const input = hasDates ? snapshot() : { ...snapshot(), startDate: null, endDate: null };
    const extracted = resolveRelativeDates("周六到大同、周一走、三天两晚", input, now);
    const result = completeAutoPlanningRequest("周六到大同、周一走、三天两晚", extracted, now);
    expect([result.startDate, result.endDate]).toEqual(["2026-11-07", "2026-11-09"]);
  });
  it.each([
    ["周一傍晚6点高铁返程", "18:00"],
    ["周一下午四点高铁走", "16:00"],
    ["最后一天下午4点半高铁回", "16:30"],
    ["第3天15:40大同南站发车回北京", "15:40"],
  ])("parses explicit return clock: %s", (text, time) => {
    expect(getTripHardTimeConstraints(snapshot(), text)).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "return_departure", date: "2026-11-09", time })]));
  });
  it("keeps station deadline and departure as distinct business roles", () => {
    const facts = getTripHardTimeConstraints(snapshot(), "最后一天16点前到站、16:40发车返程");
    expect(facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "station_deadline", date: "2026-11-09", time: "16:00" }),
      expect.objectContaining({ kind: "return_departure", date: "2026-11-09", time: "16:40" }),
    ]));
  });
  it("does not promote approximate wishes into hard facts", () => {
    expect(getTripHardTimeConstraints(snapshot(), "下午四点左右高铁返程")).toEqual([]);
    expect(getTripHardTimeConstraints(snapshot(), "希望下午四点高铁返程")).toEqual([]);
  });
  it("retains an ambiguous weekday as unresolved instead of binding the final Monday", () => {
    const result = preserveExplicitTransportTimes({ ...snapshot(), endDate: "2026-11-16" }, "周一下午四点高铁返程");
    expect(result.timeFacts).toEqual(expect.arrayContaining([expect.objectContaining({ date: null, time: "16:00", legId: null })]));
    expect(result.factDiagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code: "unbound_transport" })]));
    expect(getTripHardTimeConstraints(result)).toEqual([]);
  });
  it("makes a duration conflict visible and rejects automatic confirmation", () => {
    const result = completeAutoPlanningRequest("2026-11-07出发，2026-11-09返程，共五天", snapshot(), now);
    expect(validateRequestSnapshot(result, now, "confirmation").some((error) => error.includes("明确 5 天"))).toBe(true);
  });
  it("does not choose a default Monday for explicitly alternative week dates", () => {
    const result = completeAutoPlanningRequest("本周或下周六去大同玩三天", { ...snapshot(), startDate: null, endDate: null }, now);
    expect([result.startDate, result.endDate]).toEqual([null, null]);
    expect(result.factDiagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code: "ambiguous_date" })]));
  });
  it("gives two same-day legs distinct identities and rejects ambiguous event association", () => {
    const request = preserveExplicitTransportTimes(snapshot(), "第二天08:00从大同出发去应县，第二天14:00从应县出发去浑源");
    const facts = getTripHardTimeConstraints(request);
    expect(new Set(facts.map((fact) => fact.legId)).size).toBe(2);
    const events = [event("mid-a", 2, "local_transport", "08:00", "大同到应县"), event("mid-b", 2, "local_transport", "14:00", "应县到浑源")];
    expect(validateTripHardTimes(events, request)).toEqual([]);
    expect(validateTripHardTimes([...events, { ...events[0], id: "duplicate" }], request)).toHaveLength(1);
    const forgedActivity = { ...events[0], type: "activity" as const, transportLegId: facts[0].legId! };
    expect(validateTripHardTimes([forgedActivity, events[1]], request)).toHaveLength(1);
  });
  it("enforces a station arrival deadline independently of the later train departure", () => {
    const request = preserveExplicitTransportTimes(snapshot(), "最后一天16点前到站、16:40发车返程");
    const events = [
      { ...event("station-access", 3, "local_transport", "15:00", "到大同南站"), endTime: "15:50" },
      event("return", 3, "return_transport", "16:40", "大同回北京"),
    ];
    expect(validateTripHardTimes(events, request)).toEqual([]);
    expect(validateTripHardTimes([{ ...events[0], endTime: "16:10" }, events[1]], request)).toHaveLength(1);
    expect(validateTripHardTimes([events[0], { ...events[1], startTime: "17:00" }], request)).toHaveLength(1);
  });
  it("keeps an intermediate station arrival and binds it to that same transport leg", () => {
    const request = preserveExplicitTransportTimes(snapshot(), "第二天08:00从大同出发去应县，09:00到应县站");
    const constraints = getTripHardTimeConstraints(request);
    expect(constraints.map((fact) => [fact.kind, fact.time])).toEqual([["intermediate_departure", "08:00"], ["intermediate_arrival", "09:00"]]);
    expect(constraints[0].legId).toBe(constraints[1].legId);
    const events = [{ ...event("middle", 2, "local_transport", "08:00", "大同到应县站"), endTime: "09:00" }];
    expect(validateTripHardTimes(events, request)).toEqual([]);
    expect(validateTripHardTimes([{ ...events[0], endTime: "10:00" }], request)).toHaveLength(1);
  });
  it("binds outbound, intermediate, and return facts separately", () => {
    const request = preserveExplicitTransportTimes(snapshot(), "第一天08:00去程出发，第二天08:00从大同出发去应县，第三天16:00高铁返程");
    const events = [event("out", 1, "departure_transport", "08:00", "北京到大同"), event("mid", 2, "local_transport", "08:00", "大同到应县"), event("back", 3, "return_transport", "16:00", "大同回北京")];
    expect(validateTripHardTimes(events, request)).toEqual([]);
    for (const index of [0, 1, 2]) {
      const late = events.map((item, i) => i === index ? { ...item, startTime: "20:00" } : item);
      expect(validateTripHardTimes(late, request)).toHaveLength(1);
    }
  });
});
