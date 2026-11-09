import { describe, expect, it } from "vitest";
import { projectAdvisories, projectContingencies, weatherTarget } from "../lib/advisory-rules";
import { deriveRequestContingencies } from "../lib/activity-conditions";
import { CURRENT_EVIDENCE_EVALUATION_VERSION, type EvidenceFactClient } from "../lib/evidence";
import { preparePlanForStorage, validatePlan } from "../lib/plan";
import { derivePlanCosts } from "../lib/budget";
import type { PlanVersionRecord } from "../lib/plan-service";
import { unknownWeatherRecord } from "../lib/weather";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";

const now = new Date("2026-11-06T04:00:00Z");
function fixture(note = ""): PlanVersionRecord {
  const snapshot = requestFixture(2, { startDate: "2026-11-07", endDate: "2026-11-08" });
  const content = preparePlanForStorage(planFixture(snapshot));
  const event = content.events.find(e => e.id === "d2-activity")!;
  Object.assign(event, { title: "合成非目录参观活动", locationName: "合成分区甲", note, placeId: "synthetic-point" });
  return { ...content, id: "m5-plan", tripId: "m5-trip", versionNumber: 1, editRevision: 0, requestRevision: 1,
    requestSnapshot: snapshot, costs: derivePlanCosts(content.events),
    places: [{ id: "synthetic-point", name: "合成分区甲", latitude: 39.7, longitude: 113.1, coordinateSystem: "WGS84", provider: "osm", poiId: "synthetic", source: "OpenStreetMap / Nominatim", address: "合成地点", city: "合成城市", district: "", adcode: "", category: "", retrievedAt: now.toISOString(), precision: "poi", confirmation: "source_resolved", confirmedAt: null }],
    routeLegs: [], tickets: [], validationResults: validatePlan(content, snapshot), isCurrent: true, requirementUpToDate: true,
    createdAt: now.toISOString(), updatedAt: now.toISOString() };
}
function weather(plan: PlanVersionRecord) {
  const target = weatherTarget(plan, plan.events.find(e => e.id === "d2-activity")!)!;
  return { ...unknownWeatherRecord({ ...target, status: "fresh" }), retrievedAt: now.toISOString(),
    applicableFrom: "2026-11-07T16:00:00.000Z", applicableUntil: "2026-11-08T15:59:59.000Z", precipitationSumMm: 30, precipitationProbabilityMax: 90 };
}
function project(plan: PlanVersionRecord, overrides: Partial<Parameters<typeof projectAdvisories>[0]> = {}) {
  return projectAdvisories({ plan, checklist: [], facts: [], weather: [weather(plan)], previous: [], now, ...overrides });
}
describe("M5 weather applicability (synthetic location and fixed Beijing clock)", () => {
  it.each([
    ["露天栈道游览，索道上山，沿石阶观景。", true],
    ["户外栈道游览，索道上山，沿石阶观景。", true],
    ["全程室内参观，取消户外徒步。", false],
    ["纯室内参观。", false],
  ])("W02 handles %s consistently", (note, rainy) => {
    expect(project(fixture(note)).some(i => i.id === "rain:d2-activity")).toBe(rainy);
  });
  it("G15 keeps acknowledgement for unchanged facts, resets for changed rain, and never mutates the plan", () => {
    const plan = fixture("户外参观"), before = JSON.stringify(plan), record = weather(plan);
    const previous = project(plan); previous.forEach(i => { i.acknowledged = true; i.acknowledgedAt = now.toISOString(); });
    expect(project(plan, { previous, weather: [{ ...record, retrievedAt: new Date(now.getTime() + 60000).toISOString() }], now: new Date(now.getTime() + 60000) }).find(i => i.id === "rain:d2-activity")?.acknowledged).toBe(true);
    expect(project(plan, { previous, weather: [{ ...record, precipitationSumMm: 35 }] }).find(i => i.id === "rain:d2-activity")?.acknowledged).toBe(false);
    expect(JSON.stringify(plan)).toBe(before);
  });
  it("G15 never borrows stale, failed, missing-date or different-location rain", () => {
    const plan = fixture("户外参观"), record = weather(plan);
    for (const records of [[], [{ ...record, status: "failed" as const }], [{ ...record, id: "different-location" }], [{ ...record, id: record.id.replace("2026-11-08", "2026-11-09"), date: "2026-11-09" }]]) {
      expect(project(plan, { weather: records }).some(i => i.id.startsWith("rain:"))).toBe(false);
    }
    expect(project(plan, { now: new Date(now.getTime() + 3600000) }).some(i => i.id.startsWith("rain:"))).toBe(false);
  });
  it("M5-02 keeps unrecorded environment unknown and groups uncertain activities in the same area", () => {
    const plan = fixture(), activity = plan.events.find(event => event.id === "d2-activity")!;
    plan.events.push({ ...activity, id: "second-unknown", title: "另一项合成参观", startTime: "14:30", endTime: "15:00" });
    const items = project(plan).filter(item => item.category === "weather");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ validity: "unknown", eventIds: [activity.id, "second-unknown"] });
    expect(activity.exposure).toBeUndefined();
    expect(items[0].replanGoal).toBeUndefined();
  });
  it("M5-02 flags a confirmed environment conflicting with notes, and does not grant model claims safety", () => {
    const plan = fixture("户外排队"), event = plan.events.find(event => event.id === "d2-activity")!;
    event.exposure = "indoor"; event.exposureSource = { kind: "user_confirmed", quote: "具体室内分区" };
    expect(project(plan).find(item => item.category === "weather")?.validity).toBe("unknown");
    event.note = ""; event.exposureSource = { kind: "model_suggested", quote: "模型推测" };
    expect(project(plan).find(item => item.category === "weather")?.validity).toBe("unknown");
    event.exposureSource = { kind: "user_confirmed", quote: "已核对具体室内分区" };
    expect(project(plan).filter(item => item.category === "weather")).toHaveLength(0);
  });
  it("does not use a verified opening-hours quote as indoor evidence", () => {
    const plan = fixture(), event = plan.events.find(item => item.id === "d2-activity")!;
    event.exposure = "indoor"; event.exposureSource = { kind: "external_evidence", quote: "开放时间09:00至17:00", evidenceIds: ["opening"] };
    const fact: EvidenceFactClient = { id: "opening", planVersionId: plan.id, targetType: "event", targetId: event.id, field: "opening_hours",
      status: "verified", effectiveStatus: "verified", evaluationVersion: CURRENT_EVIDENCE_EVALUATION_VERSION,
      sourceTitle: "合成开放时间来源", sourceUrl: "https://synthetic.example.org/opening", sourcePublisher: "合成资料",
      sourcePublishedAt: null, sourceDateStatus: "applicable", extractedValue: "09:00–17:00", searchProvider: "synthetic", searchQuery: "synthetic",
      retrievedAt: now.toISOString(), applicableFrom: "2026-11-07T16:00:00Z", applicableUntil: "2026-11-08T15:59:59Z",
      lastRefreshAt: null, lastRefreshStatus: null, lastRefreshError: null, contentQuote: "开放时间09:00至17:00", conflictReason: null };
    expect(project(plan, { facts: [fact] }).find(item => item.category === "weather")?.validity).toBe("unknown");
  });
  it("M5-07 projects rain intent with original quote/date/targets and expires its action without changing the plan", () => {
    const plan = fixture("户外参观");
    plan.requestSnapshot = deriveRequestContingencies(plan.requestSnapshot, "第二日下雨则改室内");
    const before = JSON.stringify(plan), record = weather(plan);
    const ready = projectContingencies(plan, [record], now)[0];
    expect(ready).toMatchObject({ targetDate: "2026-11-08", eventIds: ["d2-activity"], state: "ready", quote: "第二日下雨则改室内",
      goal: { kind: "indoor_replacement", targetDate: "2026-11-08", eventIds: ["d2-activity"], quote: "第二日下雨则改室内" } });
    expect(ready.goal?.weatherBasis?.sourceSignature).toMatch(/^[a-f0-9]{64}$/);
    expect(projectContingencies(plan, [record], new Date(now.getTime() + 3600000))[0]).toMatchObject({ state: "stale" });
    expect(projectContingencies(plan, [record], new Date(now.getTime() + 3600000))[0].goal).toBeUndefined();
    expect(projectContingencies(plan, [], now)[0]).toMatchObject({ state: "pending" });
    expect(projectContingencies(plan, [{ ...record, status: "failed" }], now)[0]).toMatchObject({ state: "failed" });
    expect(projectContingencies(plan, [{ ...record, precipitationSumMm: null, precipitationProbabilityMax: null }], now)[0]).toMatchObject({ state: "pending" });
    expect(JSON.stringify(plan)).toBe(before);
  });
});
