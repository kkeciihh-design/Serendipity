import { test, expect } from "./fixtures";

test("settings visit panels lazily and preserve unsaved map keys across categories", async ({ page }) => {
  let mapReads = 0;
  await page.route("**/api/settings/map", async route => {
    mapReads++;
    await route.fulfill({ json: { provider: "osm", configured: false, checkedAt: null, capabilities: null } });
  });
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "AI 服务", exact: true })).toBeVisible();
  await expect(page.locator("#map-settings")).toHaveCount(0);
  await expect(page.locator("#gallery-collection")).toHaveCount(0);
  expect(mapReads).toBe(0);

  await page.locator("#tab-sources").click();
  await page.getByText("可选：高德地图", { exact: true }).click();
  const browserKey = page.getByLabel("浏览器 Key（Web 端 JS API）", { exact: true });
  const webServiceKey = page.getByLabel("Web 服务 Key", { exact: true });
  await browserKey.fill("draft-browser-key-not-saved");
  await webServiceKey.fill("draft-web-service-key-not-saved");
  await page.locator("#tab-ai-service").click();
  await expect(page.locator("#panel-sources")).toBeHidden();
  await page.locator("#tab-sources").click();
  await expect(browserKey).toHaveValue("draft-browser-key-not-saved");
  await expect(webServiceKey).toHaveValue("draft-web-service-key-not-saved");
  await expect(browserKey).toBeVisible();
  expect(mapReads).toBe(1);
});

test("settings section fragments activate their category and focus the requested section", async ({ page }) => {
  for (const [fragment, tab, section] of [
    ["map-settings", "sources", "map-settings"],
    ["weather-settings", "sources", "weather-settings"],
    ["search-settings", "sources", "search-settings"],
    ["travel-backup", "data-management", "data-management"],
  ]) {
    await page.goto(`/settings#${fragment}`);
    await expect(page.locator(`#tab-${tab}`)).toHaveAttribute("aria-selected", "true");
    const target = page.locator(`#${section}`);
    await expect(target).toBeVisible();
    await expect(target).toBeInViewport();
    await expect(target).toBeFocused();
  }
  await page.evaluate(() => { window.location.hash = "map-settings"; });
  await expect(page.locator("#tab-sources")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#map-settings")).toBeFocused();
});

test("source checks distinguish an untested service, failure, and successful retry", async ({ page }) => {
  let releaseFailure = () => {};
  const failureGate = new Promise<void>(resolve => { releaseFailure = resolve; });
  let checks = 0;
  await page.route("**/api/settings/sources/check", async route => {
    checks++;
    if (checks === 1) {
      await failureGate;
      await route.fulfill({ status: 503, json: { ok: false, error: "测试连接失败，请稍后重试。" } });
    } else {
      await route.fulfill({ json: { ok: true, elapsedMs: 42 } });
    }
  });
  try {
    await page.goto("/settings#map-settings");
    const diagnostics = page.locator("#panel-sources details.settings-diagnostics");
    await diagnostics.locator(":scope > summary").click();
    await expect(diagnostics).toHaveAttribute("open", "");
    const source = diagnostics.locator('.builtin-source[data-source="osm"]');
    await expect(source.getByRole("status")).toHaveText("免配置直连 · 未检测");
    await expect(source.locator("strong")).toHaveText("OpenStreetMap · 地图");
    await source.getByRole("button", { name: "连通检测", exact: true }).click();
    await expect(source).toHaveAttribute("data-check-state", "checking");
    await expect(source.getByRole("status")).toHaveText("免配置直连 · 检测中…");
    await expect(source.getByRole("button", { name: "检测中…", exact: true })).toBeDisabled();
    releaseFailure();
    await expect(source).toHaveAttribute("data-check-state", "error");
    await expect(source.getByRole("status")).toHaveText("免配置直连 · 检测失败");
    await expect(source.getByRole("alert")).toHaveText("测试连接失败，请稍后重试。");
    await expect(source.locator(".source-ready")).toHaveAttribute("data-state", "error");
    await expect(source.locator("p.settings-help[role=alert]")).toHaveAttribute("data-tone", "error");
    await expect(source.getByRole("button", { name: "连通检测", exact: true })).toBeEnabled();
    await source.getByRole("button", { name: "连通检测", exact: true }).click();
    await expect(source).toHaveAttribute("data-check-state", "success");
    await expect(source.getByRole("status")).toHaveText("免配置直连 · 检测通过");
    await expect(source.locator(".source-ready")).toHaveAttribute("data-state", "success");
    await expect(source.locator("time, .source-latency")).toHaveCount(0);
    await expect(source.getByRole("alert")).toHaveCount(0);
  } finally {
    releaseFailure();
  }
});

test("a late model response cannot replace models for a newly edited connection", async ({ page }) => {
  let releaseOld = () => {};
  const oldGate = new Promise<void>(resolve => { releaseOld = resolve; });
  let oldStarted = false;
  let oldFinished = false;
  let oldRequestFailure = "";
  page.on("requestfailed", request => {
    if (request.url().endsWith("/api/settings/models") && request.postData()?.includes("old-connection")) {
      oldRequestFailure = request.failure()?.errorText ?? "unknown request failure";
    }
  });
  await page.route("**/api/settings/models", async route => {
    const old = route.request().postDataJSON().baseUrl.includes("old-connection");
    if (old) {
      oldStarted = true;
      await oldGate;
    }
    try {
      await route.fulfill({ json: { ok: true, models: [old ? "old-service-model" : "new-service-model"] } });
    } catch (error) {
      // A browser abort is expected for the stale request.
      if (!old) throw error;
    } finally {
      if (old) oldFinished = true;
    }
  });
  try {
    await page.goto("/settings");
    await page.getByLabel("服务地址", { exact: true }).fill("http://127.0.0.1:1/old-connection/v1");
    await page.locator("#ai-api-key").fill("test-key-only-intercepted");
    await page.getByRole("button", { name: "获取模型列表", exact: true }).click();
    await expect.poll(() => oldStarted).toBe(true);
    await page.getByLabel("服务地址", { exact: true }).fill("http://127.0.0.1:1/new-connection/v1");
    await expect.poll(() => oldRequestFailure).toMatch(/abort|cancel/i);
    await expect(page.getByRole("button", { name: "获取模型列表", exact: true })).toBeEnabled();
    await page.getByRole("button", { name: "获取模型列表", exact: true }).click();
    const models = page.locator("#ai-model-options");
    const modelInput = page.locator("#ai-model");
    await expect.poll(async () => ({
      list: await modelInput.getAttribute("list"),
      candidates: await models.locator('option[value="new-service-model"]').count(),
    })).toEqual({ list: "ai-model-options", candidates: 1 });
    releaseOld();
    await expect.poll(() => oldFinished).toBe(true);
    await expect(models.locator('option[value="old-service-model"]')).toHaveCount(0);
    await modelInput.fill("new-service-model");
    await expect(page.getByLabel("模型", { exact: true })).toHaveValue("new-service-model");
  } finally {
    releaseOld();
  }
});

test("settings tabs expose one tab stop and match keyboard arrows to the current layout", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto("/settings");
  const tablist = page.getByRole("tablist", { name: "设置分类", exact: true });
  await expect(tablist).toHaveAttribute("aria-orientation", "vertical");
  await expect(tablist.locator('[role="tab"][tabindex="0"]')).toHaveCount(1);
  await page.locator("#tab-ai-service").focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("#tab-sources")).toBeFocused();
  await expect(page.locator("#tab-sources")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#tab-ai-service")).toHaveAttribute("tabindex", "-1");
  await page.keyboard.press("Home");
  await expect(page.locator("#tab-ai-service")).toBeFocused();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(tablist).toHaveAttribute("aria-orientation", "horizontal");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#tab-sources")).toBeFocused();
  await expect(page.locator("#tab-sources")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator("#tab-ai-service")).toBeFocused();
  await expect(tablist.locator('[role="tab"][tabindex="0"]')).toHaveCount(1);
});


test("map settings withhold the provider while loading and recover after a read failure", async ({ page }) => {
  let releaseRead = () => {};
  const readGate = new Promise<void>(resolve => { releaseRead = resolve; });
  let reads = 0;
  await page.route("**/api/settings/map", async route => {
    reads++;
    if (reads === 1) {
      await readGate;
      await route.fulfill({ status: 503, json: { error: "地图设置暂时无法读取。" } });
    } else {
      await route.fulfill({ json: { provider: "amap", configured: true, checkedAt: null, capabilities: null } });
    }
  });
  try {
    await page.goto("/settings#map-settings");
    const map = page.locator("#map-settings");
    await expect(map.locator("[data-review-loading]")).toBeVisible();
    await expect(map.locator(".settings-chip")).toHaveCount(0);
    releaseRead();
    await expect(map.getByRole("alert")).toContainText("地图设置暂时无法读取。");
    await expect(map.locator("[data-review-loading]")).toHaveCount(0);
    await map.getByRole("button", { name: "重试读取地图设置", exact: true }).click();
    await expect(map.locator(".settings-chip")).toHaveText("高德地图");
    await expect(map.getByRole("alert")).toHaveCount(0);
    await map.getByText("可选：高德地图", { exact: true }).click();
    await expect(map.locator("#map-save-help")).toBeVisible();
    await expect(map.getByRole("button", { name: "保存并使用高德", exact: true })).toBeDisabled();
    expect(reads).toBe(2);
  } finally {
    releaseRead();
  }
});
