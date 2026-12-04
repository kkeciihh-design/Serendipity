// Dedicated synthetic acceptance; run via node tests/runtime-log-review.mjs.
import { test, expect } from "@playwright/test";

test.beforeEach(async ({ page, baseURL }) => {
  await page.context().route("**/*", async route => {
    const request = route.request();
    if (new URL(request.url()).origin !== baseURL || !["GET", "HEAD"].includes(request.method())) return route.abort();
    return route.continue();
  });
});
for (const width of [1440, 390]) test(`readable log cards and nested disclosures at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 960 });
  await page.goto("/settings#runtime-logs");
  const board = page.locator('[data-review="runtime-logs"]');
  await expect(board).not.toHaveAttribute("data-review-loading");
  await expect(page.locator("#tab-runtime-logs")).toHaveAttribute("aria-controls", "panel-runtime-logs");
  const card = board.locator("li").first();
  await expect(card).toContainText("生成旅行路书");
  await expect(card).toContainText("长沙 3 日游");
  await expect(card.locator("time")).toHaveText("2026/12/02 21:46:57");
  await expect(card).toContainText("4 分 41 秒");
  expect(await card.innerText()).not.toMatch(/plan\.generate|completed|tripId|traceId|operationId|11111111|22222222|33333333|\bms\b/);
  await expect(card.getByRole("button", { name: "复制排查信息" })).toBeHidden();
  await expect(card.locator("pre")).toBeHidden();
  await card.getByText("查看详情", { exact: true }).click();
  await expect(card.getByText("等待模型响应时间", { exact: true })).toBeVisible();
  await expect(card.getByText("118 毫秒", { exact: true })).toBeVisible();
  await expect(card.getByText("最后输出完成时间", { exact: true })).toBeVisible();
  await expect(card.locator("pre")).toBeHidden();
  expect(await card.innerText()).not.toMatch(/plan\.generate|completed|traceId|11111111/);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => { sessionStorage.setItem("copied-log", text); } } });
  });
  await card.getByRole("button", { name: "复制排查信息" }).click();
  await expect(card.getByRole("status")).toHaveText("已复制排查信息");
  const copied = JSON.parse((await page.evaluate(() => sessionStorage.getItem("copied-log")))!);
  expect(copied).toMatchObject({ stage: "plan.generate.route", operationId: "33333333-3333-4333-8333-333333333333", extension: { secret: "[REDACTED]" } });
  expect(copied).not.toHaveProperty("tripTitle");
  expect(copied).not.toHaveProperty("rawJson");
  await card.getByText("技术明细（供排查/Agent 使用）", { exact: true }).click();
  await expect(card.locator("pre")).toBeVisible();
  expect(JSON.parse(await card.locator("pre").innerText())).toEqual(copied);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
  await page.screenshot({ path: testInfo.outputPath(`details-${width}.png`), fullPage: true });
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => { throw new Error("blocked"); } } });
  });
  await card.getByRole("button", { name: "复制排查信息" }).click();
  await expect(card.getByRole("status")).toHaveText("复制未成功，请展开技术明细并选中文字复制。");
  await card.getByText("查看详情", { exact: true }).click();
  await expect(card.locator("pre")).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath(`cards-${width}.png`), fullPage: true });
});

test("search, complete process and return use names without exposing identifiers", async ({ page }) => {
  await page.goto("/settings#runtime-logs");
  const board = page.locator('[data-review="runtime-logs"]');
  await expect(board.locator("li")).toHaveCount(4);
  await board.getByPlaceholder("搜索旅程名称、操作或关键词").fill("长沙");
  await board.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(board.locator("li")).toHaveCount(2);
  await board.getByRole("button", { name: /^成功/ }).click();
  await expect(board.locator("li")).toHaveCount(1);
  await board.getByRole("button", { name: "查看本次完整过程" }).click();
  await expect(board.locator("li")).toHaveCount(2);
  await expect(board.getByText("正在查看本次操作的完整记录", { exact: false })).toBeVisible();
  expect(await board.innerText()).not.toContain("22222222");
  await board.getByRole("button", { name: "返回全部记录" }).click();
  await expect(board.locator("li")).toHaveCount(4);
  await expect(board.getByRole("button", { name: "返回全部记录" })).toHaveCount(0);
  for (const [q, count] of [["保存行程方案", 0], ["生成旅行路书", 2], ["已删除的旅程", 1], ["系统级操作", 1]] as const) {
    await board.getByPlaceholder("搜索旅程名称、操作或关键词").fill(q);
    await board.getByRole("button", { name: "搜索", exact: true }).click();
    await expect(board.locator("li")).toHaveCount(count);
  }
});

test("loading and failure states preserve the review hooks and hide technical errors", async ({ page }) => {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  await page.route("**/api/settings/logs?*", async route => {
    await pending;
    await route.fulfill({ status: 503, json: { error: "ECONNRESET /private/database" } });
  });
  await page.goto("/settings#runtime-logs");
  const board = page.locator('[data-review="runtime-logs"]');
  await expect(board).toHaveAttribute("data-review-loading", "runtime-logs");
  finish();
  await expect(board).not.toHaveAttribute("data-review-loading");
  await expect(board.getByRole("alert")).toHaveText("读取运行日志失败，请稍后刷新。");
  expect(await board.innerText()).not.toContain("ECONNRESET");
});
