import type { APIRequestContext, Page } from "@playwright/test";
import { database as db } from "./database";
import { test, expect } from "./fixtures";
import { controlledBasemap } from "./basemap-helpers";
import { mockTimelineIntegrityAdvisories, seedTimelineIntegrityTrip } from "./timeline-integrity-helpers";

const ownedTrips: string[] = [];
const tabViews = ["timeline", "map", "budget", "checklist"] as const;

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
  await page.locator("#plan-tab-map").click();
  await expectLocation(page, "map", 2, event.id);
  await expect(page.locator("#plan-panel-map")).toBeVisible();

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
  await expectCurrentTab("map");
  await page.keyboard.press("ArrowLeft");
  await expectCurrentTab("timeline");
  await page.keyboard.press("End");
  await expectCurrentTab("checklist");
  await page.keyboard.press("Home");
  await expectCurrentTab("timeline");
  await page.keyboard.press("ArrowLeft");
  await expectCurrentTab("checklist");
  await page.keyboard.press("ArrowRight");
  await expectCurrentTab("timeline");
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="tablist"]')))).toBe(false);
});
