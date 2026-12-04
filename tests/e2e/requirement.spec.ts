import { expect, test } from "./fixtures";
import { openRequirements, useUnavailableAI } from "./workspace-helpers";
import { planFixture, requestFixture } from "../helpers/plan-fixtures";
import { derivePlanCosts } from "../../lib/budget";
import { preparePlanForStorage, validatePlan } from "../../lib/plan";
import type { RequestSnapshot } from "../../lib/trip-request";

function planResponse(tripId: string, snapshot: RequestSnapshot, revision: number, versionNumber: number) {
  const content = preparePlanForStorage(planFixture(snapshot));
  return {
    id: "requirement-plan-" + versionNumber, tripId, versionNumber, editRevision: 0,
    requestRevision: revision, requestSnapshot: snapshot, ...content,
    costs: derivePlanCosts(content.events), validationResults: validatePlan(content, snapshot),
    requirementUpToDate: true, isCurrent: true,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  };
}

test("one save confirms the edited revision and regenerates, rejecting stale confirmation after later edits", async ({ page, request }) => {
  const created = await request.post("/api/trips", { data: { originalRequest: "周末去长沙，两个人，预算 1500 元。" } });
  expect(created.status()).toBe(201);
  const { trip } = await created.json();
  const snapshot = requestFixture(2, { destination: "长沙", interests: ["自然风景"], pace: "balanced" });
  expect((await request.patch(`/api/trips/${trip.id}/request`, { data: { expectedRequestRevision: 1, request: snapshot } })).status()).toBe(200);
  const generations: { expectedRequestRevision: number; expectedPlanVersion: number | null }[] = [];
  await page.route(`**/api/trips/${trip.id}/plans/generate`, async (route) => {
    const body = route.request().postDataJSON();
    generations.push(body);
    const saved = (await (await request.get(`/api/trips/${trip.id}/request`)).json()).request;
    await route.fulfill({ json: { plan: planResponse(trip.id, saved.confirmedRequest, saved.requestRevision, generations.length) } });
  });

  await page.goto(`/trips/${trip.id}`);
  const toggle = page.getByRole("button", { name: "修改需求", exact: true });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await openRequirements(page);
  await expect(toggle).toHaveAttribute("aria-controls", "trip-requirements-panel");
  await expect(page.getByLabel("目的地", { exact: true })).toHaveValue("长沙");
  await expect(page.getByLabel("出发日期", { exact: true })).toHaveValue(snapshot.startDate!);
  await expect(page.getByLabel("预算（元，可选）", { exact: true })).toHaveValue("1500");
  await expect(page.getByRole("combobox", { name: "节奏", exact: true })).toHaveValue("balanced");
  await page.getByRole("combobox", { name: "节奏", exact: true }).selectOption("relaxed");
  await expect(page.getByTestId("compact-trip-header")).toContainText("需求有修改未保存");
  await page.getByRole("button", { name: "保存并重新生成行程", exact: true }).click();
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 1 版");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  let saved = (await (await request.get(`/api/trips/${trip.id}/request`)).json()).request;
  expect(saved.requestRevision).toBe(3);
  expect(saved.confirmedRevision).toBe(3);
  expect(saved.confirmedRequest).toMatchObject({ destination: "长沙", interests: ["自然风景"], pace: "relaxed" });

  await openRequirements(page);
  await page.getByLabel("目的地", { exact: true }).fill("长沙和株洲");
  await expect(page.getByTestId("compact-trip-header")).toContainText("需求有修改未保存");
  await expect(page.getByRole("button", { name: "重新生成", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "保存并重新生成行程", exact: true }).click();
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 2 版");
  const stale = await request.post(`/api/trips/${trip.id}/request/confirm`, { data: { expectedRequestRevision: 3 } });
  expect(stale.status()).toBe(409);
  expect((await stale.json()).error).toContain("旧页面的确认请求");
  saved = (await (await request.get(`/api/trips/${trip.id}/request`)).json()).request;
  expect(saved.requestRevision).toBe(4);
  expect(saved.confirmedRevision).toBe(4);
  expect(saved.confirmedRequest.destination).toBe("长沙和株洲");
  expect(generations).toEqual([
    expect.objectContaining({ expectedRequestRevision: 3, expectedPlanVersion: null }),
    expect.objectContaining({ expectedRequestRevision: 4, expectedPlanVersion: 1 }),
  ]);
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await openRequirements(page);
  await expect(page.getByLabel("目的地", { exact: true })).toHaveValue("长沙和株洲");
  await expect(page.getByTestId("compact-trip-header")).not.toContainText("需求有修改未保存");
});

test("shows clear AI failures after saving the idea and rejects invalid dates", async ({ page, request }) => {
  await useUnavailableAI(page);
  const created = await request.post("/api/trips", { data: { originalRequest: "缺目的地的周末旅行" } });
  expect(created.status()).toBe(201);
  const { trip } = await created.json();
  await page.goto(`/trips/${trip.id}`);
  await openRequirements(page);
  await page.getByRole("button", { name: "保存并重新生成行程", exact: true }).click();
  await expect(page.locator("#request-workspace").getByRole("alert")).toContainText("AI 服务尚未配置");
  await expect(page.getByLabel("你的旅行想法", { exact: true })).toHaveValue("缺目的地的周末旅行");
  await expect(page.getByRole("button", { name: "保存并重新生成行程", exact: true })).toBeEnabled();
  const saved = (await (await request.get(`/api/trips/${trip.id}/request`)).json()).request;
  expect(saved.requestRevision).toBe(2);
  expect(saved.confirmedRevision).toBeNull();
  const invalid = await request.patch(`/api/trips/${trip.id}/request`, {
    data: { expectedRequestRevision: 2, request: requestFixture(2, { destination: null, startDate: "2020-01-01", endDate: "2020-01-02" }) },
  });
  expect(invalid.status()).toBe(400);
  expect((await invalid.json()).error).toContain("出发日期已经过去");
});

test("a late extraction result preserves edits typed while save and regenerate is waiting", async ({ page, request }) => {
  const originalRequest = "周末去长沙，预算 1500 元。";
  const created = await request.post("/api/trips", { data: { originalRequest } });
  expect(created.status()).toBe(201);
  const { trip } = await created.json();
  let release!: () => void;
  let extractionStarted!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const started = new Promise<void>((resolve) => { extractionStarted = resolve; });
  await page.route(`**/api/trips/${trip.id}/request/extract`, async (route) => {
    extractionStarted();
    await gate;
    const extracted = await request.patch(`/api/trips/${trip.id}/request`, {
      data: { expectedRequestRevision: 2, request: requestFixture(2, { destination: "长沙" }) },
    });
    expect(extracted.status()).toBe(200);
    await route.fulfill({ response: extracted });
  });
  let confirmationCalls = 0;
  let generationCalls = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === `/api/trips/${trip.id}/request/confirm`) confirmationCalls += 1;
  });
  await page.route(`**/api/trips/${trip.id}/plans/generate`, (route) => {
    generationCalls += 1;
    return route.fulfill({ status: 400, json: { error: "测试：暂不生成行程" } });
  });
  await page.goto(`/trips/${trip.id}`);
  await openRequirements(page);
  await page.getByRole("button", { name: "保存并重新生成行程", exact: true }).click();
  try {
    await started;
    await expect(page.getByRole("button", { name: "正在保存并生成行程…", exact: true })).toBeDisabled();
    await page.getByLabel("目的地", { exact: true }).fill("长沙和株洲，尚未保存");
    await page.getByLabel("预算（元，可选）", { exact: true }).fill("1800");
    await page.getByLabel("你的旅行想法", { exact: true }).fill(originalRequest + " 再留一晚看夜景。");
  } finally { release(); }
  await expect(page.getByRole("button", { name: "保存并重新生成行程", exact: true })).toBeEnabled();
  await openRequirements(page);
  await expect(page.getByLabel("目的地", { exact: true })).toHaveValue("长沙和株洲，尚未保存");
  await expect(page.getByLabel("预算（元，可选）", { exact: true })).toHaveValue("1800");
  await expect(page.getByLabel("你的旅行想法", { exact: true })).toHaveValue(originalRequest + " 再留一晚看夜景。");
  await expect(page.getByTestId("compact-trip-header")).toContainText("需求有修改未保存");
  const saved = (await (await request.get(`/api/trips/${trip.id}/request`)).json()).request;
  expect(saved.requestRevision).toBe(3);
  expect(saved.confirmedRevision).toBeNull();
  expect(saved.extractedRequest.destination).toBe("长沙");
  expect(confirmationCalls).toBe(0);
  expect(generationCalls).toBe(0);
});
