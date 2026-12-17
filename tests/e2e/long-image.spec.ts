import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { database as db } from "./database";
import type { APIRequestContext, Download } from "@playwright/test";
import { test, expect } from "./fixtures";
import { longImageFixture } from "../helpers/long-image-fixtures";
import { verificationEvidenceDirectory } from "../helpers/evidence-directory";
import { renderLongImageHtml } from "../../lib/long-image-html";
import type { ExportFileSummary, ExportSnapshot } from "../../lib/export-snapshot";
const output = verificationEvidenceDirectory("phase26-browser");
test.beforeAll(async () => { await fs.mkdir(output, { recursive: true }); });
async function seed(request: APIRequestContext, days = 2) {
  const s = await longImageFixture(days), p = s.plan;
  const r = await request.post("/api/trips", { data: { originalRequest: `阶段26长图${days}日合成样例，无真实订单。` } }); expect(r.status()).toBe(201);
  const { trip } = await r.json();
  expect((await request.patch(`/api/trips/${trip.id}/request`, { data: { expectedRequestRevision: 1, request: p.requestSnapshot } })).ok()).toBe(true);
  expect((await request.post(`/api/trips/${trip.id}/request/confirm`, { data: { expectedRequestRevision: 2 } })).ok()).toBe(true);
  const plan = await db.planVersion.create({ data: { tripId: trip.id, versionNumber: 1, requestRevision: 2, requestSnapshot: JSON.stringify(p.requestSnapshot), events: JSON.stringify(p.events), costs: JSON.stringify(p.costs), places: JSON.stringify(p.places), tickets: JSON.stringify(p.tickets), pendingItems: JSON.stringify(p.pendingItems), validationResults: JSON.stringify(p.validationResults) } });
  await db.trip.update({ where: { id: trip.id }, data: { currentPlanVersionId: plan.id, status: "planned" } });
  return { id: trip.id as string, p, planId: plan.id };
}
for (const days of [2, 4]) test(`${days} day images: thumbnail grid, lightbox, exact PNG downloads, responsive layouts and reopen`, async ({ page, request, browser }) => {
  test.setTimeout(120_000);
  const trip = await seed(request, days), endpoint = `/api/trips/${trip.id}/exports`;
  await page.goto(`/trips/${trip.id}/image`);
  await page.getByRole("button", { name: "生成长图" }).click();
  await expect(page.getByRole("region", { name: "导出设置" }).getByRole("status")).toContainText("已生成", { timeout: 50_000 });
  const { files } = await (await request.get(`${endpoint}?kind=long-image`)).json(), file = files[0];
  // Saved advisories add content even to a two-day plan. Segment count is
  // content-dependent; every downloaded segment and event is checked below.
  expect(file.parts.length).toBeGreaterThan(0);
  if (days === 4) expect(file.parts.length).toBeGreaterThan(1);
  expect([...new Set(file.parts.flatMap((p: { eventIds: string[] }) => p.eventIds))].sort()).toEqual(trip.p.events.map((e) => e.id).sort());
  const images = page.getByRole("img", { name: /旅行长图第/ });
  expect(await images.count()).toBe(file.parts.length);
  for (const part of file.parts) {
    await expect(images.nth(part.index - 1)).toHaveJSProperty("naturalWidth", 1080);
    const promise = page.waitForEvent("download"); await page.getByRole("link", { name: `下载第 ${part.index} 张`, exact: true }).click();
    const download = await promise, target = path.join(output, `${days}days-${part.index}.png`); await download.saveAs(target);
    expect(createHash("sha256").update(await fs.readFile(target)).digest("hex")).toBe(part.sha256);
    const response = await request.get(`${endpoint}/${file.id}?part=${part.index}`); expect(response.headers()["content-type"]).toBe("image/png");
    expect(response.headers()["cache-control"]).toBe("no-store");
  }
  const thumbnails = page.getByTestId("long-image-thumbnail");
  await expect(thumbnails).toHaveCount(file.parts.length);
  for (const width of [390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.getByTestId("long-image-grid").evaluate(element => getComputedStyle(element).gridTemplateColumns.split(" ").length)).toBeGreaterThanOrEqual(2);
    for (const thumbnail of await thumbnails.all()) {
      const bounds = await thumbnail.boundingBox();
      expect(bounds!.height).toBeGreaterThanOrEqual(44);
      expect(bounds!.height).toBeLessThanOrEqual(226);
      expect(bounds!.width).toBeLessThan(width / 2);
    }
    await page.screenshot({ path: path.join(output, `${days}days-ui-${width}.png`) });
  }
  await thumbnails.first().click();
  const lightbox = page.getByTestId("long-image-dialog");
  await expect(lightbox).toBeVisible();
  await expect(lightbox).toHaveJSProperty("open", true);
  await expect(lightbox.getByRole("button", { name: "上一张", exact: true })).toBeDisabled();
  await expect(lightbox.getByRole("img")).toHaveJSProperty("naturalWidth", 1080);
  const imageScroll = page.getByTestId("long-image-lightbox-scroll");
  expect(await imageScroll.evaluate(element => getComputedStyle(element).overflowY)).toBe("auto");
  expect(await imageScroll.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
  await imageScroll.evaluate(element => { element.scrollTop = 100; });
  expect(await imageScroll.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  if (file.parts.length > 1) {
    await lightbox.getByRole("button", { name: "下一张", exact: true }).click();
    await expect(lightbox.getByRole("heading")).toContainText(`第 2 / ${file.parts.length} 张`);
    expect(await imageScroll.evaluate(element => element.scrollTop)).toBe(0);
    await lightbox.getByRole("button", { name: "上一张", exact: true }).click();
    await expect(lightbox.getByRole("heading")).toContainText(`第 1 / ${file.parts.length} 张`);
  }
  const lightboxDownload = page.waitForEvent("download");
  await lightbox.getByRole("link", { name: "下载此张", exact: true }).click();
  const originalDownload = await lightboxDownload, originalTarget = path.join(output, `${days}days-lightbox.png`);
  await originalDownload.saveAs(originalTarget);
  expect(createHash("sha256").update(await fs.readFile(originalTarget)).digest("hex")).toBe(file.parts[0].sha256);
  await page.keyboard.press("Escape");
  await expect(lightbox).toBeHidden();
  await expect(thumbnails.first()).toBeFocused();
  await thumbnails.last().click();
  await expect(lightbox.getByRole("button", { name: "下一张", exact: true })).toBeDisabled();
  await lightbox.getByRole("button", { name: "关闭长图预览", exact: true }).click();
  await expect(lightbox).toBeHidden();
  await expect(thumbnails.last()).toBeFocused();

  const downloadGroup = page.getByRole("group", { name: "长图下载", exact: true });
  const allDownloads: Download[] = [];
  const collectDownload = (download: Download) => { allDownloads.push(download); };
  page.on("download", collectDownload);
  try {
    await downloadGroup.getByRole("button", { name: /^下载全部/ }).click();
    await expect(downloadGroup.getByRole("status")).toHaveText(`已发起全部 ${file.parts.length} 张下载`);
    await expect.poll(() => allDownloads.length).toBe(file.parts.length);
    for (const [index, download] of allDownloads.entries()) {
      expect(download.suggestedFilename()).toBe(file.parts[index].filename);
      const target = path.join(output, `${days}days-all-${index + 1}.png`);
      await download.saveAs(target);
      expect(createHash("sha256").update(await fs.readFile(target)).digest("hex")).toBe(file.parts[index].sha256);
    }
  } finally { page.off("download", collectDownload); }

  if (days === 4) {
    const secondPart = `**${endpoint}/${file.id}?part=${file.parts[1].index}&download=1`;
    for (const response of [
      { status: 503, body: "Unavailable" },
      { status: 200, contentType: "application/json", body: '{"error":"Not an image"}' },
    ]) {
      await page.route(secondPart, route => route.fulfill(response));
      await downloadGroup.getByRole("button", { name: /^下载全部/ }).click();
      await expect(downloadGroup.getByRole("alert")).toContainText(`第 ${file.parts[1].index} 张没能下载。已发起 1 / ${file.parts.length} 张下载`);
      await page.unroute(secondPart);
    }
    for (const stop of ["timeout", "cancel", "unmount"]) {
      let release = () => {};
      const gate = new Promise<void>(resolve => { release = resolve; });
      let paused = false;
      await page.route(secondPart, async route => { paused = true; await gate; await route.continue().catch(() => {}); });
      try {
        if (stop === "unmount") await page.evaluate(prefix => {
          sessionStorage.removeItem("long-image-download-aborted");
          const originalFetch = window.fetch;
          window.fetch = (input, init) => {
            if (typeof input === "string" && input.startsWith(prefix) && input.endsWith("&download=1")) {
              init?.signal?.addEventListener("abort", () => sessionStorage.setItem("long-image-download-aborted", "yes"), { once: true });
            }
            return originalFetch.call(window, input, init);
          };
        }, `${endpoint}/${file.id}`);
        await downloadGroup.getByRole("button", { name: /^下载全部/ }).click();
        await expect.poll(() => paused).toBe(true);
        await expect(downloadGroup.getByRole("status")).toHaveText(`已发起 1 / ${file.parts.length} 张下载`);
        if (stop === "timeout") {
          await expect(downloadGroup.getByRole("alert")).toContainText(`第 ${file.parts[1].index} 张没能下载。已发起 1 / ${file.parts.length} 张下载`, { timeout: 25_000 });
        } else if (stop === "cancel") {
          await downloadGroup.getByRole("button", { name: "取消下载", exact: true }).click();
          await expect(downloadGroup.getByRole("status")).toHaveText(`已取消，已发起 1 / ${file.parts.length} 张下载`);
          await expect(downloadGroup.getByRole("button", { name: /^下载全部/ })).toBeEnabled();
        } else {
          await page.getByRole("navigation", { name: "导出格式", exact: true }).getByRole("link", { name: "文字与 Markdown", exact: true }).click();
          await expect(page).toHaveURL(`/trips/${trip.id}/text`);
          await expect.poll(() => page.evaluate(() => sessionStorage.getItem("long-image-download-aborted"))).toBe("yes");
        }
      } finally { release(); await page.unroute(secondPart); }
    }
    await page.goto(`/trips/${trip.id}/image`);
    await expect(thumbnails).toHaveCount(file.parts.length);
  }
  await page.getByLabel("隐藏住址与座位号", { exact: true }).uncheck(); await expect(page.getByText("设置改过了，下面还是旧的图。点「生成长图」更新。", { exact: true })).toBeVisible();
  expect((await (await request.get(`${endpoint}?kind=long-image`)).json()).files).toHaveLength(1);
  const reopened = await browser.newContext(); const p2 = await reopened.newPage(); await p2.goto(`/trips/${trip.id}/image`);
  await expect(p2.getByRole("region", { name: "预览" })).toContainText(`共 ${file.parts.length} 张`);
  await expect(p2.getByRole("region", { name: "导出设置" }).getByRole("status")).toBeEmpty();
  await reopened.close();
  await page.reload();
  await expect(page.getByRole("region", { name: "预览" })).toContainText(`共 ${file.parts.length} 张`);
  await expect(page.getByRole("region", { name: "导出设置" }).getByRole("status")).toBeEmpty();
  await fs.writeFile(path.join(output, `${days}days-file.json`), JSON.stringify(file, null, 2));
  const source = await db.trip.findUniqueOrThrow({ where: { id: trip.id }, include: { request: true, currentPlanVersion: true } });
  await fs.writeFile(path.join(output, `synthetic-${days}days.json`), JSON.stringify(source));
});
test("unconfirmed map authorization preserves the document with an explicit downgrade; stale dates, cross-trip and failed previews stay clear", async ({ page, request }) => {
  test.setTimeout(120_000);
  const trip = await seed(request), endpoint = `/api/trips/${trip.id}/exports`;
  trip.p.places[0].provider = "amap";
  await db.planVersion.update({ where: { id: trip.planId }, data: { places: JSON.stringify(trip.p.places) } });
  await page.goto(`/trips/${trip.id}/image`); await page.getByRole("button", { name: "生成长图" }).click();
  await expect(page.getByLabel("导出设置").getByRole("status")).toContainText("已生成", { timeout: 50_000 });
  const downgradedFiles: ExportFileSummary[] = (await (await request.get(`${endpoint}?kind=long-image`)).json()).files;
  expect(downgradedFiles).toHaveLength(1);
  const downgraded = downgradedFiles[0];
  expect(downgraded.mapCapability).toMatchObject({ requested: true, days: [
    { date: trip.p.requestSnapshot.startDate, available: false, reason: "unconfirmed_provider" },
    { date: trip.p.requestSnapshot.endDate, available: true, reason: "available" },
  ] });
  const row = await db.exportFile.findUniqueOrThrow({ where: { id: downgraded.id } });
  const snapshot: ExportSnapshot = JSON.parse(row.snapshot);
  const document = await renderLongImageHtml(snapshot, downgraded.options, { includeMap: true, includePhotos: false });
  expect(document).toContain("地图来源离线许可尚未确认");
  expect(document).toContain("当日访问顺序（无地图）");
  expect([...new Set(downgraded.parts!.flatMap(part => part.eventIds))].sort()).toEqual(trip.p.events.map(event => event.id).sort());
  // The UI always includes maps; the API still supports an explicit no-map export.
  const noMap = await request.post(endpoint, { data: { expectedPlanVersion: 1, format: "long-image", options: {}, imageContent: { includeMap: false, includePhotos: true } } });
  expect(noMap.status()).toBe(201);
  const { files } = await (await request.get(`${endpoint}?kind=long-image`)).json();
  expect(files).toHaveLength(2);
  expect(files[0].mapCapability).toMatchObject({ requested: false, days: [
    { reason: "disabled" }, { reason: "disabled" },
  ] });
  expect((await db.exportFile.findUniqueOrThrow({ where: { id: downgraded.id } })).snapshot).toBe(row.snapshot);
  await page.route(`**/exports/${files[0].id}?part=*`, (route) => route.abort()); await page.reload();
  const preview = page.getByRole("region", { name: "预览", exact: true });
  await expect(preview.getByRole("alert")).toHaveCount(files[0].parts.length);
  for (const part of files[0].parts) {
    await expect(preview.getByRole("alert").nth(part.index - 1)).toContainText(`第 ${part.index} 张没能显示出来。`);
  }
  await page.unroute(`**/exports/${files[0].id}?part=*`);
  await preview.getByRole("alert").filter({ hasText: "第 1 张没能显示出来。" }).getByRole("button", { name: "重新加载", exact: true }).click();
  await expect(preview.getByRole("img")).toHaveCount(files[0].parts.length);
  for (const part of files[0].parts) {
    await expect(preview.getByRole("img").nth(part.index - 1)).toHaveJSProperty("naturalWidth", 1080);
  }
  expect((await request.post(endpoint, { data: { expectedPlanVersion: 99, format: "long-image", options: {} } })).status()).toBe(409);
  expect((await request.post(endpoint, { data: { expectedPlanVersion: 1, format: "long-image", options: { dates: ["1999-01-01"] } } })).status()).toBe(400);
  expect((await request.get(`${endpoint}/${files[0].id}?part=999`)).status()).toBe(404);
  const other = await seed(request); expect((await request.get(`/api/trips/${other.id}/exports/${files[0].id}`)).status()).toBe(404);
  const noOrigin = await request.post(endpoint, { headers: { Origin: "https://example.invalid" }, data: { expectedPlanVersion: 1, format: "long-image", options: {} } }); expect(noOrigin.status()).toBe(403);
});
test("concurrent requests do not queue extra browsers; date selection creates a distinct immutable file", async ({ request, page }) => {
  const trip = await seed(request), endpoint = `/api/trips/${trip.id}/exports`;
  const body = { expectedPlanVersion: 1, format: "long-image", options: {} };
  const responses = await Promise.all([request.post(endpoint, { data: body }), request.post(endpoint, { data: body })]);
  expect(responses.map((r) => r.status()).sort()).toEqual([201, 429]);
  const old = (await (await request.get(`${endpoint}?kind=long-image`)).json()).files[0];
  const bytes = await (await request.get(`${endpoint}/${old.id}`)).body();
  await page.goto(`/trips/${trip.id}/image`); await page.getByLabel("导出日期").selectOption(trip.p.requestSnapshot.endDate!);
  await page.getByRole("button", { name: "生成长图" }).click(); await expect(page.getByRole("region", { name: "导出设置", exact: true }).getByRole("status")).toContainText("已生成", { timeout: 50_000 });
  const files = (await (await request.get(`${endpoint}?kind=long-image`)).json()).files;
  expect(files).toHaveLength(2); expect(files[0].options.dates).toEqual([trip.p.requestSnapshot.endDate]);
  expect(await (await request.get(`${endpoint}/${old.id}`)).body()).toEqual(bytes);
  expect((await (await request.get(`${endpoint}?kind=text`)).json()).files).toHaveLength(0);
  await request.delete(`/api/trips/${trip.id}`); expect((await request.get(`${endpoint}/${old.id}`)).status()).toBe(404);
});
