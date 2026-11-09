import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/business-route", () => ({ businessRoute: (handler: (request: Request) => Promise<Response>) => handler }));
vi.mock("../lib/access", () => ({ appWriteAccessError: () => null }));
vi.mock("../lib/business-guard", () => ({ RestoreGuardError: class extends Error {} }));
vi.mock("../lib/ticket-ocr-service", async (importOriginal) => ({
  ...await importOriginal<typeof import("../lib/ticket-ocr-service")>(),
  recognizeTicketImage: vi.fn(async () => ({ segments: [] })),
}));

import { POST } from "../app/api/ticket-import/route";
import { MAX_TICKET_IMAGE_BYTES, recognizeTicketImage } from "../lib/ticket-ocr-service";

const request = (image: string) => new Request("http://127.0.0.1:3003/api/ticket-import", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ image }),
});

beforeEach(() => vi.clearAllMocks());

describe("ticket image request decoding", () => {
  it("returns 413 for a one-byte excess before invoking OCR, even without Content-Length", async () => {
    const image = `data:image/png;base64,${Buffer.alloc(MAX_TICKET_IMAGE_BYTES + 1).toString("base64")}`;
    const response = await POST(request(image));
    expect(response.status).toBe(413);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(recognizeTicketImage).not.toHaveBeenCalled();
  });

  it("accepts the exact size limit and preserves the decoded bytes and MIME for OCR", async () => {
    const bytes = Buffer.alloc(MAX_TICKET_IMAGE_BYTES, 1);
    const response = await POST(request(`data:image/jpeg;base64,${bytes.toString("base64")}`));
    expect(response.status).toBe(200);
    expect(recognizeTicketImage).toHaveBeenCalledOnce();
    expect(vi.mocked(recognizeTicketImage).mock.calls[0][0].equals(bytes)).toBe(true);
    expect(vi.mocked(recognizeTicketImage).mock.calls[0][1]).toBe("image/jpeg");
  });

  it.each(["", "A", "AA=", "AA==junk", "AA==\n", "A=AA", "AB=="])("rejects malformed base64 %j without invoking OCR", async (encoded) => {
    expect((await POST(request(`data:image/png;base64,${encoded}`))).status).toBe(400);
    expect(recognizeTicketImage).not.toHaveBeenCalled();
  });
});
