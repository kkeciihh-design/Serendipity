import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import evidence from "./helpers/fourth-review-evidence.json";
import { isolatedTestRoot, assertTestDataTree } from "../scripts/test-data-safety.mjs";
import { coversCore, generatePlanDay, planDayCoreWarnings } from "../lib/plan-day-generation";
import { normalizeStagedGuidance, stagedCostWarnings } from "../lib/plan-staged-guidance";
import { mergeStagedPending } from "../lib/plan-staged-pending";
import { normalizeGeneratedCostDraft } from "../lib/generated-cost-contract";
import { freezePlanningSkeleton, planDayBoundary } from "../lib/plan-skeleton";
import { mergeGeneratedPlanDays, finalizeStagedPlan } from "../lib/plan-generation-merge";
import { completeText } from "../lib/ai-adapter";
import { newAIDiagnostics, logRuntimeEvent, startRuntimeOperation, updateOperation } from "../lib/ai-diagnostics";
import { planContentSchema, planEventSchema } from "../lib/plan";
import { requestFixture } from "./helpers/plan-fixtures";
import { stagedFixture } from "./helpers/staged-plan-fixtures";

let directory: string;
beforeEach(async () => {
  await fs.mkdir(isolatedTestRoot(), { recursive: true });
  directory = await fs.mkdtemp(path.join(isolatedTestRoot(), "fourth-review-"));
  vi.stubEnv("SERENDIPITY_DATA_DIR", directory);
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("External network forbidden"));
});
afterEach(async () => {
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs();
  await fs.rm(assertTestDataTree(directory), { recursive: true, force: true });
});
async function logs() {
  return (await Promise.all((await fs.readdir(path.join(directory, "logs"))).map(file => fs.readFile(path.join(directory, "logs", file), "utf8"))))
    .join("").trim().split("\n").map(line => JSON.parse(line));
}
const saved = () => planContentSchema.parse({ events: evidence.events, pendingItems: evidence.pendingItems });
function fixture() {
  const snapshot = requestFixture(2, { budgetAmountCents: 2_000_000 });
  const f = stagedFixture(snapshot);
  const merge = () => ({ requestSnapshot: snapshot, targetVersion: 1, requestRevision: 1,
    skeleton: freezePlanningSkeleton(f.skeleton, snapshot), days: f.days.map((output, index) => ({ output, dayNumber: index + 1, attempts: 1 })) });
  return { ...f, snapshot, merge };
}

describe("fourth review: actual saved nodes (original skeleton unavailable)", () => {
  it("matches five explicitly reconstructed place anchors against the real day titles/places", () => {
    const reconstructed = [["坡子街", "太平街", "五一广场"], ["橘子洲", "五一广场"]];
    reconstructed.forEach((cores, index) => {
      const fields = evidence.events.filter(event => event.dayNumber === index + 1).flatMap(event => [event.title, event.locationName]);
      expect(cores.filter(core => coversCore(core, fields))).toEqual(cores);
    });
  });
  it("cleans the actual leak, adjusts the 220-minute station wait and supplies dinner without moving the return", () => {
    const plan = saved();
    const returning = structuredClone(plan.events.at(-1)!);
    const result = normalizeStagedGuidance(plan, new Set(plan.events.filter(event => /\.a\d+$/.test(event.id)).map(event => event.id)));
    expect(result.plan.events.find(event => event.id === "v1.r2.d02.e08")).toMatchObject({ startTime: "16:10", endTime: "17:00" });
    expect(result.plan.events.find(event => event.id === "v1.r2.d02.e09")).toMatchObject({ startTime: "17:00", endTime: "17:45" });
    expect(result.plan.events.at(-1)).toMatchObject({ startTime: returning.startTime, endTime: returning.endTime });
    expect(result.plan.events.at(-1)?.note).toMatch(/外带.*晚餐/);
    expect(result.plan.events.some(event => event.note?.includes("冻结节点"))).toBe(false);
    expect(result.warnings.join("\n")).toMatch(/内部规划术语已清理/);
    expect(result.warnings.join("\n")).toMatch(/餐费未计入/);
  });
  it("merges the actual twelve tasks to five subjects, retaining each reason and earliest deadline", () => {
    const pending = mergeStagedPending(saved().pendingItems, "test");
    expect(pending).toHaveLength(5);
    for (const original of evidence.pendingItems) expect(pending.some(item => item.reason.includes(original.reason))).toBe(true);
    expect(pending.find(item => item.category === "weather")?.requiredBefore).toBe("2026-12-04");
  });
  it("does not mistake the nine automatic legacy zeros for model-confirmed free prices", () => {
    const nine = saved().events.filter(event => event.generatedCosts?.some(cost => cost.id.startsWith("auto:")));
    expect(nine).toHaveLength(9);
    // Replay the known uncovered arrays, removing the erroneous compatibility zero.
    const normalized = normalizeGeneratedCostDraft(nine.map(event => ({ ...event, generatedCosts: [], costDraftCents: null })));
    const events = normalized.events.map(event => planEventSchema.parse(event));
    expect(events.filter(event => event.generatedCosts?.[0].amount.minCents === null)).toHaveLength(9);
    expect(stagedCostWarnings(events)).toHaveLength(9);
    const explicitFree = normalizeGeneratedCostDraft([{ ...nine[1], note: "免费街区步行，无额外费用。", costDraftCents: 0, generatedCosts: [] }]);
    expect(planEventSchema.parse(explicitFree.events[0]).generatedCosts?.[0].amount.minCents).toBe(0);
  });
});

describe("synthetic modifiers, boundaries and transport timing", () => {
  it.each(["建议步行游览坡子街", "坡子街（老街慢逛）", "必游：太平街历史文化街区", "橘子洲（日间步行游览）", "五一广场周边"])("matches descriptive anchor %s", core => {
    expect(coversCore(core, evidence.events.flatMap(event => [event.title, event.locationName]))).toBe(true);
  });
  it("retains distinct places and missing compound intent and never joins unrelated fields", () => {
    expect(coversCore("颐和园游览", ["颐和园"])).toBe(true);
    expect(coversCore("颐和园", ["颐园"])).toBe(false);
    expect(coversCore("坡子街并参观展馆", ["坡子街"])).toBe(false);
    expect(coversCore("太平街", ["太", "平街"])).toBe(false);
    expect(coversCore("橘子洲", ["坡子街", "太平街"])).toBe(false);
  });
  it("keeps separate hotels, cities and one-way rail bookings", () => {
    const task = (category: "weather" | "accommodation" | "transport_ticket", title: string) => ({ category, title, reason: title, requiredBefore: null });
    expect(mergeStagedPending([task("weather", "长沙天气"), task("weather", "深圳天气"),
      task("accommodation", "五一广场住宿"), task("accommodation", "长沙南站住宿"),
      task("transport_ticket", "深圳至长沙去程车票"), task("transport_ticket", "长沙至深圳返程车票")], "test")).toHaveLength(6);
    expect(mergeStagedPending([task("transport_ticket", "深圳至长沙往返铁路车票"), task("transport_ticket", "深圳至长沙往返机票")], "test")).toHaveLength(2);
    expect(mergeStagedPending([task("transport_ticket", "湖南至上海往返高铁"), task("transport_ticket", "湖北至上海往返高铁")], "test")).toHaveLength(2);
    const oneWay = mergeStagedPending([task("transport_ticket", "深圳至长沙去程车票"), task("transport_ticket", "长沙至深圳返程车票")], "test");
    expect(oneWay.map(item => item.title)).toEqual(["深圳→长沙单程大交通与车票", "长沙→深圳单程大交通与车票"]);
    expect(mergeStagedPending(oneWay, "test")).toEqual(oneWay);
  });
  it("keeps protected or conflicting station transfers unchanged and flags their long wait", () => {
    const plan = saved();
    const result = normalizeStagedGuidance(plan, new Set(["v1.r2.d02.e08"]));
    expect(result.plan.events.find(event => event.id === "v1.r2.d02.e08")?.endTime).toBe("14:20");
    expect(result.warnings.join("\n")).toContain("候车预留 220 分钟");
    plan.events.push({ ...plan.events[0], id: "fixed", type: "activity", dayNumber: 2, date: "2026-12-06", endDate: "2026-12-06", startTime: "16:30", endTime: "16:45" });
    expect(normalizeStagedGuidance(plan, new Set()).plan.events.find(event => event.id === "v1.r2.d02.e08")?.endTime).toBe("14:20");
  });
  it("keeps uncovered costs unknown at merge and preserves final soft diagnoses", () => {
    const f = fixture();
    f.days[0].events[1].generatedCosts = [];
    f.days[0].events[1].note = "在街区寄存行李，收费待确认。";
    f.skeleton.days[0].coreAnchors.push("未出现的博物馆");
    const merged = mergeGeneratedPlanDays(f.merge());
    expect(merged.plan.events.find(event => event.title === "核心公园游览")?.costDraftCents).toBeNull();
    const result = finalizeStagedPlan(f.merge());
    expect(result.validation.status).toBe("needs_review");
    expect(result.validation.warnings.join("\n")).toMatch(/DAY_CORE_ANCHOR_SOFT_MISMATCH/);
    expect(result.validation.warnings.join("\n")).toMatch(/房间尚未确认/);
    expect(result.validation.warnings.join("\n")).toMatch(/费用未定/);
  });
  it("logs a bounded original unmatched anchor and still redacts configured secrets", async () => {
    const f = fixture(), input = f.merge();
    f.skeleton.days[0].coreAnchors = ["未匹配 synthetic-secret " + "测试".repeat(100)];
    const skeleton = { ...input.skeleton, days: [{ ...input.skeleton.days[0], coreAnchors: f.skeleton.days[0].coreAnchors }] };
    const warnings = planDayCoreWarnings(f.days[0], { skeleton, dayNumber: 1, boundary: planDayBoundary(input.skeleton, 1, f.snapshot) });
    await startRuntimeOperation(async () => {
      updateOperation({}, "synthetic-secret");
      await logRuntimeEvent(newAIDiagnostics("plan.day.1.validate"), "warn", { validationIssues: warnings });
    }, {});
    const original = (await logs())[0].validationIssues[0].unmatchedCoreAnchor;
    expect(original.length).toBeLessThanOrEqual(160);
    expect(original).toContain("未匹配 [REDACTED]");
    expect(original).not.toContain("synthetic-secret");
  });
  it("times out a stalled daily stream at 55 seconds and retries successfully without lowering reasoning", async () => {
    vi.useFakeTimers();
    const f = fixture(), input = f.merge(), calls: string[] = [], bodies: Record<string, unknown>[] = [];
    vi.mocked(fetch).mockImplementation(async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      if (bodies.length === 1) return new Promise(() => {});
      const text = JSON.stringify(f.days[0]);
      return new Response(`data: ${JSON.stringify({ type: "response.completed", response: { status: "completed", output_text: text } })}\n\n`, { headers: { "content-type": "text/event-stream" } });
    });
    const pending = generatePlanDay({ ...input, originalRequest: "模拟", dayNumber: 1, boundary: planDayBoundary(input.skeleton, 1, f.snapshot),
      completion: call => { calls.push(call.stage!); return completeText({ ...call, baseUrl: "http://127.0.0.1:9/v1", model: "gpt-5.1" }); } });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(54_999); expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect((await pending).attempts).toBe(2);
    expect(calls).toEqual(["plan.day.1.generate", "plan.day.1.retry"]);
    expect((await logs()).find(row => row.stage === calls[0] && row.level === "warn")).toMatchObject({ timeoutSource: "ttfb", elapsedMs: 55_000, retrying: true });
    expect(bodies.every(body => !body.reasoning)).toBe(true);
  });
  it("allows normal output to continue past 55 seconds with a wide total streaming budget", async () => {
    vi.useFakeTimers();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({ start(value) { controller = value; } });
    vi.mocked(fetch).mockResolvedValue(new Response(body, { headers: { "content-type": "text/event-stream" } }));
    const pending = completeText({ provider: "openai-responses", baseUrl: "http://127.0.0.1:9/v1", apiKey: "test", model: "test",
      systemPrompt: "", userPrompt: "", timeoutMs: 300_000, ttfbTimeoutMs: 55_000 });
    controller.enqueue(Buffer.from('data: {"type":"response.output_text.delta","delta":"hello"}\n\n'));
    await vi.advanceTimersByTimeAsync(60_000);
    controller.enqueue(Buffer.from('data: {"type":"response.completed","response":{"status":"completed","output_text":"hello"}}\n\n')); controller.close();
    expect(await pending).toMatchObject({ ok: true, content: "hello", diagnostics: { timeoutSource: null } });
  });
});
