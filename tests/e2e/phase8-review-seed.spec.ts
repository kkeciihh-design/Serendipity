import fs from "node:fs/promises";
import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { controlledBasemap } from "./basemap-helpers";
import { database as db } from "./database";
import { derivePlanCosts } from "../../lib/budget";
import { placeSchema } from "../../lib/places";
import { preparePlanForStorage, validatePlan } from "../../lib/plan";
import { planFixture, requestFixture } from "../helpers/plan-fixtures";

const screenshotPath = (name: string) => test.info().outputPath("screenshots", `${name}.png`);

async function seedHangzhou(request: APIRequestContext) {
  const created = await request.post("/api/trips", { data: { originalRequest: "2027 年 1 月去杭州三天，从上海出发，沿西湖散步，尝本地菜，留半天逛老街。想要舒缓节奏，住在西湖附近。" } });
  expect(created.status()).toBe(201);
  const { trip } = await created.json();
  const snapshot = requestFixture(3, { destination: "杭州", startDate: "2027-01-05", endDate: "2027-01-07", interests: ["湖畔漫步", "历史文化", "杭帮菜"], pace: "relaxed", budgetAmountCents: 360000 });
  expect((await request.patch(`/api/trips/${trip.id}/request`, { data: { expectedRequestRevision: 1, request: snapshot } })).status()).toBe(200);
  expect((await request.post(`/api/trips/${trip.id}/request/confirm`, { data: { expectedRequestRevision: 2 } })).status()).toBe(200);

  const content = planFixture(snapshot);
  const stops = [
    { id: "phase8-shanghai", name: "上海虹桥站", city: "上海", latitude: 31.194, longitude: 121.320, events: ["departure"], title: "上海虹桥站出发" },
    { id: "phase8-breakfast", name: "知味观·湖滨店", city: "杭州", latitude: 30.256, longitude: 120.164, events: ["d1-breakfast"], title: "湖滨早点" },
    { id: "phase8-westlake", name: "柳浪闻莺", city: "杭州", latitude: 30.2387, longitude: 120.1546, events: ["d1-activity"], title: "西湖湖畔漫步" },
    { id: "phase8-lou", name: "楼外楼", city: "杭州", latitude: 30.259, longitude: 120.148, events: ["d1-lunch"], title: "杭帮菜午餐" },
    { id: "phase8-hotel1", name: "湖滨客舍", city: "杭州", latitude: 30.251, longitude: 120.162, events: ["d1-hotel"], title: "入住湖畔客舍" },
    { id: "phase8-breakfast2", name: "灵隐茶室", city: "杭州", latitude: 30.242, longitude: 120.109, events: ["d2-breakfast"], title: "灵隐附近早餐" },
    { id: "phase8-lingyin", name: "灵隐寺", city: "杭州", latitude: 30.2459, longitude: 120.1091, events: ["d2-activity"], title: "灵隐寺与飞来峰" },
    { id: "phase8-tianwaitian", name: "天外天", city: "杭州", latitude: 30.246, longitude: 120.108, events: ["d2-lunch"], title: "山间午餐" },
    { id: "phase8-longjing", name: "龙井村", city: "杭州", latitude: 30.2188, longitude: 120.102, events: ["d2-rest"], title: "茶村慢行" },
    { id: "phase8-hotel2", name: "西湖西苑", city: "杭州", latitude: 30.239, longitude: 120.108, events: ["d2-hotel"], title: "回酒店休息" },
    { id: "phase8-breakfast3", name: "吴山早市", city: "杭州", latitude: 30.232, longitude: 120.167, events: ["d3-breakfast"], title: "老城早餐" },
    { id: "phase8-hefang", name: "河坊街", city: "杭州", latitude: 30.233, longitude: 120.1684, events: ["d3-activity"], title: "河坊街与南宋御街" },
    { id: "phase8-dingsheng", name: "定胜糕铺", city: "杭州", latitude: 30.231, longitude: 120.169, events: ["d3-lunch"], title: "街巷小吃" },
  ];
  for (const stop of stops) for (const id of stop.events) {
    const event = content.events.find((item) => item.id === id)!;
    event.placeId = stop.id;
    event.locationName = stop.name;
    event.title = stop.title;
    event.note = id.includes("activity") ? "沿路慢慢逛，留一点时间看风景和街巷日常。出发前再核对开放安排。" : event.note;
  }
  const saved = preparePlanForStorage(content);
  const now = new Date().toISOString();
  const places = stops.map((stop) => placeSchema.parse({ id: stop.id, provider: "osm", poiId: `node:${stop.id.replaceAll("-", "")}`,
    name: stop.name, city: stop.city, district: "", address: `${stop.city}${stop.name}`, adcode: "", category: "tourism",
    latitude: stop.latitude, longitude: stop.longitude, coordinateSystem: "WGS84", precision: "poi", confirmation: "user_confirmed",
    confirmedAt: now, retrievedAt: now, source: "OpenStreetMap / Nominatim" }));
  const costs = derivePlanCosts(saved.events);
  const validationResults = validatePlan(saved, snapshot, costs);
  expect(validationResults.errors).toEqual([]);
  const plan = await db.planVersion.create({ data: { tripId: trip.id, versionNumber: 1, requestRevision: 2,
    requestSnapshot: JSON.stringify(snapshot), events: JSON.stringify(saved.events), costs: JSON.stringify(costs),
    places: JSON.stringify(places), pendingItems: JSON.stringify(saved.pendingItems), validationResults: JSON.stringify(validationResults) } });
  await db.trip.update({ where: { id: trip.id }, data: { currentPlanVersionId: plan.id, status: "planned" } });
  return trip.id as string;
}

async function ready(page: Page) {
  await page.evaluate(() => document.fonts.ready);
  await page.locator('[data-review-loading]:visible').first().waitFor({ state: "hidden", timeout: 30_000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const appearances = await page.locator("select:visible").evaluateAll((items) => items.map((item) => getComputedStyle(item).appearance));
  expect(appearances.every((appearance) => appearance === "none")).toBe(true);
}

test("Phase 8 杭州三日隔离样例覆盖桌面/手机旅行、执行和四种导出画面", async ({ page, request }) => {
  const tripId = await seedHangzhou(request);
  const basemap = await controlledBasemap(page);
  const output = test.info().outputPath("screenshots");
  await fs.mkdir(output, { recursive: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/trips/${tripId}`);
  await ready(page);
  await expect(page.locator('[data-review="plan-days"] button')).toHaveCount(3);
  await expect(page.getByRole("tablist", { name: "计划视图" }).getByRole("tab")).toHaveCount(4);
  await page.screenshot({ path: screenshotPath("desktop-trip-timeline"), fullPage: true });

  for (const view of ["map", "budget", "checklist"] as const) {
    const tab = page.locator(`#plan-tab-${view}`);
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(page.locator(`#plan-panel-${view}`)).toBeVisible();
    if (view === "map") {
      const map = page.frameLocator('iframe[title="行程地点地图"]');
      await expect(map.locator(".serendipity-map-pin").first()).toBeVisible();
    }
    await ready(page);
    await page.screenshot({ path: screenshotPath(`desktop-trip-${view}`), fullPage: true });
  }

  const requirementsButton = page.getByRole("button", { name: "修改需求", exact: true });
  await requirementsButton.click();
  const requestPanel = page.locator("#trip-requirements-panel");
  await expect(requestPanel).toBeVisible();
  await expect(page.locator('[data-review="refinement-dock"]')).toBeHidden();
  await expect(requestPanel.getByLabel("预算口径", { exact: true })).toBeVisible();
  await page.screenshot({ path: screenshotPath("desktop-request-edit"), fullPage: true });
  await page.getByRole("button", { name: "收起需求编辑", exact: true }).click();

  await page.locator("#plan-tab-timeline").click();
  const attraction = page.locator('[data-review="open-attraction-candidates"]').first();
  await attraction.click();
  const attractionDialog = page.locator('[data-review="attraction-candidates-dialog"]');
  await expect(attractionDialog).toBeVisible();
  await expect(attractionDialog.locator('[data-review="candidate-search-form"]')).toBeVisible();
  await expect(page.locator('[data-review="refinement-dock"]')).toBeHidden();
  await page.screenshot({ path: screenshotPath("desktop-attraction-detail"), fullPage: false });
  await attractionDialog.getByRole("button", { name: "关闭景点详情", exact: true }).click();
  await expect(page.locator('[data-review="refinement-dock"]')).toBeVisible();
  await page.locator('[data-review="open-restaurant-candidates"]').first().click();
  const restaurantDialog = page.locator('[data-review="restaurant-candidates-dialog"]');
  await expect(restaurantDialog).toBeVisible();
  await expect(restaurantDialog.locator('[data-review="candidate-search-form"]')).toBeVisible();
  await page.screenshot({ path: screenshotPath("desktop-restaurant-detail"), fullPage: false });
  await restaurantDialog.getByRole("button", { name: "关闭餐厅详情", exact: true }).click();
  await ready(page);

  for (const [route, key] of [["mobile", "mobile"], ["pdf", "pdf"], ["image", "image"], ["text", "text"]]) {
    await page.goto(`/trips/${tripId}/${route}`);
    await ready(page);
    await expect(page.getByRole("region", { name: "导出设置", exact: true })).toHaveAttribute("aria-busy", "false");
    if (route === "mobile") {
      await expect(page.locator('[data-review="mobile-export-options"]')).toHaveCount(1);
      await expect(page.locator('[data-review="mobile-export-options"][data-review-loading]')).toHaveCount(0);
      for (const hook of ["mobile-export-date", "mobile-export-privacy", "mobile-export-generate"]) await expect(page.locator(`[data-review="${hook}"]`)).toHaveCount(1);
    }
    await expect(page.getByRole("region", { name: "预览", exact: true }).getByText("成品预览", { exact: true })).toBeVisible();
    await page.screenshot({ path: screenshotPath(`desktop-export-${key}`), fullPage: true });
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/trips/${tripId}?view=timeline`);
  await ready(page);
  await expect(page.locator('[data-testid="compact-trip-header"]')).toHaveAttribute("data-compact", "false");
  const mobileFirstEvent = page.locator('[data-review="plan-day-content"] #timeline-event-trigger-departure');
  await expect(mobileFirstEvent).toBeVisible();
  const eventBox = await mobileFirstEvent.boundingBox();
  expect(eventBox!.y).toBeLessThan(844);
  await page.screenshot({ path: screenshotPath("mobile-trip-timeline"), fullPage: true });
  const mobileNav = page.getByRole("navigation", { name: "行程视图", exact: true });
  for (const [label, view] of [["地图", "map"], ["预算", "budget"], ["准备", "checklist"]]) {
    await mobileNav.getByRole("button", { name: label, exact: true }).click();
    await expect(page.locator(`#plan-panel-${view}`)).toBeVisible();
    await expect(page.locator('[data-testid="compact-trip-header"]')).toHaveAttribute("data-compact", "true");
    await ready(page);
    await page.screenshot({ path: screenshotPath(`mobile-trip-${view}`), fullPage: true });
  }
  await mobileNav.getByRole("link", { name: "导出", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/trips/${tripId}/mobile$`));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: screenshotPath("mobile-export-options"), fullPage: true });
  for (const [route, key] of [["pdf", "pdf"], ["image", "image"], ["text", "text"]]) {
    await page.goto(`/trips/${tripId}/${route}`);
    await expect(page.getByRole("region", { name: "导出设置", exact: true })).toHaveAttribute("aria-busy", "false");
    await expect(page.getByRole("region", { name: "预览", exact: true }).getByText("成品预览", { exact: true })).toBeVisible();
    await page.screenshot({ path: screenshotPath(`mobile-export-${key}`), fullPage: true });
  }
  await page.goto(`/trips/${tripId}/execute`);
  await expect(page.getByRole("button", { name: "刷新", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "用当前定位", exact: true })).toBeVisible();
  await page.screenshot({ path: screenshotPath("mobile-execution"), fullPage: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/trips/${tripId}/execute`);
  await expect(page.getByRole("button", { name: "刷新", exact: true })).toBeVisible();
  await page.screenshot({ path: screenshotPath("desktop-execution"), fullPage: true });

  // Keep the synthetic trip in this isolated database for the subsequent review exporter.
  expect(await db.trip.findUnique({ where: { id: tripId } })).not.toBeNull();
  basemap.restore();
});
