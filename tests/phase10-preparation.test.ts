import { describe, expect, it, vi } from "vitest";
import { groupContinuousStays } from "../lib/continuous-stays";
import { deriveChecklist, mergeChecklist } from "../lib/checklist-merge";
import { projectAdvisories } from "../lib/advisory-rules";
import { derivePlanCosts } from "../lib/budget";
import { preparePlanForStorage, validatePlan, type PlanEvent } from "../lib/plan";
import type { PlanVersionRecord } from "../lib/plan-service";
import * as restaurants from "../lib/restaurants";
import { restaurantCatalog } from "../lib/restaurant-catalog";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";

function fixture(): PlanVersionRecord {
  const snapshot = requestFixture(3, { destination: "泉州", startDate: "2026-12-25", endDate: "2026-12-27" });
  const content = preparePlanForStorage(planFixture(snapshot));
  content.events.filter(event => event.type === "accommodation").forEach(event => { event.locationName = "西街周边"; });
  return { id: "p", tripId: "t", versionNumber: 1, editRevision: 0, requestRevision: 1, requestSnapshot: snapshot, ...content,
    costs: derivePlanCosts(content.events), tickets: [], places: [], routeLegs: [], validationResults: validatePlan(content, snapshot), isCurrent: true, requirementUpToDate: true, createdAt: "", updatedAt: "" };
}
const run = (plan: PlanVersionRecord, previous: ReturnType<typeof projectAdvisories> = []) => projectAdvisories({ plan, checklist: deriveChecklist(plan), facts: [], weather: [], previous, now: new Date("2026-12-25T04:30:00Z") });

describe("Phase 10 continuous accommodation preparation", () => {
  it("merges two unselected nights into one checklist and one pair of reminders", () => {
    const plan = fixture(), before = structuredClone(plan);
    const groups = groupContinuousStays([...plan.events].reverse());
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ id: "d1-hotel", checkIn: "2026-12-25", checkOut: "2026-12-27", nightCount: 2 });
    const checklist = deriveChecklist(plan).filter(item => item.group === "accommodation");
    expect(checklist).toHaveLength(1);
    expect(checklist[0]).toMatchObject({ id: "accommodation:d1-hotel", eventIds: ["d1-hotel", "d2-hotel"] });
    expect(checklist[0].note).toContain("2026-12-25 入住 → 2026-12-27 离店 · 共 2 晚");
    const reminders = run(plan).filter(item => item.category === "accommodation");
    expect(reminders.map(item => item.id)).toEqual(["check-in:d1-hotel", "luggage:d1-hotel"]);
    expect(reminders.every(item => item.date === "2026-12-25" && item.eventIds.length === 2)).toBe(true);
    expect(plan).toEqual(before);
  });

  it("normalizes whitespace/full-width names and can use a stable place ID", () => {
    const hotels = fixture().events.filter(event => event.type === "accommodation");
    hotels[1].locationName = " 西街　周边 ";
    expect(groupContinuousStays(hotels)).toHaveLength(1);
    hotels.forEach(event => { event.placeId = "same-place"; });
    hotels[1].locationName = "地点显示名称已更新";
    expect(groupContinuousStays(hotels)).toHaveLength(1);
  });

  it.each(["gap", "other area", "other place ID"])("keeps %s stays separate", kind => {
    const hotels = fixture().events.filter(event => event.type === "accommodation");
    if (kind === "gap") hotels[1].date = "2026-12-27";
    else if (kind === "other area") hotels[1].locationName = "蟳埔村周边";
    else { hotels[0].placeId = "west-street"; hotels[1].placeId = "other-hotel"; }
    expect(groupContinuousStays(hotels)).toHaveLength(2);
  });

  it("preserves selected stay IDs and booking conditions", () => {
    const plan = fixture(), hotels = plan.events.filter(event => event.type === "accommodation");
    hotels.forEach(event => { event.accommodationSelection = { stayId: "selected-stay", areaId: "area", areaName: "西街", kind: "hotel", checkIn: "2026-12-25", checkOut: "2026-12-27", roomCount: 1, nightCount: 2, morningDepartureTime: "08:00", checkInFrom: "14:00", checkOutBy: "12:00", luggageStorage: "available", conditionNote: "用户填写", selectedAt: "2026-12-18T04:00:00Z" }; });
    const before = structuredClone(plan);
    expect(groupContinuousStays(hotels)[0]).toMatchObject({ id: "selected-stay", nightCount: 2 });
    expect(deriveChecklist(plan).find(item => item.group === "accommodation")).toMatchObject({ id: "accommodation:selected-stay" });
    expect(run(plan).filter(item => item.category === "accommodation")).toEqual([]);
    hotels[1].accommodationSelection!.stayId = "separate-booking";
    expect(groupContinuousStays(hotels)).toHaveLength(2);
    expect(plan.costs).toEqual(before.costs);
  });

  it("requires a fresh checklist confirmation when a continuous stay changes", () => {
    const plan = fixture(), items = deriveChecklist(plan), stay = items.find(item => item.group === "accommodation")!;
    stay.completed = true; stay.completedAt = "2026-12-18T04:00:00Z";
    expect(mergeChecklist(items, plan).find(item => item.id === stay.id)?.completed).toBe(true);
    plan.events = plan.events.filter(event => event.id !== "d2-hotel");
    expect(mergeChecklist(items, plan).find(item => item.id === stay.id)).toMatchObject({ completed: false, completedAt: null });
  });
});

describe("Phase 10 ordinary meal queue reminders", () => {
  const meal = (plan: PlanVersionRecord, id = "d1-lunch"): PlanEvent => plan.events.find(event => event.id === id)!;

  it.each(["无需排队", "不用排队", "一般不排队", "避开排队", "不怎么排队"])("does not warn for negative context %s", note => {
    const plan = fixture(); meal(plan).note = note;
    expect(run(plan).filter(item => item.category === "queue")).toEqual([]);
  });

  it("keeps the single ordinary queue reminder and acknowledgement stable", () => {
    const plan = fixture(), event = meal(plan); event.note = "可能排队";
    const queues = run(plan).filter(item => item.category === "queue");
    expect(queues).toHaveLength(1);
    expect(queues[0]).toMatchObject({ id: "queue:d1-lunch", title: "本餐排队时长未知", severity: "info", validity: "unknown", eventId: event.id, eventIds: [event.id] });
    expect(queues[0].reason).toBe(`已安排 ${event.startTime} 前往${event.locationName}，尚无适用于到店时刻的可靠排队信息。`);
    queues[0].acknowledged = true; queues[0].acknowledgedAt = "2026-12-18T04:00:00Z";
    expect(run(plan, queues).find(item => item.id === queues[0].id)?.acknowledged).toBe(true);
  });

  it("summarizes 29 meals, preserves all links and resets acknowledgement on related changes", () => {
    const plan = fixture(), template = meal(plan);
    const meals = Array.from({ length: 29 }, (_, index) => ({ ...template, id: `ordinary-${index}`, locationName: `合成小店${index}`, note: "排队情况待确认" }));
    plan.events = [...plan.events.filter(event => event.type !== "meal"), ...meals];
    const queues = run(plan).filter(item => item.category === "queue");
    expect(queues).toHaveLength(1);
    expect(queues[0]).toMatchObject({ id: "queue:ordinary-summary", severity: "info", title: "多餐排队情况待确认" });
    expect(queues[0].eventIds).toHaveLength(29);
    expect(queues[0].reason).not.toContain("分钟");
    queues[0].acknowledged = true; queues[0].acknowledgedAt = "2026-12-18T04:00:00Z";
    plan.events.reverse();
    expect(run(plan, queues).find(item => item.id === queues[0].id)?.acknowledged).toBe(true);
    meals[28].startTime = "13:00";
    expect(run(plan, queues).find(item => item.id === queues[0].id)).toMatchObject({ acknowledged: false });
  });

  it("keeps an official observation separate from the ordinary meal summary", () => {
    const plan = fixture();
    for (const id of ["d1-lunch", "d2-lunch"]) meal(plan, id).note = "可能排队";
    const official = meal(plan, "d1-breakfast"); official.startTime = "12:30";
    const entry = restaurantCatalog[0], sourceId = entry.sources.find(source => source.kind === "official")!.id;
    const original = restaurants.restaurantForEvent;
    vi.spyOn(restaurants, "restaurantForEvent").mockImplementation((p, event) => event.id === official.id
      ? { ...entry, queue: { minMinutes: 5, maxMinutes: 10, observedAt: "2026-12-25T04:30:00Z", sourceIds: [sourceId] } } : original(p, event));
    try {
      const queues = run(plan).filter(item => item.category === "queue");
      expect(queues).toHaveLength(2);
      expect(queues.find(item => item.eventId === official.id)).toMatchObject({ title: "本餐有排队观察记录", validity: "valid" });
      expect(queues.find(item => item.id === "queue:ordinary-summary")?.eventIds).toEqual(["d1-lunch", "d2-lunch"]);
    } finally { vi.restoreAllMocks(); }
  });
});
