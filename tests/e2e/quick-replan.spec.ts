import { randomUUID } from "node:crypto";
import type { APIRequestContext, Page, Route } from "@playwright/test";
import type { PlanVersionRecord } from "../../lib/plan-service";
import type { ReplanCandidateView } from "../../lib/replan-service";
import { derivePlanCosts } from "../../lib/budget";
import { preparePlanForStorage, validatePlan } from "../../lib/plan";
import { replanBudget, replanChanges, replanSummary } from "../../lib/replan";
import { planFixture, requestFixture } from "../helpers/plan-fixtures";
import { database as db } from "./database";
import { test, expect } from "./fixtures";

const ownedTrips: string[] = [];
const activityId = "d1-activity";
const adjustedTitle = "长沙美术馆室内展览";
const bar = (page: Page) => page.getByRole("region", { name: "AI 微调行程", exact: true });
const input = (page: Page) => bar(page).getByLabel("跟 AI 说一句怎么调", { exact: true });
const submit = (page: Page) => bar(page).getByRole("button", { name: "微调行程", exact: true });
const activity = (page: Page) => page.locator("#timeline-event-" + activityId);

test.afterAll(async () => {
  await db.trip.deleteMany({ where: { id: { in: ownedTrips } } });
});

async function currentPlan(request: APIRequestContext, tripId: string): Promise<PlanVersionRecord> {
  const response = await request.get("/api/trips/" + tripId + "/plans");
  expect(response.status()).toBe(200);
  const { plans } = await response.json() as { plans: PlanVersionRecord[] };
  const plan = plans.find((item) => item.isCurrent);
  expect(plan).toBeDefined();
  expect(plan!.validationResults.errors).toEqual([]);
  return plan!;
}

async function seed(request: APIRequestContext) {
  const created = await request.post("/api/trips", { data: { originalRequest: "AI 微调行程隔离回归样本。" } });
  expect(created.status()).toBe(201);
  const { trip } = await created.json() as { trip: { id: string } };
  ownedTrips.push(trip.id);
  const snapshot = requestFixture();
  const saved = await request.patch("/api/trips/" + trip.id + "/request", {
    data: { expectedRequestRevision: 1, request: snapshot },
  });
  expect(saved.status()).toBe(200);
  const confirmed = await request.post("/api/trips/" + trip.id + "/request/confirm", { data: { expectedRequestRevision: 2 } });
  expect(confirmed.status()).toBe(200);
  const content = preparePlanForStorage(planFixture(snapshot));
  const costs = derivePlanCosts(content.events);
  const validation = validatePlan(content, snapshot, costs);
  expect(validation.errors).toEqual([]);
  const row = await db.planVersion.create({ data: {
    tripId: trip.id, versionNumber: 1, requestRevision: 2, requestSnapshot: JSON.stringify(snapshot),
    events: JSON.stringify(content.events), costs: JSON.stringify(costs),
    pendingItems: JSON.stringify(content.pendingItems), validationResults: JSON.stringify(validation),
  } });
  await db.trip.update({ where: { id: trip.id }, data: { currentPlanVersionId: row.id, status: "planned" } });
  // Read the actual API serialization, including arrays, revisions and current-plan metadata.
  return currentPlan(request, trip.id);
}

test("390px 微调提示完整可见且提交按钮保留拇指操作宽度", async ({ page, request }) => {
  const plan = await seed(request);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/trips/${plan.tripId}`);
  const field = input(page), button = submit(page), dock = bar(page);
  await expect(field).toHaveAttribute("placeholder", "说一句微调想法…");
  const [fieldBounds, buttonBounds, dockBounds] = await Promise.all([field.boundingBox(), button.boundingBox(), dock.boundingBox()]);
  expect(fieldBounds).not.toBeNull(); expect(buttonBounds).not.toBeNull(); expect(dockBounds).not.toBeNull();
  expect(buttonBounds!.width).toBeGreaterThanOrEqual(44);
  expect(buttonBounds!.x).toBeGreaterThan(fieldBounds!.x);
  expect(dockBounds!.x + dockBounds!.width).toBeLessThanOrEqual(390);
});

function adjustedPlan(base: PlanVersionRecord): PlanVersionRecord {
  const events = base.events.map((event) => event.id === activityId
    ? { ...event, title: adjustedTitle, locationName: adjustedTitle } : event);
  const costs = derivePlanCosts(events);
  const validationResults = validatePlan({ events, pendingItems: base.pendingItems }, base.requestSnapshot, costs);
  expect(validationResults.errors).toEqual([]);
  return { ...base, events, costs, validationResults };
}

function candidate(base: PlanVersionRecord, plan: PlanVersionRecord, kind: "replan" | "undo" = "replan"): ReplanCandidateView {
  return {
    id: randomUUID(), revision: 1, status: "preview", kind, reason: "下雨改室内",
    goal: null, goalReview: null,
    baseVersion: base.versionNumber, editRevision: base.editRevision, requestRevision: base.requestRevision,
    checklistRevision: 0, advisoryRevision: 0,
    changes: replanChanges(base, plan), summary: replanSummary(base, plan), budget: replanBudget(base, plan),
    plan, verifiedAt: new Date().toISOString(), validUntil: new Date(Date.now() + 60 * 60_000).toISOString(),
    redlines: [], warnings: [], checklist: [],
  };
}

async function applyVersion(request: APIRequestContext, base: PlanVersionRecord, plan: PlanVersionRecord) {
  const row = await db.planVersion.create({ data: {
    tripId: base.tripId, versionNumber: base.versionNumber + 1, requestRevision: plan.requestRevision,
    requestSnapshot: JSON.stringify(plan.requestSnapshot), events: JSON.stringify(plan.events), costs: JSON.stringify(plan.costs),
    places: JSON.stringify(plan.places), routeLegs: JSON.stringify(plan.routeLegs), tickets: JSON.stringify(plan.tickets),
    pendingItems: JSON.stringify(plan.pendingItems), validationResults: JSON.stringify(plan.validationResults),
  } });
  await db.trip.update({ where: { id: base.tripId }, data: { currentPlanVersionId: row.id, status: "planned" } });
  return currentPlan(request, base.tripId);
}

type ReplanPost = {
  action: string; reason?: string; expectedPlanVersion?: number; expectedEditRevision?: number;
  expectedRequestRevision?: number; candidateId?: string; expectedCandidateRevision?: number; exposureConfirmations?: string[];
};
type Reply = { json: unknown; status?: number };

async function mockReplan(page: Page, tripId: string, onPost: (body: ReplanPost) => Reply | Promise<Reply>,
  onGet: (route: Route, readNumber: number) => Promise<void> = (route) => route.fulfill({ json: { canUndo: false, candidate: null } })) {
  const calls = { reads: 0, posts: [] as ReplanPost[] };
  await page.route("**/api/trips/" + tripId + "/replan", async (route) => {
    if (route.request().method() === "GET") {
      await onGet(route, ++calls.reads);
      return;
    }
    expect(route.request().method()).toBe("POST");
    const body = route.request().postDataJSON() as ReplanPost;
    calls.posts.push(body);
    await route.fulfill(await onPost(body));
  });
  return calls;
}

async function open(page: Page, tripId: string) {
  await page.goto("/trips/" + tripId + "?view=timeline&day=1");
  await expect(input(page)).toBeEnabled();
  await input(page).focus();
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 1 版");
}

test("微调与撤销各只应用一次，新版本重挂载后仍保留成功反馈", async ({ page, request }) => {
  const original = await seed(request);
  let savedPlan = original;
  let activeCandidate = candidate(original, adjustedPlan(original));
  let canUndo = false;
  const calls = await mockReplan(page, original.tripId, async (body) => {
    if (body.action === "preview") {
      expect(body).toMatchObject({
        reason: "节奏松一点，减少赶路和密集安排，多留休息时间", expectedPlanVersion: 1,
        expectedEditRevision: original.editRevision, expectedRequestRevision: original.requestRevision,
      });
      return { json: { candidate: activeCandidate } };
    }
    if (body.action === "undo") {
      expect(body).toMatchObject({ expectedPlanVersion: 2, expectedEditRevision: savedPlan.editRevision, expectedRequestRevision: savedPlan.requestRevision });
      activeCandidate = candidate(savedPlan, { ...savedPlan, events: original.events, costs: original.costs, validationResults: original.validationResults }, "undo");
      return { json: { candidate: activeCandidate } };
    }
    expect(body).toEqual({
      action: "apply", candidateId: activeCandidate.id, expectedCandidateRevision: activeCandidate.revision,
      exposureConfirmations: activeCandidate.goalReview?.confirmationEventIds ?? [],
    });
    savedPlan = await applyVersion(request, savedPlan, activeCandidate.plan);
    canUndo = true;
    return { json: { outcome: "applied", plan: savedPlan } };
  }, (route) => route.fulfill({ json: { canUndo, candidate: activeCandidate } }));
  await open(page, original.tripId);
  for (const name of ["节奏松一点", "下雨改室内", "加当地小吃", "预算省一点"]) {
    await expect(bar(page).getByRole("button", { name, exact: true })).toBeVisible();
  }
  expect(calls.posts).toEqual([]); // Reading an old preview must not apply it.
  await bar(page).getByRole("button", { name: "节奏松一点", exact: true }).click();
  await expect(input(page)).toHaveValue("节奏松一点，减少赶路和密集安排，多留休息时间");
  await submit(page).evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 2 版");
  await expect(activity(page)).toContainText(adjustedTitle);
  await expect(bar(page).getByRole("status")).toHaveText("行程已微调。");
  await expect(input(page)).toHaveValue("");
  const undo = bar(page).getByRole("button", { name: "撤销上次调整", exact: true });
  await expect(undo).toBeEnabled();
  expect(calls.posts.map((body) => body.action)).toEqual(["preview", "apply"]);

  await undo.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 3 版");
  await expect(activity(page)).toContainText(original.events.find((event) => event.id === activityId)!.title);
  await expect(activity(page)).not.toContainText(adjustedTitle);
  await expect(bar(page)).toHaveAttribute("aria-busy", "false");
  await expect(bar(page).getByRole("status")).toHaveText("已撤销上次调整。");
  expect(calls.posts.map((body) => body.action)).toEqual(["preview", "apply", "undo", "apply"]);
  expect(await db.planVersion.count({ where: { tripId: original.tripId } })).toBe(3);
  expect((await db.trip.findUniqueOrThrow({ where: { id: original.tripId } })).currentPlanVersionId).toBe(savedPlan.id);
});

test("slow preview shows elapsed time and can be cancelled", async ({ page, request }) => {
  const original = await seed(request);
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const calls = await mockReplan(page, original.tripId, async body => {
    if (body.action === "preview") { await waiting; return { json: { candidate: candidate(original, adjustedPlan(original)) } }; }
    return { json: { cancelled: true } };
  });
  await open(page, original.tripId);
  await input(page).fill("节奏松一点");
  await submit(page).click();
  await expect(bar(page).getByText(/AI 正在调整方案… 已用时 \d+:\d{2}/)).toBeVisible();
  await page.waitForTimeout(1100);
  await expect(bar(page).getByText(/AI 正在调整方案… 已用时 0:0[1-9]/)).toBeVisible();
  await bar(page).getByRole("button", { name: "取消", exact: true }).click();
  release();
  await expect(bar(page).getByRole("status").filter({ hasText: "已取消本次微调" })).toBeVisible();
  expect(calls.posts.map(body => body.action)).toEqual(["preview"]);
  expect(await db.planVersion.count({ where: { tripId: original.tripId } })).toBe(1);
});

function indoorCandidate(base: PlanVersionRecord) {
  const next = adjustedPlan(base);
  const ids = [activityId, "d2-activity"];
  next.events = next.events.map(event => ids.includes(event.id) ? {
    ...event, exposure: "indoor", exposureSource: { kind: "model_suggested", quote: "展览主要位于馆内，开放区域需要用户核对。" },
  } : event);
  const preview = candidate(base, next);
  preview.goalReview = { status: "needs_confirmation", replacementEventIds: ids, confirmationEventIds: ids, warnings: ["模型建议尚未核实，请确认两个活动均在室内。"] };
  return preview;
}

for (const width of [390, 767, 768]) test(`${width}px 快捷微调有稳定名称并支持键盘展开关闭`, async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width, height: 844 });
  const original = await seed(request);
  const calls = await mockReplan(page, original.tripId, () => ({ json: {} }));
  await page.goto("/trips/" + original.tripId + "?view=timeline&day=1");
  await expect(input(page)).toBeEnabled();
  await expect(bar(page)).toHaveAttribute("data-review", "refinement-dock");
  const toggle = bar(page).getByRole("button", { name: "快捷微调", exact: true });
  await expect(toggle).toBeVisible();
  // The dock's stacking context must not let its backdrop cover the header.
  await page.getByRole("link", { name: "返回首页", exact: true }).click({ trial: true });
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  const controls = await toggle.getAttribute("aria-controls");
  expect(controls).toBeTruthy();
  const panel = page.locator(`[id="${controls}"]`);
  await expect(panel).toHaveCount(1);
  await expect(panel).toBeHidden();

  await input(page).focus();
  await page.keyboard.press("Tab");
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(panel).toBeVisible();
  expect(await toggle.evaluate(element => {
    const style = getComputedStyle(element);
    return element.matches(":focus-visible") && style.outlineStyle !== "none" && parseFloat(style.outlineWidth) >= 2 && style.outlineColor !== "rgba(0, 0, 0, 0)";
  })).toBe(true);
  const bounds = await toggle.boundingBox();
  expect(bounds!.width).toBeGreaterThanOrEqual(44);
  expect(bounds!.height).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: testInfo.outputPath(`quick-replan-focus-${width}.png`) });

  await page.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(panel).toBeHidden();
  await expect(toggle).toBeFocused();
  await page.keyboard.press("Space");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(panel).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(bar(page).getByRole("button", { name: "节奏松一点", exact: true })).toBeFocused();
  await page.keyboard.press("Space");
  await expect(input(page)).toHaveValue("节奏松一点，减少赶路和密集安排，多留休息时间");
  await expect(input(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(toggle).toBeFocused();
  await expect(panel).toBeHidden();
  await page.keyboard.press("Enter");
  await expect(panel).toBeVisible();
  await page.getByTestId("plan-version-select").focus();
  await expect(panel).toBeHidden();
  expect(calls.posts).toEqual([]);
});

for (const width of [1440, 390, 767, 768]) test(`${width}px 室内替换逐项确认，失焦保留预览，取消不改计划`, async ({ page, request }, testInfo) => {
  await page.setViewportSize({ width, height: 844 });
  const original = await seed(request);
  let preview = indoorCandidate(original);
  const calls = await mockReplan(page, original.tripId, async body => {
    if (body.action === "preview") return { json: { candidate: preview } };
    expect(body).toMatchObject({ candidateId: preview.id, expectedCandidateRevision: preview.revision });
    if (body.action === "cancel") return { json: { cancelled: true } };
    expect(body).toEqual({ action: "apply", candidateId: preview.id, expectedCandidateRevision: preview.revision, exposureConfirmations: [activityId, "d2-activity"] });
    return { json: { outcome: "applied", plan: await applyVersion(request, original, preview.plan) } };
  });
  await open(page, original.tripId);
  await input(page).fill("下雨改室内");
  await submit(page).click();
  const confirmation = bar(page).getByRole("region", { name: "室内替换待确认" });
  await expect(confirmation).toBeVisible();
  await expect(confirmation).toHaveAttribute("data-review", "refinement-confirmation");
  await expect(confirmation).toContainText(preview.goalReview!.warnings[0]);
  await expect(confirmation).toContainText("原活动：Example Museum");
  await expect(confirmation).toContainText("展览主要位于馆内");
  await expect(confirmation).toContainText(original.events.find(event => event.id === activityId)!.startTime);
  const boxes = confirmation.getByRole("checkbox");
  await expect(boxes).toHaveCount(2);
  for (const box of await boxes.all()) await expect(box).not.toBeChecked();
  const confirm = confirmation.getByRole("button", { name: "确认并应用" });
  await expect(confirm).toBeDisabled();
  await boxes.nth(0).check();
  await expect(confirm).toBeDisabled();
  const toggle = bar(page).getByRole("button", { name: "快捷微调", exact: true });
  await input(page).focus();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await page.screenshot({ path: testInfo.outputPath(`quick-replan-confirmation-${width}.png`), animations: "disabled" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(confirmation).toBeVisible();
  await expect(boxes.nth(0)).toBeChecked();
  await toggle.press("Space");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await input(page).focus();
  await input(page).blur();
  await expect(confirmation).toBeVisible();
  await expect(boxes.nth(0)).toBeChecked();
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 1 版");
  expect(calls.posts.map(body => body.action)).toEqual(["preview"]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const bounds = await bar(page).boundingBox();
  expect(bounds!.y).toBeGreaterThanOrEqual(0);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
  await confirmation.getByRole("button", { name: "放弃这次方案" }).click();
  await expect(confirmation).toHaveCount(0);
  expect(calls.posts.map(body => body.action)).toEqual(["preview", "cancel"]);
  expect(await db.planVersion.count({ where: { tripId: original.tripId } })).toBe(1);
  preview = indoorCandidate(original);
  await submit(page).click();
  await expect(boxes).toHaveCount(2);
  for (const box of await boxes.all()) await expect(box).not.toBeChecked();
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await confirm.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); });
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 2 版");
  expect(calls.posts.map(body => body.action)).toEqual(["preview", "cancel", "preview", "apply"]);
  expect(await db.planVersion.count({ where: { tripId: original.tripId } })).toBe(2);
});

test("重提取消旧预览、过期不应用，重载不恢复旧勾选", async ({ page, request }) => {
  const original = await seed(request);
  const preview = indoorCandidate(original);
  const calls = await mockReplan(page, original.tripId, body => body.action === "cancel"
    ? { json: { cancelled: true } } : { json: { candidate: preview } });
  await open(page, original.tripId);
  await input(page).fill("下雨改室内");
  await submit(page).click();
  const confirmation = bar(page).getByRole("region", { name: "室内替换待确认" });
  await expect(confirmation).toBeVisible();
  await input(page).fill("明天也下雨改室内");
  await submit(page).click();
  await expect(bar(page)).toHaveAttribute("aria-busy", "false");
  expect(calls.posts.map(body => body.action)).toEqual(["preview", "cancel", "preview"]);
  for (const box of await confirmation.getByRole("checkbox").all()) await box.check();
  await page.clock.setFixedTime(new Date(Date.parse(preview.validUntil) + 1));
  await confirmation.getByRole("button", { name: "确认并应用" }).click();
  await expect(bar(page).getByRole("alert")).toContainText("可行时间已过");
  expect(calls.posts.map(body => body.action)).not.toContain("apply");
  await page.reload();
  await expect(confirmation).toHaveCount(0);
  expect(await db.planVersion.count({ where: { tripId: original.tripId } })).toBe(1);
});

test("同版编辑使旧确认方案失效，并自动重读新 editRevision 的提醒", async ({ page, request }) => {
  const original = await seed(request);
  const preview = indoorCandidate(original);
  const calls = await mockReplan(page, original.tripId, () => ({ json: { candidate: preview } }));
  const advisoryRevisions: number[] = [];
  await page.route(`**/api/trips/${original.tripId}/advisories?*`, async route => {
    const response = await route.fetch();
    const payload = await response.json();
    advisoryRevisions.push(payload.advisories.editRevision ?? 0);
    await route.fulfill({ response });
  });
  await open(page, original.tripId);
  await expect.poll(() => advisoryRevisions).toContain(0);
  await input(page).fill("下雨改室内"); await submit(page).click();
  const confirmation = bar(page).getByRole("region", { name: "室内替换待确认" });
  await expect(confirmation).toBeVisible();
  await confirmation.getByRole("checkbox").first().check();
  await activity(page).getByRole("button", { name: /^第 \d+ 项：/ }).click();
  await page.getByLabel("备注", { exact: true }).fill("同版编辑后重新核对提醒和调整方案。");
  await page.getByRole("button", { name: "保存修改", exact: true }).click();
  await expect.poll(() => advisoryRevisions).toContain(1);
  await expect(confirmation).toHaveCount(0);
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 1 版");
  expect((await currentPlan(request, original.tripId)).editRevision).toBe(1);
  expect(calls.posts.map(body => body.action)).toEqual(["preview"]);
});

test("确认时资料变更会清空勾选并呈现新修订，必须重新确认", async ({ page, request }) => {
  const original = await seed(request);
  let preview = indoorCandidate(original);
  let applied = false;
  const calls = await mockReplan(page, original.tripId, async body => {
    if (body.action === "preview") return { json: { candidate: preview } };
    expect(body.expectedCandidateRevision).toBe(preview.revision);
    if (!applied) { applied = true; preview = { ...preview, revision: preview.revision + 1 }; return { json: { outcome: "review_required", candidate: preview } }; }
    return { json: { outcome: "applied", plan: await applyVersion(request, original, preview.plan) } };
  });
  await open(page, original.tripId);
  await input(page).fill("下雨改室内"); await submit(page).click();
  const boxes = bar(page).getByRole("checkbox");
  await expect(boxes).toHaveCount(2);
  for (const box of await boxes.all()) await box.check();
  const confirm = bar(page).getByRole("button", { name: "确认并应用" });
  await confirm.click();
  await expect(bar(page).getByRole("alert")).toContainText("方案已更新");
  await expect(confirm).toBeDisabled();
  for (const box of await boxes.all()) { await expect(box).not.toBeChecked(); await box.check(); }
  await confirm.click();
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 2 版");
  expect(calls.posts.map(body => body.action)).toEqual(["preview", "apply", "apply"]);
});

test("review_required 停止自动应用，不重试也不替换当前行程", async ({ page, request }) => {
  const original = await seed(request);
  const preview = candidate(original, adjustedPlan(original));
  const reviewed = { ...preview, revision: preview.revision + 1 };
  const calls = await mockReplan(page, original.tripId, (body) => body.action === "preview"
    ? { json: { candidate: preview } }
    : { json: { outcome: "review_required", candidate: reviewed } });
  await open(page, original.tripId);
  await input(page).fill("第二天太赶了");
  await submit(page).click();
  await expect(bar(page).getByRole("alert")).toContainText("本次未保存");
  await expect(bar(page).getByRole("alert")).toContainText("请重新提交一句微调后再试");
  await expect(submit(page)).toBeEnabled();
  await expect(input(page)).toHaveValue("第二天太赶了");
  // These display assertions observe the real parent's onSaved behavior, rather than a callback stub.
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 1 版");
  await expect(activity(page)).not.toContainText(adjustedTitle);
  await expect(bar(page).getByRole("status")).toHaveCount(0);
  expect(calls.posts.map((body) => body.action)).toEqual(["preview", "apply"]);
  expect(calls.posts[1]).toMatchObject({ candidateId: preview.id, expectedCandidateRevision: preview.revision });
  expect(await db.planVersion.count({ where: { tripId: original.tripId } })).toBe(1);
});

test("预览版本冲突和行程校验冲突都不会进入 apply", async ({ page, request }) => {
  const original = await seed(request);
  const conflicted = candidate(original, adjustedPlan(original));
  conflicted.plan = { ...conflicted.plan, validationResults: { ...conflicted.plan.validationResults, status: "invalid", errors: ["活动与已确认交通时间重叠"] } };
  let attempts = 0;
  const calls = await mockReplan(page, original.tripId, () => ++attempts === 1
    ? { status: 409, json: { error: "当前计划版本已经变化。" } }
    : { json: { candidate: conflicted } });
  await open(page, original.tripId);
  await input(page).fill("第二天太赶了");
  await submit(page).click();
  await expect(bar(page).getByRole("alert")).toContainText("当前计划版本已经变化");
  await expect(bar(page).getByRole("alert")).toContainText("请刷新当前行程后再试");
  await expect(submit(page)).toBeEnabled();
  await submit(page).click();
  await expect(bar(page).getByRole("alert")).toContainText("这次调整存在冲突：活动与已确认交通时间重叠");
  await expect(submit(page)).toBeEnabled();
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 1 版");
  await expect(activity(page)).not.toContainText(adjustedTitle);
  expect(calls.posts.map((body) => body.action)).toEqual(["preview", "preview"]);
  expect(await db.planVersion.count({ where: { tripId: original.tripId } })).toBe(1);
});

test("首次撤销状态 GET 未完成时仍可提交，失败后重新读取并显示撤销", async ({ page, request }) => {
  const original = await seed(request);
  let heldRead: Route | undefined;
  const calls = await mockReplan(page, original.tripId,
    () => ({ status: 503, json: { error: "微调服务暂不可用，请稍后再试。" } }),
    async (route, readNumber) => {
      if (readNumber === 1) { heldRead = route; return; }
      await route.fulfill({ json: { canUndo: true, candidate: null } });
    });
  try {
    await open(page, original.tripId);
    await expect.poll(() => Boolean(heldRead)).toBe(true);
    await expect(bar(page).getByRole("button", { name: "撤销上次调整", exact: true })).toHaveCount(0);
    await input(page).fill("晚起一小时");
    await submit(page).click();
    await expect(bar(page).getByRole("alert")).toHaveText("微调服务暂不可用，请稍后再试。");
    await expect.poll(() => calls.reads).toBeGreaterThanOrEqual(2);
    await expect(bar(page).getByRole("button", { name: "撤销上次调整", exact: true })).toBeEnabled();
    await expect(input(page)).toHaveValue("晚起一小时");
    await expect(submit(page)).toBeEnabled();
    await expect(page.getByTestId("plan-version-select")).toHaveText("第 1 版");
    expect(calls.posts.map((body) => body.action)).toEqual(["preview"]);
    expect(await db.planVersion.count({ where: { tripId: original.tripId } })).toBe(1);
  } finally {
    // The component may already have aborted this deliberately unfinished read.
    await heldRead?.abort().catch(() => {});
  }
});
