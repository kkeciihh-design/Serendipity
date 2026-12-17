import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertTestDataTree, isolatedTestRoot } from "../scripts/test-data-safety.mjs";
import { completeText } from "../lib/ai-adapter";
import { logAIError, newAIDiagnostics, timedRuntimeStep, type PlanningValidationCode } from "../lib/ai-diagnostics";
import { generatePlanDay, planDayCoreWarnings, validatePlanDay } from "../lib/plan-day-generation";
import { PlanningStageError, type CompactEvent, type PlanCompletion } from "../lib/plan-generation-contract";
import { assertFrozenPlanBoundaries, assertStrictPlanReferences, finalizeStagedPlan, mergeGeneratedPlanDays } from "../lib/plan-generation-merge";
import { planningDayPrompt, planningSkeletonPrompt } from "../lib/plan-generation-prompts";
import { generateStagedPlan } from "../lib/plan-generation-staged";
import { freezePlanningSkeleton, planDayBoundary } from "../lib/plan-skeleton";
import { structuredGeneratedCosts } from "../lib/generated-cost-contract";
import { calculateBudgetSummary } from "../lib/budget";
import { requestFixture } from "./helpers/plan-fixtures";
import { compactCost, compactEvent, stagedFixture } from "./helpers/staged-plan-fixtures";

let directory: string;
beforeEach(async () => {
  await fs.mkdir(isolatedTestRoot(), { recursive: true });
  directory = await fs.mkdtemp(path.join(isolatedTestRoot(), "staged-business-"));
  vi.stubEnv("SERENDIPITY_DATA_DIR", directory);
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("External network forbidden"));
});
afterEach(async () => {
  vi.restoreAllMocks(); vi.unstubAllEnvs();
  await fs.rm(assertTestDataTree(directory), { recursive: true, force: true });
});
async function logs() {
  const files = await fs.readdir(path.join(directory, "logs"));
  const text = (await Promise.all(files.map(file => fs.readFile(path.join(directory, "logs", file), "utf8")))).join("");
  return { text, rows: text.trim().split("\n").map(line => JSON.parse(line)) };
}
function fixture(count = 2) {
  const snapshot = requestFixture(count, { travelerCount: 1, budgetAmountCents: null, budgetScope: null });
  const data = stagedFixture(snapshot);
  const input = { requestSnapshot: snapshot, originalRequest: "PRIVATE_USER_BODY", targetVersion: 1, requestRevision: 1,
    traceContext: { operationId: "business-fixture", traceId: "business-trace", deadlineAt: Date.now() + 60_000 } };
  const daily = (dayNumber = 1) => {
    const skeleton = freezePlanningSkeleton(data.skeleton, snapshot);
    return { ...input, skeleton, dayNumber, boundary: planDayBoundary(skeleton, dayNumber, snapshot) };
  };
  const merge = () => ({ ...input, skeleton: daily().skeleton,
    days: data.days.map((output, index) => ({ dayNumber: index + 1, output, attempts: 1 })) });
  return { ...data, snapshot, input, daily, merge };
}
type Fixture = ReturnType<typeof fixture>;
function explicitBudget(f: Fixture) { f.snapshot.constraints = ["总预算不超过100000元"]; }
function sharedBills(f: Fixture) {
  const bill = { ...compactCost("other", 1000, "per_person"), coverage: { key: "shared", eventKeys: ["breakfast", "park"] } };
  f.days[0].events[0].generatedCosts = [bill];
  f.days[0].events[1].generatedCosts = [{ ...structuredClone(bill), amount: { kind: "total", minCents: 1000, maxCents: 1000 } }];
}

describe("complete core intent, daily costs and overnight boundaries", () => {
  it.each(["退房并寄存行李", "退房及行李寄存", "退房 / 行李寄存", "退房、寄存行李", " 退房 及 行李 寄存 "])("accepts preparation core variant %s", title => {
    const f = fixture(); f.skeleton.days[1].coreAnchors.push("退房并寄存行李");
    f.days[1].events.push({ ...compactEvent("checkout", "preparation", "09:00", "09:20"), title, note: "在前夜酒店办理。" });
    expect(validatePlanDay(f.days[1], f.daily(2)).events.at(-1)?.type).toBe("preparation");
    expect(finalizeStagedPlan(f.merge()).validation.errors).toEqual([]);
  });
  it.each(["meal", "local_transport", "rest"] as CompactEvent["type"][])("matches the actual %s event without demanding activity", type => {
    const f = fixture(); f.skeleton.days[0].coreAnchors = ["重要体验"];
    Object.assign(f.days[0].events[1], { type, title: "重要体验" });
    expect(() => validatePlanDay(f.days[0], f.daily())).not.toThrow();
  });
  it("matches a frozen return and never requires a duplicate return event", async () => {
    const f = fixture(); f.skeleton.days[1].coreAnchors = ["返程回家"];
    f.skeleton.transportAnchors[1].title = "返程回家";
    const result = await generateStagedPlan({ ...f.input, completion: f.completion });
    expect(result.plan.events.filter(event => event.type === "return_transport")).toHaveLength(1);
  });
  it.each(["核心公园并参观展馆", "核心公园 → 参观展馆", "核心公园，随后参观展馆"])("aggregates split daily nodes without warnings for %s", core => {
    const f = fixture(); f.skeleton.days[0].coreAnchors = [core];
    f.days[0].events.push({ ...compactEvent("museum", "activity", "14:00", "15:00"), title: "参观展馆" });
    const input = f.daily();
    expect(planDayCoreWarnings(validatePlanDay(f.days[0], input), input)).toEqual([]);
  });
  it("aggregates new events with frozen anchors and their accepted note overrides", async () => {
    const f = fixture(); f.skeleton.days[1].coreAnchors = ["核心公园 → 乘车回家"];
    f.days[1].anchorNotes = [{ key: "back", note: "乘车回家" }];
    const completion = vi.fn(f.completion);
    await generateStagedPlan({ ...f.input, completion });
    expect(completion).toHaveBeenCalledTimes(3);
    expect((await logs()).rows.filter(row => row.level === "warn")).toEqual([]);
  });
  it("records bounded unmatched anchor prose and merges without a retry", async () => {
    const f = fixture(); f.skeleton.days[0].coreAnchors = ["PRIVATE_CORE_核心路线改写", "核心公园", "PRIVATE_CORE_体验改写"];
    const input = f.daily();
    expect(validatePlanDay(f.days[0], input)).toEqual(f.days[0]);
    const completion = vi.fn(f.completion);
    expect((await generateStagedPlan({ ...f.input, completion })).validation.errors).toEqual([]);
    expect(completion.mock.calls.map(([call]) => call.stage).sort()).toEqual(["plan.day.1.generate", "plan.day.2.generate", "plan.skeleton.generate"]);
    expect(completion.mock.calls.find(([call]) => call.stage === "plan.day.1.generate")![0].userPrompt).toContain("PRIVATE_CORE_核心路线改写");
    const { rows, text } = await logs();
    const warnings = rows.filter(row => row.level === "warn");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ stage: "plan.day.1.validate", dayNumber: 1, dayAttempt: 1, retrying: false,
      category: null, terminationReason: null, validationIssues: [0, 2].map(index => ({ eventId: null,
        path: `days.0.coreAnchors.${index}`, code: "DAY_CORE_ANCHOR_SOFT_MISMATCH", reason: "DAY_CORE_ANCHOR_SOFT_MISMATCH", matchedCount: 1, totalCount: 3 })) });
    expect(warnings[0].error).toBeUndefined();
    expect(warnings[0].validationIssues.map((issue: { unmatchedCoreAnchor: string }) => issue.unmatchedCoreAnchor))
      .toEqual(["PRIVATE_CORE_核心路线改写", "PRIVATE_CORE_体验改写"]);
    expect(text).not.toMatch(/核心公园|userPrompt|"content"/);
    expect(rows.some(row => row.stage === "plan.validate" && row.level === "success")).toBe(true);
  });
  it("keeps proper place names and incomplete compound intent as advisory mismatches", () => {
    const f = fixture(); f.skeleton.days[0].coreAnchors = ["颐和园", "核心公园并参观展馆"];
    const output = structuredClone(f.days[0]); output.events[1].title = "颐园";
    const input = f.daily();
    expect(planDayCoreWarnings(validatePlanDay(output, input), input)).toHaveLength(2);
    output.events[1].title = "颐和园";
    expect(planDayCoreWarnings(validatePlanDay(output, input), input)).toHaveLength(1);
  });
  it("allows an estimate overrun through final merge without a hard cap, but enforces explicit caps", () => {
    const f = fixture(); f.skeleton.days[0].budgetCents = 2900;
    expect(() => validatePlanDay(f.days[0], f.daily())).not.toThrow();
    expect(finalizeStagedPlan(f.merge()).validation.errors).toEqual([]);
    explicitBudget(f);
    expect(() => validatePlanDay(f.days[0], f.daily())).toThrow(/当日额度/);
    expect(() => finalizeStagedPlan(f.merge())).toThrow(/日内预算/);
    const input = f.merge();
    input.requestSnapshot = { ...f.snapshot, constraints: ["总预算不超过1元"] };
    expect(() => finalizeStagedPlan(input)).toThrow(/用户硬预算/);
  });
  it("preserves equivalent unit/total shared bills through final merge, but rejects genuinely different totals", () => {
    const f = fixture(); sharedBills(f);
    expect(() => validatePlanDay(f.days[0], f.daily())).not.toThrow();
    const plan = finalizeStagedPlan(f.merge()).plan;
    const local = structuredGeneratedCosts(plan.events, f.snapshot).filter(cost => cost.category === "other");
    expect(local.filter(cost => cost.linkedEventId?.startsWith("v1.r1.d01"))).toHaveLength(1);
    expect(calculateBudgetSummary(local.filter(cost => cost.linkedEventId?.startsWith("v1.r1.d01")), f.snapshot).totalMaxCents).toBe(1000);
    f.snapshot.travelerCount = 2;
    expect(() => validatePlanDay(f.days[0], f.daily())).toThrow(/价格冲突/);
    expect(() => finalizeStagedPlan(f.merge())).toThrow(/金额区间冲突/);
    f.days[0].events[1].generatedCosts[0].amount = { kind: "total", minCents: 2000, maxCents: 2000 };
    expect(finalizeStagedPlan(f.merge()).validation.errors).toEqual([]);
  });
  it("allows morning activities before checkout and merges prior-night checkout advice without rebilling", () => {
    const f = fixture(); Object.assign(f.skeleton.days[0].stay!, { endsNextDay: true, endTime: "12:00" });
    f.days[1].anchorNotes.push({ key: "hotel-n1", note: "退房并寄存行李，游览后回来取行李。", latitude: 1 });
    f.days[1].events.push({ ...compactEvent("checkout", "preparation", "09:00", "09:20"), title: "退房及行李寄存", note: "前夜住宿酒店办理。" });
    const input = f.daily(2);
    expect(input.boundary.previousNight).toMatchObject({ endTime: "08:00", stayCheckoutTime: "12:00" });
    expect(() => validatePlanDay(f.days[1], input)).not.toThrow();
    const result = finalizeStagedPlan(f.merge());
    const stay = result.plan.events.find(event => event.type === "accommodation")!;
    expect(stay.endTime).toBe("08:00");
    expect(stay.note).toContain("次日退房衔接：退房并寄存行李");
    expect(stay.latitude).toBe(28.19);
    expect(structuredGeneratedCosts(result.plan.events, f.snapshot).filter(cost => cost.category === "accommodation")).toHaveLength(1);
    expect(planningDayPrompt(input)).toContain("前夜住宿 previousNight");
    expect(planningSkeletonPrompt(f.snapshot, "synthetic")).toContain("常规退房寄存");
  });
  it("retains night-train release and actual time overlaps as hard failures", () => {
    const f = fixture(); delete f.skeleton.days[0].stay;
    f.skeleton.stays = [];
    Object.assign(f.skeleton.days[0], { overnightTransportKey: "out", coreAnchors: [] });
    Object.assign(f.skeleton.transportAnchors[0], { startTime: "20:00", endTime: "12:00", endsNextDay: true });
    expect(() => f.daily(2)).toThrow(/前夜释放/);
    f.skeleton.days[1].startTime = "12:00";
    expect(() => validatePlanDay(f.days[1], f.daily(2))).toThrow(/可安排时段/);
    const plain = fixture(); plain.days[0].events[1].startTime = "08:15";
    expect(() => validatePlanDay(plain.days[0], plain.daily())).toThrow(/时间冲突/);
  });
  it("validates same-day references early while preserving legitimate explicit cross-day coverage", () => {
    const f = fixture(); const cost = f.days[0].events[0].generatedCosts[0];
    for (const key of ["missing", "d1.missing", "d99.park", "d0.park", "d2.invalid.key"]) {
      cost.coverage = { eventKeys: ["breakfast", key] };
      expect(() => validatePlanDay(f.days[0], f.daily())).toThrow(/引用/);
    }
    cost.coverage = { eventKeys: ["breakfast", "d1.park", "d2.park"] };
    expect(() => validatePlanDay(f.days[0], f.daily())).not.toThrow();
    expect(finalizeStagedPlan(f.merge()).validation.errors).toEqual([]);
    cost.coverage.eventKeys![2] = "d2.missing";
    expect(() => validatePlanDay(f.days[0], f.daily())).not.toThrow();
    expect(() => finalizeStagedPlan(f.merge())).toThrow(/不存在/);
  });
});

describe("every daily business rule produces redacted structured diagnostics", () => {
  const cases: { code: PlanningValidationCode; edit: (f: Fixture, input: ReturnType<Fixture["daily"]>) => void }[] = [
    { code: "DAY_INVALID_BOUNDARY", edit: (_f, input) => { input.boundary.date = "2000-01-01"; } },
    { code: "DAY_EMPTY_ITINERARY", edit: f => { f.days[0].events = []; } },
    { code: "DAY_DUPLICATE_KEY", edit: f => { f.days[0].events[1].key = "breakfast"; } },
    { code: "DAY_MISSING_SUBSTANCE", edit: f => { f.days[0].events.forEach(event => { event.type = "preparation"; }); } },
    { code: "DAY_INVALID_ANCHOR_REF", edit: f => { f.days[0].anchorNotes = [{ key: "PRIVATE_REF", note: "PRIVATE_NOTE" }]; } },
    { code: "DAY_DUPLICATE_FROZEN_EVENT", edit: f => { f.days[0].events[0].type = "accommodation"; } },
    { code: "DAY_INVALID_TIME", edit: f => { f.days[0].events[0].endTime = "07:00"; } },
    { code: "DAY_TIME_OVERLAP", edit: f => { f.days[0].events[1].startTime = "08:15"; } },
    { code: "DAY_PREVIOUS_NIGHT_CONFLICT", edit: (f, input) => { input.boundary.previousNight = { ...f.days[0].events[0], type: "local_transport", date: "2000-01-01", dayNumber: 0, endsNextDay: true, endTime: "09:00" }; input.boundary.previousNight.date = new Date(Date.parse(`${input.boundary.date}T00:00:00Z`) - 86400000).toISOString().slice(0, 10); } },
    { code: "DAY_INVALID_COST_UNIT", edit: f => { f.days[0].events[0].generatedCosts[0].unit = "per_night"; } },
    { code: "DAY_INVALID_COST_REF", edit: f => { f.days[0].events[0].generatedCosts[0].coverage = { eventKeys: ["anchor:out"] }; } },
    { code: "DAY_DANGLING_REF", edit: f => { f.days[0].events[0].generatedCosts[0].coverage = { eventKeys: ["breakfast", "PRIVATE_MISSING"] }; } },
    { code: "DAY_COST_OWNER_MISSING", edit: f => { f.days[0].events[0].generatedCosts[0].coverage = { eventKeys: ["park"] }; } },
    { code: "DAY_DUPLICATE_TRANSPORT_COST", edit: f => { for (const [index, time] of ["14", "15"].entries()) f.days[0].events.push({ ...compactEvent(`taxi${index}`, "local_transport", `${time}:00`, `${time}:20`), generatedCosts: [{ ...compactCost(), coverage: { key: "same" } }] }); } },
    { code: "DAY_COST_CONFLICT", edit: f => { sharedBills(f); f.days[0].events[1].generatedCosts[0].amount.minCents = 999; } },
    { code: "DAY_BUDGET_EXCEEDED", edit: f => { explicitBudget(f); f.days[0].events[0].generatedCosts = [compactCost("meal", 50000)]; } },
    { code: "DAY_INVALID_PENDING_DEADLINE", edit: f => { f.days[0].pendingItems = [{ category: "other", title: "PRIVATE_PENDING", reason: "PRIVATE_REASON", requiredBefore: "2099-01-01" }]; } },
  ];
  it.each(cases)("logs $code with paths, no text, and a usable correction", async ({ code, edit }) => {
    const f = fixture(), input = f.daily();
    for (const event of f.days[0].events) event.note = "PRIVATE_MODEL_BODY";
    edit(f, input);
    let error: unknown;
    try { validatePlanDay(f.days[0], input); } catch (caught) { error = caught; }
    expect(error).toBeInstanceOf(PlanningStageError);
    expect(error).toMatchObject({ code, validationIssues: expect.arrayContaining([expect.objectContaining({ eventId: null, code, reason: code, path: expect.any(String) })]) });
    await logAIError(newAIDiagnostics("plan.day.1.validate"), error, "invalid_output");
    const { rows, text } = await logs();
    expect(rows[0].error.code).toBe(code);
    expect(rows[0].validationIssues.length).toBeGreaterThan(0);
    expect(rows[0].validationIssues.every((issue: { code: string; reason: string }) => issue.code === code && issue.reason === code)).toBe(true);
    expect(text).not.toMatch(/PRIVATE_|核心公园|合成|退房|userPrompt|"content"/);
  });
  it("identifies both overlapping nodes and the permitted correction in retry feedback", async () => {
    const f = fixture(), bad = structuredClone(f.days[0]); bad.events[1].startTime = "08:15";
    const completion = vi.fn<PlanCompletion>(async call => ({ ok: true, content: JSON.stringify(call.stage?.endsWith("retry") ? f.days[0] : bad) }));
    await generatePlanDay({ ...f.daily(), completion });
    const retry = completion.mock.calls[1][0].userPrompt;
    expect(retry).toContain("[DAY_TIME_OVERLAP]");
    expect(retry).toContain("events.0"); expect(retry).toContain("events.1");
    expect(retry).toContain("不能改动冻结锚点");
  });
});

describe("skeleton and merge business failures retain their codes on disk", () => {
  it.each([
    ["SKELETON_MISSING_DATES", (f: Fixture) => { f.skeleton.days.push(structuredClone(f.skeleton.days[1])); }],
    ["SKELETON_INVALID_BOUNDARY", (f: Fixture) => { f.skeleton.days[0].startTime = "21:00"; }],
    ["SKELETON_INVALID_STAY_REF", (f: Fixture) => { f.skeleton.days[0].stay!.key = "PRIVATE_KEY"; }],
    ["SKELETON_MISSING_OVERNIGHT", (f: Fixture) => { delete f.skeleton.days[0].stay; }],
    ["SKELETON_MISSING_TRANSPORT", (f: Fixture) => { f.skeleton.transportAnchors[1].type = "local_transport"; }],
    ["SKELETON_TIME_OVERLAP", (f: Fixture) => { f.skeleton.transportAnchors[0].endTime = "21:00"; }],
    ["SKELETON_BUDGET_EXCEEDED", (f: Fixture) => { f.snapshot.constraints = ["总预算不超过1元"]; }],
  ] as const)("logs %s", async (code, edit) => {
    const f = fixture(); edit(f);
    await expect(timedRuntimeStep("plan.skeleton.validate", () => freezePlanningSkeleton(f.skeleton, f.snapshot))).rejects.toMatchObject({ code });
    const { rows, text } = await logs(); const failed = rows.find(row => row.level === "error");
    expect(failed.error.code).toBe(code);
    expect(failed.validationIssues).toContainEqual(expect.objectContaining({ code, eventId: null, reason: code }));
    expect(text).not.toMatch(/PRIVATE_|总预算|合成/);
  });
  it("logs merge references, boundary, budget, cost and whole-trip errors without their prose", async () => {
    const f = fixture(), input = f.merge();
    const assembled = mergeGeneratedPlanDays(input);
    const duplicate = structuredClone(assembled.plan); duplicate.events[1].id = duplicate.events[0].id;
    const dangling = structuredClone(assembled.plan); dangling.events[0].generatedCosts![0].coverage.eventIds.push("PRIVATE_DANGLING");
    const moved = structuredClone(assembled.plan); moved.events[0].startTime = "07:00";
    const cases = [
      { code: "MERGE_DUPLICATE_EVENT_ID", run: () => assertStrictPlanReferences(duplicate) },
      { code: "MERGE_DANGLING_REF", run: () => assertStrictPlanReferences(dangling) },
      { code: "MERGE_MISSING_DAYS", run: () => mergeGeneratedPlanDays({ ...input, days: [] }) },
      { code: "MERGE_FROZEN_BOUNDARY_CHANGED", run: () => assertFrozenPlanBoundaries(moved, assembled.frozen, input.skeleton, f.snapshot) },
      { code: "MERGE_BUDGET_EXCEEDED", run: () => assertFrozenPlanBoundaries(assembled.plan, assembled.frozen, input.skeleton, { ...f.snapshot, constraints: ["总预算不超过1元"] }) },
      { code: "MERGE_COST_INVALID", run: () => { const data = structuredClone(input); data.days[0].output.events[0].generatedCosts[0].unit = "per_night"; return mergeGeneratedPlanDays(data); } },
      { code: "MERGE_NOTE_TOO_LONG", run: () => { const data = structuredClone(input); data.days[1].output.anchorNotes = [{ key: "hotel-n1", note: "x".repeat(6000) }]; return mergeGeneratedPlanDays(data); } },
      { code: "MERGE_BUSINESS_RULE_FAILED", run: () => { const data = structuredClone(input); data.requestSnapshot.endDate = new Date(Date.parse(`${data.requestSnapshot.endDate}T00:00:00Z`) + 86400000).toISOString().slice(0, 10); return finalizeStagedPlan(data); } },
    ];
    for (const { code, run } of cases) await expect(timedRuntimeStep("plan.merge", run)).rejects.toMatchObject({ code });
    const { rows, text } = await logs();
    const failed = rows.filter(row => row.level === "error");
    expect(failed).toHaveLength(cases.length);
    for (const row of failed) expect(row.validationIssues).toContainEqual(expect.objectContaining({ eventId: null, code: row.error.code, reason: row.error.code }));
    expect(text).not.toMatch(/PRIVATE_|待确认地点|合成/);
  });
});

const configuration = { provider: "openai-responses" as const, baseUrl: "http://127.0.0.1:9/v1", apiKey: "PRIVATE_API_KEY", model: "gpt-5.1" };
function response(content: string) {
  return new Response(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: content })}\n\ndata: ${JSON.stringify({ type: "response.completed", response: { status: "completed", output_text: content } })}\n\n`, { headers: { "content-type": "text/event-stream" } });
}
const delay = () => new Promise(resolve => setTimeout(resolve, 20));

describe("real adapter with mocked fetch has a single staged lifecycle owner", () => {
  it("writes exactly one start and receipt for skeleton, days and business retry at default reasoning depth", async () => {
    const f = fixture(), calls = new Map<number, number>(); const bodies: Record<string, unknown>[] = [];
    vi.mocked(globalThis.fetch).mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)); bodies.push(body);
      const day = Number(String(body.input).match(/仅细化第 (\d+) 天/)?.[1] ?? 0);
      calls.set(day, (calls.get(day) ?? 0) + 1);
      await delay();
      return response(JSON.stringify(day === 1 && calls.get(day) === 1 ? { events: [] } : day ? f.days[day - 1] : f.skeleton));
    });
    await generateStagedPlan({ ...f.input, modelConfiguration: configuration });
    expect(bodies).toHaveLength(4);
    for (const body of bodies) expect(body).not.toHaveProperty("reasoning");
    const { rows, text } = await logs();
    for (const stage of ["plan.skeleton.generate", "plan.day.1.generate", "plan.day.1.retry", "plan.day.2.generate"]) {
      expect(rows.filter(row => row.stage === stage && row.terminationReason === null)).toHaveLength(1);
      const received = rows.filter(row => row.stage === stage && row.terminationReason === "response_received");
      expect(received).toHaveLength(1);
      expect(received[0].completionElapsedMs).toBeGreaterThanOrEqual(10);
    }
    expect(text).not.toMatch(/PRIVATE_|核心公园|userPrompt|"content"/);
  });
  it.each([["auth", "fetch"], ["business", "fetch"], ["auth", "stream"]])("logs a sibling abort once after %s failure during %s", async (failure, transport) => {
    const f = fixture(3); let siblingStarted!: () => void;
    const sibling = new Promise<void>(resolve => { siblingStarted = resolve; });
    const requestedDays: number[] = [];
    vi.mocked(globalThis.fetch).mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      const day = Number(String(body.input).match(/仅细化第 (\d+) 天/)?.[1] ?? 0);
      requestedDays.push(day);
      if (day === 2) {
        siblingStarted();
        if (transport === "fetch") return new Promise(() => {});
        return new Response(new ReadableStream({ start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: "PRIVATE_PARTIAL_MODEL_BODY" })}\n\n`));
        } }), { headers: { "content-type": "text/event-stream", "x-request-id": "sibling-stream" } });
      }
      if (day === 3) return new Promise(() => {});
      if (day === 1) {
        await sibling; await delay();
        return failure === "auth" ? new Response("{}", { status: 401 }) : response('{"events":[]}');
      }
      return response(JSON.stringify(f.skeleton));
    });
    await expect(generateStagedPlan({ ...f.input, modelConfiguration: configuration })).rejects.toMatchObject({ category: failure === "auth" ? "auth" : "invalid_output" });
    await vi.waitFor(async () => {
      const { rows } = await logs();
      const aborted = rows.filter(row => row.dayNumber === 2 && row.terminationReason === "aborted");
      expect(aborted).toHaveLength(1);
      expect(aborted[0]).toMatchObject({ category: "aborted", abortSource: "sibling_failure", dayAttempt: 1 });
      expect(aborted[0].completionElapsedMs).toBeGreaterThanOrEqual(10);
      expect(aborted[0].validationIssues).toBeUndefined();
      if (transport === "stream") {
        expect(aborted[0].rawBytes).toBeGreaterThan(0);
        expect(aborted[0].requestId).toBe("sibling-stream");
      }
    });
    await delay(); // Also catch a late adapter terminal write after the scope race.
    const { rows, text } = await logs();
    expect(rows.filter(row => row.dayNumber === 2 && row.category === "aborted")).toHaveLength(1);
    expect(rows.filter(row => row.dayNumber === 2 && row.terminationReason === null)).toHaveLength(1);
    expect(requestedDays).toContain(3);
    expect(rows.filter(row => row.dayNumber === 3 && row.category === "aborted" && row.abortSource === "sibling_failure")).toHaveLength(1);
    expect(text).not.toContain("PRIVATE_");
  });
  it.each(["skeleton", "day"])("keeps one lifecycle per %s JSON repair call through the real adapter", async target => {
    const f = fixture(); let broken = false;
    vi.mocked(globalThis.fetch).mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      const day = Number(String(body.input).match(/仅细化第 (\d+) 天/)?.[1] ?? 0);
      const repair = String(body.instructions).includes("纯 JSON 语法修复器");
      const data = repair ? target === "skeleton" ? f.skeleton : f.days[0] : day ? f.days[day - 1] : f.skeleton;
      let content = JSON.stringify(data);
      if (!broken && (target === "skeleton" ? !day : day === 1)) { broken = true; content = content.replace(':', ' BROKEN '); }
      await delay(); return response(content);
    });
    await generateStagedPlan({ ...f.input, modelConfiguration: configuration });
    const { rows } = await logs();
    const repairStage = target === "skeleton" ? "plan.skeleton.json_repair" : "plan.day.1.json_repair";
    expect(rows.filter(row => row.stage === repairStage && row.terminationReason === null)).toHaveLength(1);
    expect(rows.filter(row => row.stage === repairStage && row.terminationReason === "response_received")).toHaveLength(1);
  });
  it.each(["request.extract", "plan.generate", "standalone"])("retains independent adapter start and terminal logs for %s", async stage => {
    vi.mocked(globalThis.fetch).mockImplementation(async () => { await delay(); return response("synthetic"); });
    expect((await completeText({ ...configuration, stage, systemPrompt: "PRIVATE_SYSTEM", userPrompt: "PRIVATE_USER_BODY" })).ok).toBe(true);
    const { rows, text } = await logs();
    expect(rows.filter(row => row.stage === stage && row.terminationReason === null)).toHaveLength(1);
    expect(rows.filter(row => row.stage === stage && row.terminationReason === "completed")).toHaveLength(1);
    expect(text).not.toContain("PRIVATE_");
  });
});
