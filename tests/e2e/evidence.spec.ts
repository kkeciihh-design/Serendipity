import { database as prisma } from "./database";
import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { derivePlanCosts } from "../../lib/budget";
import { CURRENT_EVIDENCE_EVALUATION_VERSION, type EvidenceFactClient, type EvidenceField } from "../../lib/evidence";
import { serializeFact } from "../../lib/evidence-service";
import { planFixture, requestFixture } from "../helpers/plan-fixtures";


async function seed(request: APIRequestContext) {
  const response = await request.post("/api/trips", { data: { originalRequest: "Phase10R 受控来源浏览器验收" } });
  expect(response.status()).toBe(201);
  const { trip } = await response.json() as { trip: { id: string } };
  const snapshot = requestFixture();
  const content = planFixture(snapshot);
  const row = await prisma.planVersion.create({ data: {
    tripId: trip.id, versionNumber: 1, requestRevision: 1, requestSnapshot: JSON.stringify(snapshot),
    events: JSON.stringify(content.events), costs: JSON.stringify(derivePlanCosts(content.events)),
    pendingItems: JSON.stringify(content.pendingItems), validationResults: JSON.stringify({ status: "valid", errors: [], warnings: [] }),
  } });
  await prisma.trip.update({ where: { id: trip.id }, data: { currentPlanVersionId: row.id, status: "planned" } });
  const fields: EvidenceField[] = ["opening_hours", "reservation", "price", "location"];
  for (const field of fields) await prisma.evidenceFact.create({ data: {
    tripId: trip.id, planVersionId: row.id, targetType: "event", targetId: "d1-activity", field, status: "verified",
    evaluationVersion: CURRENT_EVIDENCE_EVALUATION_VERSION,
    sourceTitle: "Example Museum official visitor information", sourceUrl: "https://www.example.com/visit", sourcePublisher: "www.example.com",
    sourceDateStatus: "applicable", extractedValue: field === "opening_hours" ? "09:00–17:00" : `${field} supported value`,
    contentQuote: "Official source excerpt for this field, with explicit dates.",
    applicableFrom: new Date(`${snapshot.startDate}T00:00:00+08:00`), applicableUntil: new Date(`${snapshot.endDate}T23:59:59+08:00`),
    searchProvider: "duckduckgo", searchQuery: "Example Museum", retrievedAt: new Date(), lastRefreshAt: new Date(), lastRefreshStatus: "success",
  } });
  return { trip, row };
}

async function selectMuseum(page: Page) {
  const event = page.getByRole("button", { name: /^第 \d+ 项：Example Museum$/ });
  if (await event.getAttribute("aria-expanded") === "false") await event.click();
}

async function openHours(page: Page) {
  await selectMuseum(page);
  await page.getByRole("button", { name: /^开放时间/ }).click();
  return page.getByRole("dialog");
}

function museumEvidenceBadge(page: Page) {
  return page.getByRole("region", { name: "来源与可靠性", exact: true })
    .getByRole("button", { name: /^开放时间/ }).getByTestId("evidence-field-status");
}

test("old opening-hours verification shows needs-review after refresh without rewriting the stored fact", async ({ page, request }) => {
  const { trip, row } = await seed(request);
  await prisma.evidenceFact.updateMany({ where: { planVersionId: row.id, field: "opening_hours" }, data: { evaluationVersion: 0 } });
  const before = await prisma.evidenceFact.findFirstOrThrow({ where: { planVersionId: row.id, field: "opening_hours" } });
  await page.goto(`/trips/${trip.id}`);
  await selectMuseum(page);
  await expect(museumEvidenceBadge(page)).toHaveAttribute("data-status", "stale");
  await expect(museumEvidenceBadge(page)).toHaveText("需复核");
  await expect(museumEvidenceBadge(page)).not.toHaveText("已核验");
  let drawer = await openHours(page);
  await expect(drawer.getByText("可能过时", { exact: true })).toBeVisible();
  await expect(drawer.getByText(/原有摘录不足以复核入场及离场限制/)).toBeVisible();
  await page.reload();
  drawer = await openHours(page);
  await expect(drawer.getByText("可能过时", { exact: true })).toBeVisible();
  expect(await prisma.evidenceFact.findUnique({ where: { id: before.id } })).toEqual(before);
});

test("shows traceable field values, unknown dates and conflicts without claiming the whole card is verified", async ({ page, request }) => {
  const { trip, row } = await seed(request);
  await prisma.evidenceFact.updateMany({ where: { planVersionId: row.id, field: "opening_hours" },
    data: { status: "conflict", conflictReason: "周一闭馆，与当前安排冲突。" } });
  await prisma.evidenceFact.updateMany({ where: { planVersionId: row.id, field: "price" },
    data: { sourceDateStatus: "undated", applicableFrom: null, applicableUntil: null } });
  await page.goto(`/trips/${trip.id}`);
  await selectMuseum(page);
  await expect(museumEvidenceBadge(page)).toHaveAttribute("data-status", "conflict");
  await expect(museumEvidenceBadge(page)).toContainText("来源冲突");
  await expect(museumEvidenceBadge(page)).not.toHaveText("已核验");
  const drawer = await openHours(page);
  await expect(drawer.getByText("说法不一", { exact: true })).toBeVisible();
  await expect(drawer.getByText("09:00–17:00", { exact: true })).toBeVisible();
  await expect(drawer.getByRole("link", { name: "打开这个网页" })).toHaveAttribute("href", "https://www.example.com/visit");
  await expect(drawer.getByText("Official source excerpt", { exact: false })).toBeVisible();
  await expect(drawer.getByText("网页没写日期")).toBeVisible();
  await expect(drawer.getByText("适用日期", { exact: true })).toBeVisible();
  const opener = page.getByRole("button", { name: /^开放时间/ });
  await expect(drawer.getByRole("button", { name: "关闭", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(drawer.getByRole("link", { name: "打开这个网页" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await expect(opener).toBeFocused();
  await page.getByRole("button", { name: /^价格/ }).click();
  await expect(page.getByRole("dialog").getByText("待确认", { exact: true })).toBeVisible();
  await expect(page.getByText("没看出适用哪几天")).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "关闭", exact: true }).click();
  await prisma.evidenceFact.updateMany({ where: { planVersionId: row.id, field: "opening_hours" },
    data: { lastRefreshStatus: "failed", lastRefreshError: "测试读取失败" } });
  await page.reload();
  const failedDrawer = await openHours(page);
  await expect(failedDrawer.getByText("没读到", { exact: true })).toBeVisible();
  await expect(failedDrawer).toContainText("这次没读到网页。下面是之前的记录，不能用来确认现在的安排。");
  await expect(failedDrawer).toContainText("周一闭馆，与当前安排冲突。");
  await expect(failedDrawer.getByText("09:00–17:00", { exact: true })).toBeVisible();
});

for (const outcome of ["success", "failure"] as const) {
  for (const edit of ["note", "time"] as const) {
  test(`ignores a late browser ${outcome} after a real ${edit} edit changes the plan revision`, async ({ page, request }) => {
    const { trip, row } = await seed(request);
    const oldFact = await prisma.evidenceFact.findFirstOrThrow({ where: { planVersionId: row.id, field: "opening_hours" } });
    // Deliver a response even after the client cancels: exercise the scope guard,
    // not only the browser's AbortController implementation. No external request.
    await page.addInitScript(() => {
      const nativeFetch = window.fetch.bind(window);
      window.fetch = (input, init) => nativeFetch(input,
        typeof input === "string" && input.endsWith("/evidence") ? { ...init, signal: undefined } : init);
    });
    let release!: () => void;
    let started!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const beginning = new Promise<void>((resolve) => { started = resolve; });
    await page.route(`**/api/trips/${trip.id}/plans/1/evidence`, async (route) => {
      await prisma.evidenceFact.update({ where: { id: oldFact.id }, data: { lastRefreshStatus: "refreshing", lastRefreshAt: new Date() } });
      started();
      await held;
      await route.fulfill({ status: outcome === "success" ? 200 : 502, contentType: "application/json", body: JSON.stringify(outcome === "success"
        ? { fact: { ...serializeFact(oldFact), contentQuote: "LATE OLD SUCCESS" } }
        : { error: "LATE OLD FAILURE" }) });
    });
    try {
      await page.goto(`/trips/${trip.id}`);
  await selectMuseum(page);
      await expect(museumEvidenceBadge(page)).toHaveAttribute("data-status", "verified");
      await expect(museumEvidenceBadge(page)).toHaveText("已核验");
      const drawer = await openHours(page);
      await drawer.getByLabel("官网地址").fill("example.com");
      await drawer.getByRole("button", { name: "查找官网信息" }).click();
      await beginning;
      await expect(drawer.getByText("可能过时", { exact: true })).toBeVisible();
      await drawer.getByRole("button", { name: "关闭", exact: true }).click();
      await page.getByLabel("备注", { exact: true }).fill("来源需要重新复核。");
      if (edit === "time") await page.locator('input[type="time"]').fill("10:15");
      const saveResponse = page.waitForResponse((response) => response.url().endsWith(`/api/trips/${trip.id}/plans/1`) && response.request().method() === "PATCH");
      await page.getByRole("button", { name: "保存修改", exact: true }).click();
      const payload = await (await saveResponse).json();
      expect(payload.plan.evidenceFacts.find((fact: EvidenceFactClient) => fact.field === "opening_hours"))
        .toMatchObject({ lastRefreshStatus: "needs_review", effectiveStatus: "stale" });
      await expect(page.getByTestId("plan-version-select")).toHaveText(edit === "note" ? "第 1 版" : "第 2 版");
      await expect(museumEvidenceBadge(page)).toHaveAttribute("data-status", "stale");
      await expect(museumEvidenceBadge(page)).toHaveText("需复核");
      const historyBefore = await prisma.evidenceFact.findUniqueOrThrow({ where: { id: oldFact.id } });
      const pointerBefore = await prisma.trip.findUniqueOrThrow({ where: { id: trip.id } });

      const delivered = page.waitForResponse((response) => response.url().endsWith(`/plans/1/evidence`));
      release();
      await (await delivered).finished();
      await page.getByRole("button", { name: /^开放时间/ }).click();
      const currentDrawer = page.getByRole("dialog");
      await expect(currentDrawer.getByText("可能过时", { exact: true })).toBeVisible();
      await expect(currentDrawer).not.toContainText("LATE OLD");
      await expect(currentDrawer).toContainText("当前安排的核验目标已变化；原来源事实保留，需重新核对适用性。");
      expect(await prisma.evidenceFact.findUnique({ where: { id: oldFact.id } })).toEqual(historyBefore);
      expect((await prisma.trip.findUniqueOrThrow({ where: { id: trip.id } })).currentPlanVersionId).toBe(pointerBefore.currentPlanVersionId);

      await currentDrawer.getByRole("button", { name: "关闭", exact: true }).click();
      if (edit === "note") {
        await page.locator('input[type="time"]').fill("10:15");
        await page.getByRole("button", { name: "保存修改", exact: true }).click();
        await expect(page.getByTestId("plan-version-select")).toHaveText("第 2 版");
      }
      await page.goto(`/trips/${trip.id}?planVersion=1`);
      const historical = await openHours(page);
      await expect(historical).toContainText("这个旧版本保存时还在查，之后的结果不会改到这里。");
      await expect(historical.getByRole("button", { name: "查找官网信息" })).toBeDisabled();
    } finally { release(); }
  });
  }
}

test("rejects a response for a different plan or field even in the active drawer", async ({ page, request }) => {
  const { trip, row } = await seed(request);
  const oldFact = await prisma.evidenceFact.findFirstOrThrow({ where: { planVersionId: row.id, field: "opening_hours" } });
  await page.route(`**/api/trips/${trip.id}/plans/1/evidence`, (route) => route.fulfill({
    status: 200, contentType: "application/json", body: JSON.stringify({ fact: { ...serializeFact(oldFact), planVersionId: "different-plan", field: "price" } }),
  }));
  await page.goto(`/trips/${trip.id}`);
  await selectMuseum(page);
  const drawer = await openHours(page);
  await drawer.getByLabel("官网地址").fill("example.com");
  await drawer.getByRole("button", { name: "查找官网信息" }).click();
  await expect(drawer).toContainText("查到的结果不属于这一项，行程没有改动。请重新查一次。");
  await expect(drawer.getByText("可能过时", { exact: true })).toBeVisible();
  await expect(museumEvidenceBadge(page)).toHaveAttribute("data-status", "stale");
  await expect(museumEvidenceBadge(page)).toHaveText("需复核");
});
