import { expect, it } from "vitest";
import { renderGeographicMap } from "../lib/export-map";
import { renderMobileHtml } from "../lib/mobile-export";
import { renderTextExport } from "../lib/text-export";
import { renderLongImageHtml } from "../lib/long-image-html";
import { renderPdfHtml } from "../lib/pdf-html";
import { placeSchema } from "../lib/places";
import { mobileExportOptionsSchema } from "../lib/export-snapshot";
import { exportFixture } from "./helpers/export-fixtures";

it("keeps every unlocated visit in the ordered offline fallback", async () => {
  const snapshot = await exportFixture(), template = snapshot.plan.events.find(event => event.type === "activity")!;
  const names = ["湖滨酒店", "一号公园", "二号展馆", "三号茶馆", "四号桥", "五号码头", "六号花园", "湖滨酒店"];
  snapshot.plan.events = names.map((name, i) => ({ ...template, id: `visit-${i}`, dayNumber: 1, date: template.date, startTime: `${String(i + 8).padStart(2, "0")}:00`, endTime: `${String(i + 8).padStart(2, "0")}:30`, title: name, locationName: name, placeId: null, latitude: null, longitude: null }));
  snapshot.plan.places = [];
  const options = mobileExportOptionsSchema.parse({});
  const map = renderGeographicMap(snapshot, options, template.date);
  expect(map).not.toContain("<svg");
  expect(map).not.toContain("route-stop");
  expect(map).not.toContain('stroke-dasharray="8 6"');
  expect(map).not.toContain("北 ↑");
  expect(map.match(/尚无自身地理依据/g)).toHaveLength(8);
  expect(map).toContain("route-visits");
  for (let index = 0; index < names.length; index++) expect(map).toContain(`data-visit="1.${index + 1}"`);
  const html = renderMobileHtml(snapshot, options);
  const route = html.match(/<div class="day-route">(.*?)<\/div><\/div>/s)![1];
  expect(route.match(/湖滨酒店/g)).toHaveLength(2); expect(route).toContain("六号花园");
});

it("uses each public coordinate, keeps all visits, and preserves distinct branch identities", async () => {
  const snapshot = await exportFixture(), template = snapshot.plan.events.find(event => event.type === "activity")!;
  const names = ["走马古镇", "合成茶馆（东门店）", "合成茶馆（西门店）", "合成桥", "合成塔", "合成湖", "合成花园", "走马古镇"];
  snapshot.plan.events = names.map((name, index) => ({ ...template, id: `located-${index}`, dayNumber: 1, date: template.date, startTime: `${String(index + 8).padStart(2, "0")}:00`, endTime: `${String(index + 8).padStart(2, "0")}:30`, title: name, locationName: name, placeId: null, latitude: 30 + index / 100, longitude: 120 + index / 100, coordinateSystem: "WGS84" as const }));
  snapshot.plan.places = [];
  const options = mobileExportOptionsSchema.parse({});
  const before = renderGeographicMap(snapshot, options, template.date);
  expect(before.match(/class="route-stop"/g)).toHaveLength(names.length);
  expect(before.match(/data-visit=/g)).toHaveLength(names.length);
  expect(before).not.toContain("OpenStreetMap contributors");
  for (const name of names) expect(before).toContain(name);
  const positions = (html: string) => [...html.matchAll(/class="route-stop" cx="([^"]+)" cy="([^"]+)"/g)].map((match) => [Number(match[1]), Number(match[2])]);
  const original = positions(before);
  expect(original[0][0]).toBeLessThan(original[1][0]);
  expect(original[0][1]).toBeGreaterThan(original[1][1]);
  snapshot.plan.events.forEach((event, index) => { event.latitude = 30 + (names.length - 1 - index) / 100; event.longitude = 120 + (names.length - 1 - index) / 100; });
  const reversed = positions(renderGeographicMap(snapshot, options, template.date));
  expect(reversed[0][0]).toBeGreaterThan(reversed[1][0]);
  expect(reversed[0][1]).toBeLessThan(reversed[1][1]);
});

it("keeps a zero-coordinate suggestion out of the geographic export", async () => {
  const snapshot = await exportFixture();
  const event = snapshot.plan.events.find((event) => event.type === "activity")!;
  snapshot.plan.events = [{ ...event, latitude: 0, longitude: 0, placeId: null }];
  snapshot.plan.places = [];
  const map = renderGeographicMap(snapshot, mobileExportOptionsSchema.parse({}), event.date);
  expect(map).not.toContain("<svg");
  expect(map).toContain("尚无自身地理依据");
  expect(map).toContain('data-visit="1.1"');
});

it("preserves saved branch and entrance identities and the full proper name across all formats", async () => {
  const snapshot = await exportFixture(), template = snapshot.plan.events.find((event) => event.type === "activity")!;
  const names = ["走马古镇", "青禾餐馆（古城店）", "青禾餐馆（车站店）", "青禾餐馆·古城店（东门）"];
  snapshot.plan.places = names.map((name, index) => placeSchema.parse({ id: `branch-${index}`, provider: "osm", poiId: `node:${index + 1}`, name, city: "合成城", district: "", address: name, adcode: "", category: "test", coordinateSystem: "WGS84", latitude: 30 + index / 100, longitude: 120 + index / 100, retrievedAt: snapshot.generatedAt, confirmation: "source_resolved", confirmedAt: null, precision: "poi", source: "OpenStreetMap / Nominatim" }));
  snapshot.plan.events = names.map((name, index) => ({ ...template, id: `branch-event-${index}`, placeId: snapshot.plan.places[index].id, title: name, locationName: name, startTime: `${10 + index}:00`, endTime: `${10 + index}:30` }));
  const options = mobileExportOptionsSchema.parse({ dates: [template.date] });
  const map = renderGeographicMap(snapshot, options, template.date);
  expect(map.match(/class="route-stop"/g)).toHaveLength(names.length);
  expect(map.match(/data-visit=/g)).toHaveLength(names.length);
  expect(map).toContain("来源已解析，入口待核对");
  const before = JSON.stringify(snapshot);
  for (const document of [renderMobileHtml(snapshot, options), renderTextExport(snapshot, options, "plain-text"), renderTextExport(snapshot, options, "markdown"), await renderLongImageHtml(snapshot, options, { includeMap: true, includePhotos: false }), await renderPdfHtml(snapshot, options, { mode: "complete", includePhotos: false })]) {
    for (const name of names) expect(document).toContain(name);
  }
  expect(JSON.stringify(snapshot)).toBe(before);
});
