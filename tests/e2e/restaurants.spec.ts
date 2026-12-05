import fs from "node:fs/promises";
import path from "node:path";
import { database as db } from "./database";
import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { selectPlanView } from "./workspace-helpers";
import { derivePlanCosts } from "../../lib/budget";
import { preparePlanForStorage, validatePlan } from "../../lib/plan";
import { restaurantCatalog } from "../../lib/restaurant-catalog";
import { planFixture, requestFixture } from "../helpers/plan-fixtures";
import { verificationEvidenceDirectory } from "../helpers/evidence-directory";

const evidence = verificationEvidenceDirectory("phase18-browser");
const endpoint = (id: string, version = 1) => `/api/trips/${id}/plans/${version}/restaurants`;
const pricing = { dinerCount: 3, minCents: 1850, maxCents: 2500 };
async function seed(request: APIRequestContext, options: { city?: string; shortWindow?: boolean; locked?: boolean; closed?: boolean; relocated?: boolean; branch?: string } = {}) {
  const response = await request.post("/api/trips", { data: { originalRequest: "餐厅卡隔离演练：两人去长沙，想品尝小吃，不自驾。费用与交通为测试样例。" } });
  expect(response.status()).toBe(201);
  const { trip } = await response.json();
  const snapshot = requestFixture(2, { destination: options.city ?? "长沙", interests: ["美食"], pace: "balanced" });
  expect((await request.patch(`/api/trips/${trip.id}/request`, { data: { expectedRequestRevision: 1, request: snapshot } })).status()).toBe(200);
  expect((await request.post(`/api/trips/${trip.id}/request/confirm`, { data: { expectedRequestRevision: 2 } })).status()).toBe(200);
  const content = planFixture(snapshot), meal = content.events.find((event) => event.id === "d1-lunch")!;
  meal.title = options.branch ?? restaurantCatalog[0].name; meal.locationName = meal.title; meal.locked = options.locked ?? false;
  if (options.shortWindow) { meal.startTime = "13:40"; meal.endTime = "13:50"; }
  const normalized = preparePlanForStorage(content), costs = derivePlanCosts(normalized.events), validation = validatePlan(normalized, snapshot, costs);
  expect(validation.errors).toEqual([]);
  const data = { versionNumber: 1, requestRevision: 2, requestSnapshot: JSON.stringify(snapshot), events: JSON.stringify(normalized.events), costs: JSON.stringify(costs), places: "[]", pendingItems: JSON.stringify(normalized.pendingItems), validationResults: JSON.stringify(validation) };
  const row = await db.planVersion.create({ data: { tripId: trip.id, ...data } });
  await db.trip.update({ where: { id: trip.id }, data: { currentPlanVersionId: row.id, status: "planned" } });
  if (options.closed || options.relocated) await db.evidenceFact.create({ data: { tripId: trip.id, planVersionId: row.id, targetType: "event", targetId: meal.id, field: options.relocated ? "location" : "opening_hours", status: "conflict", evaluationVersion: 1,
    sourceTitle: "营业冲突（隔离测试）", sourceUrl: "https://www.huogongdian.com/stores.html", sourcePublisher: "隔离测试", sourceDateStatus: "applicable", extractedValue: "关闭", searchProvider: "test", searchQuery: "test", retrievedAt: new Date(),
    applicableFrom: new Date(`${meal.date}T00:00:00+08:00`), applicableUntil: new Date(`${meal.date}T23:59:59+08:00`), contentQuote: "门店异常（合成条件）", lastRefreshStatus: "success", conflictReason: options.relocated ? "门店已搬迁，原地址不适用（隔离测试）" : "本次完整用餐时间超出营业时段（隔离测试）" } });
  return { id: trip.id as string, data };
}
async function openMeal(page: Page, id: string, title = restaurantCatalog[0].name) {
  const advisoriesReady = page.waitForResponse((response) => response.request().method() === "GET" && new URL(response.url()).pathname === `/api/trips/${id}/advisories`);
  await page.goto(`/trips/${id}`); await selectPlanView(page, "timeline");
  expect((await advisoriesReady).ok()).toBe(true);
  // Every seed has this lodging reminder; an unmatched restaurant branch has no queue reminder.
  await expect(page.locator("#timeline-event-d1-hotel").getByRole("button", { name: "行程提醒：入住时间尚未确认", exact: true })).toBeVisible();
  await page.getByRole("button", { name: `查看餐厅详情：${title}`, exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("heading", { level: 2, name: title, exact: true })).toBeVisible();
  await expect(page.getByRole("dialog").getByRole("region", { name: "餐厅候选", exact: true })).toBeVisible();
}

test("real meal photograph, sources and one-person/multi-person budgets render at three widths and persist after reopening", async ({ page, request }) => {
  const trip = await seed(request); await fs.mkdir(evidence, { recursive: true }); await fs.writeFile(path.join(evidence, "demo-seed.json"), JSON.stringify(trip.data, null, 2));
  await openMeal(page, trip.id); const dialog = page.getByRole("dialog"), photo = dialog.getByRole("img", { name: /的照片$/ }).first();
  await expect.poll(() => photo.evaluate(image => new URL((image as HTMLImageElement).src).pathname)).toBe("/restaurants/huogongdian-pozi.webp");
  await photo.scrollIntoViewIfNeeded(); await expect.poll(() => photo.evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({ width, height: 1000 }); await photo.scrollIntoViewIfNeeded();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: path.join(evidence, `restaurant-${width}.png`) });
  }
  await dialog.locator("summary").filter({ hasText: "查看菜品来源" }).click();
  await expect(dialog.getByRole("link", { name: "火宫殿官网 · 美食文化" }).first()).toBeVisible();
  await dialog.getByText("排队信息", { exact: true }).scrollIntoViewIfNeeded();
  await expect(dialog.getByText(/^暂无可靠排队信息/)).toBeVisible();
  await page.screenshot({ path: path.join(evidence, "restaurant-facts.png") });
  // Pricing inputs were removed from the drawer; the API still supports meal-specific estimates.
  let saved;
  for (const [index, dinerCount] of [1, 3].entries()) {
    const version = index + 1;
    const previewResponse = await request.post(endpoint(trip.id, version), { data: { action: "preview", expectedEditRevision: 0, eventId: "d1-lunch", candidateId: null, pricing: { ...pricing, dinerCount } } });
    expect(previewResponse.status(), await previewResponse.text()).toBe(200);
    const { preview } = await previewResponse.json();
    expect(preview.canApply).toBe(true);
    expect(preview.pricing).toMatchObject({ ...pricing, dinerCount });
    expect(await db.planVersion.count({ where: { tripId: trip.id } })).toBe(version);
    const applied = await request.post(endpoint(trip.id, version), { data: { action: "apply", expectedEditRevision: 0, eventId: "d1-lunch", previewToken: preview.previewToken } });
    expect(applied.status(), await applied.text()).toBe(200);
    expect((await applied.json()).plan.versionNumber).toBe(version + 1);
    const current = (await (await request.get(`${endpoint(trip.id, version + 1)}?eventId=d1-lunch`)).json()).recommendations;
    expect(current.pricing).toEqual({ ...pricing, dinerCount });
    expect(current.currentMealTotal).toMatchObject({ minCents: 1850 * dinerCount, maxCents: 2500 * dinerCount });
    saved = await db.planVersion.findUniqueOrThrow({ where: { tripId_versionNumber: { tripId: trip.id, versionNumber: version + 1 } } });
  }
  expect(saved).toBeDefined();
  const cost = JSON.parse(saved!.costs).find((item: { id: string }) => item.id === "cost-d1-lunch");
  expect(cost).toMatchObject({ dinerCount: 3, unit: "per_person", unitAmountCents: 1850, unitAmountMaxCents: 2500, certainty: "estimated", paymentStatus: "not_paid" });
  expect(JSON.parse(saved!.requestSnapshot).travelerCount).toBe(2);
  expect((await db.planVersion.findUniqueOrThrow({ where: { tripId_versionNumber: { tripId: trip.id, versionNumber: 1 } } })).costs).toBe(trip.data.costs);
  await page.reload(); await selectPlanView(page, "timeline");
  await page.getByRole("button", { name: `查看餐厅详情：${restaurantCatalog[0].name}`, exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("definition").filter({ hasText: /^3人用餐/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await selectPlanView(page, "budget");
  const budget = page.locator("#plan-panel-budget");
  await expect(budget.getByTestId("budget-cost-list").getByText(/3 人/).first()).toBeVisible();
  await expect(budget.getByText(/55.50/).first()).toBeVisible();
  await page.goto(`/trips/${trip.id}?planVersion=1`); await selectPlanView(page, "timeline");
  await page.getByRole("button", { name: `查看餐厅详情：${restaurantCatalog[0].name}`, exact: true }).click();
  await expect(page.getByRole("dialog").getByText("历史版本只能查看，切换到当前计划后才能更换。", { exact: true })).toBeVisible();
  await fs.writeFile(path.join(evidence, "pricing-result.json"), JSON.stringify({ tripId: trip.id, version: saved!.versionNumber, cost, requestSnapshot: JSON.parse(saved!.requestSnapshot) }, null, 2));
});

test("replacement changes the map point and time in one version, with unavailable details clearly identified", async ({ page, request }) => {
  const trip = await seed(request); await openMeal(page, trip.id); const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /查看餐厅候选/ }).click(); await dialog.getByRole("button", { name: /^新玉楼东/ }).click();
  await expect(dialog.getByRole("heading", { name: /^新玉楼东/ })).toBeVisible();
  await expect(dialog.getByText("暂无可用图片", { exact: true })).toHaveCount(0);
  const actions: string[] = [];
  await page.route(`**${endpoint(trip.id)}`, async (route) => {
    const body = route.request().postDataJSON();
    actions.push(body.action);
    expect(body.expectedEditRevision).toBe(0);
    if (body.action === "preview") expect(body).toMatchObject({ candidateId: "xinyuloudong-wanjiali", pricing: { dinerCount: 2, minCents: null, maxCents: null } });
    if (body.action === "apply") expect(body.previewToken).toEqual(expect.any(String));
    await route.continue();
  });
  await page.screenshot({ path: path.join(evidence, "restaurant-candidate.png") });
  await dialog.getByRole("button", { name: "换成这个", exact: true }).click();
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 2 版");
  expect(actions).toEqual(["preview", "apply"]);
  const row = await db.planVersion.findUniqueOrThrow({ where: { tripId_versionNumber: { tripId: trip.id, versionNumber: 2 } } });
  const meal = JSON.parse(row.events).find((event: { id: string }) => event.id === "d1-lunch"); expect(meal.placeId).toBe("osm:way:273730025:poi"); expect(JSON.parse(row.places)[0].name).toBe("新玉楼东");
  const replacementCost = JSON.parse(row.costs).find((item: { id: string }) => item.id === "cost-d1-lunch");
  expect(replacementCost).toMatchObject({ dinerCount: 2, unitAmountCents: null, certainty: "pending_confirmation", paymentStatus: "not_paid" });
  expect(await db.planVersion.count({ where: { tripId: trip.id } })).toBe(2);
  await selectPlanView(page, "map");
  await expect(page.locator("#plan-panel-map").getByText(/新玉楼东/).first()).toBeVisible();
  await page.reload();
  await selectPlanView(page, "timeline");
  await expect(page.getByRole("button", { name: /查看餐厅详情：新玉楼东/ })).toBeVisible();
  await fs.writeFile(path.join(evidence, "replacement-result.json"), JSON.stringify({ tripId: trip.id, version: row.versionNumber, events: JSON.parse(row.events), places: JSON.parse(row.places), costs: JSON.parse(row.costs) }, null, 2));
});

test("missing images, wrong branches and empty cities never borrow another venue's photograph", async ({ page, request }) => {
  const trip = await seed(request);
  let failedRequests = 0;
  await page.route("**/restaurants/*.webp", (route) => { failedRequests++; return route.abort(); });
  await openMeal(page, trip.id);
  const photos = page.getByRole("dialog").getByRole("img", { name: /的照片$/ });
  await photos.evaluateAll(images => images.forEach(image => { (image as HTMLImageElement).loading = "eager"; }));
  await expect.poll(() => failedRequests).toBeGreaterThan(0);
  await expect(photos).toHaveCount(0);
  const dialog = page.getByRole("dialog"); await expect(dialog.getByText("暂无可用图片", { exact: true })).toHaveCount(0);
  await page.screenshot({ path: path.join(evidence, "restaurant-missing-photo.png") }); await page.keyboard.press("Escape"); await expect(dialog).not.toBeVisible();
  const wrongBranch = await seed(request, { branch: "火宫殿东塘店" }); await openMeal(page, wrongBranch.id, "火宫殿东塘店");
  await expect(page.getByRole("dialog").getByRole("region", { name: "当前行程安排档案卡", exact: true })).toContainText("火宫殿东塘店");
  await expect(page.getByRole("dialog").getByRole("img")).toHaveCount(0);
  const other = await seed(request, { city: "杭州" }); const result = await request.get(`${endpoint(other.id)}?eventId=d1-lunch`); expect((await result.json()).recommendations).toMatchObject({ current: null, candidates: [] });
});

test("opening conflicts, overlong replacements and locked meals cannot overwrite the plan", async ({ page, request }) => {
  const closed = await seed(request, { closed: true }); await openMeal(page, closed.id);
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/本次完整用餐时间超出营业时段/).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(evidence, "restaurant-opening-conflict.png") });
  const retaining = await request.post(endpoint(closed.id), { data: { action: "preview", eventId: "d1-lunch", candidateId: null, pricing } });
  expect(retaining.status()).toBe(200);
  const retainedPreview = (await retaining.json()).preview;
  expect(retainedPreview.canApply).toBe(false);
  expect(retainedPreview.conflicts.length).toBeGreaterThan(0);
  expect(await db.planVersion.count({ where: { tripId: closed.id } })).toBe(1);

  const short = await seed(request, { shortWindow: true }); await openMeal(page, short.id);
  const shortDialog = page.getByRole("dialog");
  await shortDialog.getByRole("button", { name: /查看餐厅候选/ }).click();
  await shortDialog.getByRole("button", { name: /^小二面店/ }).click();
  const previewResponse = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === endpoint(short.id) && response.request().postDataJSON().action === "preview");
  await shortDialog.getByRole("button", { name: "换成这个", exact: true }).click();
  const response = await previewResponse;
  expect(response.status()).toBe(200);
  const { preview } = await response.json();
  expect(preview.canApply).toBe(false);
  expect(preview.conflicts.length).toBeGreaterThan(0);
  await expect(shortDialog.getByRole("alert")).toContainText(preview.conflicts[0]);
  await expect(shortDialog.getByRole("button", { name: "换成这个", exact: true })).toBeEnabled();
  expect(await db.planVersion.count({ where: { tripId: short.id } })).toBe(1);

  const locked = await seed(request, { locked: true });
  expect((await request.post(endpoint(locked.id), { data: { action: "preview", eventId: "d1-lunch", candidateId: null, pricing } })).status()).toBe(409);
  await openMeal(page, locked.id);
  await page.getByRole("dialog").getByRole("button", { name: /查看餐厅候选/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: /^小二面店/ }).click();
  await expect(page.getByRole("dialog").getByRole("button", { name: "换成这个", exact: true })).toBeDisabled();
  expect(await db.planVersion.count({ where: { tripId: locked.id } })).toBe(1);
});

test("read and apply failures retry the selected restaurant; untrusted writes are rejected", async ({ page, request }) => {
  const trip = await seed(request); let failRead = true, failSave = true;
  await page.route(`**${endpoint(trip.id)}*`, async (route) => {
    if (route.request().method() === "GET" && route.request().url().includes("eventId=d1-lunch") && failRead) { failRead = false; return route.fulfill({ status: 503, json: { error: "隔离测试：资料暂不可用" } }); }
    if (route.request().method() === "POST" && route.request().postDataJSON().action === "apply" && failSave) { failSave = false; return route.fulfill({ status: 503, json: { error: "隔离测试：保存暂不可用" } }); }
    await route.continue();
  });
  await page.goto(`/trips/${trip.id}`); await selectPlanView(page, "timeline");
  await page.getByRole("button", { name: `查看餐厅详情：${restaurantCatalog[0].name}`, exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "重试读取" }).click();
  await dialog.getByRole("button", { name: /查看餐厅候选/ }).click();
  await dialog.getByRole("button", { name: /^小二面店/ }).click();
  await dialog.getByRole("button", { name: "换成这个", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("隔离测试：保存暂不可用");
  await expect(dialog.getByRole("heading", { name: /^小二面店/, level: 2 })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "换成这个", exact: true })).toBeEnabled();
  expect(await db.planVersion.count({ where: { tripId: trip.id } })).toBe(1);
  const bad = await request.post(endpoint(trip.id), { headers: { Origin: "https://foreign.example" }, data: { action: "preview", eventId: "d1-lunch", candidateId: null, pricing } }); expect(bad.status()).toBe(403);
  const forged = await request.post(endpoint(trip.id), { data: { action: "apply", eventId: "d1-lunch", previewToken: "forged" } }); expect(forged.status()).toBe(409);
  for (const token of [{}, { selectionToken: "forged" }]) {
    const untrusted = await request.post(endpoint(trip.id), { data: { action: "preview", expectedEditRevision: 0, eventId: "d1-lunch", candidateId: "source:forged", pricing, ...token } });
    expect(untrusted.status()).toBe(409);
    expect((await untrusted.json()).error).toContain("来源候选已过期或不属于当前安排");
  }
  expect(await db.planVersion.count({ where: { tripId: trip.id } })).toBe(1);
  await dialog.getByRole("button", { name: "换成这个", exact: true }).click();
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 2 版");
  const saved = await db.planVersion.findUniqueOrThrow({ where: { tripId_versionNumber: { tripId: trip.id, versionNumber: 2 } } });
  expect(JSON.parse(saved.costs).find((cost: { id: string }) => cost.id === "cost-d1-lunch")).toMatchObject({ dinerCount: 2, unitAmountCents: 1800, unitAmountMaxCents: 1800, certainty: "estimated", paymentStatus: "not_paid" });
  expect(await db.planVersion.count({ where: { tripId: trip.id } })).toBe(2);
});

test("a pending replacement blocks closing, navigation cancels it, and a timeout cannot apply late", async ({ page, request }) => {
  const trip = await seed(request);
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  const firstRequest = page.waitForRequest((request) => request.method() === "POST" && new URL(request.url()).pathname === endpoint(trip.id) && request.postDataJSON().action === "preview", { timeout: 30_000 });
  const actions: string[] = [];
  await page.route(`**${endpoint(trip.id)}`, async (route) => {
    actions.push(route.request().postDataJSON().action); await firstGate;
    await route.fulfill({ status: 503, json: { error: "隔离迟到响应" } }).catch(() => undefined);
  });
  await openMeal(page, trip.id);
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /查看餐厅候选/ }).click();
  await dialog.getByRole("button", { name: /^小二面店/ }).click();
  await dialog.getByRole("button", { name: "换成这个", exact: true }).click();
  try {
    await firstRequest;
    await expect(dialog.getByRole("button", { name: "关闭餐厅详情", exact: true })).toBeDisabled();
    await page.keyboard.press("Escape"); await expect(dialog).toBeVisible();
    await page.goto("/trips");
  } finally { releaseFirst(); }
  expect(await db.planVersion.count({ where: { tripId: trip.id } })).toBe(1);
  await page.unroute(`**${endpoint(trip.id)}`);
  await openMeal(page, trip.id);
  await dialog.getByRole("button", { name: /查看餐厅候选/ }).click();
  await dialog.getByRole("button", { name: /^小二面店/ }).click();
  await page.clock.install();
  let releaseTimeout!: () => void;
  const timeoutGate = new Promise<void>((resolve) => { releaseTimeout = resolve; });
  const timedRequest = page.waitForRequest((request) => request.method() === "POST" && new URL(request.url()).pathname === endpoint(trip.id) && request.postDataJSON().action === "preview", { timeout: 30_000 });
  await page.route(`**${endpoint(trip.id)}`, async (route) => {
    actions.push(route.request().postDataJSON().action); await timeoutGate;
    await route.fulfill({ status: 503, json: { error: "隔离超时响应" } }).catch(() => undefined);
  });
  await dialog.getByRole("button", { name: "换成这个", exact: true }).click();
  try {
    await timedRequest;
    await page.clock.fastForward(121_000);
    await expect(dialog.getByRole("alert")).toContainText("更换流程超时了");
    await expect(dialog.getByRole("button", { name: "换成这个", exact: true })).toBeEnabled();
    await dialog.getByRole("button", { name: "关闭餐厅详情", exact: true }).click();
  } finally { releaseTimeout(); }
  await expect(dialog).not.toBeVisible();
  expect(actions).toEqual(["preview", "preview"]);
  expect(await db.planVersion.count({ where: { tripId: trip.id } })).toBe(1);
  const current = await db.trip.findUniqueOrThrow({ where: { id: trip.id } });
  const original = await db.planVersion.findUniqueOrThrow({ where: { tripId_versionNumber: { tripId: trip.id, versionNumber: 1 } } });
  expect(current.currentPlanVersionId).toBe(original.id);
  expect(original.events).toBe(trip.data.events);
});

test("a sourced relocation stops retaining the old branch and still offers alternatives", async ({ page, request }) => {
  const trip = await seed(request, { relocated: true }); await openMeal(page, trip.id); const dialog = page.getByRole("dialog");
  const retaining = await request.post(endpoint(trip.id), { data: { action: "preview", eventId: "d1-lunch", candidateId: null, pricing } });
  expect(retaining.status()).toBe(200);
  expect((await retaining.json()).preview.canApply).toBe(false);
  await dialog.getByText(/门店位置来源冲突/).scrollIntoViewIfNeeded(); await expect(dialog.getByText(/门店已搬迁/).first()).toBeVisible();
  await page.screenshot({ path: path.join(evidence, "restaurant-relocated.png") });
  await dialog.getByRole("button", { name: /查看餐厅候选/ }).click(); await expect(dialog.getByRole("button", { name: /^小二面店/ })).toBeVisible();
  expect(await db.planVersion.count({ where: { tripId: trip.id } })).toBe(1);
});

test("concurrent applies consume a preview once and reject stale pricing mutations", async ({ request }) => {
  const trip = await seed(request);
  const previewResponse = await request.post(endpoint(trip.id), { data: { action: "preview", expectedEditRevision: 0, eventId: "d1-lunch", candidateId: null, pricing } });
  expect(previewResponse.status()).toBe(200);
  const { preview } = await previewResponse.json();
  expect(preview.canApply).toBe(true);
  const body = { action: "apply", expectedEditRevision: 0, eventId: "d1-lunch", previewToken: preview.previewToken };
  const results = await Promise.all([request.post(endpoint(trip.id), { data: body }), request.post(endpoint(trip.id), { data: body })]);
  expect(results.map((result) => result.status()).sort()).toEqual([200, 409]);
  const stale = await request.post(endpoint(trip.id), { data: { action: "preview", expectedEditRevision: 0, eventId: "d1-lunch", candidateId: null, pricing } });
  expect(stale.status()).toBe(409);
  expect(await db.planVersion.count({ where: { tripId: trip.id } })).toBe(2);
  const saved = await db.planVersion.findUniqueOrThrow({ where: { tripId_versionNumber: { tripId: trip.id, versionNumber: 2 } } });
  expect(JSON.parse(saved.costs).find((cost: { id: string }) => cost.id === "cost-d1-lunch")).toMatchObject({ dinerCount: pricing.dinerCount, unitAmountCents: pricing.minCents, unitAmountMaxCents: pricing.maxCents });
  expect((await db.planVersion.findUniqueOrThrow({ where: { tripId_versionNumber: { tripId: trip.id, versionNumber: 1 } } })).costs).toBe(trip.data.costs);
});
