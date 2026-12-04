import { describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ extract: vi.fn() }));
vi.mock("../lib/business-route", () => ({ businessRoute: (handler: unknown) => handler }));
vi.mock("../lib/business-guard", () => ({ RestoreGuardError: class extends Error {} }));
vi.mock("../lib/access", () => ({ appWriteAccessError: () => null }));
vi.mock("../lib/requirement-extraction", () => ({ extractTripRequest: mocks.extract, TripRequestExtractionError: class extends Error {} }));
vi.mock("../lib/trip-request-service", () => ({ TripRequestConflictError: class extends Error {}, TripRequestValidationError: class extends Error {} }));
import { POST } from "../app/api/trips/[id]/request/extract/route";

describe("M1 extraction route signal contract (no HTTP server)", () => {
  it("propagates incoming request cancellation to extraction distinctly", async () => {
    const controller = new AbortController();
    const request = new Request("http://localhost/api/trips/synthetic/request/extract", { method: "POST", body: JSON.stringify({ expectedRequestRevision: 1 }), signal: controller.signal });
    mocks.extract.mockImplementationOnce(async (_id, _revision, options) => { expect(options.signal).not.toBe(request.signal); expect(options.signal.aborted).toBe(false); controller.abort(); expect(options.signal.aborted).toBe(true); options.signal.throwIfAborted(); });
    const response = await POST(request, { params: Promise.resolve({ id: "synthetic" }) });
    expect(response.headers.get("x-trace-id")).toMatch(/^[\da-f-]{36}$/i);
    expect(response.headers.get("x-operation-id")).toMatch(/^[\da-f-]{36}$/i);
    expect(response.status).toBe(499);
    expect(await response.json()).toMatchObject({ category: "aborted" });
  });
});
