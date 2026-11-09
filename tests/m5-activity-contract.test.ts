import { describe, expect, it } from "vitest";
import { normalizePlanOutput, parseAIPlanOutput, planEventSchema } from "../lib/plan";
import { parseAIRequirementOutput, requestSnapshotSchema } from "../lib/trip-request";
import { activityConditionsEditSchema, activityExposureIsGrounded, activitySourceIsGrounded, checkActivityEffort, deriveRequestContingencies, effortConstraintsFromText, normalizeModelActivityConditions, projectActivityExposure, readActivityConditions } from "../lib/activity-conditions";
import { applyPlanEventEdit } from "../lib/plan-edit";
import { budgetOnlyRequestDiff } from "../lib/request-diff";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";

const request = requestFixture(2, { startDate: "2026-11-07", endDate: "2026-11-08", destination: "大同" });
const source = { kind: "user_confirmed", quote: "合成模型自称已确认", evidenceIds: ["forged"], retrievedAt: "2026-11-06T04:00:00.000Z" };
describe("M5 activity and contingency persisted contracts (synthetic input)", () => {
  it("keeps environment and effort from model normalization while stripping claimed authority", () => {
    const event = { ...planFixture(request).events.find(item => item.type === "activity")!, exposure: "indoor", exposureSource: source,
      effort: { version: 1, steps: 0, walkingDistanceMeters: 300, source } };
    const saved = normalizePlanOutput(parseAIPlanOutput(JSON.stringify({ events: [event], pendingItems: [] }), request)).events[0];
    expect(saved).toMatchObject({ exposure: "indoor", exposureSource: { kind: "model_suggested" }, effort: { steps: 0, walkingDistanceMeters: 300, source: { kind: "model_suggested" } } });
    expect((saved as unknown as typeof event).exposureSource.evidenceIds).toBeUndefined();
    expect(planEventSchema.parse(JSON.parse(JSON.stringify(saved)))).toEqual(saved);
  });
  it("keeps structured rain intent in snapshot serialization without inventing an observed trigger", () => {
    const contingency = { version: 1, id: "rain-day2", trigger: "rain", targetDate: "2026-11-08", dayNumber: 2, eventIds: [], action: "indoor_replacement", quote: "第二日下雨则改室内", status: "pending", source: { kind: "rule_derived", quote: "第二日下雨则改室内" } };
    expect(requestSnapshotSchema.parse({ ...request, contingencies: [contingency] })).toMatchObject({ contingencies: [contingency] });
  });
  it.each([
    ["露天栈道游览，索道上山，沿石阶观景。", "outdoor"],
    ["户外栈道游览，索道上山，沿石阶观景。", "outdoor"],
    ["全程室内参观，取消户外徒步。", "indoor"],
    ["纯室内参观", "indoor"],
    ["先室内参观，再户外徒步", "mixed"],
    ["华严寺", "unknown"], ["云冈石窟", "unknown"], ["合成未知设施", "unknown"],
  ])("legacy %s is a read-only inference", (note, exposure) => {
    const event = { note }, before = JSON.stringify(event);
    expect(projectActivityExposure(event).value).toBe(exposure);
    expect(readActivityConditions({ ...event, exposure: undefined }).exposure).toBe("unknown");
    expect(projectActivityExposure(event).source.kind).not.toBe("user_confirmed");
    expect(JSON.stringify(event)).toBe(before);
  });
  it("shows contradictory note without rewriting explicitly confirmed environment", () => {
    const event = { exposure: "indoor" as const, exposureSource: { kind: "user_confirmed" as const, quote: "仅参观主展厅" }, note: "露天栈道徒步" };
    expect(projectActivityExposure(event)).toMatchObject({ value: "indoor", status: "conflict" });
  });
  it.each(["verified", "external_evidence", "user_confirmed"])("does not let model source %s grant authority", kind => {
    const data = normalizeModelActivityConditions({ exposure: "indoor", exposureSource: { ...source, kind }, effort: { version: 1, steps: 0, source: { ...source, kind } } });
    expect(data.exposureSource?.kind).toBe("model_suggested"); expect(data.effort?.source.kind).toBe("model_suggested");
    expect(activitySourceIsGrounded(data.exposureSource, "2026-11-07")).toBe(false);
  });
  it("validates only known sourced effort fields, not experience labels", () => {
    const constraints = effortConstraintsFromText("不能爬台阶，不能坐索道");
    expect(constraints).toEqual({ maxSteps: 0, noCableCar: true });
    const event = { id: "synthetic", date: "2026-11-07", effort: { version: 1 as const, level: "light" as const, steps: 0, requiresCableCar: false, source: { kind: "user_confirmed" as const, quote: "合成用户明确标注无台阶且不需索道" } } };
    expect(checkActivityEffort(event, constraints).status).toBe("satisfied");
    expect(checkActivityEffort({ ...event, effort: { ...event.effort, steps: 200 } }, constraints).status).toBe("conflict");
    expect(checkActivityEffort({ ...event, effort: { ...event.effort, steps: null } }, constraints).status).toBe("unknown");
    expect(checkActivityEffort({ ...event, effort: { ...event.effort, source: { kind: "model_suggested", quote: "AI猜测轻松" } } }, constraints).status).toBe("unknown");
  });
  it("requires applicable object-bound evidence IDs and refuses forged external authority", () => {
    const external = { kind: "external_evidence" as const, quote: "合成资料原文", evidenceIds: ["f1"] };
    const fact = { id: "f1", targetId: "event", effectiveStatus: "verified", contentQuote: "合成资料原文", applicableFrom: "2026-11-06T16:00:00Z", applicableUntil: "2026-11-08T15:59:59.999Z" };
    expect(activitySourceIsGrounded(external, "2026-11-07", [fact], "event")).toBe(true);
    expect(activitySourceIsGrounded(external, "2026-11-09", [fact], "event")).toBe(false);
    expect(activitySourceIsGrounded(external, "2026-11-07", [fact], "other")).toBe(false);
    expect(activitySourceIsGrounded(external, "2026-11-07", [{ ...fact, effectiveStatus: "stale" }], "event")).toBe(false);
    expect(activityConditionsEditSchema.safeParse({ exposure: "indoor", exposureSource: external, quote: "注入来源" }).success).toBe(false);
    const event = { id: "event", date: "2026-11-07", effort: { version: 1 as const, steps: 0, source: external } };
    expect(checkActivityEffort(event, { maxSteps: 0 }, [fact]).status).toBe("unknown");
    const concrete = { ...external, quote: "本次主展厅全程无台阶" };
    expect(checkActivityEffort({ ...event, effort: { ...event.effort, source: concrete } }, { maxSteps: 0 }, [{ ...fact, contentQuote: concrete.quote }]).status).toBe("satisfied");
  });
  it("checks Beijing instants, including exact activity boundaries and a source starting the next local day", () => {
    const external = { kind: "external_evidence" as const, quote: "合成无台阶记录", evidenceIds: ["f1"] };
    const fact = { id: "f1", targetId: "event", effectiveStatus: "verified", contentQuote: external.quote, applicableFrom: "2026-11-07T16:00:00Z", applicableUntil: "2026-11-08T15:59:59.999Z" };
    expect(activitySourceIsGrounded(external, "2026-11-07", [fact], "event")).toBe(false);
    expect(activitySourceIsGrounded(external, "2026-11-08", [fact], "event")).toBe(true);
    const partial = { ...fact, applicableFrom: "2026-11-07T02:00:00Z", applicableUntil: "2026-11-07T04:00:00Z" };
    expect(activitySourceIsGrounded(external, "2026-11-07", [partial], "event", { startTime: "10:00", endTime: "12:00" })).toBe(true);
    expect(activitySourceIsGrounded(external, "2026-11-07", [partial], "event", { startTime: "09:59", endTime: "12:00" })).toBe(false);
    expect(activitySourceIsGrounded(external, "2026-11-07", [partial], "event", { startTime: "10:00", endTime: "12:01" })).toBe(false);
  });
  it.each([
    ["开放时间09:00-17:00", false], ["并非全程室内参观", false], ["可能全程室内参观", false],
    ["全程室内参观且含露天步道", false], ["本次主展厅全程室内参观，取消户外徒步", true],
    ["全程室内参观，但活动不在室内开展", false], ["室内参观和室内外混合活动", false],
  ])("requires environmental meaning in the bound external excerpt: %s", (quote, expected) => {
    const source = { kind: "external_evidence" as const, quote, evidenceIds: ["f1"] };
    const facts = [{ id: "f1", targetId: "event", effectiveStatus: "verified", contentQuote: quote, applicableFrom: "2026-11-06T16:00:00Z", applicableUntil: "2026-11-08T15:59:59.999Z" }];
    expect(activityExposureIsGrounded({ id: "event", date: "2026-11-07", exposure: "indoor", exposureSource: source }, facts)).toBe(expected);
  });
  it.each(["并非无台阶", "并不是无台阶", "可能无台阶", "全程无台阶，但仍有3级台阶", "没有台阶尚未确认", "并非无需索道", "无需索道但必须乘坐索道"])("does not turn qualified or opposite external text into satisfied effort: %s", quote => {
    const source = { kind: "external_evidence" as const, quote, evidenceIds: ["f1"] };
    const facts = [{ id: "f1", targetId: "event", effectiveStatus: "verified", contentQuote: quote, applicableFrom: "2026-11-06T16:00:00Z", applicableUntil: "2026-11-08T15:59:59.999Z" }];
    const result = checkActivityEffort({ id: "event", date: "2026-11-07", effort: { version: 1, steps: 0, requiresCableCar: false, source } }, quote.includes("索道") ? { noCableCar: true } : { maxSteps: 0 }, facts);
    expect(result.status).toBe("unknown");
  });
  it("rebinds a day condition using M1 dates and leaves ambiguous conditions pending", () => {
    const initial = deriveRequestContingencies(request, "第二日下雨则改室内；碰到雨天转室内");
    expect(initial.contingencies).toMatchObject([{ targetDate: "2026-11-08", dayNumber: 2, status: "pending" }, { targetDate: null, dayNumber: null, status: "pending" }]);
    const moved = deriveRequestContingencies({ ...initial, startDate: "2026-11-09", endDate: "2026-11-10" }, "");
    expect(moved.contingencies?.[0].targetDate).toBe("2026-11-10");
    const parsed = parseAIRequirementOutput(JSON.stringify({ request: { ...request, contingencies: [{ ...initial.contingencies![0], status: "triggered", source: { ...source, kind: "verified" } }] } }));
    expect(parsed.request.contingencies?.[0]).toMatchObject({ status: "pending", source: { kind: "model_suggested" } });
  });
  it("ordinary note edits preserve conditions and explicit metadata edits are independent of event confirmation", () => {
    const content = planFixture(request), target = content.events.find(event => event.id === "d1-activity")!;
    Object.assign(target, { exposure: "outdoor", exposureSource: { kind: "model_suggested", quote: "合成AI建议" }, effort: { version: 1, steps: null, source: { kind: "unknown", quote: null } } });
    const edit = { eventId: target.id, note: "补充无关备注", locked: false, status: "suggested" as const, remove: false };
    expect(applyPlanEventEdit(content, edit).events.find(event => event.id === target.id)).toMatchObject({ exposure: "outdoor", effort: { steps: null } });
    const changed = applyPlanEventEdit(content, { ...edit, activityConditions: { exposure: "indoor", quote: "用户核对具体展厅", effort: { version: 1, steps: 0 } } });
    expect(changed.events.find(event => event.id === target.id)).toMatchObject({ status: "suggested", exposure: "indoor", exposureSource: { kind: "user_confirmed" }, effort: { steps: 0, source: { kind: "user_confirmed" } } });
    expect(target).toMatchObject({ exposure: "outdoor", effort: { steps: null } });
  });
  it("cannot hide newly added optional conditions behind budget-only adoption", () => {
    const after = deriveRequestContingencies({ ...request, budgetAmountCents: 200000 }, "第二日下雨则改室内");
    expect(budgetOnlyRequestDiff(request, after)).toMatchObject({ allowed: false, disallowedFields: ["contingencies"] });
    expect(budgetOnlyRequestDiff(after, request)).toMatchObject({ allowed: false, disallowedFields: ["contingencies"] });
  });
});
