import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { openReviewSample, openReviewSavedTrips, reviewSampleFooter, selectReviewTab } from "./export-review-ui.mjs";

const baseURL = process.argv[2] ?? "http://127.0.0.1:3014";
const baselineURL = process.argv[3];
const output = path.resolve("ui-audit-shots-v2");
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : { channel: "msedge" }) });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: "zh-CN", reducedMotion: "reduce" });
const page = await context.newPage();
const errors = [];
page.on("pageerror", error => errors.push(error.message));
const report = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, screenshots: [], checks: {}, errors };

async function settle() {
  await page.evaluate(() => document.fonts.ready);
  await page.locator("[data-review-loading]:visible").first().waitFor({ state: "hidden", timeout: 45_000 });
  await Promise.all(page.frames().map(async frame => {
    await frame.evaluate(async () => {
      const visible = [...document.images].filter(image => image.getBoundingClientRect().width > 0 && image.getBoundingClientRect().height > 0);
      await Promise.all(visible.map(image => image.decode().catch(() => {})));
    });
  }));
  await page.waitForTimeout(350);
}
async function open(route, origin = baseURL) {
  await page.goto(new URL(route, origin).href, { waitUntil: "networkidle", timeout: 45_000 });
  await settle();
}
async function capture(filename) {
  await settle();
  const images = await page.evaluate(() => [...document.images].filter(image => image.getBoundingClientRect().width > 0 && image.getBoundingClientRect().height > 0).map(image => ({ loaded: image.complete && image.naturalWidth > 0 })));
  assert(images.every(image => image.loaded), `${filename}: image failed to load`);
  await page.screenshot({ path: path.join(output, filename), fullPage: false, animations: "disabled" });
  report.screenshots.push(filename);
  console.log(`Saved ${filename}`);
}
async function homeGeometry() {
  return page.locator('#home-title, [data-testid="hero-composer"], [aria-label="灵感风景切片"] article').evaluateAll(elements => elements.map(element => {
    const rect = element.getBoundingClientRect();
    return [rect.x, rect.y, rect.width, rect.height].map(value => Math.round(value * 100) / 100);
  }));
}

try {
  // Compare the protected Home layout against the previously accepted instance.
  if (baselineURL) {
    for (const width of [1440, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await open("/?mode=photo&gallery=jiuzhaigou&rotation=off", baselineURL);
      const before = await homeGeometry();
      await open("/?mode=photo&gallery=jiuzhaigou&rotation=off");
      assert.deepEqual(await homeGeometry(), before, `Home geometry changed at ${width}px`);
      report.checks[`homeGeometry${width}`] = "unchanged";
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await open("/?mode=photo&gallery=jiuzhaigou&rotation=off");
  const input = page.getByTestId("trip-request-input");
  await input.fill("想给自己留一个慢一点的周末");
  await page.getByRole("button", { name: "把西湖的灵感带入取景框", exact: true }).click();
  const restore = page.getByRole("button", { name: "还原", exact: true });
  assert.equal(await restore.evaluate(element => globalThis.getComputedStyle(element).color), "rgb(14, 165, 233)");
  await capture("03_home_filled.png");
  await restore.click();
  assert.equal(await input.inputValue(), "想给自己留一个慢一点的周末");
  report.checks.restore = "restores previous draft";

  await open("/?mode=photo&gallery=jiuzhaigou&rotation=off");
  const saved = await openReviewSavedTrips(page);
  const drawer = await saved.boundingBox();
  // The app reserves a stable scrollbar gutter, including while dialogs lock scrolling.
  const contentWidth = await page.evaluate(() => Number.parseFloat(globalThis.getComputedStyle(document.documentElement).width));
  assert(drawer && drawer.width >= 380 && drawer.width <= 420 && Math.abs(drawer.x + drawer.width - contentWidth) < 2);
  await capture("05_saved_trips.png");
  await page.keyboard.press("Escape");
  assert.equal(await saved.isVisible(), false);
  assert.equal(await page.locator('[data-review="open-saved-trips"]').evaluate(element => element === document.activeElement), true);
  await openReviewSavedTrips(page);
  await page.mouse.click(100, 160);
  await saved.waitFor({ state: "hidden" });
  report.checks.drawer = "410px right drawer; Escape, backdrop and focus restoration passed";

  await open("/settings");
  await page.getByRole("heading", { level: 1, name: "偏好设置", exact: true }).waitFor();
  assert.equal(await page.locator("main").evaluate(element => globalThis.getComputedStyle(element).backgroundColor), "rgb(247, 249, 251)");
  const save = page.getByRole("button", { name: "保存连接", exact: true });
  const saveBox = await save.boundingBox();
  assert(saveBox && saveBox.y + saveBox.height < 900, "Save connection should fit in the settings viewport");
  assert.equal(await save.evaluate(element => globalThis.getComputedStyle(element).backgroundColor), "rgb(15, 23, 42)");
  await capture("06_settings_modal.png");

  await open("/?mode=photo&gallery=jiuzhaigou&rotation=off");
  const sample = await openReviewSample(page);
  await capture("07_detail_hero.png");
  await selectReviewTab(sample.getByRole("tab", { name: "预算与准备", exact: true }), "样本预算与准备");
  await reviewSampleFooter(page);
  await capture("09_detail_subview.png");
  report.checks.sampleFooter = "last paragraph fully above footer at scroll end";
  await page.keyboard.press("Escape");

  const trips = (await (await context.request.get(`${baseURL}/api/trips`)).json()).trips;
  const trip = trips.find(item => /杭州西湖/.test(item.originalRequest) && item.currentPlanVersion)
    ?? trips.find(item => item.currentPlanVersion);
  assert(trip, "Need a saved itinerary for the detail audit");
  await open(`/trips/${trip.id}?view=timeline&day=1`);
  const dock = page.locator('[data-review="refinement-dock"]');
  await dock.waitFor();
  const compact = await dock.boundingBox();
  assert(compact && compact.y + compact.height <= 900 && compact.height < 90, "Dock should start as one compact row");
  const controls = await Promise.all([page.getByRole("tablist", { name: "计划视图" }).boundingBox(), page.locator("#plan-tools").boundingBox()]);
  assert(Math.abs(controls[0].y - controls[1].y) < 10, "Tabs and tools should share one row");
  const eventBoxes = await page.getByTestId("timeline-event-card").evaluateAll(elements => elements.map(element => { const rect = element.getBoundingClientRect(); return { top: rect.top, bottom: rect.bottom }; }));
  report.checks.detail = { firstEventTop: Math.round(eventBoxes[0].top), completeEventsAboveDock: eventBoxes.filter(rect => rect.top >= 0 && rect.bottom <= compact.y).length, dockHeight: compact.height };
  assert(report.checks.detail.completeEventsAboveDock >= 2, "Need at least two fully readable events in the first viewport");
  await dock.getByLabel("跟 AI 说一句怎么调", { exact: true }).focus();
  assert.equal(await dock.getAttribute("data-expanded"), "true");
  await dock.getByRole("button", { name: "节奏松一点", exact: true }).click();
  assert.match(await dock.getByRole("textbox").inputValue(), /节奏松一点/);
  await dock.getByRole("textbox").fill("");
  await page.keyboard.press("Escape");
  await page.locator('[data-review="plan-days"] button').first().click();
  assert.equal(await dock.getAttribute("data-expanded"), "false");
  await page.evaluate(() => globalThis.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
  const last = await page.getByTestId("timeline-event-card").last().boundingBox();
  const endDock = await dock.boundingBox();
  assert(last.y + last.height <= endDock.y, "Last event must scroll completely above floating dock");
  await page.evaluate(() => globalThis.scrollTo({ top: 0, behavior: "instant" }));
  await page.locator("#plan-tools summary").filter({ hasText: "导出" }).click();
  await capture("10_detail_export.png");
  report.checks.dock = "focus/presets expansion, Escape collapse and last-event clearance passed";

  // Responsive checks do not add screenshots to the requested six-file delivery.
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await open("/?mode=photo&gallery=jiuzhaigou&rotation=off");
    await openReviewSavedTrips(page);
    await page.keyboard.press("Escape");
    await openReviewSample(page);
    await selectReviewTab(page.getByTestId("sample-trip-dialog").getByRole("tab", { name: "预算与准备", exact: true }), "预算与准备");
    await reviewSampleFooter(page);
    await open(`/trips/${trip.id}?view=timeline&day=1`);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= globalThis.innerWidth + 1), `Overflow at ${width}px`);
    const box = await dock.boundingBox();
    assert(box && box.x >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= 900);
  }
  report.checks.responsive = "390px and 1280px passed";
  assert.deepEqual(errors, []);
  await writeFile(path.join(output, "verification.json"), JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
