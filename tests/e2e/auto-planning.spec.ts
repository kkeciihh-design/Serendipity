import fs from "node:fs/promises";
import http from "node:http";
import type { APIRequestContext } from "@playwright/test";
import path from "node:path";
import { database as db } from "./database";
import { test, expect } from "./fixtures";
import { controlledBasemap } from "./basemap-helpers";
import { openRequirements, useUnavailableAI } from "./workspace-helpers";
import { emptyRequestSnapshot, type RequestSnapshot } from "../../lib/trip-request";
import { completeAutoPlanningRequest } from "../../lib/trip-auto-planning";
import { compactEvent, stagedFixture } from "../helpers/staged-plan-fixtures";
import { verificationEvidenceDirectory } from "../helpers/evidence-directory";
import { assertTestDataPath } from "../../scripts/test-data-safety.mjs";

process.env.SERENDIPITY_DATA_DIR = assertTestDataPath(path.resolve(process.env.SERENDIPITY_DATA_DIR ?? "test-data/e2e"));
let modelServer: http.Server;
let settings: typeof import("../../lib/settings");
const evidence = verificationEvidenceDirectory("one-click-workspace");
test.use({ deviceScaleFactor: 2 });

test.beforeEach(async ({ page }) => {
  await controlledBasemap(page);
});

test.beforeAll(async () => {
  await fs.mkdir(evidence, { recursive: true });
  modelServer = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const prompt: string = body.messages.at(-1).content;
    const prefix = "已确认需求及字段来源是规划依据：";
    const snapshotLine = prompt.split("\n").find((line) => line.startsWith(prefix));
    let result: unknown;
    if (snapshotLine) {
      const snapshot: RequestSnapshot = JSON.parse(snapshotLine.slice(prefix.length));
      const fixture = stagedFixture(snapshot);
      fixture.skeleton.stays[0].destinationContext.city = snapshot.destination ?? "杭州";
      fixture.skeleton.transportAnchors[0].title = "出发，去杭州";
      fixture.skeleton.days[0].startTime = "06:00";
      fixture.days[0].events.unshift({ ...compactEvent("prep", "preparation", "06:00", "06:15"), title: "出行准备", note: "核对证件与车票。" });
      for (const [index, day] of fixture.days.entries()) {
        const title = ["西湖湖畔漫步", "龙井村寻茶", "运河边的老街时光"][index];
        const activity = day.events.find(event => event.type === "activity")!;
        activity.title = title;
        activity.locationName = title;
        activity.note = "放慢脚步，沿途感受杭州的自然与日常。";
        fixture.skeleton.days[index].coreAnchors = [title];
      }
      const dayNumber = prompt.match(/仅细化第 (\d+) 天/)?.[1];
      result = dayNumber ? fixture.days[Number(dayNumber) - 1] : fixture.skeleton;
    } else {
      const snapshot = { ...emptyRequestSnapshot(), destination: "杭州", travelerCount: 2, budgetAmountCents: 300000, interests: ["自然风景", "老街"], constraints: ["行程轻松，注意休息"], pace: "relaxed" };
      result = { request: snapshot, openQuestions: [], defaultAssumptions: [] };
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(result) } }] }));
  });
  await new Promise<void>((resolve) => modelServer.listen(0, "127.0.0.1", resolve));
  const address = modelServer.address();
  if (!address || typeof address === "string") throw new Error("Mock model unavailable");
  settings = await import("../../lib/settings");
  const config = { provider: "openai-chat-completions", baseUrl: `http://127.0.0.1:${address.port}/v1`, model: "one-click-test", apiKey: "isolated-test-key" };
  await settings.saveAIConfiguration(config, settings.createTestToken(config));
});

test.beforeEach(async ({ page, baseURL }) => {
  await page.context().route("**/*", route => new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => modelServer?.close(() => resolve()));
});

test("one click persists the confirmed revision and complete plan, with compact desktop and mobile views", async ({ page, request }) => {
  const calls: { path: string; data: Record<string, unknown> }[] = [];
  let releaseUnderstanding!: () => void;
  let releasePlanning!: () => void;
  const understandingGate = new Promise<void>((resolve) => { releaseUnderstanding = resolve; });
  const planningGate = new Promise<void>((resolve) => { releasePlanning = resolve; });
  await page.route("**/api/trips/*/request/extract", async (route) => { await understandingGate; await route.continue(); });
  await page.route("**/api/trips/*/plans/generate", async (route) => { await planningGate; await route.continue(); });
  page.on("request", (r) => {
    if (["POST", "PATCH"].includes(r.method()) && r.url().includes("/api/trips")) calls.push({ path: new URL(r.url()).pathname, data: r.postDataJSON() });
  });
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto("/");
  const originalIdea = "我想在 11 月中旬去杭州玩三天，从上海出发。和伴侣同行，两个人预算3000元，喜欢自然风景和老街，慢慢逛。";
  await page.getByTestId("trip-request-input").fill(originalIdea);
  await page.getByTestId("create-trip-submit").click();
  try {
    await expect(page.getByTestId("trip-planning-progress")).toHaveAttribute("data-stage", "understanding");
    await expect(page.getByTestId("create-trip-submit")).toBeDisabled();
    const progress = page.getByTestId("trip-planning-progress");
    await expect(progress.locator('[data-active="true"]')).toHaveCount(2);
    await expect(progress.locator('[data-active="true"]').first()).toHaveCSS("background-image", "linear-gradient(90deg, rgb(14, 165, 233), rgb(20, 184, 166))");
    await expect(progress.locator('[data-active="false"]').first()).toHaveCSS("background-color", "rgb(226, 232, 240)");
    await page.screenshot({ path: path.join(evidence, "home-developing.png"), fullPage: true });
  } finally { releaseUnderstanding(); }
  try {
    await expect(page.getByTestId("trip-planning-progress")).toHaveAttribute("data-stage", "planning");
    await expect(page.getByTestId("trip-planning-progress")).toContainText("正在为你排布每日行程");
  } finally { releasePlanning(); }
  await expect(page).toHaveURL(url => /^\/trips\/[^/]+$/.test(url.pathname), { timeout: 30000 });
  await expect(page.getByTestId("plan-version-select")).toHaveText(/第 1 版/);
  await expect(page.getByRole("heading", { name: "修改旅行标题：杭州 · 三日轻松漫游", exact: true })).toBeVisible();
  await expect(page.getByTestId("compact-trip-header")).toContainText(originalIdea);
  await expect(page.getByTestId("compact-trip-header")).not.toContainText("需求有修改未保存");
  const id = new URL(page.url()).pathname.split("/").at(-1)!;
  const row = await db.tripRequest.findUniqueOrThrow({ where: { tripId: id } });
  expect(row.requestRevision).toBe(3);
  expect(row.confirmedRevision).toBe(row.requestRevision);
  const confirmed: RequestSnapshot = JSON.parse(row.confirmedRequest!);
  expect((Date.parse(confirmed.endDate!) - Date.parse(confirmed.startDate!)) / 86400000).toBe(2);
  expect(confirmed.fieldSources.startDate).toBe("default_assumption");
  expect(await db.planVersion.count({ where: { tripId: id } })).toBe(1);
  expect(calls.map((call) => call.path)).toEqual(["/api/trips", `/api/trips/${id}/request/extract`, `/api/trips/${id}/request`, `/api/trips/${id}/request/confirm`, `/api/trips/${id}/plans/generate`]);
  expect(calls.slice(1).map((call) => call.data.expectedRequestRevision)).toEqual([1, 2, 3, 3]);
  expect(calls.at(-1)!.data.expectedPlanVersion).toBeNull();

  await expect(page.locator("#trip-title")).not.toBeVisible();
  await expect(page.getByLabel("目的地", { exact: true })).not.toBeVisible();
  await expect(page.getByText("暂无可用图片", { exact: false })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^第 \d+ 项：西湖湖畔漫步$/ })).toBeVisible();
  const timeline = page.getByRole("list", { name: "当天的行程" });
  const companion = page.getByRole("complementary", { name: "当天概览", exact: true });
  await expect(companion).toBeVisible();
  await expect(companion.getByRole("heading", { name: /^第 \d+ 天的路线$/ })).toBeVisible();
  const timelineBounds = await timeline.boundingBox();
  const companionBounds = await companion.boundingBox();
  expect(companionBounds!.x).toBeGreaterThan(timelineBounds!.x + timelineBounds!.width);
  const compactBounds = await timeline.locator('li[data-timeline-level="briefing"] > div').first().boundingBox();
  const experienceBounds = await timeline.locator('li[data-timeline-level="experience"] > div').first().boundingBox();
  expect(compactBounds!.height).toBeLessThan(experienceBounds!.height * 0.6);
  await expect(timeline.getByText(/AI建议.*来源待确认/)).toHaveCount(0);
  await expect(page.getByText("暂无待处理红线", { exact: false })).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(evidence, "trip-detail-desktop.png"), fullPage: true });
  const exportMenu = page.locator("details[data-toolbar-menu]").filter({ has: page.locator("summary").filter({ hasText: /^导出/ }) });
  await exportMenu.locator("summary").click();
  const exportLink = exportMenu.getByRole("link", { name: /^文字与 Markdown/ });
  await expect(exportLink).toHaveAttribute("href", `/trips/${id}/text`);
  await exportLink.click();
  await expect(page).toHaveURL(new RegExp(`/trips/${id}/text$`));
  const formats = page.getByRole("navigation", { name: "导出格式", exact: true });
  for (const [name, suffix] of [["文字与 Markdown", "text"], ["手机离线一页版", "mobile"], ["旅行长图", "image"], ["PDF 旅行手册", "pdf"]]) {
    await expect(formats.getByRole("link", { name, exact: true })).toHaveAttribute("href", `/trips/${id}/${suffix}`);
    await expect(formats.getByRole("link", { name, exact: true })).toBeVisible();
  }
  await page.getByRole("link", { name: "返回行程", exact: true }).click();
  await expect(page.getByTestId("plan-version-select")).toHaveText(/第 1 版/);
  await openRequirements(page);
  await expect(page.getByRole("button", { name: "保存并重新生成行程", exact: true })).toBeVisible();
  await page.getByLabel("目的地", { exact: true }).fill("尚未保存的杭州周边");
  await page.getByRole("button", { name: "修改需求", exact: true }).click();
  await openRequirements(page);
  await expect(page.getByLabel("目的地", { exact: true })).toHaveValue("尚未保存的杭州周边");
  await page.reload();
  await expect(page.getByTestId("plan-version-select")).toHaveText(/第 1 版/);
  await expect(page.getByLabel("目的地", { exact: true })).not.toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("compact-trip-header")).toBeVisible();
  await expect(page.getByRole("button", { name: /^第 \d+ 项：西湖湖畔漫步$/ })).toBeVisible();
  await expect(page.getByText("暂无可用图片")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: path.join(evidence, "trip-detail-mobile.png"), fullPage: true });
  await page.goto("/trips");
  const card = page.getByRole("article").filter({ hasText: "杭州" }).filter({ has: page.locator(`a[href="/trips/${id}"]`) });
  await expect(card).toContainText("3 天");
  await expect(card).toContainText(confirmed.startDate!.replaceAll("-", "."));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: path.join(evidence, "trips-desktop.png"), fullPage: true });
  expect((await request.get(`/api/trips/${id}/plans`)).ok()).toBe(true);
});

test("missing AI configuration preserves the saved idea while keeping requirements folded", async ({ page }) => {
  await useUnavailableAI(page);
  await page.goto("/");
  await page.getByTestId("trip-request-input").fill("去杭州玩3天，保留我的旅行想法");
  await page.getByTestId("create-trip-submit").click();
  await expect(page).toHaveURL(/\/trips\/[^/?]+\?planningNotice=/);
  await expect(page).not.toHaveURL(/editRequirements/);
  await expect(page.locator("#trip-request-original")).not.toBeVisible();
  await expect(page.getByLabel("目的地", { exact: true })).not.toBeVisible();
  await expect(page.getByRole("button", { name: "重新显影 →", exact: true })).toBeVisible();
  await expect(page.getByText(/AI 服务尚未配置/)).toBeVisible();
  await openRequirements(page);
  await expect(page.locator("#trip-request-original")).toHaveValue("去杭州玩3天，保留我的旅行想法");
  await expect(page.getByRole("button", { name: "保存并重新生成行程", exact: true })).toBeEnabled();
  await page.goto(`${new URL(page.url()).pathname}?editRequirements=1`);
  await expect(page.getByLabel("目的地", { exact: true })).not.toBeVisible();
  await expect(page.getByRole("button", { name: "修改需求", exact: true })).toHaveAttribute("aria-expanded", "false");
});

test("retrying an unconfirmed saved idea synchronizes the new confirmed revision and editable fields", async ({ page }) => {
  await useUnavailableAI(page);
  const original = "我想去杭州玩三天，两个人预算3000元，看看自然风景和老街。";
  await page.goto("/");
  await page.getByTestId("trip-request-input").fill(original);
  await page.getByTestId("create-trip-submit").click();
  await expect(page).toHaveURL(/\/trips\/[^/?]+\?planningNotice=/);
  const id = new URL(page.url()).pathname.split("/").at(-1)!;
  const before = await db.tripRequest.findUniqueOrThrow({ where: { tripId: id } });
  expect(before.requestRevision).toBe(1);
  expect(before.confirmedRevision).toBeNull();
  await expect(page.getByTestId("compact-trip-header")).toContainText("目的地待补充");
  await expect(page.getByTestId("compact-trip-header")).toContainText("日期待安排");
  await expect(page.getByText("示意图", { exact: true })).toHaveCount(0);

  await page.unroute("**/api/trips/*/request/extract");
  const retryApiCalls: string[] = [];
  const gates = new Map<string, { promise: Promise<void>; release: () => void }>();
  for (const suffix of ["request/extract", "request", "request/confirm", "plans/generate"]) {
    let release!: () => void;
    const promise = new Promise<void>(resolve => { release = resolve; });
    gates.set(suffix, { promise, release });
    await page.route(`**/api/trips/${id}/${suffix}`, async route => {
      if (route.request().method() !== "GET") await promise;
      await route.continue();
    });
  }
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith(`/api/trips/${id}/request`) || url.pathname === `/api/trips/${id}/plans/generate`) {
      retryApiCalls.push(`${request.method()} ${url.pathname}`);
    }
  });
  await page.getByRole("button", { name: "重新显影 →", exact: true }).click();
  try {
    const progress = page.getByTestId("plan-planning-progress");
    const card = page.getByTestId("planning-recovery-card");
    await expect(progress).toHaveAttribute("data-stage", "understanding");
    await expect(card.getByRole("heading")).toHaveText("正在显影你的旅程");
    await expect(card.getByRole("alert")).toHaveCount(0);
    gates.get("request/extract")!.release();
    await expect(progress).toHaveAttribute("data-stage", "preparing");
    await expect(page.getByTestId("compact-trip-header")).toContainText("杭州");
    gates.get("request")!.release();
    await expect(progress).toHaveAttribute("data-stage", "confirming");
    gates.get("request/confirm")!.release();
    await expect(progress).toHaveAttribute("data-stage", "planning");
    await expect(page.getByRole("heading", { name: "修改旅行标题：杭州 · 三日轻松漫游", exact: true })).toBeVisible();
    await expect(page.getByTestId("compact-trip-header")).not.toContainText("日期待安排");
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: path.join(evidence, "retry-planning-mobile.png"), fullPage: true });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openRequirements(page);
    await expect(page.getByLabel("目的地", { exact: true })).toHaveValue("杭州");
    await expect(page.getByLabel("预算（元，可选）", { exact: true })).toHaveValue("3000");
    await page.getByRole("button", { name: "收起需求编辑", exact: true }).click();
  } finally { for (const gate of gates.values()) gate.release(); }
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 1 版");
  const extractIndex = retryApiCalls.indexOf(`POST /api/trips/${id}/request/extract`);
  const confirmIndex = retryApiCalls.indexOf(`POST /api/trips/${id}/request/confirm`);
  const generateIndex = retryApiCalls.indexOf(`POST /api/trips/${id}/plans/generate`);
  expect(extractIndex).toBeGreaterThanOrEqual(0);
  expect(confirmIndex).toBeGreaterThan(extractIndex);
  expect(generateIndex).toBeGreaterThan(confirmIndex);
  await expect(page.getByLabel("目的地", { exact: true })).not.toBeVisible();
  await openRequirements(page);
  const confirmed = await db.tripRequest.findUniqueOrThrow({ where: { tripId: id } });
  expect(confirmed.confirmedRevision).toBe(confirmed.requestRevision);
  expect(confirmed.requestRevision).toBe(3);
  await expect(page.locator("#trip-request-original")).toHaveValue(original);
  await expect(page.getByLabel("目的地", { exact: true })).toHaveValue("杭州");
  await expect(page.getByLabel("预算（元，可选）", { exact: true })).toHaveValue("3000");
  await expect(page.getByRole("combobox", { name: "节奏", exact: true })).toHaveValue("relaxed");
  expect(JSON.parse(confirmed.confirmedRequest!).interests).toEqual(["自然风景", "老街"]);
  await expect(page.getByRole("button", { name: "保存并重新生成行程", exact: true })).toBeEnabled();
  await expect(page.getByTestId("compact-trip-header")).not.toContainText("需求有修改未保存");
  await expect(page.getByText("当前计划待更新", { exact: true })).toHaveCount(0);
  await expect(page.getByText(/需求改过了，这一版还是按原来的需求排的。/)).toHaveCount(0);
});

test("a retry refresh advances the saved revision while retaining edits typed during generation", async ({ page }) => {
  await useUnavailableAI(page);
  await page.goto("/");
  await page.getByTestId("trip-request-input").fill("我想去杭州玩三天，两个人预算3000元，喜欢自然风景和老街。" );
  await page.getByTestId("create-trip-submit").click();
  await expect(page).toHaveURL(/\/trips\/[^/?]+\?planningNotice=/);
  const id = new URL(page.url()).pathname.split("/").at(-1)!;
  await page.unroute("**/api/trips/*/request/extract");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/trips/*/plans/generate", async (route) => { await gate; await route.continue(); });
  const planning = page.waitForRequest((request) => request.url().endsWith("/plans/generate"));
  await page.getByRole("button", { name: "重新显影 →", exact: true }).click();
  try {
    await planning;
    await openRequirements(page);
    await page.getByLabel("目的地", { exact: true }).fill("杭州与周边，尚未保存");
    await page.getByRole("combobox", { name: "节奏", exact: true }).selectOption("packed");
    await page.getByLabel("预算（元，可选）", { exact: true }).fill("3456");
  } finally { release(); }
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 1 版");
  await openRequirements(page);
  await expect(page.getByTestId("compact-trip-header")).toContainText("需求有修改未保存");
  await expect(page.getByLabel("目的地", { exact: true })).toHaveValue("杭州与周边，尚未保存");
  await expect(page.getByRole("combobox", { name: "节奏", exact: true })).toHaveValue("packed");
  await expect(page.getByLabel("预算（元，可选）", { exact: true })).toHaveValue("3456");
  await expect(page.getByRole("button", { name: "保存并重新生成行程", exact: true })).toBeEnabled();
  const saved = await db.tripRequest.findUniqueOrThrow({ where: { tripId: id } });
  expect(saved.confirmedRevision).toBe(3);
  expect(JSON.parse(saved.confirmedRequest!).destination).toBe("杭州");
  const nextSave = page.waitForRequest((request) => request.method() === "PATCH" && new URL(request.url()).pathname === `/api/trips/${id}/request`);
  await page.getByRole("button", { name: "保存并重新生成行程", exact: true }).click();
  expect((await nextSave).postDataJSON().expectedRequestRevision).toBe(3);
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 2 版");
  const updated = await db.tripRequest.findUniqueOrThrow({ where: { tripId: id } });
  expect(updated.requestRevision).toBe(4);
  expect(updated.confirmedRevision).toBe(4);
  expect(JSON.parse(updated.confirmedRequest!)).toMatchObject({
    destination: "杭州与周边，尚未保存", pace: "packed", budgetAmountCents: 345600,
    interests: ["自然风景", "老街"],
  });
});

test("one generation timeout per user action retain confirmed requirements in a folded workspace and the retry card recovers", async ({ page }) => {
  let generationCalls = 0;
  let reconciliationReads = 0;
  await page.route("**/api/trips/*/plans", async route => { reconciliationReads++; await route.continue(); });
  const timeoutDetail = "AI timeout after 300s";
  let generationGate = Promise.resolve();
  await page.route("**/api/trips/*/plans/generate", async (route) => {
    generationCalls += 1;
    await generationGate;
    return route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ category: "timeout", error: timeoutDetail }) });
  });
  await page.goto("/");
  const original = "杭州玩3天，两个人预算3000元。" + "喜欢湖边散步、自然风景和老街，希望留出午休与自由时间，不要赶景点。".repeat(5);
  await page.getByTestId("trip-request-input").fill(original);
  await page.getByTestId("create-trip-submit").click();
  await expect(page).toHaveURL(/\/trips\/[^/?]+\?planningNotice=/);
  await expect(page).not.toHaveURL(/editRequirements/);
  await expect(page.getByLabel("目的地", { exact: true })).not.toBeVisible();
  const card = page.getByTestId("planning-recovery-card");
  const retry = card.getByRole("button", { name: "重新显影 →", exact: true });
  await expect(retry).toBeEnabled();
  await expect(card.getByRole("heading")).toHaveText("显影暂时中断，向往已为你留好");
  await expect(card).not.toContainText("还没有生成行程");
  await expect(card.getByText(original, { exact: true })).toHaveCSS("-webkit-line-clamp", "2");
  await expect(retry).toHaveCSS("background-color", "rgb(15, 23, 42)");
  await expect(card.getByRole("alert")).toHaveCount(1);
  await expect(page.getByText(/本次生成超时/)).toHaveCount(1);
  expect(generationCalls).toBe(1);
  expect(reconciliationReads).toBe(1);
  const id = new URL(page.url()).pathname.split("/").at(-1)!;
  const row = await db.tripRequest.findUniqueOrThrow({ where: { tripId: id } });
  expect(row.confirmedRevision).toBe(row.requestRevision);
  expect(await db.planVersion.count({ where: { tripId: id } })).toBe(0);
  for (const expectedCalls of [2, 3]) {
    let release!: () => void;
    generationGate = new Promise<void>(resolve => { release = resolve; });
    await retry.click();
    try {
      await expect(card).toHaveAttribute("aria-busy", "true");
      await expect(card.getByRole("alert")).toHaveCount(0);
    } finally { release(); }
    await expect.poll(() => generationCalls).toBe(expectedCalls);
    await expect(retry).toBeEnabled();
    expect(reconciliationReads).toBe(expectedCalls);
    await expect(card.getByRole("alert")).toHaveCount(1);
    await expect(page.getByText(/本次生成超时/)).toHaveCount(1);
    await expect(page.getByTestId("plan-planning-progress")).toHaveCount(0);
  }
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    const summary = card.getByText(original, { exact: true });
    expect(await summary.evaluate(element => element.getBoundingClientRect().height <= parseFloat(getComputedStyle(element).lineHeight) * 2 + 1)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: path.join(evidence, `timeout-retry-${width}.png`), fullPage: true });
  }
  await card.getByRole("button", { name: "返回修改向往", exact: true }).click();
  await expect(page.locator("#trip-request-original")).toHaveValue(original);
  await page.getByRole("button", { name: "收起需求编辑", exact: true }).click();
  await page.unroute("**/api/trips/*/plans/generate");
  await page.screenshot({ path: path.join(evidence, "trip-detail-timeout-recovery.png"), fullPage: true });
  await retry.click();
  await expect(page.getByTestId("plan-version-select")).toHaveText(/第 1 版/);
  await expect(page).not.toHaveURL(/editRequirements|planningNotice/);
  await expect(page.getByLabel("目的地", { exact: true })).not.toBeVisible();
  await expect(page.getByText(/本次生成超时/)).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId("plan-version-select")).toHaveText(/第 1 版/);
  await expect(page.getByLabel("目的地", { exact: true })).not.toBeVisible();
});

test("a saved empty draft uses its own title until planning actually fails", async ({ page, request }) => {
  const response = await request.post("/api/trips", { data: { originalRequest: "杭州玩3天，两个人" } });
  expect(response.ok()).toBe(true);
  const { trip } = await response.json();
  await page.goto(`/trips/${trip.id}`);
  const card = page.getByTestId("planning-recovery-card");
  await expect(card.getByRole("heading")).toHaveText("你的旅行想法，已妥善收藏");
  await expect(card.getByRole("alert")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "显影旅程", exact: true })).toBeEnabled();
  await useUnavailableAI(page);
  await card.getByRole("button", { name: "显影旅程", exact: true }).click();
  await expect(card.getByRole("heading")).toHaveText("显影暂时中断，向往已为你留好");
  await expect(card.getByRole("alert")).toHaveCount(1);
  await expect(card.getByText("杭州玩3天，两个人", { exact: true })).toBeVisible();
});

test("a network failure stops until a manual retry starts with a fresh trace", async ({ page }) => {
  let attempts = 0;
  const traces: string[] = [];
  await page.route("**/api/trips/*/plans/generate", async (route) => {
    attempts += 1;
    traces.push(route.request().headers()["x-trace-id"]);
    if (attempts === 1) await route.abort("timedout");
    else await route.continue();
  });
  await page.goto("/");
  await page.getByTestId("trip-request-input").fill("我想去杭州玩三天，体验西湖和老街");
  await page.getByTestId("create-trip-submit").click();
  await expect(page).toHaveURL(/planningNotice/);
  expect(attempts).toBe(1);
  await expect(page.getByTestId("planning-recovery-card").getByRole("alert")).toContainText("连接中断");
  await page.getByRole("button", { name: "重新显影 →", exact: true }).click();
  await expect(page.getByTestId("plan-version-select")).toHaveText(/第 1 版/, { timeout: 30000 });
  await expect(page).not.toHaveURL(/planningNotice|editRequirements/);
  await expect(page.getByLabel("目的地", { exact: true })).not.toBeVisible();
  expect(attempts).toBe(2);
  expect(traces[1]).not.toBe(traces[0]);
  const id = new URL(page.url()).pathname.split("/").at(-1)!;
  expect(await db.planVersion.count({ where: { tripId: id } })).toBe(1);
});

test("a lost generation response reuses the committed plan instead of writing another version", async ({ page }) => {
  let attempts = 0;
  await page.route("**/api/trips/*/plans/generate", async (route) => {
    attempts += 1;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await route.abort("connectionreset");
  });
  await page.goto("/");
  await page.getByTestId("trip-request-input").fill("我和伴侣两个人去杭州玩三天，沿着西湖轻松散步");
  await page.getByTestId("create-trip-submit").click();
  await expect(page.getByTestId("plan-version-select")).toHaveText(/第 1 版/, { timeout: 30000 });
  await expect(page).not.toHaveURL(/planningNotice|editRequirements/);
  await expect(page.getByLabel("目的地", { exact: true })).not.toBeVisible();
  expect(attempts).toBe(1);
  const id = new URL(page.url()).pathname.split("/").at(-1)!;
  expect(await db.planVersion.count({ where: { tripId: id } })).toBe(1);
});

async function confirmedDraft(request: APIRequestContext, withPlan = false) {
  const originalRequest = "我想去杭州玩三天，两个人轻松散步";
  const created = await request.post("/api/trips", { data: { originalRequest } });
  expect(created.ok()).toBe(true);
  const { trip } = await created.json();
  const snapshot = completeAutoPlanningRequest(originalRequest, { ...emptyRequestSnapshot(), destination: "杭州", travelerCount: 2, pace: "relaxed" });
  const saved = await request.patch(`/api/trips/${trip.id}/request`, { data: { expectedRequestRevision: 1, request: snapshot } });
  expect(saved.ok()).toBe(true);
  const { request: record } = await saved.json();
  const confirmed = await request.post(`/api/trips/${trip.id}/request/confirm`, { data: { expectedRequestRevision: record.requestRevision } });
  expect(confirmed.ok()).toBe(true);
  if (withPlan) {
    const generated = await request.post(`/api/trips/${trip.id}/plans/generate`, { data: { expectedRequestRevision: record.requestRevision, expectedPlanVersion: null } });
    expect(generated.ok()).toBe(true);
  }
  return trip.id as string;
}

for (const withPlan of [false, true]) for (const committed of [false, true]) {
  test(`stop waiting reads once and shows reality: previous=${withPlan}, committed=${committed}`, async ({ page, request }) => {
    const id = await confirmedDraft(request, withPlan);
    await page.clock.install();
    await page.goto(`/trips/${id}`);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let ready = false;
    let posts = 0;
    await page.route(`**/api/trips/${id}/plans/generate`, async route => {
      posts++;
      const response = committed ? await route.fetch() : null;
      if (response) expect(response.ok()).toBe(true);
      ready = true;
      await gate;
      if (response) await route.fulfill({ response });
      else await route.abort();
    });
    const reads: string[] = [];
    page.on("request", request => {
      const pathname = new URL(request.url()).pathname;
      if (request.method() === "GET" && [`/api/trips/${id}`, `/api/trips/${id}/request`, `/api/trips/${id}/plans`].includes(pathname)) reads.push(pathname);
    });
    try {
      await page.getByRole("button", { name: withPlan ? "重新生成" : "显影旅程", exact: true }).click();
      await expect.poll(() => ready).toBe(true);
      await page.clock.runFor(1500);
      await expect(page.getByTestId("plan-planning-progress")).toContainText(/\d+ 秒/);
      if (!withPlan && !committed) {
        await page.getByRole("button", { name: /^修改旅行标题：/ }).click();
        await expect(page.getByLabel("旅行标题", { exact: true })).toHaveValue("杭州 · 三日轻松漫游");
        await page.getByLabel("旅行标题", { exact: true }).fill("仍在编辑的标题");
      }
      // This mutation is only in the suite's temporary synthetic database.
      expect((await request.patch(`/api/trips/${id}`, { data: { title: "只读核对后的最新标题" } })).ok()).toBe(true);
      await page.getByRole("button", { name: "停止等待", exact: true }).click();
      await expect(page.getByTestId("plan-planning-progress")).toHaveCount(0);
      await expect(page.getByTestId("compact-trip-header")).toContainText("只读核对后的最新标题");
      if (!withPlan && !committed) await expect(page.getByLabel("旅行标题", { exact: true })).toHaveValue("仍在编辑的标题");
      if (committed) {
        await expect(page.getByTestId("plan-version-select")).toHaveText(`第 ${withPlan ? 2 : 1} 版`);
        await expect(page.getByText(/已停止等待|暂时中断|可能还在生成/)).toHaveCount(0);
      } else {
        await expect(page.getByText(withPlan ? /本次新版本尚未保存，当前显示已保存的第 1 版/ : /核对时尚未生成新版本/)).toBeVisible();
        await expect(page.getByRole("button", { name: withPlan ? "重新生成" : "重新显影 →", exact: true })).toBeEnabled();
        await page.clock.runFor(5000);
        await expect(page.getByRole("status").filter({ hasText: "已停止等待" })).toBeVisible();
        await expect(page.getByTestId("plan-planning-progress")).toHaveCount(0);
      }
      expect(posts).toBe(1);
      expect(reads.sort()).toEqual([`/api/trips/${id}`, `/api/trips/${id}/request`, `/api/trips/${id}/plans`].sort());
    } finally { release(); }
  });
}

test("timeout on the detail page reuses the committed version after exactly one read", async ({ page, request }) => {
  const id = await confirmedDraft(request, true);
  await page.goto(`/trips/${id}`);
  let posts = 0;
  let reads = 0;
  await page.route(`**/api/trips/${id}/plans/generate`, async route => {
    posts++;
    expect((await route.fetch()).ok()).toBe(true);
    await route.fulfill({ status: 502, json: { category: "timeout", error: "300s timeout" } });
  });
  await page.route(`**/api/trips/${id}/plans`, async route => { reads++; await route.continue(); });
  await page.getByRole("button", { name: "重新生成", exact: true }).click();
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 2 版");
  await expect(page.getByTestId("plan-planning-progress")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "行程总览" }).getByRole("alert")).toHaveCount(0);
  expect({ posts, reads }).toEqual({ posts: 1, reads: 1 });
});

test("a late stop check cannot overwrite a newer manual attempt or stop its timer", async ({ page, request }) => {
  const id = await confirmedDraft(request);
  await page.goto(`/trips/${id}`);
  const gates = Array.from({ length: 3 }, () => {
    let release!: () => void;
    const promise = new Promise<void>(resolve => { release = resolve; });
    return { promise, release };
  });
  let posts = 0;
  let checking = false;
  const traces: string[] = [];
  await page.route(`**/api/trips/${id}/plans/generate`, async route => {
    const attempt = posts++;
    traces.push(route.request().headers()["x-trace-id"]);
    await gates[attempt === 0 ? 0 : 2].promise;
    if (attempt === 0) await route.abort();
    else await route.continue();
  });
  await page.route(`**/api/trips/${id}/plans`, async route => {
    checking = true;
    await gates[1].promise;
    await route.fulfill({ json: { plans: [] } });
  });
  try {
    await page.getByRole("button", { name: "显影旅程", exact: true }).click();
    await expect.poll(() => posts).toBe(1);
    await page.getByRole("button", { name: "停止等待", exact: true }).click();
    await expect.poll(() => checking).toBe(true);
    await page.getByRole("button", { name: "重新显影 →", exact: true }).click();
    await expect.poll(() => posts).toBe(2);
    gates[0].release();
    gates[1].release();
    await expect(page.getByTestId("plan-planning-progress")).toHaveAttribute("data-stage", "planning");
    await expect(page.getByText(/已停止等待|尚未生成新版本/)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "停止等待", exact: true })).toBeEnabled();
    gates[2].release();
    await expect(page.getByTestId("plan-version-select")).toHaveText("第 1 版");
    await expect(page.getByText(/已停止等待|尚未生成新版本/)).toHaveCount(0);
    expect(traces[1]).not.toBe(traces[0]);
  } finally { gates.forEach(gate => gate.release()); }
});

test("unmount discards an outstanding stop check without navigating back", async ({ page, request }) => {
  const id = await confirmedDraft(request);
  await page.goto(`/trips/${id}`);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let checking = false;
  await page.route(`**/api/trips/${id}/plans/generate`, async route => { await gate; await route.abort(); });
  await page.route(`**/api/trips/${id}/plans`, async route => { checking = true; await gate; await route.fulfill({ json: { plans: [] } }); });
  try {
    await page.getByRole("button", { name: "显影旅程", exact: true }).click();
    await page.getByRole("button", { name: "停止等待", exact: true }).click();
    await expect.poll(() => checking).toBe(true);
    await page.locator('a[href="/"]').first().click();
    await expect(page.getByTestId("trip-request-input")).toBeVisible();
    release();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByText(/已停止等待|尚未生成新版本/)).toHaveCount(0);
  } finally { release(); }
});

test("stopping during extraction refreshes the saved request before a new manual retry", async ({ page, request }) => {
  const response = await request.post("/api/trips", { data: { originalRequest: "我想去杭州玩三天，两个人" } });
  const { trip } = await response.json();
  await page.goto(`/trips/${trip.id}`);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let extracted = false;
  let extractionCalls = 0;
  let generationCalls = 0;
  await page.route(`**/api/trips/${trip.id}/request/extract`, async route => {
    extractionCalls++;
    const saved = await route.fetch();
    expect(saved.ok()).toBe(true);
    extracted = true;
    await gate;
    await route.fulfill({ response: saved });
  });
  page.on("request", request => { if (request.url().endsWith("/plans/generate")) generationCalls++; });
  try {
    await page.getByRole("button", { name: "显影旅程", exact: true }).click();
    await expect.poll(() => extracted).toBe(true);
    await expect(page.getByTestId("plan-planning-progress")).toHaveAttribute("data-stage", "understanding");
    await page.getByRole("button", { name: "停止等待", exact: true }).click();
    await expect(page.getByText(/核对时尚未生成新版本/)).toBeVisible();
    await expect(page.getByTestId("compact-trip-header")).toContainText("杭州");
    expect(generationCalls).toBe(0);
    release();
    await page.getByRole("button", { name: "重新显影 →", exact: true }).click();
    await expect(page.getByTestId("plan-version-select")).toHaveText("第 1 版");
    expect(extractionCalls).toBe(1);
    expect(generationCalls).toBe(1);
  } finally { release(); }
});

test("a failed stop check reports uncertainty without generating again", async ({ page, request }) => {
  const id = await confirmedDraft(request);
  await page.goto(`/trips/${id}`);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let posts = 0;
  await page.route(`**/api/trips/${id}/plans/generate`, async route => { posts++; await gate; await route.abort(); });
  await page.route(`**/api/trips/${id}/plans`, route => route.fulfill({ status: 503, json: { error: "Synthetic read failure" } }));
  try {
    await page.getByRole("button", { name: "显影旅程", exact: true }).click();
    await expect.poll(() => posts).toBe(1);
    await page.getByRole("button", { name: "停止等待", exact: true }).click();
    await expect(page.getByTestId("planning-recovery-card").getByRole("alert")).toContainText("暂时无法核对保存结果");
    await expect(page.getByTestId("plan-planning-progress")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "重新显影 →", exact: true })).toBeEnabled();
    expect(posts).toBe(1);
  } finally { release(); }
});
