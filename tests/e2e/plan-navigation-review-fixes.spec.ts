import type { APIRequestContext, Page } from "@playwright/test";
import { database as db } from "./database";
import { test, expect } from "./fixtures";
import { controlledBasemap } from "./basemap-helpers";
import { mockTimelineIntegrityAdvisories, seedTimelineIntegrityTrip } from "./timeline-integrity-helpers";

const ownedTrips: string[] = [];
const tabViews = ["timeline", "budget", "transport", "accommodation", "map", "checklist", "advisories", "replan"] as const;

test.afterAll(async () => {
  await db.trip.deleteMany({ where: { id: { in: ownedTrips } } });
});

async function seedNavigationTrip(page: Page, request: APIRequestContext) {
  const seed = await seedTimelineIntegrityTrip(request, db);
  ownedTrips.push(seed.tripId);
  await controlledBasemap(page);
  await mockTimelineIntegrityAdvisories(page, seed);
  return seed;
}

async function expectLocation(page: Page, view: string, day: number, event: string | null = null) {
  await expect.poll(() => {
    const params = new URL(page.url()).searchParams;
    return { view: params.get("view"), day: params.get("day"), event: params.get("event") };
  }).toEqual({ view, day: String(day), event });
}

test("计划视图、日期和选中日程随刷新及浏览器前后退恢复", async ({ page, request }) => {
  const seed = await seedNavigationTrip(page, request);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`/trips/${seed.tripId}?view=timeline&day=2`);
  await expect(page.getByRole("button", { name: /^第 2 天 / })).toHaveAttribute("aria-pressed", "true");
  await page.screenshot({ path: test.info().outputPath("desktop-timeline.png"), fullPage: false });

  const event = seed.events.find((item) => item.id === "integrity-d2-morning-sight")!;
  await page.locator(`#timeline-event-trigger-${event.id}`).click();
  await expectLocation(page, "timeline", 2, event.id);
  const editor = page.getByTestId("timeline-event-editor");
  await expect(editor).toBeFocused();
  await page.reload();
  await expectLocation(page, "timeline", 2, event.id);
  await expect(page.getByRole("button", { name: /^第 2 天 / })).toHaveAttribute("aria-pressed", "true");
  await expect(editor.getByRole("heading", { name: `编辑：${event.title}`, exact: true })).toBeVisible();

  await page.locator("#plan-tab-budget").click();
  await expectLocation(page, "budget", 2, event.id);
  await expect(page.locator("#plan-panel-budget")).toBeVisible();
  await page.locator("#plan-tab-accommodation").click();
  await expectLocation(page, "accommodation", 2, event.id);
  await expect(page.locator("#plan-panel-accommodation")).toBeVisible();

  await page.goBack();
  await expectLocation(page, "budget", 2, event.id);
  await expect(page.locator("#plan-tab-budget")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#plan-panel-budget")).toBeVisible();
  await page.goBack();
  await expectLocation(page, "timeline", 2, event.id);
  await expect(page.getByRole("button", { name: /^第 2 天 / })).toHaveAttribute("aria-pressed", "true");
  await expect(editor).toBeFocused();
  await page.goForward();
  await expectLocation(page, "budget", 2, event.id);
  await expect(page.locator("#plan-panel-budget")).toBeVisible();
  await page.reload();
  await expectLocation(page, "budget", 2, event.id);
  await expect(page.locator("#plan-tab-budget")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#plan-panel-budget")).toBeVisible();
});

test("住宿深链直接打开目标面板，刷新后保留关联日期和日程", async ({ page, request }) => {
  const seed = await seedNavigationTrip(page, request);
  const event = seed.events.find((item) => item.id === "integrity-d2-hotel")!;
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`/trips/${seed.tripId}?view=accommodation&day=2&event=${event.id}`);
  await expectLocation(page, "accommodation", 2, event.id);
  await expect(page.locator("#plan-tab-accommodation")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#plan-panel-accommodation")).toBeVisible();
  await expect(page.locator("#plan-panel-timeline")).toBeHidden();
  await page.reload();
  await expectLocation(page, "accommodation", 2, event.id);
  await expect(page.locator("#plan-panel-accommodation")).toBeVisible();
  await page.locator("#plan-tab-timeline").click();
  await expectLocation(page, "timeline", 2, event.id);
  await expect(page.getByRole("button", { name: /^第 2 天 / })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("timeline-event-editor").getByRole("heading", { name: `编辑：${event.title}`, exact: true })).toBeVisible();
});

test("选中日程后桌面标签页仍支持左右、Home、End，只有当前标签进入 Tab 顺序", async ({ page, request }) => {
  const seed = await seedNavigationTrip(page, request);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`/trips/${seed.tripId}?view=timeline&day=2`);
  const event = seed.events.find((item) => item.id === "integrity-d2-morning-sight")!;
  const card = page.locator(`#timeline-event-${event.id}`);
  await expect(card.getByRole("button", { name: /^行程提醒：/ })).toHaveCount(3);
  await page.locator(`#timeline-event-trigger-${event.id}`).click();
  await expect(page.getByTestId("timeline-event-editor")).toBeFocused();
  const tabs = page.getByRole("tablist", { name: "计划视图", exact: true });
  await expect(tabs.getByRole("tab")).toHaveCount(tabViews.length);

  const expectCurrentTab = async (view: typeof tabViews[number]) => {
    for (const candidate of tabViews) {
      const tab = page.locator(`#plan-tab-${candidate}`);
      await expect(tab).toHaveAttribute("aria-controls", `plan-panel-${candidate}`);
      await expect(tab).toHaveAttribute("aria-selected", candidate === view ? "true" : "false");
      await expect(tab).toHaveAttribute("tabindex", candidate === view ? "0" : "-1");
    }
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect(page.locator(`#plan-tab-${view}`)).toBeFocused();
    await expect(page.locator(`#plan-panel-${view}`)).toBeVisible();
    await expect(page.locator(`#plan-panel-${view}`)).toHaveAttribute("aria-labelledby", `plan-tab-${view}`);
    await expectLocation(page, view, 2, event.id);
  };

  await page.locator("#plan-tab-timeline").focus();
  await expectCurrentTab("timeline");
  await page.keyboard.press("ArrowRight");
  await expectCurrentTab("budget");
  await page.keyboard.press("ArrowLeft");
  await expectCurrentTab("timeline");
  await page.keyboard.press("End");
  await expectCurrentTab("replan");
  await page.keyboard.press("Home");
  await expectCurrentTab("timeline");
  await page.keyboard.press("ArrowLeft");
  await expectCurrentTab("replan");
  await page.keyboard.press("ArrowRight");
  await expectCurrentTab("timeline");
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="tablist"]')))).toBe(false);
});

test("返程深链、刷新及浏览器返回保持交通方向", async ({ page, request }) => {
  const seed = await seedNavigationTrip(page, request);
  const arrival = seed.events.find(event => event.type === "return_transport")!;
  const departure = seed.events.find(event => event.type === "departure_transport")!;
  await page.goto(`/trips/${seed.tripId}?view=transport&day=${arrival.dayNumber}&event=${arrival.id}`);
  const transport = page.getByRole("region", { name: "往返交通", exact: true });
  await expect(transport.getByRole("button", { name: "返程", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(transport.getByRole("button", { name: "返程", exact: true })).toHaveAttribute("aria-pressed", "true");
  await transport.getByRole("button", { name: "去程", exact: true }).click();
  await expectLocation(page, "transport", departure.dayNumber, departure.id);
  await page.goBack();
  await expect(transport.getByRole("button", { name: "返程", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expectLocation(page, "transport", arrival.dayNumber, arrival.id);
});

test("重新规划的未提交草稿在切换视图后保留", async ({ page, request }) => {
  const seed = await seedNavigationTrip(page, request);
  const loaded = page.waitForResponse(response => response.url().endsWith(`/api/trips/${seed.tripId}/replan`) && response.request().method() === "GET");
  await page.goto(`/trips/${seed.tripId}?view=replan`);
  expect((await loaded).status()).toBe(200);
  const reason = page.getByLabel("这次想怎么调整？", { exact: true });
  await reason.fill("明天下雨，把户外活动调整到室内，保留原返程。");
  await expect(page.getByRole("button", { name: "生成调整方案", exact: true })).toBeEnabled();
  await page.getByRole("tab", { name: "预算", exact: true }).click();
  await page.getByRole("tab", { name: "AI 重新规划", exact: true }).click();
  await expect(reason).toHaveValue("明天下雨，把户外活动调整到室内，保留原返程。");
});

test("390px 首屏可读日程，版本、快照及导出集中在底部更多", async ({ page, request }) => {
  const seed = await seedNavigationTrip(page, request);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/trips/${seed.tripId}`);
  await page.evaluate(() => document.fonts.ready);
  const navigation = page.getByRole("navigation", { name: "行程视图", exact: true });
  await expect(navigation).toBeVisible();
  await expect(navigation.getByRole("button")).toHaveCount(5);
  await expect(page.getByRole("tablist", { name: "计划视图", exact: true })).toHaveCount(0);
  await expect(page.getByRole("tablist", { name: "计划视图", exact: true, includeHidden: true })).toBeHidden();
  await expect(page.locator('[data-testid="plan-version-select"]:visible')).toHaveCount(0);
  await expect(page.getByRole("button", { name: "这一版依据的需求", exact: true })).toHaveCount(0);
  await expect(page.locator("summary:visible").filter({ hasText: "导出" })).toHaveCount(0);
  const firstCard = page.getByTestId("timeline-event-card").first();
  await expect(firstCard).toBeAttached();
  await expect.poll(() => page.evaluate(() => {
    const card = document.querySelector('[data-testid="timeline-event-card"]')?.getBoundingClientRect();
    const nav = document.querySelector('nav[aria-label="行程视图"]')?.getBoundingClientRect();
    return Boolean(card && nav && window.scrollY === 0 && card.top >= 0 && card.bottom <= nav.top);
  })).toBe(true);
  await expect(firstCard.getByRole("button", { name: /^第 1 项：/ })).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath("mobile-timeline.png"), fullPage: false });

  await navigation.getByRole("button", { name: "更多", exact: true }).click();
  const more = page.getByRole("region", { name: "更多", exact: true });
  await expect(more).toBeVisible();
  await expect(navigation.getByRole("button", { name: "更多", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(more.getByTestId("plan-version-select")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("mobile-more.png"), fullPage: false });
  const snapshot = more.getByRole("button", { name: "这一版依据的需求", exact: true });
  await expect(snapshot).toBeVisible();
  await snapshot.click();
  await expect(page.locator("#plan-request-snapshot")).toBeVisible();
  const exports = more.locator("summary").filter({ hasText: "导出" });
  await exports.click();
  await expect(more.getByRole("link", { name: "手机一页版 离线也能打开", exact: true })).toBeVisible();
  await exports.click();

  await more.getByRole("button", { name: "住宿推荐", exact: true }).click();
  await expectLocation(page, "accommodation", 1);
  await expect(page.locator("#plan-panel-accommodation")).toBeVisible();
  await expect(navigation.getByRole("button", { name: "更多", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.locator('[data-testid="plan-version-select"]:visible')).toHaveCount(0);
  await page.reload();
  await expectLocation(page, "accommodation", 1);
  await expect(page.locator("#plan-panel-accommodation")).toBeVisible();
  await expect(navigation.getByRole("button", { name: "更多", exact: true })).toHaveAttribute("aria-current", "page");
});
