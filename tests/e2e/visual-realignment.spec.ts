import type { APIRequestContext, Locator } from "@playwright/test";
import { test, expect } from "./fixtures";
import { database as db } from "./database";
import { controlledBasemap } from "./basemap-helpers";
import { selectPlanView } from "./workspace-helpers";
import { planFixture, requestFixture } from "../helpers/plan-fixtures";
import { planCostItemSchema } from "../../lib/budget";
import { preparePlanForStorage, validatePlan } from "../../lib/plan";

async function bounds(locator: Locator) {
  return locator.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
  });
}

function sameWidth(a: { left: number; right: number }, b: { left: number; right: number }) {
  expect(Math.abs(a.left - b.left)).toBeLessThanOrEqual(1);
  expect(Math.abs(a.right - b.right)).toBeLessThanOrEqual(1);
}

async function seedLayoutTrip(request: APIRequestContext) {
  const created = await request.post("/api/trips", { data: { originalRequest: "去杭州西湖慢慢走两天，核验预算、清单和地图的阅读宽度。" } });
  expect(created.status()).toBe(201);
  const { trip } = await created.json() as { trip: { id: string } };
  const snapshot = requestFixture(2, { destination: "杭州", budgetAmountCents: 350000 });
  expect((await request.patch(`/api/trips/${trip.id}/request`, { data: { expectedRequestRevision: 1, request: snapshot } })).status()).toBe(200);
  expect((await request.post(`/api/trips/${trip.id}/request/confirm`, { data: { expectedRequestRevision: 2 } })).status()).toBe(200);
  const plan = preparePlanForStorage(planFixture(snapshot));
  const costs = [planCostItemSchema.parse({ id: "layout-range", linkedEventId: "d1-activity", category: "other", currency: "CNY", unit: "one_time", unitAmountCents: 277600, unitAmountMaxCents: 310000, quantity: null, certainty: "estimated", paymentStatus: "not_paid", source: "ai_draft", eventRemoved: false, note: null })];
  const validation = validatePlan(plan, snapshot, costs);
  expect(validation.errors).toEqual([]);
  const row = await db.planVersion.create({ data: { tripId: trip.id, versionNumber: 1, requestRevision: 2, requestSnapshot: JSON.stringify(snapshot), events: JSON.stringify(plan.events), costs: JSON.stringify(costs), pendingItems: JSON.stringify(plan.pendingItems), validationResults: JSON.stringify(validation) } });
  await db.trip.update({ where: { id: trip.id }, data: { currentPlanVersionId: row.id, status: "planned" } });
  return trip.id;
}

test("桌面首屏沿左侧编排并留出右侧风景，窄屏沿左侧编排且铭牌不被遮挡", async ({ page }) => {
  await page.goto("/?gallery=sanqingshan&rotation=off");
  for (const width of [1000, 1024, 1080, 1440, 1920]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const mode of ["实景", "素描"]) {
      await page.getByRole("button", { name: mode, exact: true }).click();
      await page.evaluate(() => document.fonts.ready);
      const title = await bounds(page.locator(".home-cover-title"));
      const composer = await bounds(page.getByTestId("hero-composer"));
      if (width >= 1024) {
        const story = await bounds(page.locator(".home-cover-story"));
        expect(Math.abs(title.left - story.left)).toBeLessThanOrEqual(1);
        expect(title.right).toBeLessThanOrEqual(story.left + 680 + 1);
        if (width >= 1024) {
          expect(Math.abs(composer.left - story.left)).toBeLessThanOrEqual(1);
          expect(composer.right).toBeLessThanOrEqual(story.left + 680 + 1);
        }
      }
      if (width < 1024) {
        const story = await bounds(page.locator(".home-cover-story"));
        await test.info().attach(`home-alignment-${width}-${mode}`, {
          body: JSON.stringify({ viewportWidth: width, clientWidth: await page.evaluate(() => document.documentElement.clientWidth), story, title, composer }),
          contentType: "application/json",
        });
        expect(Math.abs(title.left - story.left)).toBeLessThanOrEqual(1);
        expect(Math.abs(composer.left - story.left)).toBeLessThanOrEqual(1);
      }
      expect(title.bottom).toBeLessThan(composer.top);
      expect(composer.width).toBeLessThanOrEqual(680);
      const input = page.getByTestId("hero-composer").locator("textarea");
      await expect(input).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await expect(input).toHaveCSS("border-width", "0px");
      const prompts = page.getByTestId("quick-prompt");
      await expect(prompts).toHaveCount(3);
      const boxes = await Promise.all((await prompts.all()).map(bounds));
      expect(boxes.map((box) => box.top)).toEqual(boxes.map((box) => box.top).sort((a, b) => a - b));
      expect(boxes[1].top === boxes[0].top ? boxes[1].left : boxes[1].top).toBeGreaterThanOrEqual(boxes[1].top === boxes[0].top ? boxes[0].right : boxes[0].bottom);
      expect(boxes[2].top === boxes[1].top ? boxes[2].left : boxes[2].top).toBeGreaterThanOrEqual(boxes[2].top === boxes[1].top ? boxes[1].right : boxes[1].bottom);
      if (width >= 1024) expect(Math.max(...boxes.map((box) => box.right))).toBeLessThanOrEqual(composer.right);
      const showcase = await bounds(page.locator(".home-showcase"));
      for (const control of [page.getByTestId("destination-nameplate"), page.locator(".home-gallery-dock")]) {
        expect((await bounds(control)).bottom).toBeLessThanOrEqual(showcase.top);
      }
      await expect(page.locator(".home-showcase")).toHaveCSS("background-color", "rgb(247, 246, 241)");
      await expect(page.locator(".home-showcase")).toHaveCSS("background-image", "none");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      if (width === 1440) await page.screenshot({ path: test.info().outputPath(mode === "实景" ? "home-photo.png" : "home-sketch.png"), fullPage: false });
    }
  }
});

test("深色旅行横幅铺满摄影，标题无白框、操作胶囊克制，收藏数量保持行内比例", async ({ page, request }) => {
  const tripId = await seedLayoutTrip(request);
  try {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.goto(`/trips/${tripId}`);
      const header = page.getByTestId("compact-trip-header");
      const media = header.locator('[class*="compactCoverMedia"]');
      await expect(media).toBeVisible();
      await expect(media).toHaveCSS("opacity", "1");
      sameWidth(await bounds(header), await bounds(media));
      await expect(header.locator("h1")).toHaveCSS("color", "rgb(247, 246, 241)");
      await expect(header.locator('[class*="compactCopy"]')).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      const action = await bounds(header.getByRole("button", { name: "调整需求", exact: true }));
      expect(action.height).toBeGreaterThanOrEqual(width < 640 ? 36 : 40);
      expect(action.height).toBeLessThanOrEqual(48);
      expect(action.width).toBeLessThan(260);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.goto("/trips");
      const count = page.getByTestId("trip-collection-count");
      await expect(count).toHaveCSS("font-size", "13px");
      expect((await bounds(count)).height).toBeLessThan(28);
      await expect(page.locator('[class*="cardBottom"]').first()).toHaveCSS("background-color", "rgb(255, 255, 255)");
    }
  } finally {
    await request.delete(`/api/trips/${tripId}`);
  }
});

test("顶部横向导航释放整行宽度，预算不拆金额、清单有阅读空间、地图地点卡落在全宽下方", async ({ page, request }) => {
  const tripId = await seedLayoutTrip(request);
  try {
    await controlledBasemap(page);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/?rotation=off");
    const homeContainer = page.getByTestId("home-gallery").locator(".home-navigation");
    await expect(homeContainer).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const home = await bounds(homeContainer);
    await page.goto(`/trips/${tripId}`);
    await page.evaluate(() => document.fonts.ready);
    const workspace = page.locator("#plan-views");
    const tabs = page.getByRole("tablist", { name: "计划视图", exact: true });
    await expect(tabs).toHaveAttribute("aria-orientation", "horizontal");
    const tabBoxes = await Promise.all((await tabs.getByRole("tab").all()).map(bounds));
    expect(Math.max(...tabBoxes.map((box) => box.top)) - Math.min(...tabBoxes.map((box) => box.top))).toBeLessThanOrEqual(1);
    expect((await bounds(page.locator("#plan-tools"))).bottom).toBeLessThanOrEqual((await bounds(tabs)).top);
    const workspaceBounds = await bounds(workspace);
    expect(workspaceBounds.width).toBe(home.width);
    expect(workspaceBounds.left).toBe(home.left);
    expect(workspaceBounds.right).toBe(home.right);

    await selectPlanView(page, "budget");
    sameWidth(await bounds(workspace), await bounds(page.locator("#plan-panel-budget")));
    const summary = page.locator('section[aria-labelledby="plan-budget-summary-title"]');
    const detail = page.locator('section[aria-labelledby="plan-budget-items-title"]');
    expect((await bounds(summary)).width).toBeGreaterThan(470);
    expect((await bounds(detail)).width).toBeGreaterThan(670);
    const amount = summary.locator("p").first();
    await expect(amount).toContainText("2776–3100 元");
    await expect(amount).toContainText("（区间）");
    const amountParts = await Promise.all((await amount.locator("span").all()).map(bounds));
    expect(Math.abs(amountParts[0].bottom - amountParts[1].bottom)).toBeLessThan(10);
    expect(amountParts[1].left).toBeGreaterThanOrEqual(amountParts[0].right);
    const categories = page.locator('section[aria-labelledby="plan-budget-categories-title"] dl > div');
    expect(Math.abs((await bounds(categories.nth(0))).top - (await bounds(categories.nth(1))).top)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: test.info().outputPath("budget.png"), fullPage: true });

    await selectPlanView(page, "checklist");
    const checklist = page.getByRole("region", { name: "出发前准备清单", exact: true });
    await expect(checklist.getByLabel("只看待准备", { exact: true })).toBeVisible();
    sameWidth(await bounds(workspace), await bounds(checklist));
    const groups = checklist.locator("section");
    await expect(groups).toHaveCount(4);
    for (const group of await groups.all()) {
      await expect(group).toHaveCSS("border-width", "0px");
      for (const item of await group.locator("li").all()) expect((await bounds(item)).width).toBeGreaterThan(350);
    }
    await page.screenshot({ path: test.info().outputPath("checklist.png"), fullPage: true });
    await page.setViewportSize({ width: 1100, height: 1000 });
    expect(Math.abs((await bounds(groups.nth(0))).left - (await bounds(groups.nth(1))).left)).toBeLessThanOrEqual(1);
    expect((await bounds(groups.nth(0))).width).toBeGreaterThan(600);

    await page.setViewportSize({ width: 1440, height: 1000 });
    await selectPlanView(page, "map");
    const locations = page.getByRole("list", { name: "当日活动地点", exact: true });
    await expect(locations).toBeVisible();
    sameWidth(await bounds(workspace), await bounds(page.getByRole("region", { name: "当天地点", exact: true })));
    expect((await bounds(locations)).top).toBeGreaterThanOrEqual((await bounds(page.getByRole("region", { name: "当天路线", exact: true }))).bottom);
    const stops = locations.locator(":scope > li");
    expect(await stops.count()).toBeGreaterThan(2);
    const first = await bounds(stops.nth(0)), second = await bounds(stops.nth(1));
    expect(Math.abs(first.top - second.top)).toBeLessThanOrEqual(1);
    expect(second.left).toBeGreaterThan(first.right);
    const listSpacing = await locations.evaluate((list) => ({
      columnGap: Number.parseFloat(getComputedStyle(list).columnGap),
      rowMargin: Number.parseFloat(getComputedStyle(list.firstElementChild!).marginInlineStart),
      space8: Number.parseFloat(getComputedStyle(list).getPropertyValue("--space-8")),
      space2: Number.parseFloat(getComputedStyle(list).getPropertyValue("--space-2")),
    }));
    expect(listSpacing.columnGap).toBe(listSpacing.space8);
    expect(listSpacing.rowMargin).toBe(-listSpacing.space2);
    expect(first.width).toBeCloseTo(((await bounds(locations)).width - listSpacing.columnGap) / 2 - 2 * listSpacing.rowMargin, 0);
    await stops.first().getByRole("button", { name: /^定位：/ }).click();
    const editor = page.getByRole("region", { name: /^给「.+」定位$/ });
    await expect(editor).toBeVisible();
    sameWidth(await bounds(page.getByRole("region", { name: "当天路线", exact: true })), await bounds(editor));
    await expect(editor.getByLabel("城市", { exact: true })).toBeFocused();
    const map = page.getByRole("figure", { name: "杭州路线示意（不按比例）", exact: true });
    await expect(page.locator('iframe[title="行程地点地图"]')).toHaveCount(0);
    expect((await bounds(map)).right).toBeLessThanOrEqual((await bounds(editor)).left);
    await expect(map).toBeInViewport();
    await page.screenshot({ path: test.info().outputPath("map.png"), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    sameWidth(await bounds(workspace), await bounds(page.getByRole("region", { name: "当天地点", exact: true })));
    expect((await bounds(stops.first())).width).toBeCloseTo((await bounds(locations)).width + 16, 0);
    expect((await bounds(editor)).top).toBeGreaterThanOrEqual((await bounds(map)).bottom);
  } finally {
    await request.delete(`/api/trips/${tripId}`);
  }
});
