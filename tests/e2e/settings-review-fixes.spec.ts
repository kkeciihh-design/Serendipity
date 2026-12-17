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

test("AI provider presets fill their supported connection details and keep protocol choices advanced", async ({ page }) => {
  await page.goto("/settings");
  const ai = page.locator("#model-settings");
  const advanced = ai.locator(".settings-connection-advanced");
  for (const preset of [
    { id: "deepseek", url: "https://api.deepseek.com", model: "deepseek-chat", provider: "openai-chat-completions", note: "DeepSeek Chat" },
    { id: "kimi", url: "https://api.moonshot.cn/v1", model: "moonshot-v1-auto", provider: "openai-chat-completions", note: "月之暗面 · 国内站" },
    { id: "qwen", url: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus", provider: "openai-chat-completions", note: "阿里云百炼 · Qwen Plus" },
    { id: "siliconflow", url: "https://api.siliconflow.cn/v1", model: "deepseek-ai/DeepSeek-V3", provider: "openai-chat-completions", note: "硅基流动 · DeepSeek V3" },
    { id: "openai", url: "https://api.openai.com/v1", model: "gpt-4.1-mini", provider: "openai-responses", note: "OpenAI · GPT-4.1 mini" },
    { id: "anthropic", url: "https://api.anthropic.com", model: "claude-sonnet-4-5", provider: "anthropic-messages", note: "Claude Sonnet 4.5" },
    { id: "custom", url: "http://127.0.0.1:1234/v1", model: "local-model", provider: "openai-chat-completions", note: "自定义或本地兼容服务" },
  ]) {
    const button = ai.getByTestId(`ai-preset-${preset.id}`);
    await button.click();
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(button.locator(".settings-provider-note")).toHaveText(preset.note);
    await expect(ai.getByLabel("服务地址", { exact: true })).toHaveValue(preset.url);
    await expect(ai.getByLabel("模型", { exact: true })).toHaveValue(preset.model);
    await expect(ai.locator("#ai-provider")).toHaveValue(preset.provider);
    if (preset.id === "custom") {
      await expect(advanced).toHaveAttribute("open", "");
    } else {
      await expect(advanced).not.toHaveAttribute("open", "");
      await expect(ai.getByLabel("连接方式", { exact: true })).toBeHidden();
    }
  }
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
  await expect(tablist).toHaveCSS("display", "flex");
  await expect.poll(() => tablist.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
  await expect(page.getByRole("link", { name: "已存旅程", exact: true })).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#tab-sources")).toBeFocused();
  await expect(page.locator("#tab-sources")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator("#tab-ai-service")).toBeFocused();
  await expect(tablist.locator('[role="tab"][tabindex="0"]')).toHaveCount(1);
});

test("phase5 settings keeps the provider presets polished and the runtime date arrow single at desktop and mobile widths", async ({ page }, testInfo) => {
  await page.route("**/api/settings/logs**", async route => route.fulfill({ json: {
    dates: ["2026-12-17"], date: "2026-12-17", status: "ready", entries: [],
    counts: { info: 0, success: 0, warn: 0, error: 0 }, total: 0, matched: 0,
    skippedLines: 0, limit: 200, offset: 0, hasMore: false,
  } }));
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto("/settings");
    const ai = page.locator("#model-settings");
    await expect(ai).toBeVisible();
    await ai.getByTestId("ai-preset-deepseek").click();
    await expect(ai.locator(".settings-connection-advanced")).not.toHaveAttribute("open", "");
    await expect(ai.getByText("通常只需粘贴 API Key，再点测试连接。", { exact: false })).toBeVisible();
    await expect(ai.getByText("如需换其他型号，填完 API Key 后可点右侧「获取模型列表」直接挑选。", { exact: false })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`settings-ai-${viewport.width}.png`), animations: "disabled", fullPage: true });

    await page.locator("#tab-runtime-logs").click();
    const board = page.locator('[data-review="runtime-logs"]');
    await expect(board).toBeVisible();
    const date = board.locator("select.settings-input");
    await expect(date).toBeVisible();
    const selectStyle = await date.evaluate(element => ({
      appearance: getComputedStyle(element).appearance,
      webkitAppearance: getComputedStyle(element).webkitAppearance,
      image: getComputedStyle(element).backgroundImage,
      position: getComputedStyle(element).backgroundPosition,
      paddingTop: getComputedStyle(element).paddingTop,
      paddingBottom: getComputedStyle(element).paddingBottom,
    }));
    expect(selectStyle.appearance).toBe("none");
    expect(selectStyle.webkitAppearance).toBe("none");
    expect(selectStyle.image).toContain("url(");
    if (viewport.width === 390) {
      expect(selectStyle.paddingTop).toBe("1px");
      expect(selectStyle.paddingBottom).toBe("0px");
      expect(selectStyle.position).toContain("calc(100% -");
      expect(selectStyle.position).toContain("calc(50% + 1px)");
      await date.screenshot({ path: testInfo.outputPath("settings-log-date-mobile.png") });
      const tablist = page.getByRole("tablist", { name: "设置分类", exact: true });
      await expect(tablist).toHaveCSS("display", "flex");
      await expect(page.getByRole("link", { name: "已存旅程", exact: true })).toBeVisible();
      expect(await tablist.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await page.screenshot({ path: testInfo.outputPath(`settings-logs-${viewport.width}.png`), animations: "disabled", fullPage: true });
  }
});

test("runtime log process shortcut keeps the default page read and nested disclosure contract", async ({ page }) => {
  const requests: URL[] = [];
  const entries = [
    { timestamp: "2026-12-17T08:00:00.000Z", level: "info", actor: "system", stage: "request.lookup", traceId: "trace-a", tripId: "trip-a", tripTitle: "杭州慢游", elapsedMs: 42, rawJson: '{"stage":"request.lookup","level":"info"}' },
    { timestamp: "2026-12-17T08:01:00.000Z", level: "success", actor: "system", stage: "plan.persist", traceId: "trace-b", tripId: "trip-b", tripTitle: "成都漫步", elapsedMs: 4200, rawJson: '{"stage":"plan.persist","level":"success"}' },
    { timestamp: "2026-12-17T08:02:00.000Z", level: "warn", actor: "user", stage: "connection_test", traceId: "trace-c", tripId: null, tripTitle: "系统级操作", elapsedMs: 2900, rawJson: '{"stage":"connection_test","level":"warn"}' },
    { timestamp: "2026-12-17T08:03:00.000Z", level: "error", actor: "system", stage: "plan.generate", traceId: "trace-d", tripId: "trip-d", tripTitle: "青岛海岸", elapsedMs: 7000, rawJson: '{"stage":"plan.generate","level":"error"}' },
  ];
  await page.route("**/api/settings/logs**", async route => {
    requests.push(new URL(route.request().url()));
    await route.fulfill({ json: {
      dates: ["2026-12-17"], date: "2026-12-17", status: "ready", entries,
      counts: { info: 1, success: 1, warn: 1, error: 1 }, total: 4, matched: 4,
      skippedLines: 0, limit: 200, offset: 0, hasMore: false,
    } });
  });

  await page.goto("/settings#runtime-logs");
  const board = page.locator('[data-review="runtime-logs"]');
  await expect(board).toBeVisible();
  await expect(board).not.toHaveAttribute("data-review-loading", "runtime-logs");
  await expect.poll(() => requests.length).toBe(1);
  expect(Object.fromEntries(requests[0].searchParams.entries())).toEqual({
    level: "all", actor: "all", limit: "200", offset: "0",
  });

  const list = board.locator("ol > li");
  await expect(list).toHaveCount(4);
  const firstRow = list.first();
  const summary = firstRow.locator(":scope > details");
  await expect(summary).toHaveCount(1);
  await expect(summary.locator(":scope > summary")).toHaveText("查看详情");
  const technical = summary.locator('details[class*="technical"]');
  await expect(technical.locator(":scope > summary")).toHaveText("技术明细（供排查/Agent 使用）");
  await expect(technical).not.toHaveAttribute("open", "");

  await board.getByRole("button", { name: "隐藏过程记录（仅看结果与异常）", exact: true }).click();
  await expect(list).toHaveCount(3);
  await expect(list.filter({ hasText: "读取旅行需求" })).toHaveCount(0);
  await expect(list.filter({ hasText: "保存行程方案" })).toHaveCount(1);
  await expect(board.getByRole("status").filter({ hasText: "本页显示 3 条（隐藏过程记录 1 条）" })).toBeVisible();
  await expect.poll(() => requests.length).toBe(1);
  await board.getByRole("button", { name: "显示过程记录", exact: true }).click();
  await expect(list).toHaveCount(4);
  await expect(list.filter({ hasText: "读取旅行需求" })).toHaveCount(1);
  await expect.poll(() => requests.length).toBe(1);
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
