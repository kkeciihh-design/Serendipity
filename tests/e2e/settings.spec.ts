import http from "node:http";
import { AddressInfo } from "node:net";
import { test, expect } from "./fixtures";
import {
  DEFAULT_BASE_PROMPT,
  DEFAULT_SYSTEM_PROMPT,
} from "../../lib/prompt-defaults";

const testApiKey = "sk-e2e-secret-value";

let aiServer: http.Server;
let aiBaseUrl: string;

function extractChallenge(body: string) {
  const match = body.match(/SRD-[a-z0-9]{8}/i);
  return match?.[0] ?? "SRD-unknown";
}

test.beforeAll(async () => {
  aiServer = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.resume();
    request.on("end", () => {
      const challenge = extractChallenge(body);
      const authorization = request.headers.authorization ?? "";
      if (authorization !== `Bearer ${testApiKey}`) {
        response.writeHead(401, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ error: { message: "Invalid key" } }));
        return;
      }

      if (request.url?.includes("model-missing")) {
        response.writeHead(404, { "Content-Type": "application/json" });
        response.end(
          JSON.stringify({
            error: { message: "The model e2e-model was not found" },
          }),
        );
        return;
      }

      if (request.url?.endsWith("/models")) {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(
          JSON.stringify({
            data: [
              { id: "e2e-model" },
              { id: "e2e-alt-model" },
            ],
          }),
        );
        return;
      }

      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(
        JSON.stringify({
          choices: [{ message: { content: challenge } }],
        }),
      );
    });
  });

  await new Promise<void>((resolve) => {
    aiServer.listen(0, "127.0.0.1", resolve);
  });
  const address = aiServer.address() as AddressInfo;
  aiBaseUrl = `http://127.0.0.1:${address.port}/v1`;
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => {
    aiServer.close(() => resolve());
  });
});

test("settings APIs are protected before password setup", async ({
  request,
}) => {
  const response = await request.get("/api/settings");
  expect(response.status()).toBe(401);

  const tripsResponse = await request.get("/api/trips");
  expect(tripsResponse.status()).toBe(200);

  const searchTestResponse = await request.post(
    "/api/settings/search/test",
    {
      data: { provider: "duckduckgo", language: "en" },
    },
  );
  expect(searchTestResponse.status()).toBe(401);

  const searchSaveResponse = await request.post("/api/settings/search", {
    data: { provider: "duckduckgo", language: "en" },
  });
  expect(searchSaveResponse.status()).toBe(401);
});

test("configures a personal password and a working AI connection", async ({
  page,
}) => {
  await page.goto("/settings?locked=1");
  const settingsPanel = page.getByRole("tabpanel", { name: "AI 与偏好", exact: true });
  await expect(settingsPanel.getByText("输入密码后才能修改这里的设置。", { exact: true })).toBeVisible();
  await page.getByLabel("个人密码").first().fill("e2e-password-123");
  await expect(page.locator("#settings-password-help")).toContainText("至少 8 位");
  const confirmation = page.getByLabel("确认个人密码");
  await confirmation.fill("different-password");
  await expect(confirmation).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#settings-password-mismatch")).toBeVisible();
  await expect(page.getByRole("button", { name: "设置密码", exact: true })).toBeDisabled();
  await confirmation.fill("e2e-password-123");
  await expect(confirmation).not.toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#settings-password-mismatch")).toHaveCount(0);
  await page.getByRole("button", { name: "设置密码" }).click();
  const aiService = page.locator("#model-settings");
  await expect(aiService.getByRole("heading", { name: "AI 服务", exact: true })).toBeVisible();
  await expect(settingsPanel.getByText("连接 AI 服务，告诉它你喜欢怎么玩。", { exact: true })).toBeVisible();

  await aiService.getByText("高级连接选项", { exact: true }).click();
  const connectionMode = aiService.getByLabel("连接方式", { exact: true });
  await expect(connectionMode.locator("option")).toHaveText([
    "多数服务通用：Chat Completions",
    "OpenAI 新版：Responses",
    "Claude 专用：Anthropic Messages",
  ]);
  await connectionMode.selectOption("openai-chat-completions");
  await aiService.getByLabel("服务地址", { exact: true }).fill(aiBaseUrl);
  await page.getByLabel("模型", { exact: true }).fill("e2e-model");
  const keyInput = aiService.locator("#ai-api-key");
  const keyToggle = aiService.getByRole("button", { name: "显示密钥", exact: true });
  await expect(keyInput).toHaveAttribute("type", "password");
  await expect(keyToggle).toHaveAttribute("aria-pressed", "false");
  await keyToggle.click();
  await expect(keyInput).toHaveAttribute("type", "text");
  await expect(keyToggle).toHaveAttribute("aria-pressed", "true");
  await keyToggle.click();
  await page.locator("#ai-api-key").fill("wrong-key");
  await aiService.getByRole("button", { name: "保存连接" }).click();
  await expect(aiService.getByRole("alert")).toHaveText("服务拒绝了这个 API Key，请核对密钥权限。");
  await expect(aiService.getByRole("button", { name: "保存连接" })).toBeEnabled();

  await page.locator("#ai-api-key").fill(testApiKey);
  await aiService.getByRole("button", { name: "获取模型列表" }).click();
  await expect(aiService.getByRole("status").filter({ hasText: "已找到 2 个模型" })).toHaveText("已找到 2 个模型");
  await page.locator("#ai-model").fill("e2e-model");
  await expect.poll(async () => ({
    value: await page.locator("#ai-model").inputValue(),
    list: await page.locator("#ai-model").getAttribute("list"),
    candidates: await page.locator("#ai-model-options option").evaluateAll(options => options.map(option => option.getAttribute("value")).sort()),
  })).toEqual({ value: "e2e-model", list: "ai-model-options", candidates: ["e2e-alt-model", "e2e-model"] });

  await aiService.getByRole("button", { name: "保存连接" }).click();
  await expect(aiService.getByRole("status").filter({ hasText: "已保存" })).toHaveText("已保存");
  await expect(aiService.locator(".settings-chip")).toHaveText("已设置");
  await expect(page.getByRole("heading", { name: "来源搜索", exact: true })).toHaveCount(0);
  await page.getByRole("tab", { name: "地图与联网服务", exact: true }).click();
  const searchCard = page.locator("#search-settings");
  await page.locator("#panel-sources details.settings-diagnostics > summary").click();
  await expect(searchCard.getByRole("heading", { name: "来源搜索", exact: true })).toBeVisible();
  await expect(searchCard.locator(".settings-chip")).toHaveText("可选 · 保存后启用");
  await expect(searchCard.getByRole("combobox", { name: "搜索语言", exact: true })).toBeVisible();
  const sourceRows = page.locator(".builtin-source");
  await expect(sourceRows).toHaveCount(5);
  await expect(sourceRows.locator(".source-ready")).toHaveText(Array(5).fill("免配置直连 · 未检测"));
  await expect(searchCard.getByRole("button", { name: "保存搜索配置", exact: true })).toBeEnabled();

  const searchOperations: string[] = [];
  await page.route("**/api/settings/search/test", async route => {
    searchOperations.push("test");
    await route.fulfill({ json: { ok: true, testToken: "e2e-search-token", resultCount: 2 } });
  });
  const safeSettings = await (await page.request.get("/api/settings")).json();
  await page.route("**/api/settings/search", async route => {
    searchOperations.push("save");
    expect(route.request().postDataJSON().testToken).toBe("e2e-search-token");
    await route.fulfill({ json: { ...safeSettings, search: { ...safeSettings.search, status: "connected" } } });
  });
  await searchCard.getByRole("button", { name: "保存搜索配置", exact: true }).click();
  await expect(searchCard.locator(".settings-feedback")).toHaveText("已开启资料搜索");
  await expect(searchCard.locator(".settings-chip")).toHaveText("● 已配置就绪");
  expect(searchOperations).toEqual(["test", "save"]);

  const pageHtml = await page.content();
  expect(pageHtml).not.toContain(testApiKey);

  const settingsResponse = await page.request.get("/api/settings");
  const settingsText = await settingsResponse.text();
  expect(settingsResponse.status()).toBe(200);
  expect(settingsText).not.toContain(testApiKey);
});

test("prompts save, restore defaults, and leave trips unchanged", async ({
  page,
  request,
}) => {
  const tripResponse = await request.post("/api/trips", {
    data: {
      originalRequest: "Prompt 保存测试：这趟旅行不能被改写。",
    },
  });
  const { trip } = (await tripResponse.json()) as {
    trip: { id: string; originalRequest: string };
  };

  await page.goto("/settings?locked=1");
  await page.getByLabel("个人密码").fill("e2e-password-123");
  await page.getByRole("button", { name: "进入设置" }).click();
  const prompts = page.locator(".settings-prompts");
  await expect(prompts.getByRole("heading", { name: "规划偏好", exact: true })).toBeVisible();
  const advanced = prompts.locator("details.settings-advanced");
  await expect(advanced).toHaveJSProperty("open", false);
  await expect(advanced.locator("summary")).toHaveText("高级设置");
  await advanced.locator("summary").click();
  await expect(advanced).toHaveJSProperty("open", true);
  await expect(prompts.locator("#base-prompt-guidance")).toHaveText("写下你喜欢的节奏、口味和体力，AI 排行程时会照着来。");
  await expect(advanced.locator("#system-prompt-guidance")).toHaveText("AI 每次规划都会遵守这些规则。默认规则能防止它乱承诺，一般不用改。");

  const basePrompt = prompts.getByLabel("旅行偏好", { exact: true });
  const systemPrompt = prompts.getByLabel("规划准则", { exact: true });
  await basePrompt.fill("测试基础 Prompt");
  await systemPrompt.fill("测试系统 Prompt");
  await prompts.getByRole("button", { name: "保存偏好" }).click();
  await expect(prompts.getByRole("status").filter({ hasText: "已保存" })).toHaveText("已保存");
  await expect(prompts.getByTestId("prompt-readiness")).toHaveText("已自定义");
  await expect(prompts.getByTestId("prompt-readiness")).toHaveAttribute("data-revision", "2");

  await prompts.getByRole("button", { name: "恢复默认" }).click();
  await expect(basePrompt).toHaveValue(DEFAULT_BASE_PROMPT);
  await expect(systemPrompt).toHaveValue(DEFAULT_SYSTEM_PROMPT);
  const restoreNotice = prompts.getByRole("status").filter({ hasText: "已换回默认内容，保存后生效。" });
  await expect(restoreNotice).toContainText("已换回默认内容，保存后生效。");
  await restoreNotice.getByRole("button", { name: "撤销", exact: true }).click();
  await expect(basePrompt).toHaveValue("测试基础 Prompt");
  await expect(systemPrompt).toHaveValue("测试系统 Prompt");

  await prompts.getByRole("button", { name: "恢复默认" }).click();
  await expect(basePrompt).toHaveValue(DEFAULT_BASE_PROMPT);
  await expect(systemPrompt).toHaveValue(DEFAULT_SYSTEM_PROMPT);
  await prompts.getByRole("button", { name: "保存偏好" }).click();
  await expect(prompts.getByRole("status").filter({ hasText: "已保存" })).toHaveText("已保存");
  await expect(prompts.getByTestId("prompt-readiness")).toHaveText("使用默认");
  await expect(prompts.getByTestId("prompt-readiness")).toHaveAttribute("data-revision", "3");

  const unchangedTripResponse = await request.get(`/api/trips/${trip.id}`);
  const unchangedTrip = (await unchangedTripResponse.json()) as {
    trip: { originalRequest: string };
  };
  expect(unchangedTrip.trip.originalRequest).toBe(
    "Prompt 保存测试：这趟旅行不能被改写。",
  );
});

test("logout reports network failure, retries, and preserves the fragment", async ({ page }) => {
  await page.goto("/settings?locked=1");
  await page.getByLabel("个人密码").fill("e2e-password-123");
  await page.getByRole("button", { name: "进入设置" }).click();
  await page.getByRole("tab", { name: "备份与密码", exact: true }).click();
  let requestRejected = false;
  await page.route("**/api/settings/session", async route => {
    if (!requestRejected) {
      requestRejected = true;
      await route.abort();
      return;
    }
    await route.continue();
  });
  await page.evaluate(() => { window.location.hash = "travel-backup"; });
  await expect(page.locator("#tab-data-management")).toHaveAttribute("aria-selected", "true");
  // Legacy deep links normalize asynchronously even when this tab is selected.
  await expect(page).toHaveURL(/\/settings\?locked=1#data-management$/);
  const urlBeforeLogout = page.url();
  const sessionCard = page.locator(".settings-session");
  const logoutButton = sessionCard.getByRole("button", { name: "锁定设置", exact: true });

  await logoutButton.click();
  await expect.poll(() => requestRejected).toBe(true);
  await expect(sessionCard.getByRole("alert")).toHaveText("没能锁定设置，稍后再试一次。");
  await expect(logoutButton).toBeEnabled();
  await expect(page).toHaveURL(urlBeforeLogout);
  await expect(page.getByRole("heading", { name: "验证个人密码" })).toHaveCount(0);

  await logoutButton.click();
  await expect(page.getByRole("heading", { name: "验证个人密码" })).toBeVisible();
  await expect(page).toHaveURL(/\/settings\?locked=1#data-management$/);

  const settingsResponse = await page.request.get("/api/settings");
  expect(settingsResponse.status()).toBe(401);

  await page.getByLabel("个人密码").fill("wrong-password");
  await page.getByRole("button", { name: "进入设置" }).click();
  await expect(page.getByText("个人密码不正确。")).toBeVisible();
  await expect(page.getByLabel("个人密码", { exact: true })).toBeFocused();
  await expect(page.getByLabel("个人密码", { exact: true })).toHaveAttribute("aria-invalid", "true");

  await page.getByLabel("个人密码").fill("e2e-password-123");
  await page.getByRole("button", { name: "进入设置" }).click();
  await expect(page.getByRole("tab", { name: "备份与密码", exact: true })).toHaveAttribute("aria-selected", "true");
});

test("a fresh local visit opens all settings tabs with native page scrolling", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "AI 服务" })).toBeVisible();
  await expect(page.getByRole("button", { name: "进入设置" })).toHaveCount(0);
  await expect(page.locator('.settings-sidebar [role="tab"]')).toHaveCount(5);
  await expect(page.getByRole("tablist", { name: "设置分类", exact: true }).getByRole("tab")).toHaveText(["AI 与偏好", "地图与联网服务", "首页风景", "备份与密码", "运行日志"]);
  expect((await page.request.get("/api/settings")).status()).toBe(200);
  const panel = page.locator('.settings-main[role="tabpanel"]');
  await expect(panel).toHaveCSS("max-height", "none");
  await expect(panel).toHaveCSS("overflow-y", "visible");
  await expect(panel).toHaveCSS("padding-right", "0px");
  await page.getByRole("tab", { name: "首页风景", exact: true }).click();
  await page.getByRole("button", { name: "编辑风景：九寨沟", exact: true }).click();
  const collection = page.locator(".settings-gallery .studio-collection");
  await expect(collection).toHaveJSProperty("open", false);
  await expect(collection.locator("summary")).toBeVisible();
  await expect(collection.locator(".gallery-albums")).toBeHidden();
  await page.getByRole("button", { name: "返回风景库", exact: true }).click();
  await expect(collection).toHaveJSProperty("open", true);
  await expect(collection.locator(".gallery-albums")).toBeVisible();
  await expect(page.locator(".settings-gallery .studio-editor")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: "备份与密码", exact: true }).click();
  await page.getByRole("button", { name: "锁定设置" }).click();
  await expect(page.getByRole("heading", { name: "验证个人密码" })).toBeVisible();
  expect((await page.request.get("/api/settings")).status()).toBe(401);
});
