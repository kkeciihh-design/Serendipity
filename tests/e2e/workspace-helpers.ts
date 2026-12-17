import type { Page } from "@playwright/test";
import type { PlanView } from "../../lib/plan-view-state";

const viewLabels = {
  timeline: "每日行程", map: "路线地图", budget: "预算估算", checklist: "行前准备",
} satisfies Record<PlanView, string>;
const mobileViewLabels: Record<PlanView, string> = { timeline: "行程", map: "地图", budget: "预算", checklist: "准备" };

export async function selectPlanView(page: Page, view: PlanView) {
  await page.locator("#plan-views").waitFor({ state: "attached" });
  const navigation = page.getByRole("navigation", { name: "行程视图", exact: true });
  const tab = page.getByRole("tab", { name: viewLabels[view], exact: true });
  await tab.or(navigation).first().waitFor({ state: "visible" });
  if (await navigation.isVisible()) {
    await navigation.getByRole("button", { name: mobileViewLabels[view], exact: true }).click();
  } else await tab.click();
  await page.locator(`#plan-panel-${view}`).waitFor({ state: "visible" });
}

export async function openRequirements(page: Page) {
  const toggle = page.getByRole("button", { name: "修改需求", exact: true });
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
}

export async function useUnavailableAI(page: Page) {
  await page.route("**/api/trips/*/request/extract", (route) => route.fulfill({
    status: 400, contentType: "application/json",
    body: JSON.stringify({ error: "AI 服务尚未配置或缺少 API Key，请先在设置页完成连接测试并保存。" }),
  }));
}
