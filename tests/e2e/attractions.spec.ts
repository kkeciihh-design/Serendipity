import fs from "node:fs/promises";
import path from "node:path";
import { database as db } from "./database";
import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { selectPlanView } from "./workspace-helpers";
import { derivePlanCosts } from "../../lib/budget";
import { preparePlanForStorage, validatePlan } from "../../lib/plan";
import { getAttractionCatalogEntry } from "../../lib/attraction-catalog";
import { placeIdentity, placeSchema } from "../../lib/places";
import { planFixture, requestFixture } from "../helpers/plan-fixtures";
import { verificationEvidenceDirectory } from "../helpers/evidence-directory";

const evidence = verificationEvidenceDirectory("phase17-browser");

async function seed(request: APIRequestContext, options: { city?: string; shortWindow?: boolean; locked?: boolean } = {}) {
  const response = await request.post("/api/trips", { data: { originalRequest: "景点卡隔离演练：两人去长沙，喜欢历史文化和博物馆，节奏舒缓，不自驾。" } });
  expect(response.status()).toBe(201);
  const { trip } = await response.json();
  const snapshot = requestFixture(2, { destination: options.city ?? "长沙", pace: "relaxed", interests: ["历史文化", "博物馆"] });
  expect((await request.patch(`/api/trips/${trip.id}/request`, { data: { expectedRequestRevision: 1, request: snapshot } })).status()).toBe(200);
  expect((await request.post(`/api/trips/${trip.id}/request/confirm`, { data: { expectedRequestRevision: 2 } })).status()).toBe(200);
  const content = planFixture(snapshot);
  const entry = getAttractionCatalogEntry("hunan-museum")!;
  const activity = content.events.find((event) => event.id === "d1-activity")!;
  activity.title = entry.name;
  activity.locationName = entry.name;
  activity.locked = options.locked ?? false;
  if (options.shortWindow) { activity.startTime = "11:45"; activity.endTime = "12:00"; }
  const place = !options.city && entry.location ? placeSchema.parse({ ...entry.location,
    id: placeIdentity(entry.location, "poi"), precision: "poi", confirmation: "user_confirmed",
    confirmedAt: new Date().toISOString(), source: "OpenStreetMap / Nominatim",
  }) : null;
  if (place) activity.placeId = place.id;
  const normalized = preparePlanForStorage(content);
  const costs = derivePlanCosts(normalized.events);
  const validation = validatePlan(normalized, snapshot, costs);
  expect(validation.errors).toEqual([]);
  const data = { versionNumber: 1, requestRevision: 2, requestSnapshot: JSON.stringify(snapshot),
    events: JSON.stringify(normalized.events), costs: JSON.stringify(costs), places: JSON.stringify(place ? [place] : []),
    pendingItems: JSON.stringify(normalized.pendingItems), validationResults: JSON.stringify(validation) };
  const row = await db.planVersion.create({ data: { tripId: trip.id, ...data } });
  await db.trip.update({ where: { id: trip.id }, data: { currentPlanVersionId: row.id, status: "planned" } });
  return { id: trip.id as string, planId: row.id, data };
}

async function timeline(page: Page, id: string) {
  const loaded = page.waitForResponse(response => response.request().method() === "GET" && response.url().includes(`/api/trips/${id}/plans/`) && new URL(response.url()).pathname.endsWith("/attractions"));
  await page.goto(`/trips/${id}`);
  // The server-rendered trigger can be visible before the card hydrates.
  await loaded;
  await selectPlanView(page, "timeline");
}
const endpoint = (id: string, version = 1) => `/api/trips/${id}/plans/${version}/attractions`;

test("real local photographs and trip reasons remain usable at three widths; a replacement persists one version and a new map place", async ({ page, request }) => {
  const trip = await seed(request);
  await fs.mkdir(evidence, { recursive: true });
  await fs.writeFile(path.join(evidence, "demo-seed.json"), JSON.stringify(trip.data, null, 2));
  await timeline(page, trip.id);
  await page.setViewportSize({ width: 390, height: 844 });
  const refinementDock = page.locator('[data-review="refinement-dock"]');
  await expect(refinementDock).toBeVisible();
  await page.getByRole("button", { name: /景点详情.*湖南博物院/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "湖南博物院", level: 2, exact: true })).toBeVisible();
  await expect(dialog.getByText(/博物馆/).first()).toBeVisible();
  const candidateSearch = dialog.locator('form[data-review="candidate-search-form"]');
  await expect(candidateSearch).toBeVisible();
  const amapFallback = candidateSearch.getByRole("link", { name: /在高德地图网页版搜索/ });
  await expect(amapFallback).toHaveAttribute("target", "_blank");
  await expect(amapFallback).toHaveAttribute("rel", "noopener noreferrer");
  await expect(candidateSearch.getByText("搜店不是必经步骤，你可以直接在时间轴编辑名称与备注。", { exact: true })).toBeVisible();
  await expect(candidateSearch.getByRole("link", { name: "去设置地图服务（免费高德地图 Key）", exact: true })).toHaveAttribute("href", "/settings#sources");
  const photo = dialog.getByRole("img", { name: "长沙湖南博物院的照片", exact: true }).first();
  await expect(photo).toBeVisible();
  await expect.poll(() => photo.evaluate(image => new URL((image as HTMLImageElement).src).pathname)).toBe("/attractions/hunan-museum.webp");
  await expect.poll(() => photo.evaluate((image) => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(dialog).toBeVisible();
  await expect(refinementDock).toBeHidden();
  await dialog.getByRole("button", { name: "关闭景点详情", exact: true }).click();
  await expect(refinementDock).toBeVisible();
  await page.getByRole("button", { name: /景点详情.*湖南博物院/ }).click();
  for (const width of [390, 768, 1440]) {
    const height = width === 390 ? 844 : 900;
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    if (width === 390) {
      const drawer = await dialog.locator(":scope > div").boundingBox();
      expect(drawer).not.toBeNull();
      expect(drawer!.y + drawer!.height).toBeGreaterThanOrEqual(height - 1);
    }
    await page.screenshot({ path: path.join(evidence, `attraction-${width}.png`), fullPage: false });
  }
  await dialog.locator("summary").filter({ hasText: "查看门票来源" }).click();
  await dialog.locator("summary").filter({ hasText: "查看预约来源" }).click();
  await dialog.getByText("门票", { exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(evidence, "attraction-facts.png"), fullPage: false });
  await dialog.getByRole("button", { name: /查看其他候选/ }).click();
  await dialog.getByRole("button", { name: /^岳麓书院/ }).click();
  const actions: string[] = [];
  let releaseApply!: () => void;
  const applyGate = new Promise<void>((resolve) => { releaseApply = resolve; });
  const started = page.waitForRequest((request) => request.method() === "POST" && new URL(request.url()).pathname === endpoint(trip.id) && request.postDataJSON().action === "apply", { timeout: 30_000 });
  await page.route(`**${endpoint(trip.id)}`, async (route) => {
    const body = route.request().postDataJSON();
    actions.push(body.action);
    expect(body.expectedEditRevision).toBe(0);
    if (body.action === "preview") {
      expect(body.candidateId).toBe("yuelu-academy");
    }
    if (body.action === "apply") {
      expect(body.candidateId).toBe("yuelu-academy");
      expect(body.previewToken).toEqual(expect.any(String));
      await applyGate;
    }
    await route.continue();
  });
  await dialog.getByRole("button", { name: "换成这个", exact: true }).click();
  try {
    await started;
    expect(await db.planVersion.count({ where: { tripId: trip.id } })).toBe(1);
    await expect(dialog.getByRole("button", { name: "关闭景点详情", exact: true })).toBeDisabled();
    await page.screenshot({ path: path.join(evidence, "replacement-in-progress.png"), fullPage: false });
    const applied = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === endpoint(trip.id) && response.request().postDataJSON().action === "apply", { timeout: 30_000 });
    releaseApply();
    const response = await applied;
    const result = await response.json();
    expect(response.status(), result.error ?? response.statusText()).toBe(200);
    expect(result.error).toBeUndefined();
    expect(result.plan.versionNumber).toBe(2);
  } finally { releaseApply(); }
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 2 版");
  const saved = await db.planVersion.findUniqueOrThrow({ where: { tripId_versionNumber: { tripId: trip.id, versionNumber: 2 } } });
  const events = JSON.parse(saved.events);
  const changed = events.find((event: { id: string }) => event.id === "d1-activity");
  expect(changed.locationName).toContain("岳麓书院");
  expect(changed.placeId).not.toBe(JSON.parse(trip.data.events).find((event: { id: string }) => event.id === "d1-activity").placeId);
  expect(JSON.parse(saved.places).some((place: { id: string }) => place.id === changed.placeId)).toBe(true);
  expect(await db.planVersion.count({ where: { tripId: trip.id } })).toBe(2);
  expect(actions).toEqual(["preview", "apply"]);
  expect((await db.planVersion.findUniqueOrThrow({ where: { id: trip.planId } })).events).toBe(trip.data.events);
  await page.reload();
  await selectPlanView(page, "timeline");
  await expect(page.getByRole("button", { name: /景点详情.*岳麓书院/ })).toBeVisible();
  await page.goto(`/trips/${trip.id}?planVersion=1`);
  await selectPlanView(page, "timeline");
  await page.getByRole("button", { name: /景点详情.*湖南博物院/ }).click();
  await expect(page.getByRole("dialog").getByText(/历史版本/).first()).toBeVisible();
  await fs.writeFile(path.join(evidence, "replacement-result.json"), JSON.stringify({ tripId: trip.id, version: saved.versionNumber, event: changed, costs: JSON.parse(saved.costs), places: JSON.parse(saved.places) }, null, 2));
});

test("failed images degrade honestly and another city never borrows the Changsha photograph", async ({ page, request }) => {
  const trip = await seed(request);
  let failedRequests = 0;
  await page.route("**/attractions/*.webp", (route) => { failedRequests++; return route.abort("failed"); });
  await timeline(page, trip.id);
  await page.getByRole("button", { name: /景点详情.*湖南博物院/ }).click();
  const dialog = page.getByRole("dialog");
  await expect.poll(() => failedRequests).toBeGreaterThan(0);
  await expect(dialog.getByRole("img")).toHaveCount(0);
  await expect(dialog.getByText("暂无可用图片", { exact: false })).toHaveCount(0);
  await expect(dialog.getByRole("heading", { name: "湖南博物院", exact: true })).toBeVisible();
  await fs.mkdir(evidence, { recursive: true });
  await page.screenshot({ path: path.join(evidence, "missing-photo.png"), fullPage: false });
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  const other = await seed(request, { city: "杭州" });
  const result = await request.get(`${endpoint(other.id)}?eventId=d1-activity`);
  expect(result.status()).toBe(200);
  expect((await result.json()).recommendations.current).toBeNull();
});

test("keep is persisted without inventing a reservation and stale or untrusted mutations cannot write", async ({ request }) => {
  const trip = await seed(request);
  const foreign = await request.post(endpoint(trip.id), { headers: { Origin: "https://foreign.example" }, data: { action: "keep", eventId: "d1-activity" } });
  expect(foreign.status()).toBe(403);
  for (const token of [{}, { selectionToken: "forged" }]) {
    const untrusted = await request.post(endpoint(trip.id), { data: { action: "preview", expectedEditRevision: 0, eventId: "d1-activity", candidateId: "source:forged", ...token } });
    expect(untrusted.status()).toBe(409);
    expect((await untrusted.json()).error).toContain("来源候选已过期或不属于当前安排");
  }
  expect(await db.planVersion.count({ where: { tripId: trip.id } })).toBe(1);
  const malformed = await request.post(endpoint(trip.id), { data: { action: "apply", eventId: "d1-activity", candidateId: "yuelu-academy", previewToken: "forged" } });
  expect([400, 409]).toContain(malformed.status());
  const kept = await request.post(endpoint(trip.id), { data: { action: "keep", eventId: "d1-activity", candidateId: "hunan-museum" } });
  expect(kept.status(), await kept.text()).toBe(200);
  const plan = (await kept.json()).plan;
  expect(plan.versionNumber).toBe(2);
  expect(plan.events.find((event: { id: string }) => event.id === "d1-activity").status).not.toBe("confirmed");
  const stale = await request.post(endpoint(trip.id), { data: { action: "keep", eventId: "d1-activity", candidateId: "hunan-museum" } });
  expect(stale.status()).toBe(409);
  expect(await db.planVersion.count({ where: { tripId: trip.id } })).toBe(2);
});

test("an overlong replacement and a locked event cannot silently overwrite the itinerary", async ({ request }) => {
  const trip = await seed(request, { shortWindow: true });
  const response = await request.post(endpoint(trip.id), { data: { action: "preview", eventId: "d1-activity", candidateId: "yuelu-academy" } });
  if (response.ok()) {
    const { preview } = await response.json();
    expect(preview.canApply).toBe(false);
    expect(preview.conflicts.length).toBeGreaterThan(0);
  } else expect([400, 409]).toContain(response.status());
  expect(await db.planVersion.count({ where: { tripId: trip.id } })).toBe(1);
  const locked = await seed(request, { locked: true });
  const result = await request.get(`${endpoint(locked.id)}?eventId=d1-activity`);
  expect((await result.json()).recommendations.canReplace).toBe(false);
  expect((await request.post(endpoint(locked.id), { data: { action: "preview", eventId: "d1-activity", candidateId: "yuelu-academy" } })).status()).toBe(409);
});

test("read and save failures expose retry without losing the current choice", async ({ page, request }) => {
  const trip = await seed(request);
  let failRead = true, failSave = true;
  await page.route(`**${endpoint(trip.id)}*`, async (route) => {
    if (route.request().method() === "GET" && failRead) {
      failRead = false;
      return route.fulfill({ status: 503, json: { error: "隔离测试：资料暂不可用" } });
    }
    if (route.request().method() === "POST" && failSave) {
      failSave = false;
      return route.fulfill({ status: 503, json: { error: "隔离测试：保存暂不可用" } });
    }
    await route.continue();
  });
  await timeline(page, trip.id);
  await page.getByRole("button", { name: /景点详情.*湖南博物院/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "重试读取" }).click();
  const keep = dialog.getByRole("button", { name: "保留当前景点", exact: true });
  await expect(keep).toBeEnabled();
  await keep.click();
  await expect(dialog.getByRole("alert")).toContainText("保存暂不可用");
  expect(await db.planVersion.count({ where: { tripId: trip.id } })).toBe(1);
  await keep.click();
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 2 版");
  expect(await db.planVersion.count({ where: { tripId: trip.id } })).toBe(2);
});

test("a replacement timeout restores controls and its late preview cannot apply", async ({ page, request }) => {
  const trip = await seed(request);
  await timeline(page, trip.id);
  await page.getByRole("button", { name: /景点详情.*湖南博物院/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /查看其他候选/ }).click();
  await dialog.getByRole("button", { name: /^岳麓书院/ }).click();
  await page.clock.install();
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const started = page.waitForRequest((request) => request.method() === "POST" && new URL(request.url()).pathname === endpoint(trip.id) && request.postDataJSON().action === "preview", { timeout: 30_000 });
  const actions: string[] = [];
  await page.route(`**${endpoint(trip.id)}`, async (route) => {
    actions.push(route.request().postDataJSON().action);
    await held;
    await route.fulfill({ status: 503, json: { error: "隔离测试：迟到响应" } }).catch(() => {});
  });
  await dialog.getByRole("button", { name: "换成这个", exact: true }).click();
  try {
    await started;
    await expect(dialog.getByRole("button", { name: "关闭景点详情", exact: true })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await page.clock.fastForward(121_000);
    await expect(dialog.getByRole("alert")).toContainText("更换流程超时了");
    await expect(dialog.getByRole("button", { name: "换成这个", exact: true })).toBeEnabled();
    await dialog.getByRole("button", { name: "关闭景点详情", exact: true }).click();
  } finally { release(); }
  await expect(dialog).not.toBeVisible();
  await page.getByRole("button", { name: /景点详情.*湖南博物院/ }).click();
  await expect(page.getByRole("dialog").getByRole("button", { name: "保留当前景点", exact: true })).toBeEnabled();
  expect(actions).toEqual(["preview"]);
  expect(await db.planVersion.count({ where: { tripId: trip.id } })).toBe(1);
  expect((await db.trip.findUniqueOrThrow({ where: { id: trip.id } })).currentPlanVersionId).toBe(trip.planId);
});
