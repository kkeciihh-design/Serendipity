import { describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ extract: vi.fn() }));
vi.mock("../lib/business-route", () => ({ businessRoute: (handler: unknown) => handler }));
vi.mock("../lib/business-guard", () => ({ RestoreGuardError: class extends Error {} }));
vi.mock("../lib/access", () => ({ appWriteAccessError: () => null }));
vi.mock("../lib/requirement-extraction", () => ({ extractTripRequest: mocks.extract, TripRequestExtractionError: class extends Error {} }));
vi.mock("../lib/trip-request-service", () => ({ TripRequestConflictError: class extends Error {}, TripRequestValidationError: class extends Error {} }));
import { POST } from "../app/api/trips/[id]/request/extract/route";

describe("M1 extraction route signal contract (no HTTP server)", () => {
  it("passes the incoming request signal to extraction and returns cancellation distinctly", async () => {
    const controller = new AbortController();
    const request = new Request("http://localhost/api/trips/synthetic/request/extract", { method: "POST", body: JSON.stringify({ expectedRequestRevision: 1 }), signal: controller.signal });
    mocks.extract.mockImplementationOnce(async (_id, _revision, options) => { expect(options.signal).toBe(request.signal); controller.abort(); options.signal.throwIfAborted(); });
    const response = await POST(request, { params: Promise.resolve({ id: "synthetic" }) });
    expect(response.status).toBe(499);
    expect(await response.json()).toMatchObject({ category: "aborted" });
  });
});
