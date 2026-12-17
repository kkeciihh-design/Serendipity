import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertTestDataTree, isolatedTestRoot } from "../scripts/test-data-safety.mjs";
import { logAIError, newAIDiagnostics, recordCompletion, startRuntimeOperation, stepDiagnostics, timedRuntimeStep, validationDiagnostics } from "../lib/ai-diagnostics";
import { generatePlanDay, validatePlanDay } from "../lib/plan-day-generation";
import { compactCostSchema, compactEventSchema, planDayOutputSchema, type PlanCompletion } from "../lib/plan-generation-contract";
import { mergeGeneratedPlanDays } from "../lib/plan-generation-merge";
import { planningDayPrompt, planningSkeletonPrompt } from "../lib/plan-generation-prompts";
import { generatePlanningStage } from "../lib/plan-generation-stage";
import { generateStagedPlan } from "../lib/plan-generation-staged";
import { freezePlanningSkeleton, MAX_DAY_EVENTS, planDayBoundary, skeletonOutputSchema } from "../lib/plan-skeleton";
import { compactCost, compactEvent, stagedFixture } from "./helpers/staged-plan-fixtures";
import { requestFixture } from "./helpers/plan-fixtures";

let directory: string;
beforeEach(async () => {
  await fs.mkdir(isolatedTestRoot(), { recursive: true });
  directory = await fs.mkdtemp(path.join(isolatedTestRoot(), "staged-validation-"));
  vi.stubEnv("SERENDIPITY_DATA_DIR", directory);
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("External model requests are forbidden"));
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
  const snapshot = requestFixture(count, { budgetAmountCents: 2_000_000 });
  const data = stagedFixture(snapshot);
  const input = { requestSnapshot: snapshot, originalRequest: "PRIVATE_USER_BODY", targetVersion: 1, requestRevision: 1,
    traceContext: { operationId: "validation-fixture", traceId: "validation-trace", deadlineAt: Date.now() + 1_000_000 } };
  const daily = (dayNumber = 1) => {
    const skeleton = freezePlanningSkeleton(data.skeleton, snapshot);
    return { ...input, skeleton, dayNumber, boundary: planDayBoundary(skeleton, dayNumber, snapshot) };
  };
  return { ...data, input, snapshot, daily };
}
function manyEvents(count: number) {
  const time = (minutes: number) => `${Math.floor(minutes / 60).toString().padStart(2, "0")}:${(minutes % 60).toString().padStart(2, "0")}`;
  return Array.from({ length: count }, (_, index) => compactEvent(`event${index}`, "activity", time(480 + index * 8), time(484 + index * 8)));
}

describe("advisory daily event counts with strict actual caps", () => {
  it("accepts two useful additions beyond the total suggestion without retry and gives explicit prompt numbers", async () => {
    const f = fixture(); f.skeleton.days[0].eventLimit = 5;
    f.days[0].events.push(compactEvent("transfer", "local_transport", "14:00", "14:20"), compactEvent("visit", "activity", "15:00", "16:00"));
    const input = f.daily();
    expect(input.boundary.anchors).toHaveLength(2);
    const prompt = planningDayPrompt(input);
    expect(prompt).toContain("本天已含 2 个冻结节点");
    expect(prompt).toContain("骨架建议总数 5 个");
    expect(prompt).toContain("建议再安排 1～5 个实用节点");
    const completion = vi.fn(f.completion);
    const result = await generateStagedPlan({ ...f.input, completion });
    expect(result.plan.events.filter(event => event.dayNumber === 1)).toHaveLength(7);
    expect(completion).toHaveBeenCalledTimes(3);
    expect(result.validation.errors).toEqual([]);
    expect(planningSkeletonPrompt(f.snapshot, "synthetic")).toContain("不是可新增额度或硬红线");
  });

  it("keeps the suggestion advisory even below frozen counts and accepts the exact safety cap", () => {
    const f = fixture(); f.skeleton.days[0].eventLimit = 1;
    const input = f.daily();
    const output = { ...f.days[0], events: manyEvents(MAX_DAY_EVENTS - input.boundary.anchors.length) };
    expect(validatePlanDay(output, input).events).toHaveLength(30);
    expect(() => validatePlanDay({ ...output, events: [...output.events, compactEvent("extra", "activity", "14:00", "14:10")] }, input))
      .toThrow("实际数量 33 / 允许上限 32");
  });

  it.each([31, 241])("reports actual total and hard limit for %i new nodes in feedback and redacted logs", async count => {
    const f = fixture(); const output = { ...f.days[0], events: Array.from({ length: count }, () => ({ ...f.days[0].events[0], title: "PRIVATE_MODEL_BODY" })) };
    const completion = vi.fn<PlanCompletion>(async () => ({ ok: true, content: JSON.stringify(output) }));
    await expect(generatePlanDay({ ...f.daily(), completion })).rejects.toThrow(`实际数量 ${count + 2} / 允许上限 32`);
    expect(completion.mock.calls[1][0].userPrompt).toContain(`实际数量 ${count + 2} / 允许上限 32`);
    const { rows, text } = await logs();
    const failures = rows.filter(row => row.category === "invalid_output");
    expect(failures).toHaveLength(2);
    for (const row of failures) expect(row).toMatchObject({ stage: "plan.day.1.validate", validationIssues: [
      { path: "events", code: "too_big", actual: count + 2, limit: 32, reason: "count_limit_exceeded" },
    ] });
    expect(text).not.toMatch(/PRIVATE_MODEL_BODY|PRIVATE_USER_BODY/);
  });

  it("rejects empty and hollow days even when frozen transport/stays cover every core hint", () => {
    const f = fixture(), input = f.daily();
    expect(() => validatePlanDay({ events: [] }, { ...input, boundary: { ...input.boundary, anchors: [] } })).toThrow(/为空行程/);
    f.skeleton.days[0].coreAnchors = [];
    expect(() => validatePlanDay({ events: [] }, f.daily())).toThrow(/为空行程/);
    for (const type of ["preparation", "rest"] as const) {
      expect(() => validatePlanDay({ events: [compactEvent("hollow", type, "10:00", "11:00")] }, f.daily())).toThrow(/缺少实质活动/);
    }
  });

  it("still blocks merged totals above 240 and deduplicated pending totals above 24", async () => {
    const f = fixture(8), skeleton = f.daily().skeleton;
    const days = f.days.map((output, index) => ({ dayNumber: index + 1, attempts: 1,
      output: validatePlanDay({ ...output, events: manyEvents(30) }, { ...f.daily(index + 1), skeleton }) }));
    await expect(timedRuntimeStep("plan.merge", () => mergeGeneratedPlanDays({ ...f.input, skeleton, days }))).rejects.toThrow("实际数量 249 / 允许上限 240");
    const { rows } = await logs();
    expect(rows.find(row => row.level === "error")).toMatchObject({ validationIssues: [{ path: "events", actual: 249, limit: 240 }] });
    const short = fixture(), pending = Array.from({ length: 25 }, (_, i) => ({ category: "other" as const, title: `合成待办${i}`, reason: "合成说明", requiredBefore: null }));
    expect(() => mergeGeneratedPlanDays({ ...short.input, skeleton: short.daily().skeleton, days: short.days.map((output, index) => ({
      dayNumber: index + 1, attempts: 1, output: { ...output, pendingItems: index ? pending.slice(13) : pending.slice(0, 13) },
    })) })).toThrow("实际数量 25 / 允许上限 24");
  });
});

describe("compact model DTO compatibility without weakening required data", () => {
  it.each([
    [undefined, undefined], [null, null], ["第1天", "2"], ["1", "Day 2"], [" Day 1 ", "第 2 天"],
  ])("derives transport day numbers %j / %j from explicit ordinals or exact confirmed dates without retry", async (outbound, returning) => {
    const f = fixture();
    const raw = { ...f.skeleton, transportAnchors: f.skeleton.transportAnchors.map((anchor, index) => ({ ...anchor,
      dayNumber: index ? returning : outbound, startDate: index ? f.snapshot.endDate : f.snapshot.startDate })) };
    const before = structuredClone(raw);
    const skeleton = freezePlanningSkeleton(raw, f.snapshot);
    expect(skeleton.transportAnchors.map(anchor => anchor.dayNumber)).toEqual([1, 2]);
    expect(raw).toEqual(before);
    const completion = vi.fn<PlanCompletion>(async call => call.stage?.startsWith("plan.skeleton")
      ? { ok: true, content: JSON.stringify(raw) } : f.completion(call));
    expect((await generateStagedPlan({ ...f.input, completion })).validation.errors).toEqual([]);
    expect(completion.mock.calls.map(([call]) => call.stage).filter(stage => stage?.startsWith("plan.skeleton"))).toEqual(["plan.skeleton.generate"]);
    expect((await logs()).rows.some(row => row.level === "warn" || row.level === "error")).toBe(false);
  });

  it.each([undefined, null, 1, "第1天"])("never masks an out-of-range startDate with dayNumber %j", dayNumber => {
    const f = fixture();
    for (const startDate of ["2000-01-01", "2099-01-01", "2026-02-30", `${f.snapshot.startDate}T00:00:00Z`, null]) {
      const raw = { ...f.skeleton, transportAnchors: f.skeleton.transportAnchors.map((anchor, index) => index ? anchor : { ...anchor, dayNumber, startDate }) };
      expect(() => freezePlanningSkeleton(raw, f.snapshot)).toThrow(expect.objectContaining({ code: "SKELETON_INVALID_BOUNDARY",
        validationIssues: [expect.objectContaining({ path: "transportAnchors.0.startDate" })] }));
    }
  });

  it.each([0, -1, 3, 31, 1.5, "0", "3", "Day 3", "1e0", "1.0", "PRIVATE_1", "", true, {}])(
    "does not clamp or replace invalid dayNumber %j even with a valid date", dayNumber => {
      const f = fixture();
      for (const startDate of [undefined, f.snapshot.startDate]) {
        const raw = { ...f.skeleton, transportAnchors: f.skeleton.transportAnchors.map((anchor, index) => index ? anchor : { ...anchor, dayNumber, startDate }) };
        expect(() => freezePlanningSkeleton(raw, f.snapshot)).toThrow();
      }
    });

  it("rejects conflicting explicit day/date and cannot infer a missing ordinal without an exact date", () => {
    const f = fixture();
    const raw = { ...f.skeleton, transportAnchors: [{ ...f.skeleton.transportAnchors[0], startDate: f.snapshot.endDate }, f.skeleton.transportAnchors[1]] };
    expect(() => freezePlanningSkeleton(raw, f.snapshot)).toThrow(/日期超出|日序不一致/);
    expect(() => freezePlanningSkeleton({ ...raw, transportAnchors: [{ ...f.skeleton.transportAnchors[0], dayNumber: null }, f.skeleton.transportAnchors[1]] }, f.snapshot)).toThrow(/字段缺失或格式不符/);
  });

  it("keeps explicit canonical types and nested fields in prompts despite tolerant input preprocessing", () => {
    const f = fixture();
    const day = JSON.parse(planningDayPrompt(f.daily()).split("输出契约：").at(-1)!);
    const skeleton = JSON.parse(planningSkeletonPrompt(f.snapshot, "synthetic").split("输出契约：").at(-1)!);
    expect(day.properties.events.items.properties.latitude).toMatchObject({ type: "number", minimum: -90, maximum: 90 });
    expect(day.properties.events.items.properties.generatedCosts.items.properties.coverage.properties.eventKeys).toMatchObject({ type: "array", items: { type: "string" } });
    expect(day.properties.anchorNotes).toMatchObject({ type: "array" });
    expect(day.properties.pendingItems.items.properties.requiredBefore).toBeDefined();
    expect(skeleton.properties.days.items.properties.budgetCents).toMatchObject({ type: "integer", minimum: 0 });
    expect(skeleton.properties.days.items.properties.stay.properties.startTime).toMatchObject({ type: "string" });
    expect(skeleton.properties.transportAnchors.items.properties.dayNumber).toMatchObject({ type: "integer", minimum: 1 });
    expect(planningSkeletonPrompt(f.snapshot, "synthetic")).toContain("transportAnchors[].dayNumber 必填，为从 1 开始的正整数");
  });

  it("strips redundant fields, omits blank optionals, and safely converts numbers at nested boundaries", () => {
    const f = fixture();
    const cost = { ...compactCost(), currency: "CNY", version: 1, quantity: 99,
      amount: { kind: "unit", minCents: " 1000 ", maxCents: "1e3" },
      coverage: { key: null, eventKeys: ["breakfast"], segmentKey: "", currency: "CNY" } };
    const parsed = planDayOutputSchema.parse({ ...f.days[0], dayNumber: 99, date: "ignored", version: 99,
      anchorNotes: null, events: [{ ...f.days[0].events[0], latitude: " +28.19 ", longitude: "-112.97",
        dayNumber: 99, date: "ignored", exposure: null, exposureQuote: " ", endsNextDay: null,
        transportLegId: "", destinationContext: { city: "长沙", district: null, province: "", targetName: null, segmentId: null },
        effort: { level: null, walkingDistanceMeters: "1200", walkingDurationMinutes: null, steps: "", ascentMeters: "0", requiresCableCar: null, quote: null },
        generatedCosts: [cost], status: "confirmed", locked: true, placeId: "claimed-place",
      }], pendingItems: [{ category: "reservation", title: "预约", reason: "核对", requiredBefore: "" }] });
    const event = parsed.events[0];
    expect(event).toMatchObject({ latitude: 28.19, longitude: -112.97, endsNextDay: false, effort: { walkingDistanceMeters: 1200, ascentMeters: 0 } });
    expect(event.exposure).toBeUndefined(); expect(event.transportLegId).toBeUndefined();
    expect(parsed.anchorNotes).toEqual([]); expect(parsed.pendingItems[0].requiredBefore).toBeNull();
    for (const field of ["dayNumber", "date", "status", "locked", "placeId"]) expect(event).not.toHaveProperty(field);
    expect(parsed).not.toHaveProperty("version");
    expect(event.generatedCosts[0]).toMatchObject({ amount: { minCents: 1000, maxCents: 1000 }, coverage: { eventKeys: ["breakfast"] } });
    expect(event.generatedCosts[0]).not.toHaveProperty("currency");
    expect(event.generatedCosts[0].coverage).not.toHaveProperty("currency");
    expect(compactEventSchema.parse({ ...f.days[0].events[0], effort: null, destinationContext: "" }).effort).toBeUndefined();
    expect(compactCostSchema.parse({ ...compactCost(), coverage: null }).coverage).toBeUndefined();
    expect(compactCostSchema.parse({ ...compactCost(), amount: { kind: "total", minCents: null, maxCents: null } }).amount.minCents).toBeNull();
  });

  it("accepts skeleton numeric strings, redundant dates and blank optional overnight fields", () => {
    const f = fixture();
    const raw = { ...f.skeleton, currency: "CNY", version: 1, pendingItems: null,
      stays: f.skeleton.stays.map(stay => ({ ...stay, latitude: "28.19", longitude: "112.97", billing: null })),
      transportAnchors: f.skeleton.transportAnchors.map(anchor => ({ ...anchor, dayNumber: String(anchor.dayNumber), date: "ignored" })),
      days: f.skeleton.days.map(day => ({ ...day, dayNumber: 99, date: "ignored", budgetCents: "40000", eventLimit: "20", stay: day.stay ?? null, overnightTransportKey: "" })),
    };
    const skeleton = freezePlanningSkeleton(raw, f.snapshot);
    expect(skeleton.days[0]).toMatchObject({ dayNumber: 1, date: f.snapshot.startDate, budgetCents: 40000, eventLimit: 20 });
    expect(skeleton.stays[0].billing).toBe("per_night");
    expect(skeleton.pendingItems).toEqual([]); expect(skeleton.days[1].stay).toBeUndefined();
  });

  it.each(["garbage", "", " ", "1,000", "Infinity", "1e999", true, {}, "-1", "1.25"])("does not turn invalid cents %j into free costs", amount => {
    expect(() => compactCostSchema.parse({ ...compactCost(), amount: { kind: "unit", minCents: amount, maxCents: amount } })).toThrow(z.ZodError);
  });

  it("still rejects missing required fields, invalid coordinates, price ranges and ambiguous legacy billing references", () => {
    const event = compactEvent("park", "activity", "10:00", "12:00");
    for (const field of ["title", "note", "generatedCosts", "latitude", "startTime"]) {
      const raw: Record<string, unknown> = { ...event }; delete raw[field];
      expect(() => compactEventSchema.parse(raw)).toThrow(z.ZodError);
    }
    for (const latitude of [null, "", "91", "garbage"]) expect(() => compactEventSchema.parse({ ...event, latitude })).toThrow(z.ZodError);
    expect(() => compactCostSchema.parse({ ...compactCost(), amount: { kind: "unit", minCents: 100, maxCents: 99 } })).toThrow(z.ZodError);
    expect(() => compactCostSchema.parse({ ...compactCost(), coverage: { eventIds: ["legacy-event"] } })).toThrow(z.ZodError);
    const f = fixture();
    expect(() => skeletonOutputSchema.parse({ ...f.skeleton, days: f.skeleton.days.map(day => ({ ...day, budgetCents: "invalid" })) })).toThrow(z.ZodError);
  });
});

describe("sanitized validation diagnostics and accurate phase accounting", () => {
  it.each(["skeleton", "day"] as const)("records %s Zod path/code without messages, input text or redundant fields", async kind => {
    const f = fixture();
    const raw = kind === "skeleton" ? { ...f.skeleton, days: f.skeleton.days.map(day => ({ ...day, region: undefined })) }
      : { ...f.days[0], events: [...f.days[0].events, { ...compactEvent("fourth", "activity", "14:00", "15:00"),
        generatedCosts: [{ ...compactCost(), amount: undefined }], title: "PRIVATE_MODEL_BODY" }] };
    const completion: PlanCompletion = async () => ({ ok: true, content: JSON.stringify({ ...raw, PRIVATE_UNKNOWN_FIELD: "PRIVATE_MODEL_BODY" }) });
    const code = kind === "skeleton" ? "SKELETON_SCHEMA_INVALID" : "DAY_SCHEMA_INVALID";
    if (kind === "skeleton") await expect(generateStagedPlan({ ...f.input, completion })).rejects.toMatchObject({ code });
    else await expect(generatePlanDay({ ...f.daily(), completion })).rejects.toMatchObject({ code });
    const { rows, text } = await logs();
    const failures = rows.filter(row => row.category === "invalid_output");
    expect(failures).toHaveLength(2);
    const expectedPath = kind === "skeleton" ? "days.0.region" : "events.3.generatedCosts.0.amount";
    for (const row of failures) {
      expect(row.stage).toBe(kind === "skeleton" ? "plan.skeleton.validate" : "plan.day.1.validate");
      expect(row.error.code).toBe(code);
      expect(row.validationIssues).toContainEqual(expect.objectContaining({ path: expectedPath, code: "invalid_type", expected: kind === "skeleton" ? "string" : "object" }));
    }
    expect(rows.filter(row => row.terminationReason === "response_received")).toHaveLength(2);
    expect(rows.some(row => /\.(generate|retry)$/.test(row.stage) && row.level === "success")).toBe(false);
    expect(text).not.toMatch(/PRIVATE_|Invalid input|"userPrompt"|"content"/);
  });

  it.each(["plan.skeleton.validate", "plan.day.1.validate"])("codes direct Zod logging at %s without copying unknown keys, enum values, messages or dynamic paths", async stage => {
    const result = z.object({ events: z.array(z.object({ type: z.enum(["activity"]) }).strict()) }).safeParse({ events: [{ type: "PRIVATE_ENUM", PRIVATE_KEY: "PRIVATE_VALUE" }] });
    expect(result.success).toBe(false);
    if (result.success) throw new Error("Expected invalid fixture");
    result.error.addIssue({ code: "custom", path: ["events", 0, "PRIVATE_DYNAMIC_PATH"], message: "PRIVATE_USER_BODY" });
    await logAIError(newAIDiagnostics(stage), result.error, "invalid_output");
    const { rows, text } = await logs();
    expect(rows[0].error.code).toBe(stage === "plan.skeleton.validate" ? "SKELETON_SCHEMA_INVALID" : "DAY_SCHEMA_INVALID");
    expect(rows[0].validationIssues).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "events.0.type", code: "invalid_value" }),
      expect.objectContaining({ path: "events.0", code: "unrecognized_keys" }),
      expect.objectContaining({ path: "events.0.unknown", code: "custom" }),
    ]));
    expect(text).not.toContain("PRIVATE_");
    expect(validationDiagnostics(new Error("PRIVATE_MODEL_BODY"))).toBeUndefined();
  });

  it.each(["plan.skeleton", "plan.day.1"] as const)("measures only validation work for %s on both success and failure", async stage => {
    const f = fixture(); let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    for (const invalid of [false, true]) {
      const run = generatePlanningStage({ stage, prompt: "PRIVATE_PROMPT", maxTokens: 8000, traceContext: { ...f.input.traceContext, dayAttempt: 2 },
        completion: async () => { now += 88_000; return { ok: true, content: "{}", diagnostics: { ...newAIDiagnostics(`${stage}.retry`), elapsedMs: 88_000, ttfbMs: 1000, lastTextMs: 87_000 } }; },
        validate: () => { now += 7; return z.object({ required: z.string() }).parse(invalid ? {} : { required: "valid" }); },
      });
      if (invalid) await expect(run).rejects.toMatchObject({ code: stage === "plan.skeleton" ? "SKELETON_SCHEMA_INVALID" : "DAY_SCHEMA_INVALID" }); else await run;
    }
    const { rows } = await logs();
    const outcomes = rows.filter(row => row.stage === `${stage}.validate` && row.level !== "info");
    expect(outcomes).toHaveLength(2);
    for (const row of outcomes) expect(row).toMatchObject({ elapsedMs: 7, completionElapsedMs: null, ttfbMs: null, firstTextMs: null, lastTextMs: null, headersMs: null, requestId: null });
    expect(outcomes.map(row => row.level)).toEqual(["success", "error"]);
    expect(rows.filter(row => row.terminationReason === "response_received").map(row => row.elapsedMs)).toEqual([88_000, 88_000]);
    await startRuntimeOperation(async () => {
      recordCompletion({ ...newAIDiagnostics("plan.skeleton.generate"), elapsedMs: 88_000, ttfbMs: 1000, lastTextMs: 87_000 });
      expect(stepDiagnostics("plan.merge", now)).toMatchObject({ elapsedMs: 0, completionElapsedMs: undefined, ttfbMs: null, lastTextMs: null });
    }, {});
  });

  it.each(["auth", "invalid_output"] as const)("logs a sibling only as aborted when the failing day ends with %s", async category => {
    const f = fixture(3); const calls: string[] = [];
    const completion: PlanCompletion = async call => {
      calls.push(call.stage!);
      if (call.stage?.startsWith("plan.day.1")) return category === "auth" ? { ok: false, category, message: "PRIVATE_FAILURE" } : { ok: true, content: '{"events":[]}' };
      if (call.stage === "plan.day.2.generate" || call.stage === "plan.day.3.generate") return new Promise(() => {});
      return f.completion(call);
    };
    await expect(generateStagedPlan({ ...f.input, completion })).rejects.toMatchObject({ category });
    await vi.waitFor(async () => {
      const { rows } = await logs();
      const sibling = rows.filter(row => row.dayNumber === 2 && row.level === "error");
      expect(sibling).toHaveLength(1);
      expect(sibling[0]).toMatchObject({ category: "aborted", terminationReason: "aborted", abortSource: "sibling_failure" });
      expect(sibling[0].validationIssues).toBeUndefined();
      expect(rows.some(row => row.dayNumber === 2 && row.category === "invalid_output")).toBe(false);
    });
    expect(calls).toContain("plan.day.3.generate");
    expect(calls.filter(stage => stage.startsWith("plan.day.2"))).toEqual(["plan.day.2.generate"]);
    expect(calls.filter(stage => stage.startsWith("plan.day.3"))).toEqual(["plan.day.3.generate"]);
    expect((await logs()).rows.filter(row => [2, 3].includes(row.dayNumber ?? 0) && row.category === "aborted")).toHaveLength(2);
  });
});
