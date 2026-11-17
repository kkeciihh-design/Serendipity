import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures";
import { database } from "./database";
import { derivePlanCosts } from "../../lib/budget";
import { preparePlanForStorage, validatePlan } from "../../lib/plan";
import { planFixture, requestFixture } from "../helpers/plan-fixtures";

async function seedStayTrip(request: APIRequestContext) {
  const response = await request.post("/api/trips", { data: { originalRequest: "住宿切换回归：三天两晚合成行程。" } });
  expect(response.status()).toBe(201);
  const { trip } = await response.json();
  const snapshot = requestFixture(3);
  expect((await request.patch(`/api/trips/${trip.id}/request`, { data: { expectedRequestRevision: 1, request: snapshot } })).ok()).toBe(true);
  expect((await request.post(`/api/trips/${trip.id}/request/confirm`, { data: { expectedRequestRevision: 2 } })).ok()).toBe(true);
  const plan = preparePlanForStorage(planFixture(snapshot));
  plan.events.find(event => event.id === "d2-activity")!.locationName = "第二天公园";
  const costs = derivePlanCosts(plan.events);
  const row = await database.planVersion.create({ data: {
    tripId: trip.id,
    versionNumber: 1,
    requestRevision: 2,
    requestSnapshot: JSON.stringify(snapshot),
    events: JSON.stringify(plan.events),
    costs: JSON.stringify(costs),
    places: "[]",
    routeLegs: "[]",
    pendingItems: JSON.stringify(plan.pendingItems),
    validationResults: JSON.stringify(validatePlan(plan, snapshot, costs)),
  } });
  await database.trip.update({ where: { id: trip.id }, data: { currentPlanVersionId: row.id, status: "planned" } });
  return trip.id as string;
}

test("an accommodation event link opens that night and keeps each night's draft through URL history and tab switches", async ({ page, request }) => {
  const tripId = await seedStayTrip(request);
  const loads: string[] = [];
  await page.route(`**/api/trips/${tripId}/plans/1/accommodations*`, async route => {
    if (route.request().method() === "GET") loads.push(new URL(route.request().url()).searchParams.get("eventId") ?? "");
    await route.continue();
  });
  try {
    await page.goto(`/trips/${tripId}?view=accommodation&event=d2-hotel`);
    const night = page.getByRole("combobox", { name: "查看哪晚的住宿", exact: true });
    const editor = page.locator('[data-testid="accommodation-stay-editor"]:not([hidden])');
    await expect(night).toHaveValue("d2-hotel");
    await expect(editor.getByLabel("几间房", { exact: true })).toBeVisible();
    expect(loads).toEqual(["d2-hotel"]);
    await editor.getByLabel("几间房", { exact: true }).fill("3");
    await editor.getByRole("radio", { name: "已选好酒店", exact: true }).locator("..").click(); await expect(editor.getByRole("radio", { name: "已选好酒店", exact: true })).toBeChecked();
    await editor.getByLabel("酒店完整名称", { exact: true }).fill("第二晚尚未搜索的酒店草稿");

    await night.selectOption("d1-hotel");
    await expect.poll(() => new URL(page.url()).searchParams.get("event")).toBe("d1-hotel");
    await expect.poll(() => new URL(page.url()).searchParams.get("day")).toBe("1");
    await expect(editor).toHaveAttribute("data-event-id", "d1-hotel");
    await expect(editor.getByLabel("几间房", { exact: true })).toBeVisible();
    await editor.getByLabel("几间房", { exact: true }).fill("5");
    await editor.getByRole("radio", { name: "先定片区", exact: true }).locator("..").click(); await expect(editor.getByRole("radio", { name: "先定片区", exact: true })).toBeChecked();
    await page.goBack();
    await expect(night).toHaveValue("d2-hotel");
    await expect(editor.getByLabel("几间房", { exact: true })).toHaveValue("3");
    await expect(editor.getByRole("radio", { name: "已选好酒店", exact: true })).toBeChecked();
    await expect(editor.getByLabel("酒店完整名称", { exact: true })).toHaveValue("第二晚尚未搜索的酒店草稿");

    await page.getByRole("tab", { name: "预算", exact: true }).click();
    await page.getByRole("tab", { name: "住宿推荐", exact: true }).click();
    await expect(night).toHaveValue("d2-hotel");
    await expect(editor.getByLabel("几间房", { exact: true })).toHaveValue("3");
    await night.selectOption("d1-hotel");
    await expect(editor.getByLabel("几间房", { exact: true })).toHaveValue("5");
    await expect(editor.getByRole("radio", { name: "先定片区", exact: true })).toBeChecked();
    expect(loads).toEqual(["d2-hotel", "d1-hotel"]);
    expect(await database.planVersion.count({ where: { tripId } })).toBe(1);
  } finally {
    await request.delete(`/api/trips/${tripId}`);
  }
});

test("an accommodation view without a lodging event follows the selected day and falls back to the first night", async ({ page, request }) => {
  const tripId = await seedStayTrip(request);
  try {
    await page.goto(`/trips/${tripId}?view=accommodation&day=2`);
    await expect(page.getByRole("combobox", { name: "查看哪晚的住宿", exact: true })).toHaveValue("d2-hotel");
    await page.goto(`/trips/${tripId}?view=accommodation&event=d2-activity`);
    await expect(page.getByRole("combobox", { name: "查看哪晚的住宿", exact: true })).toHaveValue("d2-hotel");
    await page.goto(`/trips/${tripId}?view=accommodation&day=3`);
    await expect(page.getByRole("combobox", { name: "查看哪晚的住宿", exact: true })).toHaveValue("d1-hotel");
  } finally {
    await request.delete(`/api/trips/${tripId}`);
  }
});
