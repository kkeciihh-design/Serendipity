import http from "node:http";
import { AddressInfo } from "node:net";
import { test, expect } from "./fixtures";
import {
  DEFAULT_BASE_PROMPT,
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
  await page.getByLabel("确认个人密码").fill("e2e-password-123");
  await page.getByRole("button", { name: "设置密码" }).click();
  await expect(page.getByRole("heading", { name: "AI 基本连接" })).toBeVisible();
  await expect(settingsPanel.getByText("连接 AI 服务，告诉它你喜欢怎么玩。", { exact: true })).toBeVisible();

  await page.getByLabel("上游格式").selectOption("openai-chat-completions");
  await page.getByLabel("Base URL").fill(aiBaseUrl);
  await page.getByLabel("模型", { exact: true }).fill("e2e-model");
  await page.locator("#ai-api-key").fill("wrong-key");
  await page.getByRole("button", { name: "保存配置" }).click();
  await expect(page.getByText("服务拒绝了这个 API Key，请核对密钥权限。")).toBeVisible();
  await expect(page.getByRole("button", { name: "保存配置" })).toBeEnabled();

  await page.locator("#ai-api-key").fill(testApiKey);
  await page.getByRole("button", { name: "获取模型" }).click();
  await expect(page.getByText("已获取 2 个模型。")).toBeVisible();
  await page.locator("#ai-model").fill("e2e-model");
  await expect.poll(async () => ({
    value: await page.locator("#ai-model").inputValue(),
    list: await page.locator("#ai-model").getAttribute("list"),
    candidates: await page.locator("#ai-model-options option").evaluateAll(options => options.map(option => option.getAttribute("value")).sort()),
  })).toEqual({ value: "e2e-model", list: "ai-model-options", candidates: ["e2e-alt-model", "e2e-model"] });

  await page.getByRole("button", { name: "保存配置" }).click();
  await expect(page.getByText("配置已保存。连接检测仅代表检测时的结果。", { exact: true })).toBeVisible();
  await expect(page.getByText("配置已保存", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "来源搜索" })).toHaveCount(0);
  await page.getByRole("tab", { name: "地图与联网服务", exact: true }).click();
  await expect(page.getByRole("heading", { name: "来源搜索" })).toBeVisible();
  await expect(page.locator(".builtin-source .source-ready")).toHaveCount(5);
  await expect(
    page.getByRole("button", { name: "保存搜索配置" }),
  ).toBeEnabled();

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
  await page.getByRole("button", { name: "保存搜索配置" }).click();
  await expect(page.getByText("搜索已配置就绪。", { exact: true })).toBeVisible();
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
  await expect(page.getByRole("heading", { name: "规划风格提示词" })).toBeVisible();

  await page.getByLabel("旅行偏好", { exact: true }).fill("测试基础 Prompt");
  await page.getByLabel("规划准则", { exact: true }).fill("测试系统 Prompt");
  await page.getByRole("button", { name: "保存偏好" }).click();
  await expect(page.getByText("旅行偏好已保存。")).toBeVisible();
  await expect(page.getByTestId("prompt-readiness")).toHaveText("自定义已生效");
  await expect(page.getByTestId("prompt-readiness")).toHaveAttribute("data-revision", "2");

  await page.getByRole("button", { name: "恢复默认" }).click();
  await expect(page.getByLabel("旅行偏好", { exact: true })).toHaveValue(DEFAULT_BASE_PROMPT);
  await page.getByRole("button", { name: "撤销恢复" }).click();
  await expect(page.getByLabel("旅行偏好", { exact: true })).toHaveValue("测试基础 Prompt");

  await page.getByRole("button", { name: "恢复默认" }).click();
  await page.getByRole("button", { name: "保存偏好" }).click();
  await expect(page.getByText("旅行偏好已保存。")).toBeVisible();
  await expect(page.getByTestId("prompt-readiness")).toHaveText("默认准则就绪");
  await expect(page.getByTestId("prompt-readiness")).toHaveAttribute("data-revision", "3");

  const unchangedTripResponse = await request.get(`/api/trips/${trip.id}`);
  const unchangedTrip = (await unchangedTripResponse.json()) as {
    trip: { originalRequest: string };
  };
  expect(unchangedTrip.trip.originalRequest).toBe(
    "Prompt 保存测试：这趟旅行不能被改写。",
  );
});

test("logout requires the correct password again", async ({ page }) => {
  await page.goto("/settings?locked=1");
  await page.getByLabel("个人密码").fill("e2e-password-123");
  await page.getByRole("button", { name: "进入设置" }).click();
  await page.getByRole("tab", { name: "备份与密码", exact: true }).click();
  await page.getByRole("button", { name: "退出设置" }).click();
  await expect(page.getByRole("heading", { name: "验证个人密码" })).toBeVisible();

  const settingsResponse = await page.request.get("/api/settings");
  expect(settingsResponse.status()).toBe(401);

  await page.getByLabel("个人密码").fill("wrong-password");
  await page.getByRole("button", { name: "进入设置" }).click();
  await expect(page.getByText("个人密码不正确。")).toBeVisible();

  await page.getByLabel("个人密码").fill("e2e-password-123");
  await page.getByRole("button", { name: "进入设置" }).click();
  await expect(page.getByRole("tab", { name: "备份与密码", exact: true })).toHaveAttribute("aria-selected", "true");
});

test("a fresh local visit opens all settings tabs with native page scrolling", async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "AI 基本连接" })).toBeVisible();
  await expect(page.getByRole("button", { name: "进入设置" })).toHaveCount(0);
  await expect(page.locator('.settings-sidebar [role="tab"]')).toHaveCount(4);
  await expect(page.getByRole("tablist", { name: "设置分类", exact: true }).getByRole("tab")).toHaveText(["AI 与偏好", "地图与联网服务", "首页风景", "备份与密码"]);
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
  await page.getByRole("button", { name: "退出设置" }).click();
  await expect(page.getByRole("heading", { name: "验证个人密码" })).toBeVisible();
  expect((await page.request.get("/api/settings")).status()).toBe(401);
});
