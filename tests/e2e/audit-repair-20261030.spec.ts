import type { Page, APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures";
import { database as db } from "./database";
import { controlledBasemap } from "./basemap-helpers";
import { mockTimelineIntegrityAdvisories, seedTimelineIntegrityTrip } from "./timeline-integrity-helpers";
import { destinationGallery } from "../../lib/destination-gallery";

const ownedTrips: string[] = [];
test.afterAll(async () => { await db.trip.deleteMany({ where: { id: { in: ownedTrips } } }); });
async function seed(page: Page, request: APIRequestContext) {
  const trip = await seedTimelineIntegrityTrip(request, db); ownedTrips.push(trip.tripId);
  await controlledBasemap(page); await mockTimelineIntegrityAdvisories(page, trip);
  return trip;
}

test("修改需求一次打开并聚焦，标题初值与显示一致且保存反馈留在表单内", async ({ page, request }) => {
  const trip = await seed(page, request);
  await page.goto(`/trips/${trip.tripId}`);
  const requirementsToggle = page.getByRole("button", { name: "修改需求", exact: true });
  await requirementsToggle.click();
  await expect(requirementsToggle).toHaveAttribute("aria-expanded", "true");
  const requirements = page.locator("#trip-requirements-panel");
  await expect(requirements).toBeVisible();
  await expect(requirements.locator("textarea, input, select").first()).toBeFocused();
  await page.getByRole("button", { name: "收起需求编辑" }).click();
  await expect(requirements).not.toBeVisible();
  await expect(requirementsToggle).toBeFocused();
  const title = await page.locator("h1").innerText();
  await page.getByRole("button", { name: /^修改旅行标题：/ }).click();
  await expect(page.getByLabel("旅行标题", { exact: true })).toHaveValue(title!);
  await expect(page.getByLabel("旅行标题", { exact: true })).toBeFocused();
  await page.getByLabel("旅行标题", { exact: true }).fill("杭州 · 修复回归");
  await page.getByRole("button", { name: "保存标题", exact: true }).click();
  await expect(page.locator("form #trip-editor-feedback")).toHaveText("已保存");
  await expect(page.locator("h1")).toHaveText("杭州 · 修复回归");
  await expect(page).toHaveTitle(/杭州 · 修复回归/);
});

test("移除只随当前按钮提交，失败后保存备注不会继续移除", async ({ page, request }) => {
  const trip = await seed(page, request);
  const submissions: Record<string, unknown>[] = [];
  await page.route(`**/api/trips/${trip.tripId}/plans/1`, async route => {
    if (route.request().method() !== "PATCH") return route.continue();
    submissions.push(route.request().postDataJSON());
    await route.fulfill({ status: 409, json: { error: "合成回归：请求已核对，未修改计划。" } });
  });
  await page.goto(`/trips/${trip.tripId}?view=timeline&day=2&event=integrity-d2-morning-sight`);
  const editor = page.getByTestId("timeline-event-editor");
  expect(submissions).toHaveLength(0);
  await editor.getByRole("textbox", { name: "备注", exact: true }).fill("保留安排，仅修改备注");
  await editor.getByRole("button", { name: "保存修改", exact: true }).click();
  await expect.poll(() => submissions.length).toBe(1);
  expect(submissions[0].remove).toBe(false);
  await expect(editor.getByRole("button", { name: "移除安排", exact: true })).toBeEnabled();
  await editor.getByRole("button", { name: "移除安排", exact: true }).click();
  await expect.poll(() => submissions.length).toBe(2);
  expect(submissions[1].remove).toBe(true);
  await expect(editor).toContainText("合成回归：请求已核对，未修改计划。");
  await expect(editor.getByRole("button", { name: "保存修改", exact: true })).toBeEnabled();
  await editor.getByRole("button", { name: "保存修改", exact: true }).click();
  await expect.poll(() => submissions.length).toBe(3);
  expect(submissions.map(submission => submission.remove)).toEqual([false, true, false]);
  expect(await db.planVersion.count({ where: { tripId: trip.tripId } })).toBe(1);
});

test("单一删除入口在标题编辑开关前后保持原生模态、默认焦点与 Escape 焦点归还", async ({ page, request }) => {
  const trip = await seed(page, request);
  await page.goto(`/trips/${trip.tripId}`);
  for (const editing of [false, true]) {
    if (editing) await page.getByRole("button", { name: /^修改旅行标题：/ }).click();
    await expect(page.getByTestId("trip-editor-delete")).toHaveCount(0);
    const trigger = page.getByTestId("trip-detail-delete");
    await expect(trigger).toHaveCount(1);
    const more = page.getByLabel("更多旅行操作", { exact: true });
    if (!(await more.evaluate(node => node.parentElement!.hasAttribute("open")))) await more.click();
    await trigger.click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeInViewport();
    await expect(dialog.getByRole("button", { name: "保留旅行", exact: true })).toBeFocused();
    for (let i = 0; i < 5; i++) {
      await page.keyboard.press("Tab");
      expect(await dialog.evaluate(node => node.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0); await expect(trigger).toBeFocused();
  }
});

test("历史 HTML 不覆盖下一份选项且差异提示持续，生成后恢复一致", async ({ page, request }) => {
  const trip = await seed(page, request);
  const base = { format: "mobile-html", planVersion: 1, editRevision: 0, requirementUpToDate: true, requestRevision: 2, generatedAt: "2026-10-30T04:00:00Z", options: { dates: null, includeMap: true, includePrivateAddress: false, includeSeats: false, publicLandmark: "" }, filename: "test.html" };
  const files = Array.from({ length: 7 }, (_, index) => ({
    ...base, id: `history-${index}`, generatedAt: `2026-10-${30 - index}T04:00:00Z`,
  }));
  let generatedOptions: Record<string, unknown> | undefined;
  await page.route(`**/api/trips/${trip.tripId}/exports`, async route => {
    if (route.request().method() === "POST") {
      const input = route.request().postDataJSON();
      generatedOptions = input.options;
      await route.fulfill({ json: { file: { ...base, id: "new", options: input.options } } });
    } else {
      await route.fulfill({ json: { plan: { versionNumber: 1, editRevision: 0, requestRevision: 2, dates: ["2026-11-14", "2026-11-15"] }, files } });
    }
  });
  await page.route(`**/api/trips/${trip.tripId}/exports/*`, route => {
    const fileId = new URL(route.request().url()).pathname.split("/").at(-1);
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: `<!doctype html><html lang="zh-CN"><body><main>合成导出预览：${fileId}</main></body></html>` });
  });
  await page.goto(`/trips/${trip.tripId}/mobile`);
  const privacy = page.getByRole("checkbox", { name: "隐藏住址与座位号", exact: true });
  await expect(privacy).toBeChecked();
  await privacy.uncheck();
  await page.getByRole("combobox", { name: "导出日期", exact: true }).selectOption("2026-11-15");
  const history = page.getByRole("region", { name: "最近生成", exact: true });
  const historyFiles = history.getByRole("listitem").getByRole("button");
  await expect(historyFiles).toHaveCount(3);
  await expect(historyFiles.first().getByText("手机一页版", { exact: true })).toBeVisible();
  await historyFiles.last().click();
  await expect(historyFiles.last()).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("设置改过了，下面还是旧文件。点「生成手机一页版」更新。", { exact: true })).toBeVisible();
  await expect(privacy).not.toBeChecked();
  const settings = page.getByRole("region", { name: "导出设置", exact: true });
  const previewRegion = page.getByRole("region", { name: "预览", exact: true });
  const preview = previewRegion.getByTitle("手机一页版预览", { exact: true });
  await expect(preview).toHaveAttribute("srcdoc", /合成导出预览：history-2/);
  await expect(settings).toHaveAttribute("aria-busy", "false");
  await expect(page.getByRole("combobox", { name: "导出日期", exact: true })).toHaveValue("2026-11-15");
  await expect(privacy).not.toBeChecked();
  await expect(page.getByText("设置改过了，下面还是旧文件。点「生成手机一页版」更新。", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "生成手机一页版", exact: true }).click();
  await expect(page.getByText("设置改过了，下面还是旧文件。点「生成手机一页版」更新。", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "下载文件" })).toHaveAttribute("href", /\/new\?download=1$/);
  await expect(page.getByRole("link", { name: "在新标签页打开", exact: true })).toBeVisible();
  await expect(settings.getByRole("status")).toHaveText("已生成 手机一页版");
  expect(generatedOptions).toEqual({ dates: ["2026-11-15"], includeMap: true, includePrivateAddress: true, includeSeats: true, publicLandmark: "" });
  await expect(preview).toBeVisible();
  await expect(preview).toHaveAttribute("srcdoc", /合成导出预览：new/);
});

test("画廊保存中锁定编辑，停止等待后保留草稿并能读取保存结果", async ({ page }) => {
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  let writes = 0;
  await page.route("**/api/gallery/*/candidates?*", route => route.fulfill({ json: { candidates: [] } }));
  await page.route("**/api/gallery/*", async route => {
    if (route.request().method() !== "PATCH") return route.continue();
    writes++; await gate;
    await route.fulfill({ status: 500, json: { error: "合成延迟请求" } }).catch(() => {});
  });
  try {
    await page.goto("/?rotation=off");
    await page.locator('[data-review="open-studio"]').click();
    const place = destinationGallery[0];
    await page.getByRole("button", { name: `编辑风景：${place.name}`, exact: true }).click();
    const editor = page.getByRole("region", { name: `编辑风景：${place.name}`, exact: true });
    await editor.getByLabel("山势高低", { exact: true }).fill("73");
    await editor.getByRole("button", { name: "保存修改", exact: true }).click();
    await expect.poll(() => writes).toBe(1);
    await expect(editor.getByLabel("山势高低", { exact: true })).toBeDisabled();
    await expect(editor.getByRole("button", { name: "随机换个构图", exact: true })).toBeDisabled();
    await editor.getByRole("button", { name: "停止等待", exact: true }).click();
    await expect(editor.getByRole("alert")).toContainText("已停止等待，不确定有没有存上。草稿还在，先看看已保存的内容再决定。");
    await expect(editor.getByLabel("山势高低", { exact: true })).toHaveValue("73");
    await expect(editor.getByLabel("山势高低", { exact: true })).toBeEnabled();
    await editor.getByRole("button", { name: "看看已保存的内容", exact: true }).click();
    await expect(editor.getByText("这是已保存的样子，草稿没有变。刚停止等待的话，稍后再看一次。", { exact: true })).toBeVisible();
    await expect(editor.getByLabel("山势高低", { exact: true })).toHaveValue("73");
    await page.keyboard.press("Escape"); await expect(page.getByRole("dialog")).toHaveCount(0);
  } finally { release(); }
});

test("填入灵感可以撤销，长需求会自动增高", async ({ page }) => {
  await page.goto("/?rotation=off");
  const input = page.getByTestId("trip-request-input");
  const text = "我和家人计划去杭州，慢慢游览，每天保留休息时间。".repeat(15);
  await input.fill(text);
  expect((await input.boundingBox())!.height).toBeGreaterThan(100);
  await page.locator('[aria-label="灵感风景切片"] article button').first().click();
  await expect(input).not.toHaveValue(text);
  await page.getByRole("button", { name: "还原", exact: true }).click();
  await expect(input).toHaveValue(text);
});

for (const width of [320, 390]) test(`${width}px 设置分类两列切换且不溢出，时间位于标题上方且封面操作紧凑`, async ({ page, request }) => {
  await page.setViewportSize({ width, height: 844 });
  await page.goto("/settings");
  const tabs = page.getByRole("tablist", { name: "设置分类", exact: true });
  await expect(tabs).toHaveCSS("display", "grid");
  await expect(tabs).toHaveCSS("grid-template-columns", /^\S+ \S+$/);
  const categoryTabs = tabs.getByRole("tab");
  await expect(categoryTabs).toHaveCount(5);
  await expect(categoryTabs.last()).toHaveAttribute("aria-controls", "panel-runtime-logs");
  const layout = await tabs.evaluate(list => ({
    clientWidth: list.clientWidth, scrollWidth: list.scrollWidth,
    controls: [...list.querySelectorAll("[role=tab]")].map(tab => {
      const box = tab.getBoundingClientRect();
      return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height, clientWidth: tab.clientWidth, scrollWidth: tab.scrollWidth };
    }),
  }));
  expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth + 1);
  for (const box of layout.controls) {
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(width);
    expect(box.width).toBeGreaterThan(0);
    expect(box.height).toBeGreaterThan(0);
    expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth + 1);
  }
  for (const row of [0, 2]) {
    expect(Math.abs(layout.controls[row].top - layout.controls[row + 1].top)).toBeLessThanOrEqual(1);
    expect(layout.controls[row].right).toBeLessThanOrEqual(layout.controls[row + 1].left);
    expect(Math.abs(layout.controls[row].width - layout.controls[row + 1].width)).toBeLessThanOrEqual(1);
  }
  expect(layout.controls[2].top).toBeGreaterThanOrEqual(Math.max(layout.controls[0].bottom, layout.controls[1].bottom));
  for (const tab of await categoryTabs.all()) {
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tabpanel", { name: await tab.innerText(), exact: true })).toBeVisible();
  }
  await categoryTabs.last().press("Home");
  await expect(categoryTabs.first()).toBeFocused();
  await expect(categoryTabs.first()).toHaveAttribute("aria-selected", "true");
  expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(width);
  await page.screenshot({ path: test.info().outputPath(`settings-${width}.png`), fullPage: true });
  const trip = await seed(page, request);
  await page.goto(`/trips/${trip.tripId}?day=2&view=timeline`);
  const header = page.getByTestId("compact-trip-header");
  await expect(header.getByRole("link", { name: "执行当前计划", exact: true })).toHaveCount(0);
  await expect(header.getByRole("link", { name: "导出随身资料", exact: true })).toHaveCount(0);
  await expect(header.getByRole("link", { name: "返回首页", exact: true })).toBeVisible();
  await expect(page.getByTestId("trip-detail-delete")).toBeHidden();
  await expect(page.getByLabel("更多旅行操作", { exact: true })).toBeVisible();
  await expect(header.getByRole("button", { name: "修改需求", exact: true })).toBeVisible();
  const navigationControls = await header.getByRole("navigation", { name: "旅行导航", exact: true }).locator("a, summary").evaluateAll(controls => controls.map(control => {
    const box = control.getBoundingClientRect();
    return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
  }));
  expect(navigationControls).toHaveLength(3);
  for (const box of navigationControls) {
    expect(box.left).toBeGreaterThanOrEqual(0);
    expect(box.right).toBeLessThanOrEqual(width);
    expect(box.width).toBeGreaterThan(0);
    expect(box.height).toBeGreaterThan(0);
  }
  for (let first = 0; first < navigationControls.length; first++) {
    for (let second = first + 1; second < navigationControls.length; second++) {
      const a = navigationControls[first], b = navigationControls[second];
      const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      expect(overlapX <= 1 || overlapY <= 1, `导航控件 ${first + 1} 和 ${second + 1} 不应相互遮挡`).toBe(true);
    }
  }
  await header.screenshot({ path: `output/batch-seven/trip-header-${width}.png` });
  expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(width);
  const event = page.locator("#timeline-event-trigger-integrity-d2-morning-sight");
  await event.scrollIntoViewIfNeeded();
  expect((await event.boundingBox())!.width).toBeGreaterThan(width * .65);
  const time = event.locator('[class*="timeRange"]'), body = event.locator('[class*="eventBody"]');
  const timeBox = (await time.boundingBox())!, bodyBox = (await body.boundingBox())!;
  expect(timeBox.y + timeBox.height).toBeLessThanOrEqual(bodyBox.y);
  expect(Math.abs(timeBox.x - bodyBox.x)).toBeLessThan(1);
  await page.screenshot({ path: test.info().outputPath(`timeline-${width}.png`), fullPage: false });
});

test("提醒读取失败不会同时显示空状态成功文案", async ({ page, request }) => {
  const trip = await seed(page, request);
  await page.route(`**/api/trips/${trip.tripId}/advisories*`, route => route.fulfill({ status: 503, json: { error: "合成离线" } }));
  await page.goto(`/trips/${trip.tripId}`);
  const panel = page.getByRole("complementary", { name: "当天概览", exact: true });
  await expect(panel.getByText("没能读取提醒，其他内容不受影响。", { exact: true })).toBeVisible();
  await expect(panel.getByText("出发前没有要特别留意的事。", { exact: true })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "重试", exact: true })).toBeVisible();
});

test("空提醒成功读取后刷新失败不会保留成功空态", async ({ page, request }) => {
  const trip = await seed(page, request);
  await db.planVersion.update({ where: { id: trip.planId }, data: {
    pendingItems: "[]", validationResults: JSON.stringify({ status: "valid", errors: [], warnings: [] }),
  } });
  let failRefresh = false;
  let release = () => {};
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**/api/trips/${trip.tripId}/advisories*`, async (route) => {
    if (failRefresh) {
      await pending;
      await route.fulfill({ status: 503, json: { error: "合成离线" } });
    } else {
      await route.fulfill({ json: { advisories: {
        tripId: trip.tripId, planVersion: 1, editRevision: 0, revision: 1, updatedAt: null,
        aiStatus: "not_configured", weather: [], missingWeatherEventIds: [], items: [],
      } } });
    }
  });
  try {
    await page.goto(`/trips/${trip.tripId}`);
    const panel = page.getByRole("complementary", { name: "当天概览", exact: true });
    const notes = panel.getByRole("region", { name: "出发前，留意一下", exact: true });
    const success = notes.getByText("出发前没有要特别留意的事。", { exact: true });
    await expect(success).toBeVisible();
    failRefresh = true;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(notes.locator("[data-review-loading]")).toHaveCount(1);
    await expect(success).toHaveCount(0);
    release();
    await expect(notes.getByText("没能读取提醒，其他内容不受影响。", { exact: true })).toBeVisible();
    await expect(notes.locator("[data-review-loading]")).toHaveCount(0);
    await expect(success).toHaveCount(0);
    await expect(notes.getByRole("button", { name: "重试", exact: true })).toBeVisible();
  } finally { release(); }
});

test("未定位活动保留非地理顺序图，预算左栏展示分类汇总与比例条", async ({ page, request }) => {
  const trip = await seed(page, request);
  const referenceEvents = trip.events.map(event => ({ ...event, placeId: null, latitude: null, longitude: null }));
  await db.planVersion.update({ where: { id: trip.planId }, data: { events: JSON.stringify(referenceEvents), places: "[]" } });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`/trips/${trip.tripId}?day=2&view=timeline`);
  const companion = page.getByRole("complementary", { name: "当天概览", exact: true });
  await expect(companion.getByTestId("daily-route-diagram")).toBeVisible();
  await expect(companion.locator('iframe[title="当天路线地图"]')).toHaveCount(0);
  await expect(companion.getByTestId("daily-route-line").first()).toBeAttached();
  await page.getByRole("tab", { name: "预算估算", exact: true }).click();
  const summary = page.locator('[aria-labelledby="plan-budget-summary-title"]');
  const categories = page.locator('[aria-labelledby="plan-budget-categories-title"]');
  await expect(summary.getByTestId("budget-category-bar")).toBeVisible();
  await expect(summary.getByRole("heading", { name: "预计花费", exact: true })).toBeVisible();
  await expect(categories).toBeVisible();
  await expect(categories.locator("dl > div")).toHaveCount(6);
  const summaryBox = (await summary.boundingBox())!, categoriesBox = (await categories.boundingBox())!;
  expect(categoriesBox.y).toBeGreaterThan(summaryBox.y + summaryBox.height);
  expect(Math.abs(categoriesBox.x - summaryBox.x)).toBeLessThan(1);
  await expect(categories.locator("dl")).toHaveCSS("grid-template-columns", /^\S+ \S+$/);
  await page.screenshot({ path: test.info().outputPath("restored-budget.png"), fullPage: true });
});

test("首页通过切片与造景入口选景，不再显示旧换景控制坞", async ({ page }) => {
  await page.goto("/?rotation=off");
  await expect(page.locator(".home-cover-description")).toHaveText("山海、街巷与自在的节奏，都可以从一句话开始。");
  await expect(page.locator(".home-place-note, .home-gallery-dock, .home-rotation, .home-wallpaper, .home-place-story")).toHaveCount(0);
  const slices = page.locator('[aria-label="灵感风景切片"] article button');
  await expect(slices).toHaveCount(4);
  for (const slice of await slices.all()) await expect(slice).toBeVisible();
  const studio = page.locator('[data-review="open-studio"]');
  await expect(studio).toHaveCount(1);
  await studio.click();
  const dialog = page.locator('[data-review="studio-dialog"]');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("group", { name: "风景样式", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(studio).toBeFocused();
});
