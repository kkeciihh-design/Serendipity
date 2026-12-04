import { afterEach, describe, expect, it, vi } from "vitest";
import { withPlanningDeadline } from "../lib/planning-deadline";
import { getPlanGenerationTimeoutMs, MAX_PLAN_GENERATION_TIMEOUT_MS, PLAN_GENERATION_REQUEST_TIMEOUT_MS,
  PLANNING_COMPLETION_TIMEOUT_MS, PLANNING_ROUTE_TIMEOUT_MS, PLANNING_REQUEST_TIMEOUT_MS } from "../lib/planning-timeouts";
import { AI_STREAM_IDLE_TIMEOUT_MS, AI_STREAM_TTFB_TIMEOUT_MS } from "../lib/ai-transport";

// Deadline tests need neither a database nor disk logging.
vi.mock("../lib/ai-diagnostics", async importOriginal => ({
  ...await importOriginal<typeof import("../lib/ai-diagnostics")>(), logAIError: vi.fn(),
}));
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("per-day generation budgets", () => {
  it.each([[1, 780_000], [2, 780_000], [3, 1_140_000], [4, 1_140_000], [5, 1_500_000], [6, 1_500_000],
    [10, 1_500_000], [365, 1_500_000], [Number.MAX_SAFE_INTEGER, 1_500_000]])(
    "budgets %i days as %i ms", (days, expected) => expect(getPlanGenerationTimeoutMs(days)).toBe(expected));

  it.each([0, -1, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1])(
    "rejects invalid day counts %s instead of creating an unbounded timer", days => {
      expect(() => getPlanGenerationTimeoutMs(days)).toThrow(RangeError);
    });

  it("preserves model, stream and extraction budgets and gives the browser headroom", () => {
    expect(PLANNING_COMPLETION_TIMEOUT_MS).toBe(300_000);
    expect(AI_STREAM_TTFB_TIMEOUT_MS).toBe(150_000);
    expect(AI_STREAM_IDLE_TIMEOUT_MS).toBe(90_000);
    expect(PLANNING_ROUTE_TIMEOUT_MS).toBe(660_000);
    expect(PLANNING_REQUEST_TIMEOUT_MS).toBe(675_000);
    expect(MAX_PLAN_GENERATION_TIMEOUT_MS).toBe(1_500_000);
    expect(PLAN_GENERATION_REQUEST_TIMEOUT_MS).toBe(1_530_000);
  });

  it.each([
    { budget: undefined, expected: 660_000 }, { budget: {}, expected: 660_000 },
    { budget: 1234, expected: 1234 }, { budget: { days: 2 }, expected: 780_000 },
    { budget: { days: 3 }, expected: 1_140_000 }, { budget: { days: 10 }, expected: 1_500_000 },
  ])("enforces the selected route budget $expected with backward compatibility", async ({ budget, expected }) => {
    vi.useFakeTimers();
    let activeSignal: AbortSignal | undefined;
    const pending = withPlanningDeadline(new AbortController().signal, "plan.route", async (signal, operationId) => {
      activeSignal = signal;
      expect(operationId).toMatch(/^[\da-f-]{36}$/i);
      return new Promise<never>(() => {});
    }, budget);
    const rejected = expect(pending).rejects.toMatchObject({ name: "TimeoutError", timeoutSource: "route_total" });
    await vi.advanceTimersByTimeAsync(expected - 1);
    expect(activeSignal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(activeSignal?.aborted).toBe(true);
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("still respects an earlier caller cancellation with a per-day budget", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const pending = withPlanningDeadline(controller.signal, "plan.route", () => new Promise<never>(() => {}), { days: 10 });
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cleans up the larger timer when the action succeeds", async () => {
    vi.useFakeTimers();
    await expect(withPlanningDeadline(new AbortController().signal, "plan.route", async () => "done", { days: 4 })).resolves.toBe("done");
    expect(vi.getTimerCount()).toBe(0);
  });
});
