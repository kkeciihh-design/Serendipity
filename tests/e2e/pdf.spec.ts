import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { database as db } from "./database";
import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures";
import { longImageFixture } from "../helpers/long-image-fixtures";
import { verificationEvidenceDirectory } from "../helpers/evidence-directory";
const output = verificationEvidenceDirectory("phase27-browser");
test.beforeAll(async () => { await fs.mkdir(output, { recursive: true }); });
async function seed(request: APIRequestContext, days = 2) {
  const s = await longImageFixture(days), p = s.plan;
  const r = await request.post("/api/trips", { data: { originalRequest: `阶段27 PDF ${days}日合成样例，无真实订单。` } }); expect(r.status()).toBe(201);
  const { trip } = await r.json();
  expect((await request.patch(`/api/trips/${trip.id}/request`, { data: { expectedRequestRevision: 1, request: p.requestSnapshot } })).ok()).toBe(true);
  expect((await request.post(`/api/trips/${trip.id}/request/confirm`, { data: { expectedRequestRevision: 2 } })).ok()).toBe(true);
  const plan = await db.planVersion.create({ data: { tripId: trip.id, versionNumber: 1, requestRevision: 2, requestSnapshot: JSON.stringify(p.requestSnapshot), events: JSON.stringify(p.events), costs: JSON.stringify(p.costs), places: JSON.stringify(p.places), tickets: JSON.stringify(p.tickets), pendingItems: JSON.stringify(p.pendingItems), validationResults: JSON.stringify(p.validationResults) } });
  await db.trip.update({ where: { id: trip.id }, data: { currentPlanVersionId: plan.id, status: "planned" } });
  return { id: trip.id as string, p, planId: plan.id };
}
for (const days of [2, 4]) test(`${days} day PDF: simple privacy switch, exact download, preview, responsive layouts and reopen`, async ({ page, request, browser }) => {
  const trip = await seed(request, days), endpoint = `/api/trips/${trip.id}/exports`;
  await page.goto(`/trips/${trip.id}/pdf`);
  const settings = page.getByRole("region", { name: "导出设置", exact: true });
  await expect(settings.getByText("适合打印纸质路书，或归档留存。", { exact: true })).toBeVisible();
  await expect(settings.getByRole("combobox")).toHaveCount(1);
  await expect(settings.getByRole("checkbox")).toHaveCount(1);
  await expect(page.getByLabel("隐藏住址与座位号")).toBeChecked();
  await expect(page.getByRole("button", { name: "生成 PDF" })).toBeEnabled();
  await page.getByRole("button", { name: "生成 PDF" }).click();
  await expect(page.getByRole("region", { name: "导出设置" }).getByRole("status")).toContainText("已生成", { timeout: 50_000 });
  const { files } = await (await request.get(`${endpoint}?kind=pdf`)).json(), file = files[0];
  expect(file.pdfContent.mode).toBe("complete"); expect(file.pdf.pages).toBeGreaterThan(1); expect(file.pdf.pages).toBeLessThanOrEqual(days * 4);
  expect(file.pdf.eventIds.sort()).toEqual(trip.p.events.map((e) => e.id).sort());
  await expect(page.locator('object[title="PDF 旅行手册预览"]')).toHaveAttribute("data", endpoint + "/" + file.id + "#view=FitH");
  const promise = page.waitForEvent("download"); await page.getByRole("link", { name: "下载 PDF", exact: true }).click();
  const download = await promise, target = path.join(output, `${days}days.pdf`); await download.saveAs(target);
  expect(createHash("sha256").update(await fs.readFile(target)).digest("hex")).toBe(file.sha256);
  const response = await request.get(`${endpoint}/${file.id}`); expect(response.headers()["content-type"]).toBe("application/pdf"); expect(response.headers()["cache-control"]).toBe("no-store");
  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 }); expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (width === 390) {
      await expect(page.getByText("PDF 已准备好", { exact: true })).toBeVisible();
      await expect(page.locator('object[title="PDF 旅行手册预览"]')).toHaveCount(0);
    } else await expect(page.locator('object[title="PDF 旅行手册预览"]')).toBeVisible();
    await page.getByRole("region", { name: "预览", exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(output, `${days}days-ui-${width}.png`) });
  }
  await page.getByRole("button", { name: "预览空白？切换为文件卡片", exact: true }).click();
  await expect(page.getByText("PDF 已准备好", { exact: true })).toBeVisible();
  await expect(page.locator('object[title="PDF 旅行手册预览"]')).toHaveCount(0);
  await page.getByLabel("隐藏住址与座位号").uncheck();
  await expect(page.getByText("设置改过了，下面还是旧文件。点「生成 PDF」更新。", { exact: true })).toBeVisible();
  const context = await browser.newContext(); const fresh = await context.newPage(); await fresh.goto(`/trips/${trip.id}/pdf`);
  await expect(fresh.getByRole("region", { name: "预览" })).toContainText(`共 ${file.pdf.pages} 页`);
  await expect(fresh.getByRole("region", { name: "导出设置" }).getByRole("status")).toBeEmpty();
  await context.close();
  await page.reload();
  await expect(page.getByRole("region", { name: "预览" })).toContainText(`共 ${file.pdf.pages} 页`);
  await expect(page.getByRole("region", { name: "导出设置" }).getByRole("status")).toBeEmpty();
  await fs.writeFile(path.join(output, `${days}days-file.json`), JSON.stringify(file, null, 2));
  const source = await db.trip.findUniqueOrThrow({ where: { id: trip.id }, include: { request: true, currentPlanVersion: true } });
  await fs.writeFile(path.join(output, `synthetic-${days}days.json`), JSON.stringify(source));
});
test("AI coordinates need no manual confirmation; preview failure recovers; invalid requests and trip isolation", async ({ page, request }) => {
  const trip = await seed(request), endpoint = `/api/trips/${trip.id}/exports`;
  await db.planVersion.update({ where: { id: trip.planId }, data: { places: "[]", events: JSON.stringify(trip.p.events.map((e) => ({ ...e, placeId: null, latitude: 24.91, longitude: 118.58 }))) } });
  await page.goto(`/trips/${trip.id}/pdf`); await page.getByRole("button", { name: "生成 PDF" }).click();
  await expect(page.getByRole("region", { name: "导出设置" }).getByRole("status")).toContainText("已生成", { timeout: 50_000 });
  expect((await (await request.get(`${endpoint}?kind=pdf`)).json()).files[0].pdfContent.mode).toBe("complete");
  const simplified = await request.post(endpoint, { data: { expectedPlanVersion: 1, format: "pdf", options: {}, pdfContent: { mode: "simplified", includePhotos: true } } });
  expect(simplified.status()).toBe(201);
  await page.reload();
  const { files } = await (await request.get(`${endpoint}?kind=pdf`)).json(); expect(files[0].pdfContent.mode).toBe("simplified");
  await page.route(`**/exports/${files[0].id}`, (route) => route.abort()); await page.reload();
  await expect(page.getByLabel("预览").getByRole("alert")).toContainText("预览没能显示出来。可以重新加载，或直接下载 PDF 查看。"); await page.unroute(`**/exports/${files[0].id}`);
  await page.getByRole("button", { name: "重新加载" }).click(); await expect(page.locator('object[title="PDF 旅行手册预览"]')).toHaveAttribute("data", endpoint + "/" + files[0].id + "#view=FitH");
  expect((await request.post(endpoint, { data: { expectedPlanVersion: 99, format: "pdf", options: {} } })).status()).toBe(409);
  expect((await request.post(endpoint, { data: { expectedPlanVersion: 1, format: "pdf", options: { dates: ["1999-01-01"] } } })).status()).toBe(400);
  expect((await request.post(endpoint, { data: { expectedPlanVersion: 1, format: "pdf", options: {}, pdfContent: { url: "file:///private" } } })).status()).toBe(400);
  const other = await seed(request); expect((await request.get(`/api/trips/${other.id}/exports/${files[0].id}`)).status()).toBe(404);
  expect((await request.post(endpoint, { headers: { Origin: "https://example.invalid" }, data: { expectedPlanVersion: 1, format: "pdf", options: {} } })).status()).toBe(403);
});
test("PDF and PNG share browser limit; selected date, immutable history and trip deletion", async ({ request, page }) => {
  const trip = await seed(request), endpoint = `/api/trips/${trip.id}/exports`;
  const responses = await Promise.all([request.post(endpoint, { data: { expectedPlanVersion: 1, format: "pdf", options: {} } }), request.post(endpoint, { data: { expectedPlanVersion: 1, format: "long-image", options: {} } })]);
  expect(responses.map((r) => r.status()).sort()).toEqual([201, 429]);
  const result = await request.post(endpoint, { data: { expectedPlanVersion: 1, format: "pdf", options: {} } }); expect(result.status()).toBe(201);
  const old = (await result.json()).file, bytes = await (await request.get(`${endpoint}/${old.id}`)).body();
  await page.goto(`/trips/${trip.id}/pdf`); await page.getByLabel("导出日期").selectOption(trip.p.requestSnapshot.endDate!);
  const generation = page.waitForResponse(response => response.url().endsWith(endpoint) && response.request().method() === "POST", { timeout: 50_000 });
  await page.getByRole("button", { name: "生成 PDF" }).click();
  const generated = await generation; expect(generated.status()).toBe(201);
  expect((await generated.json()).file.options.dates).toEqual([trip.p.requestSnapshot.endDate]);
  expect((await (await request.get(`${endpoint}?kind=pdf`)).json()).files[0].options.dates).toEqual([trip.p.requestSnapshot.endDate]);
  expect(await (await request.get(`${endpoint}/${old.id}`)).body()).toEqual(bytes);
  expect((await (await request.get(`${endpoint}?kind=text`)).json()).files).toHaveLength(0);
  await request.delete(`/api/trips/${trip.id}`); expect((await request.get(`${endpoint}/${old.id}`)).status()).toBe(404);
});

test("unsupported PDF viewers show file details and working open/download actions", async ({ page, request }) => {
  const trip = await seed(request), endpoint = `/api/trips/${trip.id}/exports`;
  const response = await request.post(endpoint, { data: { expectedPlanVersion: 1, format: "pdf", options: {} } });
  expect(response.status()).toBe(201);
  const { file } = await response.json();
  await page.addInitScript(() => Object.defineProperty(navigator, "pdfViewerEnabled", { configurable: true, get: () => false }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/trips/${trip.id}/pdf`);
  const preview = page.getByRole("region", { name: "预览", exact: true });
  await expect(preview.getByText("PDF 已准备好", { exact: true })).toBeVisible();
  await expect(preview).toContainText(`共 ${file.pdf.pages} 页`);
  await expect(preview).toContainText("MB");
  await expect(preview.locator("iframe, object")).toHaveCount(0);
  await expect(preview.getByRole("link", { name: "在新标签页打开", exact: true })).toHaveAttribute("href", endpoint + "/" + file.id);
  const download = page.waitForEvent("download");
  await preview.getByRole("link", { name: "下载 PDF", exact: true }).click();
  expect((await download).suggestedFilename()).toBe(file.filename);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: path.join(output, "pdf-unsupported-390.png"), fullPage: true });
  for (const [route, label] of [["mobile", "手机离线一页版"], ["image", "旅行长图"], ["text", "文字与 Markdown"], ["pdf", "PDF 旅行手册"]]) {
    await page.getByRole("navigation", { name: "导出格式" }).getByRole("link", { name: label, exact: true }).click();
    await expect(page).toHaveURL(new RegExp("/trips/" + trip.id + "/" + route + "$"));
    const settings = page.getByRole("region", { name: "导出设置", exact: true });
    await expect(settings).toHaveAttribute("aria-busy", "false");
    if (route === "mobile") await expect(settings.getByText("外出断网也能随身翻看，手机离线 HTML 首选。", { exact: true })).toBeVisible();
    if (route === "image") await expect(settings.getByText("适合发给微信好友，或存进手机相册。", { exact: true })).toBeVisible();
    if (route === "text") await expect(settings.getByText("方便复制到备忘录或笔记软件。", { exact: true })).toBeVisible();
    if (route === "pdf") await expect(settings.getByText("适合打印纸质路书，或归档留存。", { exact: true })).toBeVisible();
    await expect(settings.getByRole("combobox")).toHaveCount(1);
    await expect(settings.getByRole("checkbox")).toHaveCount(1);
    await expect(settings.getByRole("checkbox", { name: "隐藏住址与座位号", exact: true })).toBeChecked();
    await expect(settings.getByRole("button")).toHaveCount(route === "text" ? 3 : 1);
    await expect(settings.getByRole("button", { name: /^生成/ }).first()).toBeEnabled();
    if (route === "text") {
      await expect(settings.getByTestId("text-format-plain-text")).toBeVisible();
      await expect(settings.getByTestId("text-format-markdown")).toBeVisible();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});

test("fresh export pages show a distinct product sketch before the first file exists", async ({ page, request }) => {
  const trip = await seed(request);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [route, title] of [["mobile", "手机离线一页版"], ["pdf", "PDF 旅行手册"], ["image", "旅行长图"], ["text", "旅行文字"]]) {
    await page.goto(`/trips/${trip.id}/${route}`);
    const settings = page.getByRole("region", { name: "导出设置", exact: true });
    await expect(settings).toHaveAttribute("aria-busy", "false");
    const preview = page.getByRole("region", { name: "预览", exact: true });
    await expect(preview.getByText("成品预览", { exact: true })).toBeVisible();
    await expect(preview.getByRole("heading", { name: title, exact: true })).toBeVisible();
  }
  expect(await db.exportFile.count({ where: { tripId: trip.id } })).toBe(0);
});
