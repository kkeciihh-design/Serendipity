import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { database as db } from "./database";
import type { APIRequestContext, Route } from "@playwright/test";
import { test, expect } from "./fixtures";
import { exportFixture, PRIVATE_ADDRESS } from "../helpers/export-fixtures";
import { tripDisplayTitle } from "../../lib/trip-title";
import { verificationEvidenceDirectory } from "../helpers/evidence-directory";
const evidence = verificationEvidenceDirectory("phase24-browser");
async function seed(request: APIRequestContext, days = 2) {
  const s = await exportFixture(days), p = s.plan;
  const response = await request.post("/api/trips", { data: { originalRequest: `阶段24手机一页版${days}日合成样例，无真实订单。` } }); expect(response.status()).toBe(201);
  const { trip } = await response.json();
  await request.patch(`/api/trips/${trip.id}/request`, { data: { expectedRequestRevision: 1, request: p.requestSnapshot } });
  await request.post(`/api/trips/${trip.id}/request/confirm`, { data: { expectedRequestRevision: 2 } });
  const row = await db.planVersion.create({ data: { tripId: trip.id, versionNumber: 1, requestRevision: 2, requestSnapshot: JSON.stringify(p.requestSnapshot),
    events: JSON.stringify(p.events), costs: JSON.stringify(p.costs), tickets: JSON.stringify(p.tickets), pendingItems: JSON.stringify(p.pendingItems), validationResults: JSON.stringify(p.validationResults) } });
  await db.trip.update({ where: { id: trip.id }, data: { currentPlanVersionId: row.id, status: "planned" } });
  return { id: trip.id as string, snapshot: p.requestSnapshot };
}
for (const days of [2, 4]) test(`T22/T26: ${days}-day actual download opens offline without JavaScript in a touch mobile context`, async ({ page, request, browser }) => {
  await fs.mkdir(evidence, { recursive: true }); const trip = await seed(request, days);
  // Save real preparation and execution state through their existing APIs.
  const checklist = await (await request.get(`/api/trips/${trip.id}/checklist?planVersion=1`)).json();
  const view = checklist.checklist ?? checklist;
  const saved = await request.post(`/api/trips/${trip.id}/checklist`, { data: { expectedPlanVersion: 1, expectedRevision: view.revision, expectedBasis: view.basis, change: { action: "complete", id: view.items[0].id, completed: true } } }); expect(saved.ok()).toBe(true);
  await request.post(`/api/trips/${trip.id}/execution`, { data: { expectedPlanVersion: 1, expectedRevision: 0, change: { action: "start", eventId: "d1-activity" } } });
  await request.post(`/api/trips/${trip.id}/execution`, { data: { expectedPlanVersion: 1, expectedRevision: 1, change: { action: "complete", eventId: "d1-activity" } } });
  await page.setViewportSize({ width: 390, height: 844 }); await page.goto(`/trips/${trip.id}/mobile`);
  const settings = page.getByRole("region", { name: "导出设置", exact: true });
  await expect(settings.getByText("外出断网也能随身翻看，手机离线 HTML 首选。", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "预览", exact: true }).getByText("成品预览", { exact: true })).toBeVisible();
  await expect(settings.getByRole("combobox")).toHaveCount(1);
  await expect(settings.getByRole("checkbox")).toHaveCount(1);
  await expect(settings.getByRole("checkbox", { name: "隐藏住址与座位号" })).toBeChecked();
  await page.getByRole("button", { name: "生成手机一页版", exact: true }).click();
  const preview = page.frameLocator('iframe[title="手机一页版预览"]');
  const savedTrip = await db.trip.findUniqueOrThrow({ where: { id: trip.id } });
  await expect(preview.getByRole("heading", { level: 1 })).toHaveText(tripDisplayTitle({ ...savedTrip, snapshot: trip.snapshot }));
  await expect(page.locator('iframe[title="手机一页版预览"]')).toHaveAttribute("sandbox", "");
  await expect(page.locator('iframe[title="手机一页版预览"]')).toHaveAttribute("srcdoc", /<!doctype html>/i);
  const previewDay = trip.snapshot.endDate!;
  await preview.getByRole("navigation").getByRole("link", { name: previewDay.slice(5) + " · 第" + days + "天" }).click();
  await expect(preview.locator("section.day")).toHaveCount(days);
  expect(await preview.locator("#day-" + previewDay).evaluate(element => element.ownerDocument.location.href)).toBe("about:srcdoc#day-" + previewDay);
  expect(await preview.locator("#day-" + previewDay).evaluate(element => element.getBoundingClientRect().top)).toBeLessThan(220);
  await preview.getByRole("link", { name: "回到顶部 ↑", exact: true }).click();
  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({ width, height: 1000 }); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole("region", { name: "预览", exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(evidence, `panel-${days}days-${width}.png`), fullPage: true });
  }
  const downloadEvent = page.waitForEvent("download"); await page.getByRole("link", { name: "下载文件" }).click(); const download = await downloadEvent;
  const filePath = path.join(evidence, `${days}days-offline.html`); await download.saveAs(filePath);
  const html = await fs.readFile(filePath, "utf8"); expect(html).not.toContain(PRIVATE_ADDRESS); expect(html).not.toContain("08车06A");
  expect(html).toContain("☑ 已确认"); expect(html).toContain("已手动完成"); expect(html).toContain("22:55"); expect(html).toContain("前一天");
  const panel = await (await request.get(`/api/trips/${trip.id}/exports`)).json(), metadata = panel.files[0];
  expect(createHash("sha256").update(html).digest("hex")).toBe(metadata.sha256);
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1, javaScriptEnabled: false });
  const external: string[] = []; mobile.on("request", (r) => { if (/^https?:/.test(r.url())) external.push(r.url()); });
  await mobile.setOffline(true); const offline = await mobile.newPage(); await offline.goto(pathToFileURL(filePath).href);
  await expect(offline.locator("section.day")).toHaveCount(days);
  await expect(offline.getByText("☑ 已确认", { exact: false })).toBeVisible();
  const lastDay = trip.snapshot.endDate!, dayLink = offline.getByRole("navigation").getByRole("link", { name: `${lastDay.slice(5)} · 第${days}天` });
  await dayLink.click(); expect(offline.url()).toContain(`#day-${lastDay}`);
  expect(await offline.locator(`#day-${lastDay}`).evaluate((el) => el.getBoundingClientRect().top)).toBeLessThan(220);
  expect(await offline.locator(`#day-${lastDay}`).evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(await offline.getByRole("navigation").evaluate((el) => el.getBoundingClientRect().bottom));
  expect(await offline.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await offline.screenshot({ path: path.join(evidence, `offline-${days}days-last-day.png`) });
  await offline.getByRole("link", { name: "回到顶部 ↑", exact: true }).click();
  await offline.screenshot({ path: path.join(evidence, `offline-${days}days-full.png`), fullPage: true });
  expect(external).toEqual([]); await offline.reload(); await expect(offline.getByRole("heading", { name: "关键时间红线" })).toBeVisible();
  await mobile.close(); await page.reload(); await expect(page.getByRole("link", { name: "下载文件" })).toBeVisible();
  const reopened = await browser.newPage(); await reopened.goto(`/trips/${trip.id}/mobile`); await expect(reopened.getByRole("link", { name: "下载文件" })).toBeVisible(); await reopened.close();
  const row = await db.trip.findUniqueOrThrow({ where: { id: trip.id }, include: { currentPlanVersion: true, request: true, execution: true, checklist: true } });
  await fs.writeFile(path.join(evidence, `synthetic-${days}days.json`), JSON.stringify(row, null, 2));
  await fs.writeFile(path.join(evidence, `offline-${days}days-result.json`), JSON.stringify({ environment: "Windows Edge; mobile/touch viewport emulation, not a physical phone", javaScriptEnabled: false, offline: true, externalRequests: external, days, file: filePath, metadata }, null, 2));
});
test("T29: changed request never changes export basis; one-day options, privacy opt-in and retained old bytes", async ({ page, request }) => {
  const trip = await seed(request, 4);
  await request.patch(`/api/trips/${trip.id}/request`, { data: { expectedRequestRevision: 2, request: { ...trip.snapshot, startDate: "2040-01-01", endDate: "2040-01-04", travelerCount: 20, budgetAmountCents: 900000 } } });
  await page.goto(`/trips/${trip.id}/mobile`); await page.getByLabel("导出日期").selectOption(trip.snapshot.startDate!);
  await page.getByRole("checkbox", { name: "隐藏住址与座位号" }).uncheck();
  await page.getByRole("button", { name: "生成手机一页版", exact: true }).click();
  const preview = page.frameLocator("iframe"); await expect(preview.getByText(/计划待更新：/)).toBeVisible();
  await expect(preview.locator("section.day")).toHaveCount(1); await expect(preview.getByText(/4 人/)).toBeVisible(); await expect(preview.getByText(/08车06A/)).toBeVisible();
  await expect(preview.getByText(/9000 元/)).toHaveCount(0);
  const { files } = await (await request.get(`/api/trips/${trip.id}/exports`)).json();
  const original = await (await request.get(`/api/trips/${trip.id}/exports/${files[0].id}`)).text();
  expect(original).toContain(PRIVATE_ADDRESS); expect(original).toContain("1500 元"); expect(original).not.toContain("2040-01-01");
  await page.getByRole("checkbox", { name: "隐藏住址与座位号" }).check(); await expect(page.getByRole("region", { name: "预览", exact: true }).getByRole("status")).toContainText("旧文件");
  expect(await (await request.get(`/api/trips/${trip.id}/exports/${files[0].id}`)).text()).toBe(original);
  await fs.writeFile(path.join(evidence, "stale-request-result.json"), JSON.stringify({ planVersion: files[0].planVersion, requestRevision: files[0].requestRevision, requirementUpToDate: files[0].requirementUpToDate, dates: files[0].options.dates }, null, 2));
});
test("generation failures recover; stale/foreign/invalid requests create no file; deletion leaves external download", async ({ page, request }) => {
  const trip = await seed(request), other = await seed(request);
  await page.goto(`/trips/${trip.id}/mobile`);
  await page.route(`**/api/trips/${trip.id}/exports`, (r) => r.request().method() === "POST" ? r.fulfill({ status: 503, json: { error: "模拟存储失败，请重试" } }) : r.continue());
  await page.getByRole("button", { name: "生成手机一页版", exact: true }).click(); await expect(page.getByRole("main").getByRole("alert")).toContainText("模拟存储失败");
  expect(await db.exportFile.count({ where: { tripId: trip.id } })).toBe(0);
  await page.unroute(`**/api/trips/${trip.id}/exports`);
  for (const data of [{ expectedPlanVersion: 99, options: {} }, { expectedPlanVersion: 1, options: { dates: ["1999-01-01"] } }, { expectedPlanVersion: 1, options: { includePrivateAddress: "false" } }]) {
    expect((await request.post(`/api/trips/${trip.id}/exports`, { data })).status()).toBeGreaterThanOrEqual(400);
  }
  expect((await request.post(`/api/trips/${trip.id}/exports`, { headers: { Origin: "https://foreign.invalid" }, data: { expectedPlanVersion: 1, options: {} } })).status()).toBe(403);
  expect((await request.get(`/api/trips/${trip.id}/exports`, { headers: { Host: "untrusted.invalid" } })).status()).toBe(401);
  await page.getByRole("button", { name: "生成手机一页版", exact: true }).click(); await expect(page.getByRole("link", { name: "下载文件" })).toBeVisible();
  const { files } = await (await request.get(`/api/trips/${trip.id}/exports`)).json();
  expect((await request.get(`/api/trips/${other.id}/exports/${files[0].id}`)).status()).toBe(404);
  const output = await request.get(`/api/trips/${trip.id}/exports/${files[0].id}?download=1`);
  expect(output.headers()["content-disposition"]).toContain("attachment"); expect(output.headers()["cache-control"]).toBe("no-store"); expect(output.headers()["content-security-policy"]).toContain("sandbox");
  const filePath = path.join(evidence, "survives-trip-deletion.html"); await fs.writeFile(filePath, await output.text());
  expect((await request.delete(`/api/trips/${trip.id}`)).ok()).toBe(true);
  expect((await request.get(`/api/trips/${trip.id}/exports/${files[0].id}`)).status()).toBe(404); expect((await fs.stat(filePath)).size).toBeGreaterThan(1000);
});

test("export reading and generation have distinct busy states and stopping preserves recovery", async ({ page, request }) => {
  const trip = await seed(request);
  const endpoint = "/api/trips/" + trip.id + "/exports";
  const response = await request.get(endpoint); expect(response.ok()).toBe(true);
  const panel = await response.json();
  let heldRead: Route | undefined, heldGeneration: Route | undefined, generationCalls = 0;
  await page.route("**" + endpoint, (route) => {
    if (route.request().method() === "GET") { heldRead = route; return; }
    if (route.request().method() === "POST") { heldGeneration = route; generationCalls++; return; }
    return route.continue();
  });
  await page.goto("/trips/" + trip.id + "/mobile");
  const settings = page.locator('[data-review="mobile-export-options"]');
  const generate = page.locator('[data-review="mobile-export-generate"]');
  await expect(settings).toHaveAttribute("aria-busy", "true");
  await expect(generate).toHaveCount(0);
  await expect(settings.getByText("正在生成…", { exact: true })).toHaveCount(0);
  await expect(settings.getByRole("button", { name: "停止等待", exact: true })).toHaveCount(0);
  await expect.poll(() => Boolean(heldRead)).toBe(true);
  await heldRead!.fulfill({ status: 200, json: panel });
  await expect(generate).toBeEnabled();
  await generate.click();
  await expect(generate).toHaveAttribute("aria-busy", "true");
  await expect(generate).toBeDisabled();
  await expect(settings).toHaveAttribute("aria-busy", "false");
  await expect.poll(() => generationCalls).toBe(1);
  await settings.getByRole("button", { name: "停止等待", exact: true }).click();
  await expect(generate).toBeEnabled();
  await expect(generate).toHaveAttribute("aria-busy", "false");
  await expect(settings.getByRole("status")).toContainText("已停止等待。文件可能仍在生成。");
  await heldGeneration!.fulfill({ status: 503, json: { error: "迟到的生成错误" } });
  await expect(settings.getByRole("alert")).toHaveCount(0);
  await expect(settings.getByRole("button", { name: "停止等待", exact: true })).toHaveCount(0);
  expect(generationCalls).toBe(1);
  expect(await db.exportFile.count({ where: { tripId: trip.id } })).toBe(0);
});

test("export read errors handle HTML and network failures with a working refresh action", async ({ page, request }) => {
  const trip = await seed(request);
  const endpoint = "/api/trips/" + trip.id + "/exports";
  let mode: "html" | "network" | "ready" = "html";
  await page.route("**" + endpoint, (route) => {
    if (route.request().method() !== "GET" || mode === "ready") return route.continue();
    if (mode === "network") return route.abort("failed");
    return route.fulfill({ status: 502, contentType: "text/html", body: "<h1>Unavailable</h1>" });
  });
  await page.goto("/trips/" + trip.id + "/mobile");
  const settings = page.locator('[data-review="mobile-export-options"]');
  const alert = settings.getByRole("alert");
  await expect(alert).toContainText("没能载入导出记录，请点「刷新」再试。");
  await expect(alert).not.toContainText(/SyntaxError|Unexpected token/);
  mode = "network";
  await alert.getByRole("button", { name: "刷新", exact: true }).click();
  await expect(alert).toContainText("没能连上迹遇，确认应用还开着，再试一次。");
  mode = "ready";
  await alert.getByRole("button", { name: "刷新", exact: true }).click();
  await expect(alert).toHaveCount(0);
  await expect(page.locator('[data-review="mobile-export-generate"]')).toBeEnabled();
});

for (const width of [1440, 390]) test("清单变化后保留历史下载和隐私默认值 " + width, async ({ page, request }) => {
  const { id } = await seed(request);
  const root = "/api/trips/" + id;
  const file = await request.post(root + "/exports", { data: { format: "mobile-html", expectedPlanVersion: 1, options: {} } });
  expect(file.status()).toBe(201);
  const checklist = await (await request.get(root + "/checklist?planVersion=1")).json();
  const view = checklist.checklist ?? checklist;
  const changed = await request.post(root + "/checklist", { data: { expectedPlanVersion: 1, expectedRevision: view.revision, expectedBasis: view.basis,
    change: { action: "complete", id: view.items[0].id, completed: true } } });
  expect(changed.ok()).toBe(true);
  await page.setViewportSize({ width, height: 900 });
  await page.goto("/trips/" + id + "/mobile");
  const warning = page.getByRole("status").filter({ hasText: "清单已更新" });
  await expect(warning).toBeVisible();
  await expect(page.locator('[data-review="mobile-export-privacy"]')).toBeChecked();
  const date = page.locator('[data-review="mobile-export-date"]');
  await expect(date).toHaveValue("all");
  const regenerate = warning.getByRole("button", { name: "重新生成" });
  await regenerate.focus();
  await expect(regenerate).toBeFocused();
  await expect(page.getByRole("link", { name: "下载文件" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: path.join(verificationEvidenceDirectory("reliability"), "history-" + width + ".png") });
  await regenerate.click();
  await expect(warning).toHaveCount(0);
  expect((await (await request.get(root + "/exports")).json()).files).toHaveLength(2);
});
