import path from "node:path";
import http from "node:http";
import { database as db } from "./database";
import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { assertTestDataPath } from "../../scripts/test-data-safety.mjs";
import { derivePlanCosts } from "../../lib/budget";
import { preparePlanForStorage, validatePlan } from "../../lib/plan";
import { planFixture, requestFixture } from "../helpers/plan-fixtures";
process.env.SERENDIPITY_DATA_DIR = assertTestDataPath(path.resolve("test-data/e2e"));
let server: http.Server, settings: typeof import("../../lib/settings");
let releaseExecutionModel: (() => void) | null = null;
test.beforeAll(async () => {
  server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString()), prompt: string = body.messages.at(-1).content;
    if (prompt.includes("用户变化=执行并发演练")) await new Promise<void>((resolve) => { releaseExecutionModel = resolve; });
    const remove = prompt.includes("用户变化=不去"), late = prompt.includes("用户变化=晚起"), requirement = prompt.includes("用户变化=改去");
    const proposal = { requirementChange: requirement ? "目的地发生变化" : null, edits: requirement ? [] : [{ eventId: late ? "d2-breakfast" : "d2-activity", remove,
      fields: remove ? {} : late ? { startTime: "09:00", endTime: "09:30" } : { title: "室内展览", locationName: "室内展馆", costDraftCents: prompt.includes("用户变化=M1超预算") ? 200000 : 3000 } }] };
    res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(proposal) } }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); if (!address || typeof address === "string") throw new Error("No model server");
  settings = await import("../../lib/settings");
  const config = { provider: "openai-chat-completions", baseUrl: `http://127.0.0.1:${address.port}/v1`, model: "phase22-mock", apiKey: "isolated-test-only" };
  await settings.saveAIConfiguration(config, settings.createTestToken(config));
});
test.afterAll(async () => { await new Promise<void>((resolve) => server?.close(() => resolve())); });
async function seed(request: APIRequestContext, constraint?: string) {
  const response = await request.post("/api/trips", { data: { originalRequest: "阶段22合成旅行，仅用于自动测试。" } }); expect(response.status()).toBe(201);
  const { trip } = await response.json(), snapshot = requestFixture();
  // Match the request form's saved list format; raw mixed-clause strings are
  // separately covered by the parser and service integration tests.
  if (constraint) { snapshot.constraints = constraint.split(/[、,，;]/).map((item) => item.trim()).filter(Boolean); snapshot.budgetAmountCents = 100000; }
  await request.patch(`/api/trips/${trip.id}/request`, { data: { expectedRequestRevision: 1, request: snapshot } });
  await request.post(`/api/trips/${trip.id}/request/confirm`, { data: { expectedRequestRevision: 2 } });
  const content = preparePlanForStorage(planFixture(snapshot)), costs = derivePlanCosts(content.events);
  const row = await db.planVersion.create({ data: { tripId: trip.id, versionNumber: 1, requestRevision: 2, requestSnapshot: JSON.stringify(snapshot), events: JSON.stringify(content.events), costs: JSON.stringify(costs), pendingItems: JSON.stringify(content.pendingItems), validationResults: JSON.stringify(validatePlan(content, snapshot, costs)) } });
  await db.trip.update({ where: { id: trip.id }, data: { currentPlanVersionId: row.id, status: "planned" } }); return trip.id as string;
}
const panel = (page: Page) => page.getByRole("region", { name: "AI 微调行程", exact: true });
async function open(page: Page, id: string) {
  // Legacy deep links resolve to the timeline and its quick adjustment bar.
  await page.goto(`/trips/${id}?view=replan`);
  await expect(panel(page).getByLabel("跟 AI 说一句怎么调")).toBeEnabled();
}
async function adjust(page: Page, reason: string) {
  await panel(page).getByLabel("跟 AI 说一句怎么调").fill(reason);
  await panel(page).getByRole("button", { name: "微调行程", exact: true }).click();
}

for (const constraint of ["总预算不超过1000元。最好少走路", "最好少走路，总预算控制在1000元以内"]) {
  test(`hard budget prevents automatic application: ${constraint}`, async ({ page, request }) => {
    const id = await seed(request, constraint); await open(page, id); await adjust(page, "M1超预算");
    await expect(panel(page).getByRole("alert")).toContainText("明确预算上限");
    expect(await db.planVersion.count({ where: { tripId: id } })).toBe(1);
    expect(await db.replanCandidate.count({ where: { tripId: id } })).toBe(0);
  });
}
for (const constraint of ["总预算尽量不超过1000元", "总预算1000元左右"]) {
  test(`soft budget permits one-click application: ${constraint}`, async ({ page, request }) => {
    const id = await seed(request, constraint); await open(page, id); await adjust(page, "M1超预算");
    await expect(page.getByTestId("plan-version-select")).toHaveText("第 2 版");
    await expect(panel(page).getByRole("status")).toHaveText("行程已微调。");
    expect(await db.planVersion.count({ where: { tripId: id } })).toBe(2);
  });
}
test("rain, late and removal apply once, persist on reopen and undo once", async ({ page, request, browser }) => {
  for (const reason of ["下雨了", "晚起一小时", "不去这个景点"]) {
    const id = await seed(request); await open(page, id); await adjust(page, reason);
    await expect(page.getByTestId("plan-version-select")).toHaveText("第 2 版");
    const current = await db.trip.findUniqueOrThrow({ where: { id } });
    const plan = await db.planVersion.findUniqueOrThrow({ where: { id: current.currentPlanVersionId! } });
    const events = JSON.parse(plan.events) as { id: string; title: string; startTime: string }[];
    if (reason === "下雨了") expect(events.find(e => e.id === "d2-activity")?.title).toBe("室内展览");
    if (reason === "晚起一小时") expect(events.find(e => e.id === "d2-breakfast")?.startTime).toBe("09:00");
    if (reason === "不去这个景点") expect(events.some(e => e.id === "d2-activity")).toBe(false);
    expect(plan.requestRevision).toBe(2);
    expect((await request.get(`/api/trips/${id}/checklist?planVersion=2`)).ok()).toBe(true);
    const reopened = await browser.newPage(); await open(reopened, id);
    await expect(reopened.getByTestId("plan-version-select")).toHaveText("第 2 版");
    await expect(panel(reopened).getByRole("button", { name: "撤销上次调整", exact: true })).toBeEnabled(); await reopened.close();
    await page.reload(); await panel(page).getByRole("button", { name: "撤销上次调整", exact: true }).click();
    await expect(page.getByTestId("plan-version-select")).toHaveText("第 3 版");
    await expect(panel(page).getByRole("status")).toHaveText("已撤销上次调整。");
    expect(await db.planVersion.count({ where: { tripId: id } })).toBe(3);
  }
});
test("a destination change directs users back to requirement confirmation", async ({ page, request }) => {
  const id = await seed(request); await open(page, id); await adjust(page, "改去上海");
  await expect(panel(page).getByRole("alert")).toContainText("确认旅行需求");
  expect(await db.planVersion.count({ where: { tripId: id } })).toBe(1);
});
test("API rejects foreign origins, client snapshots and forged revision updates", async ({ request }) => {
  const id = await seed(request);
  expect((await request.post(`/api/trips/${id}/replan`, { headers: { Origin: "https://outside.example" }, data: {} })).status()).toBe(403);
  expect((await request.post(`/api/trips/${id}/replan`, { data: { action: "preview", reason: "下雨了", expectedPlanVersion: 1, expectedRequestRevision: 2, requestSnapshot: {} } })).status()).toBe(400);
  const r = await request.post(`/api/trips/${id}/replan`, { data: { action: "preview", reason: "下雨了", expectedPlanVersion: 1, expectedRequestRevision: 2 } }); expect(r.status()).toBe(200); const { candidate } = await r.json();
  expect((await request.post(`/api/trips/${id}/replan`, { data: { action: "apply", candidateId: candidate.id, expectedCandidateRevision: candidate.revision, expectedPlanVersion: 2 } })).status()).toBe(400);
});
test("execution completion in another browser page invalidates a model response still in flight", async ({ page, request, context }) => {
  const id = await seed(request), executionPage = await context.newPage();
  await executionPage.goto(`/trips/${id}/execute`); await executionPage.getByRole("button", { name: "开始旅行", exact: true }).click();
  await expect(executionPage.getByRole("button", { name: "完成这一步", exact: true })).toBeEnabled();
  await open(page, id); await panel(page).getByLabel("跟 AI 说一句怎么调").fill("执行并发演练，下雨调整明天的活动");
  await panel(page).getByRole("button", { name: "微调行程", exact: true }).click();
  try {
    await expect.poll(() => Boolean(releaseExecutionModel)).toBe(true);
    await executionPage.getByRole("button", { name: "完成这一步", exact: true }).click();
    await expect(executionPage.getByText(/已完成 1 \//)).toBeVisible();
  } finally { releaseExecutionModel?.(); releaseExecutionModel = null; }
  await expect(panel(page).getByRole("alert")).toContainText("执行进度");
  expect(await db.planVersion.count({ where: { tripId: id } })).toBe(1);
  expect(await db.replanCandidate.count({ where: { tripId: id } })).toBe(0);
  await executionPage.close();
});