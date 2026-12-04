import { afterEach, describe, expect, it, vi } from "vitest";
const { findMany } = vi.hoisted(() => ({ findMany: vi.fn(async () => [{ id: "b", title: "长沙 3 日游" }]) }));
vi.mock("@prisma/client", () => ({ PrismaClient: class { trip = { findMany }; } }));
vi.mock("../lib/access", () => ({ hasSettingsSession: vi.fn() }));
vi.mock("../lib/runtime-log-reader", async importOriginal => {
  const actual = await importOriginal<typeof import("../lib/runtime-log-reader")>();
  return { ...actual, readRuntimeLogs: vi.fn() };
});
import { hasSettingsSession } from "../lib/access";
import { readRuntimeLogs, RuntimeLogQueryError } from "../lib/runtime-log-reader";
import * as route from "../app/api/settings/logs/route";
afterEach(() => { vi.resetAllMocks(); findMany.mockResolvedValue([{ id: "b", title: "长沙 3 日游" }]); });
describe("settings log read-only route", () => {
  it("rejects unauthenticated access before reading any logs", async () => {
    vi.mocked(hasSettingsSession).mockReturnValue(false);
    const response = await route.GET(new Request("http://localhost/api/settings/logs"));
    expect(response.status).toBe(401); expect(readRuntimeLogs).not.toHaveBeenCalled();
    expect(findMany).not.toHaveBeenCalled();
    expect(response.headers.get("cache-control")).toContain("no-store");
  });
  it("forwards all filters, disables caching and exports no write methods", async () => {
    vi.mocked(hasSettingsSession).mockReturnValue(true);
    vi.mocked(readRuntimeLogs).mockResolvedValue({ entries: [], dates: [] } as unknown as Awaited<ReturnType<typeof readRuntimeLogs>>);
    const query = "date=2026-12-02&level=error&actor=user&traceId=a&tripId=b&q=plan&limit=10&offset=20";
    const response = await route.GET(new Request(`http://localhost/api/settings/logs?${query}`));
    expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(vi.mocked(readRuntimeLogs).mock.calls[0][0]?.toString()).toBe(query);
    expect(findMany).toHaveBeenCalledExactlyOnceWith({ select: { id: true, title: true } });
    expect(vi.mocked(readRuntimeLogs).mock.calls[0][1]).toEqual(new Map([["b", "长沙 3 日游"]]));
    expect(findMany.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(readRuntimeLogs).mock.invocationCallOrder[0]);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) expect(route).not.toHaveProperty(method);
  });
  it("returns 400 for query errors and a generic 503 for filesystem failures", async () => {
    vi.mocked(hasSettingsSession).mockReturnValue(true);
    vi.mocked(readRuntimeLogs).mockRejectedValueOnce(new RuntimeLogQueryError("日期无效"));
    const invalid = await route.GET(new Request("http://localhost/api/settings/logs?date=../secret"));
    expect(invalid.status).toBe(400); expect(await invalid.json()).toEqual({ error: "日期无效" });
    vi.mocked(readRuntimeLogs).mockRejectedValueOnce(new Error("private path or OS error"));
    const failure = await route.GET(new Request("http://localhost/api/settings/logs"));
    expect(failure.status).toBe(503); expect(JSON.stringify(await failure.json())).not.toContain("private path");
  });
  it("reports database failures without leaking diagnostics or reading logs", async () => {
    vi.mocked(hasSettingsSession).mockReturnValue(true);
    findMany.mockRejectedValueOnce(new Error("private database location"));
    const response = await route.GET(new Request("http://localhost/api/settings/logs"));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "读取运行日志失败，请稍后刷新。" });
    expect(readRuntimeLogs).not.toHaveBeenCalled();
  });
});
