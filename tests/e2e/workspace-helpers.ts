import type { Page } from "@playwright/test";
import type { PlanView } from "../../lib/plan-view-state";

const viewLabels = {
  timeline: "每日时间轴", budget: "预算", transport: "门到门交通", accommodation: "住宿推荐",
  map: "地图", checklist: "出发前清单", advisories: "行程提醒", replan: "AI 重新规划", more: "更多",
} satisfies Record<PlanView, string>;
const mobileViewLabels: Partial<Record<PlanView, string>> = { timeline: "行程", map: "地图", checklist: "清单", budget: "预算" };

export async function openPlanTools(page: Page) {
  const tools = page.locator("#plan-tools");
  await tools.waitFor({ state: "attached" });
  // Desktop CSS can settle just after hydration; only use the mobile entry
  // point when its navigation is actually present in the current layout.
  const navigation = page.getByRole("navigation", { name: "旅行底部导航", exact: true });
  await page.getByRole("button", { name: "查看生成此计划时的需求", exact: true }).or(navigation).first().waitFor({ state: "visible" });
  if (await navigation.isVisible() && !await tools.isVisible()) {
    await navigation
      .getByRole("button", { name: "更多", exact: true }).click();
  }
  await tools.waitFor({ state: "visible" });
}

export async function selectPlanView(page: Page, view: Exclude<PlanView, "more">) {
  await page.locator("#plan-views").waitFor({ state: "attached" });
  const navigation = page.getByRole("navigation", { name: "旅行底部导航", exact: true });
  const tab = page.getByRole("tab", { name: viewLabels[view], exact: true });
  await tab.or(navigation).first().waitFor({ state: "visible" });
  if (await navigation.isVisible()) {
    const primaryLabel = mobileViewLabels[view];
    if (primaryLabel) await navigation.getByRole("button", { name: primaryLabel, exact: true }).click();
    else {
      await openPlanTools(page);
      await page.locator("#plan-tools").getByRole("button", { name: viewLabels[view], exact: true }).click();
    }
  } else await tab.click();
  await page.locator(`#plan-panel-${view}`).waitFor({ state: "visible" });
}

export async function openRequirements(page: Page) {
  const toggle = page.getByRole("button", { name: "修改需求 / 重新生成", exact: true });
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
}

export async function openAdjustments(page: Page) {
  await openPlanTools(page);
  const toggle = page.locator("summary").filter({ hasText: "调整 / 重排行程" });
  if (!await toggle.locator("..").evaluate((element) => element.hasAttribute("open"))) await toggle.click();
}

export async function openSnapshot(page: Page) {
  await openPlanTools(page);
  const toggle = page.getByRole("button", { name: "查看生成此计划时的需求", exact: true });
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
}

export async function useUnavailableAI(page: Page) {
  await page.route("**/api/trips/*/request/extract", (route) => route.fulfill({
    status: 400, contentType: "application/json",
    body: JSON.stringify({ error: "AI 服务尚未配置或缺少 API Key，请先在设置页完成连接测试并保存。" }),
  }));
}
