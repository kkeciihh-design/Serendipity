import { describe, expect, it } from "vitest";
import { mapMarkerPresentation } from "@/app/map/frame/map-frame";
import type { MapMarker } from "@/lib/map-link";

const marker: MapMarker = {
  placeId: "synthetic-poi", name: "合成博物馆（东门）", city: "测试城市", address: "合成地址",
  precision: "poi", coordinateSystem: "WGS84", latitude: 40.1, longitude: 113.3,
  events: [{ id: "synthetic-visit", visitNumber: 1, title: "合成参观", timeRange: "09:00–10:00" }],
};

describe("M6 screen map source presentation", () => {
  it("keeps source resolution distinct from user confirmation for both map providers", () => {
    const resolved = mapMarkerPresentation({ ...marker, confirmation: "source_resolved" });
    const confirmed = mapMarkerPresentation({ ...marker, confirmation: "user_confirmed" });
    expect(resolved.title).toContain("找到了地址，入口还要确认");
    expect(resolved.title).not.toContain("用户已确认");
    expect(confirmed.title).toContain("已确认");
    expect(confirmed.title).not.toContain("入口还要确认");
    expect(resolved.className).not.toBe(confirmed.className);
    expect(resolved.title).toContain(marker.name);
  });

  it("retains AI and area reference warnings without upgrading suggested coordinates", () => {
    const suggested = mapMarkerPresentation({ ...marker, illustrative: true, precision: "area_reference", confirmation: "user_confirmed" });
    expect(suggested.title).toContain("建议位置");
    expect(suggested.title).toContain("还没确认");
    expect(suggested.title).toContain("大致区域");
    expect(suggested.title).not.toContain("已确认");
    expect(suggested.className).toContain("serendipity-map-pin-area");
  });

  it("does not claim a missing legacy confirmation was source resolved", () => {
    const legacy = mapMarkerPresentation(marker);
    expect(legacy.title).toContain("还没确认");
    expect(legacy.title).not.toContain("找到了地址");
    expect(legacy.title).not.toContain("已确认");
  });
});
