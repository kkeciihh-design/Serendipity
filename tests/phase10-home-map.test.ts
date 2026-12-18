import { describe, expect, it } from "vitest";
import candidates from "../lib/gallery-candidates.json";
import additions from "../lib/gallery-additions.json";
import { exportPreviewLabels } from "../app/components/export-preview-placeholder";
import { routeModeDisplay } from "../app/components/route-summary";
import { mapRouteSchema } from "../lib/map-link";

describe("Phase 10 destination-aware export previews", () => {
  it("uses the current destination and trip title in preview labels", () => {
    expect(exportPreviewLabels("泉州", "泉州 · 三日古城漫游")).toEqual({
      destination: "泉州", tripTitle: "泉州 · 三日古城漫游", dailyTitle: "泉州 · 每日安排",
      travelNote: "泉州 · 出行备忘", localMeal: "泉州 · 当地特色一餐",
    });
  });

  it("uses neutral copy when destination and title are unavailable", () => {
    expect(exportPreviewLabels(null, " ")).toEqual({ destination: "你的旅程", tripTitle: "你的旅程",
      dailyTitle: "你的旅程 · 每日安排", travelNote: "你的旅程 · 出行备忘", localMeal: "当地特色一餐" });
  });

  it("does not leak a placeholder title when the current destination is unknown", () => {
    expect(exportPreviewLabels(null, "下一站 · 三日轻松漫游").tripTitle).toBe("你的旅程");
  });

  it("removes the unrelated hard-coded destination, landmark and cuisine from all preview templates", async () => {
    const source = (await import("node:fs/promises")).readFile(new URL("../app/components/export-preview-placeholder.tsx", import.meta.url), "utf8");
    const text = await source;
    expect(text).not.toMatch(/杭州|西湖|杭帮菜/);
  });
});

describe("Phase 10 gallery scene descriptions", () => {
  it("keeps every candidate and addition alt concise and Chinese, without image filenames", () => {
    const photos = [...Object.values(candidates).flat(), ...additions.map(place => place.photo)];
    expect(photos.length).toBeGreaterThan(60);
    for (const photo of photos) {
      expect(photo.alt).not.toMatch(/[A-Za-z]|\.(?:jpg|jpeg|png|webp)/i);
      expect(photo.alt.length).toBeLessThanOrEqual(30);
      expect(photo.alt).toMatch(/实景|全景/);
    }
  });
});

describe("Phase 10 map-route illustration labels", () => {
  it("marks unqueried links explicitly as a pending schematic without claiming walking", () => {
    const route = mapRouteSchema.parse({ id: "illustration-a-b", fromEventId: "a", toEventId: "b", mode: "walking",
      status: "estimated", coordinateSystem: "WGS84", illustrative: true, polyline: [] });
    expect(routeModeDisplay(route)).toBe("动线示意（路线待查）");
    expect(routeModeDisplay(route)).not.toContain("步行");
    expect(routeModeDisplay({ mode: "walking" })).toBe("步行");
  });

  it("keeps the OSM timeout short and the AMap timeout unchanged", async () => {
    const source = await (await import("node:fs/promises")).readFile(new URL("../app/map/frame/map-frame.tsx", import.meta.url), "utf8");
    expect(source).toContain("timer = window.setTimeout(() => send(\"error\", slowMessage), 6000)");
    expect(source).toContain("timer = window.setTimeout(() => send(\"error\", slowMessage), 18000)");
  });
});
