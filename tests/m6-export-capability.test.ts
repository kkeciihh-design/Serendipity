import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { longImageFixture } from "./helpers/long-image-fixtures";
import { PRIVATE_ADDRESS } from "./helpers/export-fixtures";
import { mobileExportOptionsSchema, type ExportSnapshot, type MobileExportOptions } from "../lib/export-snapshot";
import { projectExportMapCapability, type ExportMapCapabilityReason } from "../lib/export-capability";
import { renderLongImageHtml } from "../lib/long-image-html";
import { renderPdfHtml } from "../lib/pdf-html";

const options = mobileExportOptionsSchema.parse({});
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-06T04:00:00.000Z")); });
afterEach(() => vi.useRealTimers());

async function documents(snapshot: ExportSnapshot, choices: MobileExportOptions = options) {
  return [
    await renderLongImageHtml(snapshot, choices, { includeMap: true, includePhotos: false }),
    await renderPdfHtml(snapshot, choices, { mode: "complete", includePhotos: false }),
  ];
}

function daySection(document: string, date: string) {
  const fragment = document.split(`<section id="day-${date}"`)[1];
  expect(fragment).toBeDefined();
  return fragment.split("</section>")[0];
}

describe("M6 offline map capability degradation", () => {
  it.each<ExportMapCapabilityReason>(["available", "disabled", "unconfirmed_provider", "invalid_coordinates", "no_public_points"])("projects %s with a bounded per-day decision", async (reason) => {
    const snapshot = await longImageFixture(), firstDate = snapshot.plan.requestSnapshot.startDate!;
    const choices = { ...options, dates: [firstDate], includeMap: reason !== "disabled" };
    if (reason === "unconfirmed_provider") snapshot.plan.places[0].provider = "amap";
    if (reason === "invalid_coordinates") snapshot.plan.places[0].longitude = 999;
    if (reason === "no_public_points") for (const event of snapshot.plan.events.filter((event) => event.date === firstDate)) event.locationName = "我家合成住宅";
    const before = JSON.stringify(snapshot);
    const capability = projectExportMapCapability(snapshot, choices);
    expect(capability).toMatchObject({ version: 1, requested: reason !== "disabled", days: [{ date: firstDate, reason, available: reason === "available" }] });
    expect(capability.days).toHaveLength(1);
    if (reason === "unconfirmed_provider" || reason === "invalid_coordinates") expect(capability.days[0].affectedPlaces).toEqual([
      { eventId: "d1-activity", placeId: snapshot.plan.places[0].id, provider: snapshot.plan.places[0].provider, name: snapshot.plan.places[0].name },
    ]);
    else expect(capability.days[0].affectedPlaces).toEqual([]);
    expect(JSON.stringify(snapshot)).toBe(before);
  });

  it("honors includeMap=false for long image and complete PDF while retaining events", async () => {
    const snapshot = await longImageFixture();
    const choices = { ...options, includeMap: false };
    for (const document of await documents(snapshot, choices)) {
      expect(document).not.toContain("<svg");
      for (const event of snapshot.plan.events) expect(document).toContain(`data-event="${event.id}"`);
      expect(document).toContain("已选择不含地图");
      expect(document).toContain('class="map map-unavailable"');
      expect(document).toContain('class="route-visits"');
    }
  });

  it.each(["amap", "invalid"] as const)("downgrades only the %s day and retains the other day's map and every event", async (problem) => {
    const snapshot = await longImageFixture();
    const firstPlace = snapshot.plan.places[0];
    if (problem === "amap") firstPlace.provider = "amap";
    else firstPlace.longitude = 999;
    const before = JSON.stringify(snapshot);
    for (const document of await documents(snapshot)) {
      const first = daySection(document, snapshot.plan.requestSnapshot.startDate!);
      const last = daySection(document, snapshot.plan.requestSnapshot.endDate!);
      expect(first).not.toContain("<svg");
      expect(first).toContain(problem === "amap" ? "离线许可尚未确认" : "保存坐标不可用");
      expect(first).toContain(firstPlace.name);
      expect(first).toContain('class="route-visits"');
      expect(last).toContain("<svg");
      for (const event of snapshot.plan.events) expect(document).toContain(`data-event="${event.id}"`);
      expect(document).toContain("全程费用：");
      expect(document).toContain("人均：");
      expect(document).toContain("未超预算");
      expect(document).toContain("行前核对与准备清单");
      expect(document).not.toContain(PRIVATE_ADDRESS);
    }
    expect(JSON.stringify(snapshot)).toBe(before);
  });

  it("ignores unselected, unreferenced and private Amap places without leaking names", async () => {
    const snapshot = await longImageFixture(), firstDate = snapshot.plan.requestSnapshot.startDate!;
    snapshot.plan.places[1].provider = "amap";
    snapshot.plan.places.push({ ...snapshot.plan.places[0], id: "unused-amap", provider: "amap", name: "未引用合成 Amap 地点" });
    const privatePlace = { ...snapshot.plan.places[0], id: "private-amap", provider: "amap" as const, name: "合成私人 Amap 住宅", address: PRIVATE_ADDRESS };
    snapshot.plan.places.push(privatePlace);
    const privateEvent = snapshot.plan.events.find((event) => event.id === "d1-rest")!;
    privateEvent.placeId = privatePlace.id; privateEvent.locationName = privatePlace.name;
    const choices = { ...options, dates: [firstDate] };
    expect(projectExportMapCapability(snapshot, choices).days).toMatchObject([{ available: true, reason: "available", affectedPlaces: [] }]);
    for (const document of await documents(snapshot, choices)) {
      expect(document).toContain("<svg");
      expect(document).not.toContain("离线许可尚未确认");
      expect(document).not.toContain(privatePlace.name);
      expect(document).not.toContain(PRIVATE_ADDRESS);
      expect(document).not.toContain("未引用合成 Amap 地点");
      expect(document).not.toContain('data-event="d2-activity"');
      expect(document).toContain(`data-event="${privateEvent.id}"`);
    }
  });

  it("retains a complete readable no-map document when every selected public place is Amap", async () => {
    const snapshot = await longImageFixture();
    for (const place of snapshot.plan.places) place.provider = "amap";
    for (const document of await documents(snapshot)) {
      expect(document).not.toContain("<svg");
      expect(document.match(/class="map map-unavailable"/g)).toHaveLength(2);
      for (const event of snapshot.plan.events) expect(document).toContain(`data-event="${event.id}"`);
      for (const place of snapshot.plan.places) expect(document).toContain(place.name);
    }
    expect(snapshot.plan.places.every((place) => place.provider === "amap")).toBe(true);
  });

  it("keeps explicit format no-map choices when the shared option defaults to true", async () => {
    const snapshot = await longImageFixture();
    expect(options.includeMap).toBe(true);
    for (const document of [
      await renderLongImageHtml(snapshot, options, { includeMap: false, includePhotos: false }),
      await renderPdfHtml(snapshot, options, { mode: "simplified", includePhotos: false }),
    ]) {
      expect(document).not.toContain("<svg");
      expect(document).toContain("已选择不含地图");
      for (const event of snapshot.plan.events) expect(document).toContain(`data-event="${event.id}"`);
    }
  });
});
