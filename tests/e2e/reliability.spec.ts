import { database as prisma } from "./database";
import { test, expect } from "./fixtures";
import { openRequirements } from "./workspace-helpers";
import { requestFixture, planFixture } from "../helpers/plan-fixtures";
import { derivePlanCosts, calculateBudgetSummary } from "../../lib/budget";
import { validatePlan } from "../../lib/plan";

const ownedTrips: string[] = [];

async function seed(days = 2) {
  const snapshot = requestFixture(days);
  const content = planFixture(snapshot);
  content.events.find((event) => event.id === "d1-activity")!.title = "审查景点";
  const trip = await prisma.trip.create({ data: { title: "可靠性浏览器合成旅行", originalRequest: "独立浏览器合成数据" } });
  ownedTrips.push(trip.id);
  await prisma.tripRequest.create({ data: {
    tripId: trip.id, originalRequest: trip.originalRequest, requestRevision: 1,
    extractedRequest: JSON.stringify(snapshot), confirmedRequest: JSON.stringify(snapshot),
    confirmedRevision: 1, confirmedAt: new Date(),
  } });
  const costs = derivePlanCosts(content.events);
  const plan = await prisma.planVersion.create({ data: {
    tripId: trip.id, versionNumber: 1, requestRevision: 1,
    requestSnapshot: JSON.stringify(snapshot), events: JSON.stringify(content.events),
    costs: JSON.stringify(costs), places: "[]", routeLegs: "[]",
    pendingItems: JSON.stringify(content.pendingItems),
    validationResults: JSON.stringify(validatePlan(content, snapshot, costs)),
  } });
  await prisma.trip.update({ where: { id: trip.id }, data: { currentPlanVersionId: plan.id } });
  return { trip, plan, snapshot, content, costs };
}

test.afterAll(async () => {
  // Page fixtures have closed by this point, so a pending router refresh cannot
  // race deletion of its synthetic trip and produce a spurious server error.
  for (const id of ownedTrips.splice(0)) await prisma.trip.delete({ where: { id } });
});

test("saving from the explicit current-version URL follows the new version and preserves history", async ({ page }) => {
  const { trip } = await seed();
  await page.goto(`/trips/${trip.id}?planVersion=1`);
  const timeline = page.getByRole("tabpanel", { name: "每日行程", exact: true });
  await timeline.getByRole("button", { name: /第 \d+ 项：审查景点/ }).click();
  await timeline.getByRole("textbox", { name: "备注" }).fill("新版本中的备注");
  await timeline.locator('input[type="time"]').fill("10:15");
  await timeline.getByRole("button", { name: "保存修改", exact: true }).click();
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 2 版");
  await expect(page).toHaveURL(url => url.pathname === `/trips/${trip.id}`
    && !url.searchParams.has("planVersion")
    && url.searchParams.get("view") === "timeline"
    && url.searchParams.get("day") === "1"
    && url.searchParams.get("event") === "d1-activity");
  await expect(timeline.getByRole("textbox", { name: "备注" })).toHaveValue("新版本中的备注");
  await page.reload();
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 2 版");
  await page.getByTestId("plan-version-select").click();
  await page.getByTestId("plan-version-select").locator("..").locator('a[href*="planVersion=1&"]').click();
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 1 版");
  await expect(page).toHaveURL(url => url.searchParams.get("planVersion") === "1");
  await timeline.getByRole("button", { name: /第 \d+ 项：审查景点/ }).click();
  await expect(timeline.getByRole("textbox", { name: "备注" })).toHaveValue("");
  await expect(timeline.getByRole("button", { name: "保存修改", exact: true })).toBeDisabled();
});

test("unsaved timeline and cost drafts survive tab, event and day changes", async ({ page }) => {
  const { trip } = await seed();
  await page.goto(`/trips/${trip.id}`);
  const timeline = page.getByRole("tabpanel", { name: "每日行程", exact: true });
  await timeline.getByRole("button", { name: /第 \d+ 项：审查景点/ }).click();
  await timeline.getByRole("textbox", { name: "备注" }).fill("未保存的备注");
  await page.getByRole("tab", { name: "预算估算", exact: true }).click();
  const budget = page.getByRole("tabpanel", { name: "预算估算", exact: true });
  await budget.getByRole("button", { name: /审查景点/ }).click();
  await budget.getByLabel("单价（元）").fill("25");
  await page.getByRole("tab", { name: "每日行程", exact: true }).click();
  await expect(timeline.getByRole("textbox", { name: "备注" })).toHaveValue("未保存的备注");
  await timeline.getByRole("button", { name: /第 \d+ 项：出行准备/ }).click();
  await timeline.getByRole("button", { name: /第 \d+ 项：审查景点/ }).click();
  await expect(timeline.getByRole("textbox", { name: "备注" })).toHaveValue("未保存的备注");
  await timeline.getByRole("button", { name: /第 2 天 / }).click();
  await timeline.getByRole("button", { name: /第 1 天 / }).click();
  await timeline.getByRole("button", { name: /第 \d+ 项：审查景点/ }).click();
  await expect(timeline.getByRole("textbox", { name: "备注" })).toHaveValue("未保存的备注");
  await page.getByRole("tab", { name: "预算估算", exact: true }).click();
  await expect(budget.getByLabel("单价（元）")).toHaveValue("25");
  const stored = await prisma.planVersion.findFirstOrThrow({ where: { tripId: trip.id } });
  expect(stored.versionNumber).toBe(1);
  expect(JSON.parse(stored.events).find((event: { id: string }) => event.id === "d1-activity").note).toBeNull();
});

test("edits typed while saving or confirming a request stay as a new unsaved draft", async ({ page }) => {
  const { trip } = await seed();
  let generationCalls = 0;
  await page.route(`**/api/trips/${trip.id}/plans/generate`, (route) => {
    generationCalls++;
    return route.fulfill({ status: 500, json: { error: "仍有未保存输入，不应自动生成行程。" } });
  });
  await page.goto(`/trips/${trip.id}`);
  await openRequirements(page);
  const workspace = page.locator("#request-workspace");
  const destination = workspace.getByLabel("目的地", { exact: true });
  const save = workspace.getByRole("button", { name: "保存并重新生成行程", exact: true });
  const feedback = workspace.getByRole("status");
  let releaseSave!: () => void;
  const saveGate = new Promise<void>((resolve) => { releaseSave = resolve; });
  await page.route(`**/api/trips/${trip.id}/request`, async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    await saveGate;
    await route.continue();
  });
  await destination.fill("已提交的长沙");
  const saveStarted = page.waitForRequest((request) => request.method() === "PATCH" && request.url().endsWith(`/api/trips/${trip.id}/request`));
  await save.click();
  try {
    await saveStarted;
    await destination.fill("等待时输入的杭州");
  } finally { releaseSave(); }
  await expect(feedback).toHaveText("新输入已保留，请再次保存并重新生成行程。");
  await expect(destination).toHaveValue("等待时输入的杭州");
  await expect(save).toBeEnabled();
  const saved = await prisma.tripRequest.findUniqueOrThrow({ where: { tripId: trip.id } });
  expect(JSON.parse(saved.extractedRequest!).destination).toBe("已提交的长沙");
  expect(saved.confirmedRevision).toBeNull();
  expect(generationCalls).toBe(0);

  let releaseConfirm!: () => void;
  const confirmGate = new Promise<void>((resolve) => { releaseConfirm = resolve; });
  await page.route(`**/api/trips/${trip.id}/request/confirm`, async (route) => { await confirmGate; await route.continue(); });
  const confirmationStarted = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith(`/api/trips/${trip.id}/request/confirm`));
  await save.click();
  try {
    await confirmationStarted;
    await destination.fill("确认期间的新输入");
  } finally { releaseConfirm(); }
  await expect(feedback).toHaveText("新输入已保留，请再次保存并重新生成行程。");
  await expect(destination).toHaveValue("确认期间的新输入");
  await expect(save).toBeEnabled();
  await expect(page.getByTestId("compact-trip-header")).toContainText("需求有修改未保存");
  await expect(page.getByRole("button", { name: "重新生成", exact: true })).toBeDisabled();
  const confirmed = await prisma.tripRequest.findUniqueOrThrow({ where: { tripId: trip.id } });
  expect(confirmed.confirmedRevision).toBe(confirmed.requestRevision);
  expect(JSON.parse(confirmed.confirmedRequest!).destination).toBe("等待时输入的杭州");
  expect(generationCalls).toBe(0);
  expect(await prisma.planVersion.count({ where: { tripId: trip.id } })).toBe(1);
});

test("saving the other tab carries unchanged local drafts across content versions and edit revisions", async ({ page }) => {
  const { trip } = await seed();
  await page.goto(`/trips/${trip.id}`);
  const timeline = page.getByRole("tabpanel", { name: "每日行程", exact: true });
  const budget = page.getByRole("tabpanel", { name: "预算估算", exact: true });
  await timeline.getByRole("button", { name: /第 \d+ 项：审查景点/ }).click();
  await timeline.getByRole("textbox", { name: "备注" }).fill("预算保存后仍需保留");
  await page.getByRole("tab", { name: "预算估算", exact: true }).click();
  await budget.getByRole("button", { name: /审查景点/ }).click();
  await budget.getByLabel("单价（元）").fill("26");
  await budget.getByRole("button", { name: "确认金额", exact: true }).click();
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 2 版");
  await page.getByRole("tab", { name: "每日行程", exact: true }).click();
  await expect(timeline.getByRole("textbox", { name: "备注" })).toHaveValue("预算保存后仍需保留");
  const firstNoteSaved = page.waitForResponse(response => response.request().method() === "PATCH"
    && new URL(response.url()).pathname === `/api/trips/${trip.id}/plans/2`);
  await timeline.getByRole("button", { name: "保存修改", exact: true }).click();
  const firstNoteResponse = await firstNoteSaved;
  expect(firstNoteResponse.status()).toBe(200);
  expect((await firstNoteResponse.json()).plan.editRevision).toBe(1);
  await expect(timeline.getByRole("button", { name: "保存修改", exact: true })).toBeEnabled();
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 2 版");
  await page.getByRole("tab", { name: "预算估算", exact: true }).click();
  await budget.getByLabel("单价（元）").fill("27");
  await page.getByRole("tab", { name: "每日行程", exact: true }).click();
  await timeline.getByRole("textbox", { name: "备注" }).fill("新的已保存备注");
  const secondNoteSaved = page.waitForResponse(response => response.request().method() === "PATCH"
    && new URL(response.url()).pathname === `/api/trips/${trip.id}/plans/2`);
  await timeline.getByRole("button", { name: "保存修改", exact: true }).click();
  const secondNoteResponse = await secondNoteSaved;
  expect(secondNoteResponse.status()).toBe(200);
  expect((await secondNoteResponse.json()).plan.editRevision).toBe(2);
  await expect(timeline.getByRole("button", { name: "保存修改", exact: true })).toBeEnabled();
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 2 版");
  await page.getByRole("tab", { name: "预算估算", exact: true }).click();
  await expect(budget.getByLabel("单价（元）")).toHaveValue("27");
  await budget.getByRole("button", { name: "确认金额", exact: true }).click();
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 3 版");
  await page.getByTestId("plan-version-select").click();
  const versionLinks = page.getByTestId("plan-version-select").locator("..").getByRole("link");
  await expect(versionLinks).toHaveCount(3);
  await expect(versionLinks).toContainText([
    /^第 3 版\s*当前/, /^第 2 版\s*历史/, /^第 1 版\s*历史/,
  ]);
  for (const [index, version] of [3, 2, 1].entries()) {
    await expect(versionLinks.nth(index)).toHaveAttribute("href", new RegExp(`planVersion=${version}(?:&|$)`));
  }
  await expect(versionLinks.first()).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("button", { name: "重新生成", exact: true })).toBeEnabled();
  expect(await prisma.planEditRevision.count({ where: { planVersion: { tripId: trip.id } } })).toBe(2);
  const stored = await prisma.planVersion.findFirstOrThrow({ where: { tripId: trip.id }, orderBy: { versionNumber: "desc" } });
  expect(JSON.parse(stored.costs).find((cost: { linkedEventId: string }) => cost.linkedEventId === "d1-activity").unitAmountCents).toBe(2700);
  expect(JSON.parse(stored.events).find((event: { id: string }) => event.id === "d1-activity").note).toBe("新的已保存备注");
});

test("confirmed costs and per-stay nights agree across budget and timeline without changing history", async ({ page }) => {
  const { trip, snapshot } = await seed(4);
  await page.goto(`/trips/${trip.id}`);
  await page.getByRole("tab", { name: "预算估算", exact: true }).click();
  const budget = page.getByRole("tabpanel", { name: "预算估算", exact: true });
  await budget.getByRole("button", { name: /审查景点/ }).click();
  await budget.getByRole("button", { name: "确认金额", exact: true }).click();
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 2 版");
  await expect(budget.getByRole("button", { name: /审查景点/ })).toContainText("已确认");
  await budget.getByLabel("单价（元）").fill("10");
  await budget.getByRole("button", { name: "确认金额", exact: true }).click();
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 3 版");
  await page.getByRole("tab", { name: "每日行程", exact: true }).click();
  const activity = page.getByRole("tabpanel", { name: "每日行程", exact: true }).getByRole("button", { name: /第 \d+ 项：审查景点/ });
  await expect(activity.locator("..").getByTestId("timeline-event-cost")).toHaveText("¥10");
  await activity.click();
  await page.getByRole("tab", { name: "预算估算", exact: true }).click();
  for (let night = 0; night < 3; night++) {
    await budget.getByRole("button", { name: /住宿区域/ }).nth(night).click();
    await budget.getByLabel("单价（元）").fill("300");
    await budget.getByRole("combobox", { name: /^计价方式/ }).selectOption("per_room_per_night");
    await expect(budget.getByLabel("住几晚", { exact: false })).toHaveValue("1");
    await budget.getByRole("radio", { name: "已支付", exact: true }).locator("..").click(); await expect(budget.getByRole("radio", { name: "已支付", exact: true })).toBeChecked();
    await budget.getByRole("button", { name: "确认金额", exact: true }).click();
    await expect(page.getByTestId("plan-version-select")).toHaveText(`第 ${night + 4} 版`);
  }
  await expect(budget.locator('[aria-labelledby="plan-budget-summary-title"] dl > div').filter({ has: page.getByText("已付", { exact: true }) })).toHaveText("已付900 元");
  const latest = await prisma.planVersion.findFirstOrThrow({ where: { tripId: trip.id }, orderBy: { versionNumber: "desc" } });
  const total = calculateBudgetSummary(JSON.parse(latest.costs), snapshot);
  expect(total.categories.find((category) => category.category === "accommodation")?.minTotalCents).toBe(90000);
  expect(total.paidMinCents).toBe(90000);
  const first = await prisma.planVersion.findUniqueOrThrow({ where: { tripId_versionNumber: { tripId: trip.id, versionNumber: 1 } } });
  expect(JSON.parse(first.costs).find((cost: { linkedEventId: string }) => cost.linkedEventId === "d1-hotel").unitAmountCents).toBe(1800);
});
