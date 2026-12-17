import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyRequestSnapshot } from "../lib/trip-request";

const stores = vi.hoisted(() => ({ access: vi.fn(), trip: vi.fn(), request: vi.fn() }));
vi.mock("../lib/page-access", () => ({ requirePageAppAccess: stores.access }));
vi.mock("../lib/trips", () => ({ getTrip: stores.trip }));
vi.mock("../lib/trip-request-service", () => ({ getTripRequestRecord: stores.request }));
import { tripPageMetadata } from "../lib/trip-page-metadata";

beforeEach(() => {
  vi.clearAllMocks();
  stores.access.mockResolvedValue(undefined);
  stores.trip.mockResolvedValue({ title: "杭州湖畔散步" });
  stores.request.mockResolvedValue({
    originalRequest: "我想去杭州玩两天。",
    confirmedRequest: { ...emptyRequestSnapshot(), destination: "杭州" },
    extractedRequest: null,
  });
});

describe("trip page title prefixes", () => {
  it("uses the detail title without a leading separator", async () => {
    expect(await tripPageMetadata("trip", "")).toEqual({ title: { absolute: "杭州湖畔散步 · 迹遇 · TraceMe" } });
    expect(stores.access).toHaveBeenCalledOnce();
    expect(stores.trip).toHaveBeenCalledWith("trip");
    expect(stores.request).toHaveBeenCalledWith("trip");
  });

  it.each(["旅行执行", "手机一页版", "文字与 Markdown", "PDF 旅行手册"])("preserves the %s subpage prefix", async (prefix) => {
    expect(await tripPageMetadata("trip", prefix)).toEqual({ title: { absolute: `${prefix} · 杭州湖畔散步 · 迹遇 · TraceMe` } });
  });

  it.each([["", "迹遇 · TraceMe"], ["旅途中", "旅途中 · 迹遇 · TraceMe"]])("formats a missing trip with prefix %s", async (prefix, title) => {
    stores.trip.mockResolvedValue(null);
    expect(await tripPageMetadata("missing", prefix)).toEqual({ title: { absolute: title } });
    expect(stores.request).not.toHaveBeenCalled();
  });
});
