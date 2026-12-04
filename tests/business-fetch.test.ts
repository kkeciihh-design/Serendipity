import { afterEach, describe, expect, it, vi } from "vitest";
import { businessFetch } from "../lib/business-fetch";
import { MAX_PLAN_GENERATION_TIMEOUT_MS, PLAN_GENERATION_REQUEST_TIMEOUT_MS, PLANNING_REQUEST_TIMEOUT_MS } from "../lib/planning-timeouts";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("planning request budgets", () => {
  it.each([["request/extract", 675_000], ["plans/generate", 1_530_000]] as const)("waits for the %s budget while respecting user cancellation", async (endpoint, budget) => {
    vi.stubGlobal("document", { querySelector: () => ({ content: "test-generation" }) });
    const fetcher = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetcher);
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const controller = new AbortController();
    await businessFetch(`/api/trips/trip-1/${endpoint}`, { method: "POST", signal: controller.signal });
    expect(timeout).toHaveBeenCalledWith(budget);
    expect(PLANNING_REQUEST_TIMEOUT_MS).toBe(675_000);
    expect(PLAN_GENERATION_REQUEST_TIMEOUT_MS).toBeGreaterThan(MAX_PLAN_GENERATION_TIMEOUT_MS);
    const init = (fetcher.mock.calls as unknown as [string, RequestInit][])[0][1];
    expect(new Headers(init.headers).get("x-data-generation")).toBe("test-generation");
    expect(init.signal?.aborted).toBe(false);
    controller.abort();
    expect(init.signal?.aborted).toBe(true);
  });

  it("applies the generation budget to Request inputs and query strings, preserving their cancellation", async () => {
    vi.stubGlobal("document", { querySelector: () => ({ content: "test-generation" }) });
    const fetcher = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetcher);
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const controller = new AbortController();
    const request = new Request("http://localhost/api/trips/trip-1/plans/generate?test=1", { signal: controller.signal });
    await businessFetch(request);
    expect(timeout).toHaveBeenCalledWith(1_530_000);
    const init = (fetcher.mock.calls as unknown as [Request, RequestInit][])[0][1];
    controller.abort();
    expect(init.signal?.aborted).toBe(true);
  });

  it("preserves the ordinary request behavior", async () => {
    vi.stubGlobal("document", { querySelector: () => ({ content: "test-generation" }) });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true })));
    const timeout = vi.spyOn(AbortSignal, "timeout");
    await businessFetch("/api/trips");
    expect(timeout).not.toHaveBeenCalled();
  });
});
