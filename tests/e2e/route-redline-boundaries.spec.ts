import { database as db } from "./database";
import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures";
import { derivePlanCosts } from "../../lib/budget";
import { preparePlanForStorage } from "../../lib/plan";
import { placeSchema } from "../../lib/places";
import { manualReferenceRoute } from "../../lib/routes";
import { planFixture, requestFixture } from "../helpers/plan-fixtures";
import { ticketFixture } from "../helpers/ticket-fixtures";

const seeded: string[] = [];
test.afterAll(async () => { await db.trip.deleteMany({ where: { id: { in: seeded } } }); });

async function seed(request: APIRequestContext, lateDeparture: boolean) {
  const created = await request.post("/api/trips", { data: { originalRequest: "隔离修复回归：城际后段与准备事项红线" } });
  expect(created.status()).toBe(201);
  const { trip } = await created.json(); seeded.push(trip.id);
  const snapshot = requestFixture();
  expect((await request.patch(`/api/trips/${trip.id}/request`, { data: { expectedRequestRevision: 1, request: snapshot } })).status()).toBe(200);
  expect((await request.post(`/api/trips/${trip.id}/request/confirm`, { data: { expectedRequestRevision: 2 } })).status()).toBe(200);
  const content = planFixture(snapshot);
  for (const event of content.events) {
    if (event.id === "departure") { event.locationName = "深圳北站"; event.placeId = "departure-place"; }
    if (event.id === "d1-activity") { event.locationName = "长沙博物馆"; event.placeId = "arrival-activity"; }
    if (lateDeparture && event.id === "d1-activity") { event.startTime = "15:00"; event.endTime = "16:00"; }
    if (lateDeparture && event.id === "d1-breakfast") { event.startTime = "07:00"; event.endTime = "07:30"; }
    if (lateDeparture && event.id === "d1-preparation") { event.startTime = "08:00"; event.endTime = "08:30"; }
  }
  const places = [["departure-place", "深圳北站"], ["arrival-activity", "长沙博物馆"]].map(([id, name], index) => placeSchema.parse({
    id, name, provider: "osm", poiId: `node:${index}`, city: index ? "长沙" : "深圳", district: "", address: "合成地点", adcode: "", category: "",
    coordinateSystem: "WGS84", longitude: 113 + index, latitude: 23 + index, precision: "poi", confirmation: "user_confirmed",
    confirmedAt: new Date().toISOString(), retrievedAt: new Date().toISOString(), source: "OpenStreetMap / Nominatim",
  }));
  const normalized = preparePlanForStorage(content);
  const row = await db.planVersion.create({ data: { tripId: trip.id, versionNumber: 1, requestRevision: 2, requestSnapshot: JSON.stringify(snapshot),
    events: JSON.stringify(normalized.events), costs: JSON.stringify(derivePlanCosts(normalized.events)), places: JSON.stringify(places),
    pendingItems: JSON.stringify(normalized.pendingItems), validationResults: JSON.stringify({ status: "valid", errors: [], warnings: [] }) } });
  await db.trip.update({ where: { id: trip.id }, data: { currentPlanVersionId: row.id, status: "planned" } });
  const saved = await request.post(`/api/trips/${trip.id}/plans/1/tickets`, { data: { action: "activate", acknowledged: true,
    ticket: ticketFixture(snapshot.startDate!, { fromName: "深圳北站", accessMode: "walking", accessDurationMinutes: 55, bufferMinutes: 10,
      ...(lateDeparture ? { departureTime: "10:35", arrivalTime: "11:35" } : {}) }) } });
  expect(saved.status(), await saved.text()).toBe(200);
  return { id: trip.id as string, date: snapshot.startDate!, plan: (await saved.json()).plan };
}

test("preparation edits reveal redline conflicts after save and refresh while the old version keeps its earlier end", async ({ page, request }) => {
  const trip = await seed(request, true);
  await page.goto(`/trips/${trip.id}`);
  const redline = page.getByRole("region", { name: "出门时间", exact: true });
  await page.getByRole("tab", { name: "门到门交通", exact: true }).click();
  await expect(redline.getByText(/^最晚 .*08:55 出门$/)).toBeVisible();
  await page.getByRole("tab", { name: "每日行程", exact: true }).click();
  await page.getByRole("button", { name: /^第 \d+ 项：出行准备$/ }).click();
  await page.getByLabel("时长（分钟）", { exact: true }).fill("70");
  await page.getByRole("button", { name: "保存修改", exact: true }).click();
  await expect(redline.getByRole("article")).toBeVisible();
  await page.getByRole("tab", { name: "门到门交通", exact: true }).click();
  await expect(redline.getByText(/上一项结束于 .*09:10.*晚于建议出发/)).toBeVisible();
  await page.reload();
  await expect(redline.getByText(/上一项结束于 .*09:10.*晚于建议出发/)).toBeVisible();
  await expect(redline.locator("article > div.min-w-0 > span").filter({ hasText: /^待确认$/ })).toBeVisible();
  await page.goto(`/trips/${trip.id}?planVersion=2&view=transport`);
  await expect(redline.getByText(/^最晚 .*08:55 出门$/)).toBeVisible();
  await expect(redline.getByText(/上一项结束于 .*09:10/)).toHaveCount(0);
});

test("wrong-station outgoing routes are unavailable in the UI and API, and old geometry stays hidden", async ({ page, request }) => {
  const trip = await seed(request, false);
  const manual = { fromEventId: "departure", toEventId: "d1-activity", departureTime: "07:30", manualReference: {
    availability: "available" as const, instructions: "旧版错站人工参考", durationMinutes: 20, fareCents: 600,
    sourceName: "合成输入", sourceUrl: null, checkedAt: new Date().toISOString(), acknowledged: true as const,
  } };
  const route = { ...manualReferenceRoute({ tripId: trip.id, date: trip.date, edit: manual }),
    mode: "walking", status: "verified", manualReference: undefined, polyline: [{ longitude: 113, latitude: 23 }, { longitude: 114, latitude: 24 }] };
  await db.planVersion.update({ where: { id: trip.plan.id }, data: { routeLegs: JSON.stringify([route]) } });
  await page.route("https://tile.openstreetmap.org/**", (request) => request.fulfill({ contentType: "image/png",
    body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64") }));
  await page.goto(`/trips/${trip.id}`);
  await page.getByRole("tab", { name: "地图", exact: true }).click();
  const cityRoutes = page.getByRole("region", { name: "城市路线", exact: true });
  await expect(cityRoutes.getByText(/主交通的地图地点是出发站/)).toBeVisible();
  const invalidOrigin = cityRoutes.getByRole("article").filter({ hasText: "主交通的地图地点是出发站" });
  await expect(invalidOrigin.getByRole("button", { name: "查询并保存" })).toHaveCount(0);
  await expect(invalidOrigin.getByRole("link", { name: "在高德查看公交路线" })).toHaveCount(0);
  const mapRegion = page.getByRole("region", { name: "地图定位", exact: true });
  await mapRegion.getByRole("heading", { name: "行程地点", exact: true }).scrollIntoViewIfNeeded();
  const frame = page.frameLocator('iframe[title="行程地点地图"]');
  await expect(frame.locator(".serendipity-map-pin")).toHaveCount(2);
  await expect(frame.locator('.serendipity-map-pin[title="深圳北站 · 用户已确认"]')).toHaveCount(1);
  await expect(frame.locator('.serendipity-map-pin[title="长沙博物馆 · 用户已确认"]')).toHaveCount(1);
  // Breakfast separates the two located stops, so neither a fabricated direct
  // link nor the rejected wrong-station geometry belongs on the basemap.
  await expect(frame.locator("path.leaflet-interactive[stroke-dasharray]")).toHaveCount(0);
  await expect(frame.locator("path.leaflet-interactive:not([stroke-dasharray])")).toHaveCount(0);
  await expect(mapRegion.getByText("未定位安排保留在以下顺序图中，未画在底图上。", { exact: true })).toBeVisible();
  const diagram = mapRegion.getByTestId("daily-route-diagram");
  await expect(diagram).toBeVisible();
  const diagramMarkers = diagram.getByTestId("daily-route-marker");
  const orderedLabels = ["① 出行准备", "② 深圳北站", "③ 早餐", "④ 长沙博物馆", "⑤ 午餐", "⑥ 休息", "⑦ 住宿区域"];
  await expect(diagramMarkers).toHaveCount(orderedLabels.length);
  for (const [index, label] of orderedLabels.entries()) {
    await expect(diagramMarkers.nth(index)).toHaveAttribute("aria-label", label);
  }
  for (const method of ["post", "patch"] as const) {
    const response = await request[method](`/api/trips/${trip.id}/plans/2/routes`, { data: method === "post" ? { ...manual, mode: "walking" } : manual });
    expect(response.status()).toBe(400);
    expect((await response.json()).error).toContain("出发站");
  }
  expect(await db.planVersion.count({ where: { tripId: trip.id } })).toBe(2);
  await cityRoutes.getByRole("button", { name: "核对门到门后段接驳" }).click();
  await expect(page.getByRole("tab", { name: "门到门交通", exact: true })).toHaveAttribute("aria-selected", "true");
});
