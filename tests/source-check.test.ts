import { afterEach, describe, expect, it, vi } from "vitest";
const access = vi.hoisted(() => ({ session: true, csrf: true }));
vi.mock("../lib/access", () => ({
  hasSettingsSession: () => access.session,
  hasValidCsrf: () => access.csrf,
  unauthorizedResponse: () => Response.json({ error: "请先验证个人密码。" }, { status: 401 }),
}));
import { POST } from "../app/api/settings/sources/check/route";
const request = (source: string) => new Request("http://127.0.0.1:3003/api/settings/sources/check", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ source }),
});
afterEach(() => { access.session = true; access.csrf = true; vi.unstubAllGlobals(); });
describe("built-in service connectivity checks", () => {
  it("requires both a settings session and CSRF before contacting any service", async () => {
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    access.session = false;
    expect((await POST(request("osm"))).status).toBe(401);
    access.session = true; access.csrf = false;
    expect((await POST(request("weather"))).status).toBe(401);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("accepts only the five fixed service endpoints", async () => {
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    expect((await POST(request("https://example.com"))).status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([
    ["osm", () => new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "content-type": "image/png" } })],
    ["nominatim", () => Response.json({ status: 0 })],
    ["osrm", () => Response.json({ code: "Ok" })],
    ["weather", () => Response.json({ current: { temperature_2m: 22 } })],
    ["commons", () => Response.json({ query: { general: {} } })],
  ])("%s validates the service response and returns elapsed milliseconds", async (source, response) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response()));
    const result = await POST(request(source));
    expect(result.status).toBe(200);
    const payload = await result.json();
    expect(payload.ok).toBe(true);
    expect(payload.elapsedMs).toBeGreaterThanOrEqual(0);
  });
  it("reports an invalid or unreachable response without claiming a successful check", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ code: "NoRoute" })));
    expect((await POST(request("osrm"))).status).toBe(503);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const result = await POST(request("weather"));
    expect(result.status).toBe(503);
    expect((await result.json()).ok).toBe(false);
  });
});
