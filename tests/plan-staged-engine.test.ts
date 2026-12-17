import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertTestDataTree, isolatedTestRoot } from "../scripts/test-data-safety.mjs";
import { freezePlanningSkeleton, planDayBoundary } from "../lib/plan-skeleton";
import { generateStagedPlan } from "../lib/plan-generation-staged";
import { mergeGeneratedPlanDays, finalizeStagedPlan } from "../lib/plan-generation-merge";
import { generatePlanDay, validatePlanDay } from "../lib/plan-day-generation";
import { runPlanningQueue } from "../lib/planning-concurrency";
import { newAIDiagnostics } from "../lib/ai-diagnostics";
import { runtimeStageLabel } from "../lib/runtime-log-types";
import { calculateBudgetSummary } from "../lib/budget";
import { structuredGeneratedCosts } from "../lib/generated-cost-contract";
import { validateArrivalLunch } from "../lib/planning-quality";
import { validateGeneratedPlan } from "../lib/plan";
import { makeTimeFact } from "../lib/request-time-facts";
import { protectedDayContext } from "../lib/plan-retry-context";
import type { GeneratedPlanDay, PlanCompletion } from "../lib/plan-generation-contract";
import { stagedFixture, compactCost, compactEvent, syntheticNote } from "./helpers/staged-plan-fixtures";
import { requestFixture } from "./helpers/plan-fixtures";

let directory: string;
beforeEach(async () => {
  await fs.mkdir(isolatedTestRoot(), { recursive: true });
  directory = await fs.mkdtemp(path.join(isolatedTestRoot(), "staged-unit-"));
  vi.stubEnv("SERENDIPITY_DATA_DIR", directory);
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("External network forbidden in staged tests"));
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers(); await fs.rm(assertTestDataTree(directory), { recursive: true, force: true }); });
const trace = () => ({ operationId: "staged-test", traceId: "staged-trace", deadlineAt: Date.now() + 30_000 });
function fixture(days = 3) {
  const snapshot = requestFixture(days, { budgetAmountCents: 1200000 });
  const data = stagedFixture(snapshot);
  const input = { requestSnapshot: snapshot, originalRequest: "合成确认前资料", requestRevision: 7, targetVersion: 3, traceContext: trace() };
  const merge = () => ({ ...input, skeleton: freezePlanningSkeleton(data.skeleton, snapshot),
    days: data.days.map((output, index): GeneratedPlanDay => ({ dayNumber: index + 1, output, attempts: 1 })) });
  return { ...data, snapshot, input, merge };
}

describe("staged generation and bounded recovery", () => {
  it("cross-day retry carries references, billing and boundary limits without other days' long notes", async () => {
    const f = fixture(3);
    const longNote = "OTHER_DAY_LONG_GUIDE_".repeat(220);
    for (const index of [0, 2]) f.days[index].events.forEach(event => { event.note = longNote; });
    f.days[0].events[0].generatedCosts[0].coverage = { key: "sharedMeal", segmentKey: "mealSegment", eventKeys: ["breakfast", "d2.park"] };
    const input = f.merge();
    const stay = planDayBoundary(input.skeleton, 2, f.snapshot).previousNight!;
    f.days[0].anchorNotes = [{ key: stay.key, note: longNote }];
    let retryPrompt = "";
    const completion: PlanCompletion = async call => {
      if (call.stage === "plan.day.2.generate") {
        const bad = structuredClone(f.days[1]);
        bad.events[0].generatedCosts[0].coverage = { eventKeys: ["breakfast", "d1.nonexistent"] };
        return { ok: true, content: JSON.stringify(bad) };
      }
      if (call.stage === "plan.day.2.retry") retryPrompt = call.userPrompt;
      return f.completion(call);
    };
    expect((await generateStagedPlan({ ...f.input, completion })).validation.errors).toEqual([]);
    expect(retryPrompt).toContain("需要处理的反馈：");
    expect(retryPrompt).toContain("d1.nonexistent");
    expect(retryPrompt).toContain("d1.breakfast");
    expect(retryPrompt).toContain("d2.park");
    expect(retryPrompt).toContain("sharedMeal");
    expect(retryPrompt).toContain("mealSegment");
    expect(retryPrompt).toContain('"totalRangeCents":[1000,1000]');
    expect(retryPrompt).toContain('"endTime":"22:00"');
    expect(retryPrompt).not.toContain("OTHER_DAY_LONG_GUIDE_");
    const contextText = retryPrompt.split("受保护上下文，不能覆盖：")[1].split("\n需要处理的反馈：")[0];
    const context = JSON.parse(contextText);
    expect(context.accommodationNotes).toContainEqual({ key: stay.key, role: "previousNightCheckout", protectedNoteChars: longNote.length, maxNoteChars: 6000 - longNote.length - "\n次日退房衔接：".length });
    const oldContextBytes = Buffer.byteLength(JSON.stringify(f.merge().days.filter(day => day.dayNumber !== 2)));
    expect(Buffer.byteLength(contextText)).toBeLessThan(oldContextBytes / 5);
    const oldPromptBytes = Buffer.byteLength(retryPrompt) - Buffer.byteLength(contextText) + oldContextBytes;
    expect(Buffer.byteLength(retryPrompt)).toBeLessThan(oldPromptBytes * 0.7);
  });

  it("protected context retains overnight boundaries and the next day's checkout note budget", () => {
    const f = fixture(3), input = f.merge();
    const anchor = planDayBoundary(input.skeleton, 2, f.snapshot).anchors.find(item => item.type === "accommodation")!;
    input.days[2].output.anchorNotes = [{ key: anchor.key, note: "次日补充".repeat(100) }];
    const context = protectedDayContext(input.days, 2, input.skeleton, f.snapshot);
    expect(context.accommodationNotes).toContainEqual({ key: anchor.key, role: "currentNight", protectedNoteChars: 400, maxNoteChars: 6000 - 400 - "\n次日退房衔接：".length });
    expect(JSON.stringify(context)).not.toContain("次日补充");
    expect(context.adjacent.map(item => item.dayNumber)).toEqual([1, 3]);
  });
  it.each(["empty", "hollow", "overlap", "boundary", "budget", "cost-reference"])("retries and still blocks a hard %s failure despite unmatched core hints", async failure => {
    const f = fixture(2);
    f.snapshot.constraints = ["总预算不超过12000元"];
    f.skeleton.days[1].coreAnchors = ["PRIVATE_CORE_改写提示"];
    const bad = structuredClone(f.days[1]);
    if (failure === "empty") bad.events = [];
    if (failure === "hollow") bad.events.forEach(event => { event.type = "preparation"; });
    if (failure === "overlap") bad.events[1].startTime = "08:15";
    if (failure === "boundary") bad.events[1].endTime = "23:30";
    if (failure === "budget") bad.events[1].generatedCosts = [compactCost("other", 999999)];
    if (failure === "cost-reference") bad.events[1].generatedCosts[0].coverage = { eventKeys: ["park", "PRIVATE_DANGLING"] };
    const code = { empty: "DAY_EMPTY_ITINERARY", hollow: "DAY_MISSING_SUBSTANCE", overlap: "DAY_TIME_OVERLAP",
      boundary: "DAY_INVALID_TIME", budget: "DAY_BUDGET_EXCEEDED", "cost-reference": "DAY_DANGLING_REF" }[failure];
    const skeleton = f.merge().skeleton;
    const input = { ...f.input, skeleton, dayNumber: 2, boundary: planDayBoundary(skeleton, 2, f.snapshot) };
    const failed = vi.fn<PlanCompletion>(async () => ({ ok: true, content: JSON.stringify(bad) }));
    await expect(generatePlanDay({ ...input, completion: failed })).rejects.toMatchObject({ code });
    expect(failed.mock.calls.map(([call]) => call.stage)).toEqual(["plan.day.2.generate", "plan.day.2.retry"]);
    const text = (await Promise.all((await fs.readdir(path.join(directory, "logs"))).map(file => fs.readFile(path.join(directory, "logs", file), "utf8")))).join("");
    expect(text).not.toMatch(/DAY_CORE_ANCHOR_SOFT_MISMATCH|PRIVATE_/);
    const recovered = vi.fn<PlanCompletion>(async call => ({ ok: true, content: JSON.stringify(call.stage?.endsWith("retry") ? f.days[1] : bad) }));
    expect((await generatePlanDay({ ...input, completion: recovered })).attempts).toBe(2);
    expect(recovered).toHaveBeenCalledTimes(2);
  });

  it.each([2, 3])("runs %i days with up to three active calls and deterministic merge despite reversed completion", async days => {
    const f = fixture(days); const calls: string[] = [], ended: string[] = []; let active = 0, peak = 0;
    const completion: PlanCompletion = async call => {
      calls.push(call.stage!); peak = Math.max(peak, ++active);
      const day = Number(call.stage?.match(/day\.(\d+)/)?.[1]);
      await new Promise(resolve => setTimeout(resolve, day === 1 ? 35 : 1));
      const result = await f.completion(call); ended.push(call.stage!); active--;
      return { ...result, diagnostics: { ...newAIDiagnostics(call.stage), elapsedMs: day ? day * 111 : 99, lastTextMs: day ? day * 100 : 90 } };
    };
    const result = await generateStagedPlan({ ...f.input, completion });
    expect(calls).toHaveLength(days + 1); expect(peak).toBe(Math.min(3, days));
    expect(ended.indexOf("plan.day.2.generate")).toBeLessThan(ended.indexOf("plan.day.1.generate"));
    expect(result.plan.events.map(e => e.dayNumber)).toEqual([...result.plan.events.map(e => e.dayNumber)].sort());
    expect(result.plan.events.filter(e => e.type === "activity").map(e => e.id)).toEqual(Array.from({ length: days }, (_, i) => `v3.r7.d0${i + 1}.e02`));
    expect(result.validation.errors).toEqual([]);
    expect(result.plan.events.some(e => e.note?.includes(syntheticNote))).toBe(true);
    const logText = (await Promise.all((await fs.readdir(path.join(directory, "logs"))).map(file => fs.readFile(path.join(directory, "logs", file), "utf8")))).join("");
    const rows = logText.trim().split("\n").map(line => JSON.parse(line));
    for (let day = 1; day <= days; day++) {
      const row = rows.find(row => row.stage === `plan.day.${day}.validate` && row.level === "success");
      expect(row).toMatchObject({ dayNumber: day, dayAttempt: 1, completionElapsedMs: null, lastTextMs: null, ttfbMs: null });
    }
    expect(new Set(rows.filter(row => /plan.day.\d+.validate/.test(row.stage)).map(row => row.spanId)).size).toBe(days);
    for (const row of rows) expect(runtimeStageLabel(row.stage)).not.toBe("其他操作");
    expect(rows.find(row => row.stage === "plan.merge" && row.level === "success")).toMatchObject({ completionElapsedMs: null, lastTextMs: null });
  });

  it.each(["timeout", "syntax", "business", "truncated", "network"])("recovers only day two for %s and shares its allowance", async failure => {
    const f = fixture(); const calls: string[] = []; let active = 0, peak = 0;
    const completion: PlanCompletion = async call => {
      calls.push(call.stage!); peak = Math.max(peak, ++active);
      try {
        if (call.stage === "plan.day.2.generate") {
          if (failure === "timeout" || failure === "network") return { ok: false, category: failure, message: "synthetic failure" };
          if (failure === "syntax") return { ok: true, content: JSON.stringify(f.days[1]).replace('"events":', '"events" BROKEN ') };
          if (failure === "truncated") return { ok: true, content: '{"events":[{"key":"park"}' };
          return { ok: true, content: JSON.stringify({ events: [], pendingItems: [] }) };
        }
        return await f.completion(call);
      } finally { active--; }
    };
    const result = await generateStagedPlan({ ...f.input, completion });
    expect(result.validation.errors).toEqual([]); expect(peak).toBeLessThanOrEqual(3);
    expect(calls).toHaveLength(5);
    expect(calls.filter(s => s.startsWith("plan.day.1"))).toHaveLength(1);
    expect(calls.filter(s => s.startsWith("plan.day.3"))).toHaveLength(1);
    expect(calls).toContain(`plan.day.2.${failure === "syntax" ? "json_repair" : "retry"}`);
  });

  it.each(["syntax", "business", "timeout"])("allows just one skeleton recovery for %s", async failure => {
    const f = fixture(2); const calls: string[] = [];
    const completion: PlanCompletion = async call => {
      calls.push(call.stage!);
      if (call.stage === "plan.skeleton.generate") {
        if (failure === "timeout") return { ok: false, category: "timeout", message: "synthetic" };
        return { ok: true, content: failure === "syntax" ? JSON.stringify(f.skeleton).replace('"stays":', '"stays" BROKEN ') : JSON.stringify({ ...f.skeleton, stays: [] }) };
      }
      return f.completion(call);
    };
    await generateStagedPlan({ ...f.input, completion });
    expect(calls.slice(0, 2)).toEqual(["plan.skeleton.generate", `plan.skeleton.${failure === "syntax" ? "json_repair" : "retry"}`]);
    const failed = vi.fn<PlanCompletion>(async () => ({ ok: true, content: "not-json" }));
    await expect(generateStagedPlan({ ...f.input, completion: failed })).rejects.toThrow();
    expect(failed).toHaveBeenCalledTimes(2);
  });

  it("never spends a third call after JSON repair still violates business constraints", async () => {
    const f = fixture(2); const calls: string[] = [];
    const completion: PlanCompletion = async call => {
      calls.push(call.stage!);
      if (call.stage === "plan.day.2.generate") return { ok: true, content: '{"events" BAD []}' };
      if (call.stage === "plan.day.2.json_repair") return { ok: true, content: '{"events":[]}' };
      return f.completion(call);
    };
    await expect(generateStagedPlan({ ...f.input, completion })).rejects.toThrow();
    expect(calls.filter(s => s.startsWith("plan.day.2"))).toHaveLength(2);
  });

  it("repairs deterministic formatting in code without an extra model call", async () => {
    const f = fixture(2), completion = vi.fn<PlanCompletion>(async call => {
      const response = await f.completion(call);
      if (!response.ok) return response;
      return { ...response, content: `\`\`\`json\n${response.content.slice(0, -1)},}\n\`\`\`` };
    });
    await generateStagedPlan({ ...f.input, completion });
    expect(completion).toHaveBeenCalledTimes(3);
  });

  it("rejects a JSON repair that changes times or routes", async () => {
    const f = fixture(2); const calls: string[] = [];
    const completion: PlanCompletion = async call => {
      calls.push(call.stage!);
      if (call.stage === "plan.day.2.generate") return { ok: true, content: JSON.stringify(f.days[1]).replace('"events":', '"events" BROKEN ') };
      if (call.stage === "plan.day.2.json_repair") {
        const changed = structuredClone(f.days[1]); changed.events[1].startTime = "10:30";
        return { ok: true, content: JSON.stringify(changed) };
      }
      return f.completion(call);
    };
    await expect(generateStagedPlan({ ...f.input, completion })).rejects.toThrow(/改动了内容/);
    expect(calls.filter(s => s.startsWith("plan.day.2"))).toHaveLength(2);
  });

  it("cancels both other active days after authentication failure in a three-day batch", async () => {
    const f = fixture(3); const calls: string[] = []; const siblings: AbortSignal[] = [];
    const completion: PlanCompletion = async call => {
      calls.push(call.stage!);
      if (call.stage === "plan.day.1.generate") return { ok: false, category: "auth", message: "invalid key" };
      if (["plan.day.2.generate", "plan.day.3.generate"].includes(call.stage!)) { siblings.push(call.signal!); return new Promise(() => {}); }
      return f.completion(call);
    };
    await expect(generateStagedPlan({ ...f.input, completion })).rejects.toMatchObject({ category: "auth" });
    expect(calls).toContain("plan.day.3.generate"); expect(siblings).toHaveLength(2); expect(siblings.every(signal => signal.aborted)).toBe(true);
    expect(calls.some(s => s.endsWith("retry"))).toBe(false);
  });

  it("cancels three hung injected calls promptly without dispatching day four", async () => {
    const f = fixture(4); const controller = new AbortController(); const calls: string[] = [];
    const completion: PlanCompletion = async call => {
      calls.push(call.stage!);
      if (call.stage?.startsWith("plan.day")) return new Promise(() => {});
      return f.completion(call);
    };
    const promise = generateStagedPlan({ ...f.input, completion, signal: controller.signal });
    const rejection = expect(promise).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(calls).toContain("plan.day.3.generate"));
    controller.abort(); await rejection;
    expect(calls).not.toContain("plan.day.4.generate");
    // Queue cancellation may settle before the workers finish their log writes.
    // Keep the isolated directory alive until both terminal records are flushed.
    await vi.waitFor(async () => {
      const text = (await Promise.all((await fs.readdir(path.join(directory, "logs")))
        .map(file => fs.readFile(path.join(directory, "logs", file), "utf8")))).join("");
      expect(text.trim().split("\n").map(line => JSON.parse(line)).filter(row => row.terminationReason === "aborted")).toHaveLength(3);
    });
  });

  it("enforces a total queue deadline even when workers ignore their signal", async () => {
    vi.useFakeTimers(); let started = 0;
    const pending = runPlanningQueue([1, 2, 3], async () => { started++; return new Promise(() => {}); }, { deadlineAt: Date.now() + 100 });
    const rejected = expect(pending).rejects.toMatchObject({ name: "TimeoutError" });
    await vi.advanceTimersByTimeAsync(100); await rejected;
    expect(started).toBe(3); expect(vi.getTimerCount()).toBe(0);
  });

  it("expires before skeleton dispatch with no model calls", async () => {
    const f = fixture(2); const completion = vi.fn(f.completion);
    await expect(generateStagedPlan({ ...f.input, traceContext: { ...trace(), deadlineAt: Date.now() - 1 }, completion })).rejects.toMatchObject({ name: "TimeoutError" });
    expect(completion).not.toHaveBeenCalled();
  });

  it("recovers a real per-call timeout once and retains its timeout category", async () => {
    vi.useFakeTimers();
    const f = fixture(2), skeleton = f.merge().skeleton;
    const completion = vi.fn<PlanCompletion>(() => new Promise(() => {}));
    const pending = generatePlanDay({ ...f.input, skeleton, dayNumber: 2, boundary: planDayBoundary(skeleton, 2, f.snapshot),
      traceContext: { ...trace(), deadlineAt: Date.now() + 1_000_000 }, completion });
    const rejected = expect(pending).rejects.toMatchObject({ category: "timeout" });
    await vi.waitFor(() => expect(completion).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(300_000);
    await vi.waitFor(() => expect(completion).toHaveBeenCalledTimes(2));
    await vi.advanceTimersByTimeAsync(300_000); await rejected;
    expect(completion.mock.calls.map(([call]) => call.stage)).toEqual(["plan.day.2.generate", "plan.day.2.retry"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("supports an independent day and custom model without database access", async () => {
    const f = fixture(2), merged = f.merge();
    const completion = vi.fn(f.completion);
    await generatePlanDay({ ...f.input, skeleton: merged.skeleton, dayNumber: 2, boundary: planDayBoundary(merged.skeleton, 2, f.snapshot),
      modelConfiguration: { provider: "anthropic-messages", model: "third-party-review", apiKey: "synthetic", baseUrl: "http://127.0.0.1:9" },
      existingDay: f.days[1], protectedContext: { event: "protected" }, feedback: "减少步行", completion });
    expect(completion.mock.calls[0][0]).toMatchObject({ model: "third-party-review", stage: "plan.day.2.generate" });
    expect(completion.mock.calls[0][0].userPrompt).toContain("减少步行");
  });
});

describe("frozen skeleton and strict code assembly", () => {
  it("injects dates and hard caps, rejects overspending, broken stays and facts", () => {
    const f = fixture();
    const snapshot = { ...f.snapshot, constraints: ["总预算不超过100元"] };
    expect(() => freezePlanningSkeleton(f.skeleton, snapshot)).toThrow(/预算/);
    const broken = structuredClone(f.skeleton); broken.days[0].stay!.key = "missing";
    expect(() => freezePlanningSkeleton(broken, f.snapshot)).toThrow(/引用/);
    expect(Object.isFrozen(f.merge().skeleton.days[0])).toBe(true);
    const overlap = structuredClone(f.skeleton); overlap.transportAnchors[0].endTime = "21:00";
    expect(() => freezePlanningSkeleton(overlap, f.snapshot)).toThrow(/重叠|边界/);
  });

  it("keeps nightly bills independent and explicit whole-stay bills cover every night exactly once", () => {
    const f = fixture();
    const nightly = finalizeStagedPlan(f.merge()).plan;
    const nightlyCosts = structuredGeneratedCosts(nightly.events, f.snapshot).filter(c => c.category === "accommodation");
    expect(nightlyCosts).toHaveLength(2);
    expect(new Set(nightlyCosts.map(c => c.generation!.input.coverage.id)).size).toBe(2);
    expect(nightlyCosts.map(c => c.generation!.input.coverage.eventIds.length)).toEqual([1, 1]);
    Object.assign(f.skeleton.stays[0], { billing: "whole_stay" });
    const whole = finalizeStagedPlan(f.merge()).plan;
    const wholeCosts = structuredGeneratedCosts(whole.events, f.snapshot).filter(c => c.category === "accommodation");
    expect(wholeCosts).toHaveLength(1); expect(wholeCosts[0].generation!.input.coverage.eventIds).toHaveLength(2);
    expect(calculateBudgetSummary(wholeCosts, f.snapshot).totalMaxCents).toBe(calculateBudgetSummary(nightlyCosts, f.snapshot).totalMaxCents);
    for (const event of whole.events) {
      expect(event.id.length).toBeLessThanOrEqual(80); expect(event.accommodationSelection).toBeUndefined(); expect(event.placeId).toBeUndefined();
      expect(event.status).toBe("suggested"); expect(event.coordinateSystem).toBe("WGS84");
      for (const cost of event.generatedCosts!) { expect(cost.id.length).toBeLessThanOrEqual(80); expect(cost.coverage.id.length).toBeLessThanOrEqual(120); }
    }
  });

  it("preserves confirmed event and leg IDs, even at maximum existing length", () => {
    const f = fixture(2); const eventId = "f".repeat(80);
    f.snapshot.factVersion = 1;
    f.snapshot.timeFacts = [makeTimeFact({ role: "transport_departure", date: f.snapshot.startDate, time: "06:30", precision: "exact", direction: "outbound", legId: "confirmed-leg", eventId, origin: null, destination: null, quote: "确认06:30出发" })];
    const { plan } = finalizeStagedPlan(f.merge());
    const event = plan.events.find(e => e.type === "departure_transport")!;
    expect(event.id).toBe(eventId); expect(event.transportLegId).toBe("confirmed-leg");
    expect(event.generatedCosts![0].id.length).toBeLessThanOrEqual(80);
    expect(structuredGeneratedCosts(plan.events, f.snapshot).every(cost => cost.id.length <= 80)).toBe(true);
    f.skeleton.transportAnchors[0].startTime = "06:40";
    expect(() => f.merge()).toThrow(/明确时刻/);
  });

  it("rejects duplicate local keys and dangling coverage before tolerant normalization", () => {
    const f = fixture(); f.days[1].events[0].key = "park";
    expect(() => mergeGeneratedPlanDays(f.merge())).toThrow(/key 重复/);
    f.days[1].events[0].key = "breakfast";
    f.days[1].events[0].generatedCosts[0].coverage = { eventKeys: ["breakfast", "missing"] };
    expect(() => finalizeStagedPlan(f.merge())).toThrow(/不存在/);
  });

  it("keeps different movements and charges separate, including two transfers on the same day", () => {
    const f = fixture(2);
    f.days[0].events.push(compactEvent("taxi1", "local_transport", "14:00", "14:20"), compactEvent("taxi2", "local_transport", "15:00", "15:20"));
    const { plan } = finalizeStagedPlan(f.merge());
    const transport = plan.events.filter(e => e.type.endsWith("transport"));
    expect(new Set(transport.map(e => e.transportLegId)).size).toBe(4);
    expect(new Set(transport.map(e => e.generatedCosts![0].coverage.segmentId)).size).toBe(4);
    expect(transport.every(e => e.transportLegId !== e.generatedCosts![0].coverage.segmentId)).toBe(true);
    f.days[0].events.at(-1)!.generatedCosts[0].coverage = { segmentKey: "shared" };
    f.days[0].events.at(-2)!.generatedCosts[0].coverage = { segmentKey: "shared" };
    const skeleton = f.merge().skeleton;
    expect(() => validatePlanDay(f.days[0], { skeleton, requestSnapshot: f.snapshot, dayNumber: 1, boundary: planDayBoundary(skeleton, 1, f.snapshot) })).toThrow(/不同实际交通/);
  });

  it("cannot repeat global charges through day coverage or reuse another city's stay without a transfer", () => {
    const f = fixture(3);
    f.days[0].events[0].generatedCosts[0].coverage = { eventKeys: ["breakfast", "anchor:out"] };
    expect(() => mergeGeneratedPlanDays(f.merge())).toThrow(/全局住宿或交通/);
    f.skeleton.stays.push({ ...structuredClone(f.skeleton.stays[0]), key: "second", destinationContext: { city: "岳阳", district: "岳阳楼区" } });
    f.skeleton.days[1].stay!.key = "second";
    expect(() => f.merge()).toThrow(/换城/);
  });

  it("deduplicates one explicitly shared transfer bill while preserving the model leg association", () => {
    const f = fixture(2), transfer = compactEvent("taxi", "local_transport", "09:00", "09:20");
    transfer.transportLegId = "one-actual-transfer";
    const bill = { ...compactCost("local_transport", 1500), coverage: { key: "taxi-bill", eventKeys: ["taxi", "park"] } };
    transfer.generatedCosts = [bill]; f.days[0].events[1].generatedCosts = [structuredClone(bill)];
    f.days[0].events.push(transfer);
    const { plan } = finalizeStagedPlan(f.merge());
    const costs = structuredGeneratedCosts(plan.events, f.snapshot).filter(c => c.category === "local_transport");
    expect(costs).toHaveLength(1); expect(costs[0].generation!.input.coverage.eventIds).toHaveLength(2);
    expect(plan.events.find(e => e.type === "local_transport")!.transportLegId).toBe("one-actual-transfer");
    expect(calculateBudgetSummary(costs, f.snapshot).totalMaxCents).toBe(1500);
    f.days[1].events.push({ ...structuredClone(transfer), startTime: "14:00", endTime: "14:20", generatedCosts: [compactCost("local_transport")] });
    expect(() => finalizeStagedPlan(f.merge())).toThrow(/交通关联/);
  });

  it("rejects changes to frozen anchor clocks during tolerant quality normalization", () => {
    const f = fixture(2); const input = f.merge();
    input.days[0].output.events.push(compactEvent("nearhotel", "rest", "19:30", "20:10"));
    expect(() => finalizeStagedPlan(input)).toThrow(/冻结锚点|冲突|边界/);
  });

  it("merges duplicate pending items with their earliest deadline and never truncates overflow", () => {
    const f = fixture(2); const item = { category: "reservation" as const, title: "预约公园", reason: "确认名额", requiredBefore: f.snapshot.endDate };
    f.days[0].pendingItems = [item]; f.days[1].pendingItems = [{ ...item, requiredBefore: f.snapshot.startDate }];
    expect(finalizeStagedPlan(f.merge()).plan.pendingItems).toHaveLength(1);
    expect(finalizeStagedPlan(f.merge()).plan.pendingItems[0].requiredBefore).toBe(f.snapshot.startDate);
    f.days[0].pendingItems = Array.from({ length: 13 }, (_, i) => ({ ...item, title: `预约A${i}` }));
    f.days[1].pendingItems = Array.from({ length: 12 }, (_, i) => ({ ...item, title: `预约B${i}` }));
    expect(() => mergeGeneratedPlanDays(f.merge())).toThrow(/24/);
    f.days[0].pendingItems = []; f.days[1].pendingItems = [];
    f.days[0].events = Array.from({ length: 238 }, (_, i) => ({ ...f.days[0].events[0], key: `k${i}` }));
    expect(() => mergeGeneratedPlanDays(f.merge())).toThrow(/240/);
  });

  it("checks night-train lunch on the actual arrival date and recovers just that day at merge", async () => {
    const f = fixture(3);
    Object.assign(f.skeleton.transportAnchors[0], { startTime: "20:30", endTime: "12:00", endsNextDay: true });
    delete f.skeleton.days[0].stay;
    Object.assign(f.skeleton.days[0], { coreAnchors: [], overnightTransportKey: "out" });
    f.days[0].events = [compactEvent("dinner", "meal", "18:00", "19:00")];
    f.skeleton.days[1].startTime = "12:00";
    f.days[1].events = [compactEvent("lunch", "meal", "12:30", "13:30"), compactEvent("park", "activity", "14:00", "16:00")];
    const result = finalizeStagedPlan(f.merge());
    expect(validateArrivalLunch(result.plan.events)).toEqual([]);
    expect(validateGeneratedPlan(result.plan, f.snapshot).errors).toEqual([]);
    const calls: string[] = [];
    const completion: PlanCompletion = async call => {
      calls.push(call.stage!);
      if (call.stage === "plan.day.2.generate") return { ok: true, content: JSON.stringify({ ...f.days[1], events: f.days[1].events.filter(e => e.type !== "meal") }) };
      return f.completion(call);
    };
    expect((await generateStagedPlan({ ...f.input, completion })).validation.errors).toEqual([]);
    expect(calls.filter(s => s.startsWith("plan.day.2"))).toEqual(["plan.day.2.generate", "plan.day.2.retry"]);
    expect(calls.filter(s => s.startsWith("plan.day.1"))).toHaveLength(1);
    const exhaustedCalls: string[] = [];
    const exhausted: PlanCompletion = async call => {
      exhaustedCalls.push(call.stage!);
      if (call.stage === "plan.day.2.generate") return { ok: false, category: "timeout", message: "synthetic" };
      if (call.stage === "plan.day.2.retry") return { ok: true, content: JSON.stringify({ ...f.days[1], events: f.days[1].events.filter(e => e.type !== "meal") }) };
      return f.completion(call);
    };
    await expect(generateStagedPlan({ ...f.input, completion: exhausted })).rejects.toThrow(/中午到达/);
    expect(exhaustedCalls.filter(s => s.startsWith("plan.day.2"))).toHaveLength(2);
  });

  it("enforces local event/budget limits without demanding a complete trip", () => {
    const f = fixture();
    f.snapshot.constraints.push("总预算不超过12000元");
    const skeleton = f.merge().skeleton;
    const input = { skeleton, dayNumber: 2, boundary: planDayBoundary(skeleton, 2, f.snapshot), requestSnapshot: f.snapshot };
    expect(validatePlanDay(f.days[1], input)).toEqual(f.days[1]);
    f.days[1].events[0].generatedCosts = [compactCost("meal", 999999)];
    expect(() => validatePlanDay(f.days[1], input)).toThrow(/额度/);
  });
});
