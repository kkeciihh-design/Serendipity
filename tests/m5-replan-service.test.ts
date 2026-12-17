import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { isolatedDatabase } from "./helpers/test-database";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";
import { validatePlan } from "../lib/plan";
import type { PlanVersionRecord } from "../lib/plan-service";
import type { AICompletionResult } from "../lib/ai-adapter";
import type { PlanCompletion } from "../lib/plan-generation-contract";
import type { ReplanGoal } from "../lib/replan-goal";
import { projectAdvisories, projectContingencies, weatherTarget } from "../lib/advisory-rules";
import { unknownWeatherRecord } from "../lib/weather";
import { weatherFactSignature } from "../lib/weather-basis";

vi.mock("../lib/settings", () => ({ storedAIConfiguration: async () => ({ provider: "openai-chat-completions", baseUrl: "http://127.0.0.1:9999", model: "synthetic-m5", apiKey: "synthetic", basePrompt: "", systemPrompt: "" }) }));
const now = "2026-11-06T04:00:00Z";
let database: ReturnType<typeof isolatedDatabase>, db: PrismaClient;
let trips: typeof import("../lib/trips"), requests: typeof import("../lib/trip-request-service"), plans: typeof import("../lib/plan-service"), service: typeof import("../lib/replan-service");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(now));
});
afterEach(() => vi.useRealTimers());
beforeAll(async () => {
  database = isolatedDatabase("m5-replan"); db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  trips = await import("../lib/trips"); requests = await import("../lib/trip-request-service"); plans = await import("../lib/plan-service"); service = await import("../lib/replan-service");
});
afterAll(async () => { vi.useRealTimers(); await Promise.all([trips?.closeTripStore(), requests?.closeTripRequestStore(), plans?.closePlanStore(), service?.closeReplanStore(), (await import("../lib/evidence-service")).closeEvidenceStore(), db?.$disconnect()]); database?.cleanup(); });
async function fixture(destination = "大同 / 应县", conditional = false) {
  const trip = await trips.createTrip({ originalRequest: "M5 明确标注的合成服务与天气保存场景" });
  const request = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1, request: requestFixture(2, { destination, startDate: "2026-11-07", endDate: "2026-11-08",
    ...(conditional ? { contingencies: [{ version: 1, id: "rain-intent", trigger: "rain", targetDate: "2026-11-08", dayNumber: 2, eventIds: ["d2-activity"], action: "indoor_replacement", quote: "第二日下雨则改室内", status: "pending", source: { kind: "user_confirmed", quote: "第二日下雨则改室内" } }] } : {}) }) });
  await requests.confirmRequest(trip.id, { expectedRequestRevision: request.requestRevision });
  const capture = await plans.getPlanGenerationContext(trip.id, request.requestRevision), content = planFixture(capture.requestSnapshot);
  Object.assign(content.events.find((event) => event.id === "d2-activity")!, { title: "合成城南露天参观", locationName: "合成城南步道", exposure: "outdoor", exposureSource: { kind: "user_confirmed", quote: "合成用户标注：此次活动在露天步道进行" } });
  const p = await plans.savePlanVersion({ capture, plan: content, validationResults: validatePlan(content, capture.requestSnapshot) });
  // Seed a formally identified old location in the external test DB only.
  const places = [{ id: "osm:node:500:poi", poiId: "node:500", provider: "osm", name: "合成城南步道", city: "大同", district: "", address: "合成地址", adcode: "", category: "步道", coordinateSystem: "WGS84", latitude: 40.08, longitude: 113.3, retrievedAt: now, precision: "poi", confirmation: "source_resolved", confirmedAt: null, source: "OpenStreetMap / Nominatim" }];
  const events = p.events.map((event) => event.id === "d2-activity" ? { ...event, placeId: places[0].id, latitude: places[0].latitude, longitude: places[0].longitude } : event);
  const costs = p.costs.map((cost, index) => index === 0 ? { ...cost, certainty: "user_confirmed", source: "user_confirmed", paymentStatus: "paid" } : cost);
  await db.planVersion.update({ where: { id: p.id }, data: { events: JSON.stringify(events), places: JSON.stringify(places), costs: JSON.stringify(costs) } });
  return plans.getPlanVersion(p.tripId, p.versionNumber);
}
const input = (p: PlanVersionRecord, reason = "第二天改室内", goal?: ReplanGoal) => ({ tripId: p.tripId, reason, goal, expectedPlanVersion: p.versionNumber, expectedEditRevision: p.editRevision, expectedRequestRevision: p.requestRevision });
const replacement = () => ({ requirementChange: null, edits: [{ eventId: "d2-activity", remove: false,
  fields: { title: "合成陶艺研究中心拉坯体验", locationName: "合成陶艺研究中心", exposure: "indoor", exposureSource: { kind: "verified", quote: "合成模型提议：体验在中心一楼的工作室内完成", evidenceIds: ["forged"] }, note: "具体室内活动；预约与营业待核对。", costDraftCents: null } }],
  additions: [
    { type: "local_transport", dayNumber: 2, date: "2026-11-08", startTime: "09:30", endTime: "10:00", title: "前往合成陶艺研究中心", locationName: "合成陶艺研究中心", costDraftCents: null, note: "接驳预留，耗时待地点解析" },
    { type: "local_transport", dayNumber: 2, date: "2026-11-08", startTime: "12:00", endTime: "12:30", title: "从合成陶艺研究中心去午餐", locationName: "午餐", costDraftCents: null, note: "接驳预留，耗时待地点解析" },
  ] });
const completion = (value: unknown) => async (): Promise<AICompletionResult> => ({ ok: true, content: JSON.stringify(value) });
const deps = (value: unknown = replacement()) => ({ now: () => now, completion: completion(value), redlines: async () => [] });
async function unchanged(p: PlanVersionRecord) { expect((await plans.getPlanVersion(p.tripId, p.versionNumber)).id).toBe(p.id); expect(await db.planVersion.count({ where: { tripId: p.tripId } })).toBe(1); }
async function rainGoal(p: PlanVersionRecord) {
  const event = p.events.find((item) => item.id === "d2-activity")!, target = weatherTarget(p, event)!;
  const record = { ...unknownWeatherRecord({ ...target, status: "fresh" }), retrievedAt: now, precipitationProbabilityMax: 80, precipitationSumMm: 12 };
  const items = projectAdvisories({ plan: p, checklist: [], facts: [], weather: [record], previous: [], now: new Date(now) });
  const advisory = items.find((item) => item.category === "weather" && item.eventIds.includes(event.id))!;
  expect(advisory).toBeDefined();
  await db.advisoryState.create({ data: { tripId: p.tripId, planVersion: p.versionNumber, revision: 1, items: JSON.stringify(items), weather: JSON.stringify({ aiStatus: "not_configured", records: [record] }) } });
  return { record, goal: { version: 1 as const, kind: "indoor_replacement" as const, eventIds: [event.id], targetDate: event.date, quote: "第二日下雨则改室内", weatherBasis: { advisoryId: advisory.id, sourceSignature: weatherFactSignature(record) } } };
}
describe("M5 real preview/apply with synthetic model and weather", () => {
  it.each(["改室内", "改成室内", "转室内"])("rejects note-only %s with zero candidate and version writes", async (verb) => {
    const p = await fixture();
    await expect(service.previewReplan(input(p, `第二天${verb}`), deps({ requirementChange: null, edits: [{ eventId: "d2-activity", remove: false, fields: { note: "留在室内" } }] }))).rejects.toThrow(/替换目标/);
    await unchanged(p); expect(await db.replanCandidate.count({ where: { tripId: p.tripId } })).toBe(0);
  });
  it.each(["大同 / 应县", "景德镇 / 婺源 / 三清山", "合成非目录城市"])("saves and rereads a concrete user-reviewed replacement for %s", async (city) => {
    const p = await fixture(city), original = await db.planVersion.findUniqueOrThrow({ where: { id: p.id } });
    const candidate = await service.previewReplan(input(p), deps());
    expect(candidate.goal?.eventIds).toEqual(["d2-activity"]);
    expect(candidate.goalReview).toMatchObject({ status: "needs_confirmation", confirmationEventIds: ["d2-activity"] });
    const activity = candidate.plan.events.find((event) => event.id === "d2-activity")!;
    expect(activity).toMatchObject({ exposure: "indoor", exposureSource: { kind: "model_suggested" }, placeId: null, latitude: null, longitude: null });
    expect(activity.exposureSource?.evidenceIds).toBeUndefined();
    await expect(service.applyReplan(p.tripId, candidate.id, candidate.revision, undefined, deps())).rejects.toThrow("逐项核对");
    await unchanged(p);
    const result = await service.applyReplan(p.tripId, candidate.id, candidate.revision, undefined, deps(), ["d2-activity"]);
    expect(result.outcome).toBe("applied");
    if (result.outcome !== "applied") throw new Error("expected applied");
    await service.closeReplanStore(); await plans.closePlanStore();
    const reread = await plans.getPlanVersion(p.tripId, result.plan.versionNumber);
    expect(reread.events.find((event) => event.id === "d2-activity")).toMatchObject({ exposure: "indoor", exposureSource: { kind: "user_confirmed" }, placeId: null });
    expect(reread.places).toEqual([]); expect(reread.events.filter((event) => event.type === "local_transport")).toHaveLength(2);
    expect(reread.costs.filter((cost) => cost.paymentStatus === "paid")).toEqual(p.costs.filter((cost) => cost.paymentStatus === "paid"));
    expect(reread.costs.some((cost) => cost.linkedEventId === "d2-activity" && cost.unitAmountCents === null)).toBe(true);
    expect(await db.planVersion.findUniqueOrThrow({ where: { id: p.id } })).toEqual(original);
    const root = process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!;
    await fs.mkdir(root, { recursive: true }); await fs.writeFile(path.join(root, `m5-replan-${p.tripId}.json`), JSON.stringify({ source: "synthetic model/weather/location; real services and isolated SQLite", before: p, candidate, result, reread, oldRawUnchanged: true }, null, 2));
  });
  it("requires scope clarification before any model request", async () => {
    const p = await fixture(), call = vi.fn(completion(replacement()));
    await expect(service.previewReplan(input(p, "改室内"), { ...deps(), completion: call })).rejects.toMatchObject({ clarificationRequired: true });
    expect(call).not.toHaveBeenCalled(); await unchanged(p);
  });
  it("uses the extended preview budget and sends a compact target-day prompt", async () => {
    const p = await fixture();
    const call = vi.fn<PlanCompletion>(async () => ({ ok: true, content: JSON.stringify(replacement()) }));
    await service.previewReplan(input(p, "第二天改室内"), { ...deps(), completion: call });
    expect(call).toHaveBeenCalledTimes(1);
    expect(call.mock.calls[0][0].timeoutMs).toBe(180_000);
    expect(call.mock.calls[0][0].userPrompt).toContain('"targetDayNumber":2');
    expect(call.mock.calls[0][0].userPrompt).not.toContain("suggestedDurationSeconds");
    expect(call.mock.calls[0][0].userPrompt).not.toContain('"generation":');
  });
  it("rejects a label-only venue or removal disguised as a fulfilled goal", async () => {
    const p = await fixture();
    for (const fields of [{ title: "室内" }, { title: "合成新活动", locationName: "室内", exposure: "indoor", exposureSource: { kind: "model_suggested", quote: "猜测" } }]) {
      await expect(service.previewReplan(input(p), deps({ requirementChange: null, edits: [{ eventId: "d2-activity", remove: false, fields }] }))).rejects.toThrow(/目标/);
    }
    await expect(service.previewReplan(input(p), deps({ requirementChange: null, edits: [{ eventId: "d2-activity", remove: true, fields: {} }] }))).rejects.toThrow(/不能只删除/);
    await unchanged(p);
  });
  it("rejects changed edit revisions and execution captures without saving a plan", async () => {
    const p = await fixture(), candidate = await service.previewReplan(input(p), deps());
    await plans.savePlanEventEdit({ tripId: p.tripId, expectedPlanVersion: p.versionNumber, expectedEditRevision: p.editRevision, edit: { eventId: "d1-rest", timeEdit: "preserve", note: "新备注", locked: false, status: "suggested", remove: false } });
    await expect(service.applyReplan(p.tripId, candidate.id, candidate.revision, undefined, deps(), ["d2-activity"])).rejects.toThrow("编辑修订");
    await unchanged(p);
    const q = await fixture(), next = await service.previewReplan(input(q), deps());
    await db.executionState.create({ data: { tripId: q.tripId, planVersion: q.versionNumber, revision: 1, payload: JSON.stringify({ startedAt: null, endedAt: null, currentEventId: null, items: [], location: null }) } });
    await expect(service.applyReplan(q.tripId, next.id, next.revision, undefined, deps(), ["d2-activity"])).rejects.toThrow(/执行/);
    await unchanged(q);
  });
  it("rechecks weather TTL even without a weather revision write", async () => {
    const p = await fixture(), { goal } = await rainGoal(p), candidate = await service.previewReplan(input(p, goal.quote, goal), deps());
    await expect(service.applyReplan(p.tripId, candidate.id, candidate.revision, undefined, { ...deps(), now: () => "2026-11-06T05:00:00Z" }, ["d2-activity"])).rejects.toThrow("天气依据");
    await unchanged(p);
  });
  it.each(["beforeCommit", "afterLocalWrites"])("rejects weather TTL expiring at %s without a basis write or review-window expiry", async (stage) => {
    const p = await fixture(), { record, goal } = await rainGoal(p);
    await db.advisoryState.update({ where: { tripId: p.tripId }, data: { weather: JSON.stringify({ aiStatus: "not_configured", records: [{ ...record, retrievedAt: "2026-11-06T03:00:05Z" }] }) } });
    const candidate = await service.previewReplan(input(p, goal.quote, goal), deps());
    const original = await db.planVersion.findUniqueOrThrow({ where: { id: p.id } });
    const weatherBefore = await db.advisoryState.findUniqueOrThrow({ where: { tripId: p.tripId } });
    const candidateBefore = await db.replanCandidate.findUniqueOrThrow({ where: { id: candidate.id } });
    let committing = false, commitReads = 0;
    const expired = "2026-11-06T04:00:06Z";
    expect(Date.parse(expired)).toBeLessThan(Date.parse(candidate.validUntil));
    await expect(service.applyReplan(p.tripId, candidate.id, candidate.revision, undefined, {
      ...deps(), beforeCommit: async () => { committing = true; },
      now: () => committing && (++commitReads > 1 || stage === "beforeCommit") ? expired : now,
    }, ["d2-activity"])).rejects.toThrow("天气依据");
    expect(committing).toBe(true); expect(commitReads).toBe(stage === "beforeCommit" ? 1 : 2);
    await unchanged(p);
    expect(await db.planVersion.findUniqueOrThrow({ where: { id: p.id } })).toEqual(original);
    expect(await db.advisoryState.findUniqueOrThrow({ where: { tripId: p.tripId } })).toEqual(weatherBefore);
    expect(await db.replanCandidate.findUniqueOrThrow({ where: { id: candidate.id } })).toEqual(candidateBefore);
    await fs.writeFile(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, `m5-weather-commit-${stage}.json`), JSON.stringify({
      source: "synthetic forecast; real apply transaction and isolated SQLite", stage, verifiedAt: candidate.verifiedAt,
      validUntil: candidate.validUntil, expired, commitReads, unchangedWeatherRow: true, unchangedCandidateRow: true, oldRawUnchanged: true, planCount: 1,
    }, null, 2));
  });
  it("requires a new weather preview after precipitation changes and review after metadata-only refresh", async () => {
    const p = await fixture(), { record, goal } = await rainGoal(p), candidate = await service.previewReplan(input(p, goal.quote, goal), deps());
    await db.advisoryState.update({ where: { tripId: p.tripId }, data: { weather: JSON.stringify({ aiStatus: "not_configured", records: [{ ...record, retrievedAt: "2026-11-06T03:59:50Z" }] }), revision: { increment: 1 } } });
    const reviewed = await service.applyReplan(p.tripId, candidate.id, candidate.revision, undefined, deps(), ["d2-activity"]);
    expect(reviewed.outcome).toBe("review_required"); await unchanged(p);
    if (reviewed.outcome !== "review_required") throw new Error("expected review");
    await db.advisoryState.update({ where: { tripId: p.tripId }, data: { weather: JSON.stringify({ aiStatus: "not_configured", records: [{ ...record, precipitationSumMm: 20 }] }), revision: { increment: 1 } } });
    await expect(service.applyReplan(p.tripId, candidate.id, reviewed.candidate.revision, undefined, deps(), ["d2-activity"])).rejects.toThrow("天气依据"); await unchanged(p);
  });
  it("binds a conditional goal to confirmed intent and rejects a forged condition", async () => {
    const p = await fixture(), { record, goal: rain } = await rainGoal(p);
    const condition = { version: 1, id: "synthetic-rain", trigger: "rain", targetDate: "2026-11-08", dayNumber: 2, eventIds: ["d2-activity"], action: "indoor_replacement", quote: "第二日下雨则改室内", status: "pending", source: { kind: "user_confirmed", quote: "第二日下雨则改室内" } };
    const currentRequest = await requests.getTripRequestRecord(p.tripId);
    const draft = await requests.saveRequestDraft(p.tripId, { expectedRequestRevision: currentRequest.requestRevision, request: { ...p.requestSnapshot, contingencies: [condition] } });
    await requests.confirmRequest(p.tripId, { expectedRequestRevision: draft.requestRevision });
    const confirmed = await requests.getTripRequestRecord(p.tripId);
    const goal = projectContingencies({ ...p, requestSnapshot: confirmed.confirmedRequest! }, [record], new Date(now))[0].goal!;
    expect(goal).toBeDefined();
    const candidate = await service.previewReplan({ ...input(p, goal.quote, goal), expectedRequestRevision: draft.requestRevision }, deps());
    expect(candidate.goal?.weatherBasis?.advisoryId).toBe("condition:synthetic-rain");
    await expect(service.previewReplan({ ...input(p, goal.quote, { ...goal, weatherBasis: { ...rain.weatherBasis!, advisoryId: "condition:invented" } }), expectedRequestRevision: draft.requestRevision }, deps())).rejects.toThrow("条件目标");
    await expect(service.previewReplan({ ...input(p, goal.quote, { ...goal, quote: "模型伪造另一条件" }), expectedRequestRevision: draft.requestRevision }, deps())).rejects.toThrow("条件目标");
    await unchanged(p);
  });
  it("requires renewed review after source changes and keeps paid facts during cancel", async () => {
    const p = await fixture(), candidate = await service.previewReplan(input(p), deps());
    await db.evidenceFact.create({ data: { tripId: p.tripId, planVersionId: p.id, targetType: "event", targetId: "d2-activity", field: "opening_hours", status: "unverified", sourceTitle: "合成新资料", sourceUrl: "https://example.com", sourcePublisher: "合成", extractedValue: "09:00-17:00", searchProvider: "test", searchQuery: "test", retrievedAt: new Date(now), contentQuote: "合成来源变更，尚未核验" } });
    const changed = await service.applyReplan(p.tripId, candidate.id, candidate.revision, undefined, deps(), ["d2-activity"]);
    expect(changed.outcome).toBe("review_required"); await unchanged(p);
    if (changed.outcome !== "review_required") throw new Error("expected review");
    await service.cancelReplan(p.tripId, candidate.id, changed.candidate.revision);
    await expect(service.applyReplan(p.tripId, candidate.id, changed.candidate.revision, undefined, deps(), ["d2-activity"])).rejects.toThrow(/候选/);
    await unchanged(p);
  });
  it("uses the production weather refresh and condition projection to preview, apply and reread", async () => {
    const p = await fixture("大同 / 应县", true), advisories = await import("../lib/advisory-service");
    const original = await db.planVersion.findUniqueOrThrow({ where: { id: p.id } });
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(now));
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const parsed = new URL(url);
      if (parsed.hostname !== "api.open-meteo.com") return Response.json({ choices: [{ message: { content: "[]" } }] });
      return Response.json({ daily: { time: [parsed.searchParams.get("start_date")], temperature_2m_max: [15], temperature_2m_min: [6], precipitation_sum: [12], precipitation_probability_max: [80], weather_code: [61], wind_speed_10m_max: [10] } });
    }));
    try {
      const refreshed = await advisories.saveAdvisories(p.tripId, { action: "refresh", expectedPlanVersion: p.versionNumber, expectedEditRevision: p.editRevision, expectedRevision: 0 });
      const current = await advisories.getAdvisories(p.tripId, p.versionNumber), condition = current.contingencies?.find((item) => item.conditionId === "rain-intent");
      expect(refreshed.weather[0].status).toBe("fresh"); expect(condition?.state).toBe("ready");
      expect(await db.planVersion.findUniqueOrThrow({ where: { id: p.id } })).toEqual(original);
      const goal = condition!.goal!, candidate = await service.previewReplan(input(p, goal.quote, goal), deps());
      const result = await service.applyReplan(p.tripId, candidate.id, candidate.revision, undefined, deps(), ["d2-activity"]);
      expect(result.outcome).toBe("applied");
      if (result.outcome !== "applied") throw new Error("expected applied");
      await plans.closePlanStore();
      const reread = await plans.getPlanVersion(p.tripId, result.plan.versionNumber);
      expect(reread.events.find((event) => event.id === "d2-activity")?.exposureSource?.kind).toBe("user_confirmed");
      expect(reread.requestSnapshot.contingencies?.[0].quote).toBe("第二日下雨则改室内");
      const root = process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!;
      await fs.writeFile(path.join(root, "m5-weather-condition-service-chain.json"), JSON.stringify({ source: "synthetic HTTP forecast/model; real refresh, projection, preview, apply, isolated SQLite", refreshed, current, candidate, result, reread }, null, 2));
    } finally { vi.unstubAllGlobals(); vi.useRealTimers(); await advisories.closeAdvisoryStore(); }
  });
  it.each([120, null, 0])("enforces the known/unknown zero-steps constraint for %s steps", async (steps) => {
    let p = await fixture();
    const events = p.events.map((event) => event.type === "activity" ? { ...event, effort: { version: 1, steps: event.id === "d2-activity" ? steps : 0, source: { kind: "user_confirmed", quote: "合成用户现场记录：本活动台阶数量" } } } : event);
    await db.planVersion.update({ where: { id: p.id }, data: { events: JSON.stringify(events) } });
    p = await plans.getPlanVersion(p.tripId, p.versionNumber);
    const proposal = { requirementChange: null, edits: [{ eventId: "d2-activity", remove: false, fields: { note: "增加休息安排" } }] };
    const preview = service.previewReplan(input(p, "不能爬台阶，调整安排"), deps(proposal));
    if (steps !== 0) {
      await expect(preview).rejects.toThrow(steps === null ? "尚未知" : "冲突"); await unchanged(p);
    } else {
      const candidate = await preview, result = await service.applyReplan(p.tripId, candidate.id, candidate.revision, undefined, deps());
      expect(result.outcome).toBe("applied");
      if (result.outcome !== "applied") throw new Error("expected applied");
      expect((await plans.getPlanVersion(p.tripId, result.plan.versionNumber)).events.find((event) => event.id === "d2-activity")?.effort).toMatchObject({ steps: 0, source: { kind: "user_confirmed" } });
    }
  });
  it("rejects a changed environment or location even when content/edit numbers are unchanged", async () => {
    const p = await fixture(), candidate = await service.previewReplan(input(p), deps());
    const events = p.events.map((event) => event.id === "d2-activity" ? { ...event, exposure: "mixed", locationName: "合成另一入口" } : event);
    await db.planVersion.update({ where: { id: p.id }, data: { events: JSON.stringify(events) } });
    await expect(service.applyReplan(p.tripId, candidate.id, candidate.revision, undefined, deps(), ["d2-activity"])).rejects.toThrow("计划内容"); await unchanged(p);
  });
});
