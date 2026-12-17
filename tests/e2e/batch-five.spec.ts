import type { APIRequestContext, Page } from "@playwright/test";
import type { AdvisoryItem } from "../../lib/advisories";
import { derivePlanCosts } from "../../lib/budget";
import { preparePlanForStorage, validatePlan } from "../../lib/plan";
import type { Place } from "../../lib/places";
import { createSignedPayload } from "../../lib/security";
import { planFixture, requestFixture } from "../helpers/plan-fixtures";
import { controlledBasemap } from "./basemap-helpers";
import { database as db } from "./database";
import { test, expect } from "./fixtures";

test.setTimeout(45_000);

const ownedTrips: string[] = [];
const tile = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");

test.afterAll(async () => {
  await db.trip.deleteMany({ where: { id: { in: ownedTrips } } });
});

async function seed(request: APIRequestContext) {
  const response = await request.post("/api/trips", { data: { originalRequest: "第5批面板减负隔离验收，非真实旅行。" } });
  expect(response.status()).toBe(201);
  const { trip } = await response.json() as { trip: { id: string } };
  ownedTrips.push(trip.id);
  const snapshot = requestFixture(2, { destination: "深圳" });
  const updated = await request.patch(`/api/trips/${trip.id}/request`, { data: { expectedRequestRevision: 1, request: snapshot } });
  expect(updated.status(), await updated.text()).toBe(200);
  expect((await request.post(`/api/trips/${trip.id}/request/confirm`, { data: { expectedRequestRevision: 2 } })).status()).toBe(200);
  const content = preparePlanForStorage(planFixture(snapshot));
  const places: Place[] = [
    { id: "museum", poiId: "node:museum", name: "Example Museum", latitude: 22.54, longitude: 114.06 },
    { id: "hotel", poiId: "node:hotel", name: "Example Hotel", latitude: 22.53, longitude: 114.11 },
  ].map((place) => ({ ...place, provider: "osm", city: "深圳市", district: "福田区", address: `深圳市${place.name}`,
    adcode: "", category: "tourism:museum", coordinateSystem: "WGS84", precision: "poi", confirmation: "user_confirmed",
    confirmedAt: new Date().toISOString(), retrievedAt: new Date().toISOString(), source: "OpenStreetMap / Nominatim" }));
  for (const event of content.events) {
    if (event.id === "d1-activity") event.placeId = "museum";
    if (["d1-breakfast", "d1-hotel", "d2-breakfast"].includes(event.id)) event.placeId = "hotel";
  }
  const costs = derivePlanCosts(content.events);
  const row = await db.planVersion.create({ data: { tripId: trip.id, versionNumber: 1, requestRevision: 2, requestSnapshot: JSON.stringify(snapshot),
    events: JSON.stringify(content.events), places: JSON.stringify(places), costs: JSON.stringify(costs), pendingItems: JSON.stringify(content.pendingItems),
    validationResults: JSON.stringify(validatePlan(content, snapshot, costs)) } });
  await db.trip.update({ where: { id: trip.id }, data: { currentPlanVersionId: row.id, status: "planned" } });
  return { ...trip, startDate: snapshot.startDate };
}

async function openMap(page: Page, id: string) {
  await page.goto(`/trips/${id}?view=map&day=1`);
  const panel = page.locator("#plan-panel-map");
  await expect(panel).toBeVisible();
  await panel.locator("iframe").scrollIntoViewIfNeeded();
  return panel;
}

test("地图全瓦片失败立即降级，设置入口和重试可用", async ({ page, request }) => {
  const trip = await seed(request);
  const basemap = await controlledBasemap(page, false);
  const panel = await openMap(page, trip.id);
  const warning = panel.getByRole("alert");
  await expect(warning).toContainText("没能加载底图", { timeout: 5000 });
  await expect(warning.getByRole("link", { name: "配置免费高德地图 Key", exact: true })).toHaveAttribute("href", "/settings#sources");
  await expect(panel.getByTestId("daily-route-diagram")).toBeVisible();
  await expect(panel.locator("[data-review-loading]")).toHaveCount(0);
  basemap.restore();
  await warning.getByRole("button", { name: "重试地图", exact: true }).click();
  await expect(panel.locator("iframe").contentFrame().locator("img.leaflet-tile-loaded").first()).toBeVisible();
  await expect(warning).toHaveCount(0);
  await expect(panel.getByTestId("daily-route-diagram")).toHaveCount(0);
});

test("少量瓦片失败保留可用底图", async ({ page, request }) => {
  const trip = await seed(request);
  await page.route("**/api/map/config", (route) => route.fulfill({ json: { provider: "osm" } }));
  let requests = 0, failures = 0;
  await page.route("https://tile.openstreetmap.org/**", (route) => {
    requests++;
    if (requests % 3 === 0) { failures++; return route.abort("failed"); }
    return route.fulfill({ contentType: "image/png", headers: { "access-control-allow-origin": "*" }, body: tile });
  });
  const panel = await openMap(page, trip.id);
  await expect(panel.locator("iframe").contentFrame().locator("img.leaflet-tile-loaded").first()).toBeVisible();
  await expect(panel.locator("[data-review-loading]")).toHaveCount(0);
  expect(failures).toBeGreaterThan(0);
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await expect(panel.getByTestId("daily-route-diagram")).toHaveCount(0);
});

test("点击地点直接以 poi 保存，公交模式只有高德查询外链", async ({ page, request }) => {
  const trip = await seed(request);
  await controlledBasemap(page);
  await page.route(`**/api/trips/${trip.id}/plans/*/places`, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const { eventId, expectedEditRevision } = route.request().postDataJSON();
    const version = Number(new URL(route.request().url()).pathname.split("/").at(-2));
    const candidate = { provider: "osm", poiId: "node:batch5", name: "深圳北站", city: "深圳市", district: "龙华区", address: "深圳市龙华区深圳北站", adcode: "",
      category: "railway:station", coordinateSystem: "WGS84", latitude: 22.609, longitude: 114.023, retrievedAt: new Date().toISOString() };
    const selectionToken = createSignedPayload({ scope: "place-selection", dataGeneration: route.request().headers()["x-data-generation"], tripId: trip.id,
      version, eventId, editRevision: expectedEditRevision, candidate, exp: Date.now() + 60000 });
    await route.fulfill({ json: { candidates: [{ ...candidate, selectionToken }] } });
  });
  const panel = await openMap(page, trip.id);
  await panel.getByRole("button", { name: "定位：Example Museum", exact: true }).click();
  await panel.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(panel.getByLabel("精确程度", { exact: true })).toHaveCount(0);
  const saved = page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().endsWith("/places"));
  await panel.getByRole("list", { name: "搜索结果", exact: true }).getByRole("button", { name: /深圳北站.*选这个地点/ }).click();
  const result = await saved;
  expect(result.status()).toBe(200);
  expect(result.request().postDataJSON().precision).toBe("poi");
  const payload = await result.json();
  const event = payload.plan.events.find((item: { id: string }) => item.id === "d1-activity");
  expect(payload.plan.places.find((place: Place) => place.id === event.placeId)).toMatchObject({ name: "深圳北站", precision: "poi" });
  await expect(panel.getByRole("heading", { name: "给「Example Museum」定位", exact: true })).toHaveCount(0);
  const mode = panel.getByRole("article").filter({ has: page.getByRole("heading", { name: /早餐.*→.*Example Museum/ }) }).locator('[data-review="route-mode"]');
  await mode.selectOption("public_transit");
  await expect(panel.getByRole("link", { name: "去高德查公交", exact: true }).first()).toBeVisible();
  await expect(panel.getByText("公交和地铁要在高德地图里查，查好后记在下面。", { exact: true })).toHaveCount(0);
  await expect(panel.locator("textarea")).toHaveCount(0);
});

test("预算删除独立检查面板后仍可修改金额和已付状态", async ({ page, request }) => {
  const trip = await seed(request);
  let adoptionRequests = 0;
  page.on("request", (r) => { if (r.url().includes("budget-adoption")) adoptionRequests++; });
  await page.goto(`/trips/${trip.id}?view=budget`);
  const panel = page.locator("#plan-panel-budget");
  await expect(panel.getByTestId("budget-category-bar")).toBeVisible();
  await expect(panel.locator('[data-review="budget-adoption"]')).toHaveCount(0);
  await expect(panel).not.toContainText(/你说过：|安排已删除，费用还在|已付的钱记得自己去退|最后会不会超出上限/);
  await panel.getByTestId("budget-cost-list").first().getByRole("button").first().click();
  await panel.getByLabel("单价（元）", { exact: true }).fill("36");
  await panel.getByLabel("最高（元，可选）", { exact: true }).fill("");
  await panel.locator("label").filter({ has: page.locator('input[type="radio"][value="paid"]') }).click();
  await expect(panel.getByRole("radio", { name: "已支付", exact: true })).toBeChecked();
  const saved = page.waitForResponse((r) => r.request().method() === "PATCH" && r.request().postDataJSON()?.type === "cost");
  await panel.getByRole("button", { name: "确认金额", exact: true }).click();
  expect((await saved).status()).toBe(200);
  await expect(panel.getByTestId("budget-cost-list").getByText("已支付", { exact: true }).first()).toBeVisible();
  expect(adoptionRequests).toBe(0);
});

test("行前准备顶部合并天气摘要与关键行动，保留勾选", async ({ page, request }) => {
  const trip = await seed(request);
  const advisoryDate = new Date(Date.now() + 86400_000).toISOString().slice(0, 10);
  const base: AdvisoryItem = { id: "weather", category: "weather", severity: "attention", status: "active", validity: "valid", date: advisoryDate,
    title: "小雨，18–23℃", targetName: "深圳", reason: "天气摘要：小雨，18–23℃", recommendation: "带好雨具", aiExplanation: "不应显示的AI长段落",
    eventId: "d1-activity", eventIds: ["d1-activity"], checklistItemId: null, sourceLabel: "受控验收天气", sourceUrl: null, retrievedAt: new Date().toISOString(),
    applicableFrom: null, applicableUntil: null, signature: "a".repeat(64), acknowledged: false, acknowledgedAt: null };
  await page.route(`**/api/trips/${trip.id}/advisories?*`, (route) => route.fulfill({ json: { advisories: { tripId: trip.id, planVersion: 1, editRevision: 0, revision: 0, updatedAt: null,
    aiStatus: "not_configured", weather: [], missingWeatherEventIds: [], items: [base, { ...base, id: "reservation", category: "reservation", severity: "action", title: "预约上午场次", recommendation: "请预约上午场次", reason: "不应显示的冗长解释" },
      { ...base, id: "stale", validity: "stale", title: "已过期预报" }, { ...base, id: "known", acknowledged: true, status: "known", title: "已经知道的天气" }] } } }));
  await page.goto(`/trips/${trip.id}?view=checklist`);
  const panel = page.locator("#plan-panel-checklist");
  const card = panel.locator('[data-review="preparation-advisories"]');
  await expect(card).toBeVisible();
  await expect(card).toContainText("小雨");
  await expect(card).toContainText("请预约上午场次");
  await expect(card).not.toContainText(/已过期预报|已经知道的天气|不应显示|为什么提醒|AI 的补充|下雨备选/);
  await expect(panel).not.toContainText("还没有确认过的官网，直接问场馆或酒店");
  const first = panel.locator("[data-checklist-id]").getByRole("checkbox").first();
  await expect(first).toBeEnabled();
  const saved = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/checklist"));
  await first.click();
  expect((await saved).status()).toBe(200);
  await expect(first).toBeChecked();
  await page.reload();
  await expect(panel.locator("[data-checklist-id]").getByRole("checkbox").first()).toBeChecked();
});

test("旅途中按天显示超期，桌面双栏且手机无溢出", async ({ page, request }, testInfo) => {
  const trip = await seed(request);
  const serverNow = new Date(new Date(`${trip.startDate}T09:15:00+08:00`).getTime() + 20 * 86400_000).toISOString();
  await page.clock.install({ time: new Date(serverNow) });
  await page.route(`**/api/trips/${trip.id}/execution`, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), serverNow: new Date(serverNow).toISOString() } });
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`/trips/${trip.id}/execute`);
  await expect(page.getByTestId("execution-timing")).toHaveText("已过计划日期 20 天");
  await expect(page.getByPlaceholder("例如：车站进站口或酒店大堂", { exact: true })).toBeVisible();
  const current = page.getByRole("region", { name: "当前步骤", exact: true });
  const next = page.getByRole("region", { name: "接下来", exact: true });
  const here = page.getByRole("region", { name: "我在哪", exact: true });
  const left = (await current.boundingBox())!, right = (await next.boundingBox())!, location = (await here.boundingBox())!;
  expect(right.x).toBeGreaterThanOrEqual(left.x + left.width);
  expect(location.x).toBe(right.x);
  const warning = current.locator("p.text-warning");
  await expect(warning).toHaveClass(/bg-warning-bg/);
  const contrast = await warning.evaluate((element) => {
    const style = getComputedStyle(element);
    const context = document.createElement("canvas").getContext("2d")!;
    const luminance = (color: string) => {
      context.fillStyle = color; context.fillRect(0, 0, 1, 1);
      const values = [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).map((value) => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722;
    };
    const text = luminance(style.color), background = luminance(style.backgroundColor);
    return (Math.max(text, background) + 0.05) / (Math.min(text, background) + 0.05);
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
  await page.screenshot({ path: testInfo.outputPath("execution-desktop.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect((await next.boundingBox())!.y).toBeGreaterThan((await current.boundingBox())!.y);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("execution-mobile.png"), fullPage: true });
});
