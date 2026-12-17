import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChecklistPanel, PreparationAdvisories } from "../app/components/checklist-panel";
import { PlanBudget } from "../app/components/plan-budget";
import { PlanCompanion } from "../app/components/plan-companion";
import { budgetMatrix, budgetMatrixFixture, mountainBudgetFixture } from "./helpers/budget-fixtures";
import type { PlanVersionClient } from "../app/components/plan-overview";
import type { AdvisoryItem } from "../lib/advisories";
import { derivePlanCosts } from "../lib/budget";
import type { ChecklistItem } from "../lib/checklist";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";

vi.mock("../app/components/map-canvas", () => ({ MapCanvas: () => null }));

function renderBudgetViews(data: ReturnType<typeof mountainBudgetFixture>) {
  const plan = { ...planFixtureClient(), ...data };
  return [renderToStaticMarkup(createElement(PlanBudget, { tripId: plan.tripId, plan, onSaved() {} })),
    renderToStaticMarkup(createElement(PlanCompanion, {
      plan, day: { dayNumber: 1, date: data.requestSnapshot.startDate!, theme: "合成山城", events: data.events },
      selectedEventId: null, highlightedEventId: null, onEventHover() {}, onEventSelect() {}, onMap() {}, onBudget() {}, onAdvisories() {},
      advisories: { view: null, busy: false, error: "", message: "", load: async () => {}, refresh: () => null, acknowledge: () => null },
    }))];
}

const now = "2026-11-27T04:00:00.000Z";
function advisory(id: string, overrides: Partial<AdvisoryItem> = {}): AdvisoryItem {
  return { id, category: "reservation", severity: "attention", status: "active", validity: "valid",
    date: "2026-11-28", title: `提醒-${id}`, targetName: "测试场馆",
    reason: overrides.category === "weather" ? `天气-${id}：小雨，18–23℃。不应复制的冗长解释` : "不应复制的冗长解释",
    recommendation: `行动-${id}`, aiExplanation: "不应复制的 AI 补充", eventId: null, eventIds: [],
    checklistItemId: null, sourceLabel: "合成测试", sourceUrl: null, retrievedAt: now,
    applicableFrom: null, applicableUntil: null, signature: "a".repeat(64), acknowledged: false,
    acknowledgedAt: null, ...overrides };
}
function checklistItem(overrides: Partial<ChecklistItem> = {}): ChecklistItem {
  return { id: "reservation:one", title: "确认预约", group: "reservation", note: "", date: "2026-11-28",
    eventId: null, eventIds: [], ticketIds: [], source: "rule", sourceLabel: "合成测试", sourceKey: "one",
    signature: "one", officialUrl: null, custom: false, completed: false, completedAt: null, deleted: false,
    orphaned: false, changeNote: null, ...overrides };
}
function planFixtureClient(): PlanVersionClient {
  const requestSnapshot = requestFixture(2, { startDate: "2026-11-28", endDate: "2026-11-29" });
  const content = planFixture(requestSnapshot);
  return { ...content, id: "budget-checklist-ui", tripId: "synthetic-trip", versionNumber: 1, editRevision: 0,
    requestRevision: 1, requestSnapshot, costs: derivePlanCosts(content.events),
    validationResults: { status: "valid", errors: [], warnings: [] }, requirementUpToDate: true,
    isCurrent: true, createdAt: now, updatedAt: now };
}
const renderSummary = (advisories: AdvisoryItem[], checklistItems: ChecklistItem[] = []) =>
  renderToStaticMarkup(createElement(PreparationAdvisories, { advisories, checklistItems }));

afterEach(() => vi.useRealTimers());

describe("budget and preparation UI simplification", () => {
  it.each(budgetMatrix)("detail and companion agree for $name", (row) => {
    const views = renderBudgetViews(budgetMatrixFixture(row));
    for (const html of views) {
      expect(html).toContain(row.amount);
      if (row.state === "partial") { expect(html).toContain("已知小计"); expect(html).toContain(`另 ${row.unknown} 项未计入`); }
      if (row.status !== "none") expect(html).not.toContain("未超预算");
      if (row.status === "no_target") expect(html).toContain("未设置预算，暂无法比较");
      if (row.status === "confirmed") expect(html).toContain("已知费用已超预算");
      if (row.status === "possible") expect(html).toContain("可能超支");
      if (row.min === null) expect(html).not.toContain(">0 元<");
    }
    if (row.tone === "neutral") expect(views[0]).not.toContain("bg-success-bg text-success");
  });

  it("shows the mountain-trip category cards and group titles without turning unknown tickets into zero", () => {
    const [detail, companion] = renderBudgetViews(mountainBudgetFixture());
    for (const html of [detail, companion]) {
      expect(html).toContain("560–800 元"); expect(html).toContain("另 9 项未计入");
      expect(html).toContain("3 项金额待确认"); expect(html).not.toContain(">0 元<");
    }
    expect(detail).toMatch(/<h4[^>]*>[\s\S]*?门票[\s\S]*?金额待确认[\s\S]*?3 项金额待确认[\s\S]*?<\/h4>/);
  });

  it("keeps totals, category bar and editable cost rows without the independent adoption panel", () => {
    const plan = planFixtureClient();
    plan.costs[0] = { ...plan.costs[0], roomCount: 1, paymentStatus: "paid" };
    plan.costs.push({ ...plan.costs[1], id: "removed-cost", linkedEventId: "removed-event", eventRemoved: true, paymentStatus: "refund_pending" });
    const html = renderToStaticMarkup(createElement(PlanBudget, { tripId: plan.tripId, plan, onSaved() {} }));
    for (const kept of ["预计花费", "各类花费", "费用明细", "已付", "退款待处理", "按每笔住宿计",
      'data-testid="budget-category-bar"', 'data-testid="budget-cost-list"', 'aria-expanded="false"']) expect(html).toContain(kept);
    for (const removed of ["budget-adoption", "budget-check", "这一版的预算", "你说过", "房间按每笔住宿计",
      "安排已删除，费用还在", "已付的钱记得自己去退", "笔还没填金额", "去补上"]) expect(html).not.toContain(removed);
    expect(html).toContain("原安排费用");
  });

  it("renders a stable empty card above the checklist loading content", () => {
    const plan = planFixtureClient();
    const html = renderToStaticMarkup(createElement(ChecklistPanel, { tripId: plan.tripId, plan, onEvent() {} }));
    expect(html).toContain('data-review="preparation-advisories"');
    expect(html).toContain('aria-label="天气与行前提示"');
    expect(html).toContain("临近出发前将自动同步目的地天气。");
    expect(html).toContain("暂无待处理提醒。");
    expect(html).toContain("data-review-loading");
    expect(html.indexOf("preparation-advisories")).toBeLessThan(html.indexOf("data-review-loading"));
  });

  it("shows weather and useful actions without explanation folds or low priority noise", () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now);
    const html = renderSummary([advisory("rain", { category: "weather", severity: "info" }),
      advisory("reservation", { validity: "unknown" }), advisory("queue", { category: "queue", severity: "info" })]);
    expect(html).toContain("天气-rain：小雨，18–23℃"); expect(html).toContain("行动-rain");
    expect(html).toContain("提醒-reservation"); expect(html).toContain("行动-reservation");
    expect(html).not.toContain("查看全部提醒"); expect(html).not.toContain("提醒-queue");
    expect(html).not.toContain("冗长解释"); expect(html).not.toContain("AI 补充"); expect(html).not.toContain("<details");
  });

  it.each<Partial<AdvisoryItem>>([
    { acknowledged: true }, { status: "known" }, { validity: "stale" }, { validity: "failed" },
    { validity: "out_of_range" }, { date: "2026-11-26" }, { applicableUntil: "2026-11-27T03:59:59.000Z" },
  ])("filters expired or acknowledged advisories: %j", (overrides) => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now);
    expect(renderSummary([advisory("hidden", overrides)])).not.toContain("提醒-hidden");
  });

  it.each<Partial<ChecklistItem>>([{ completed: true }, { deleted: true }, { orphaned: true }])(
    "filters reminders tied to completed or archived checklist items: %j", (overrides) => {
      vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now);
      expect(renderSummary([advisory("handled", { checklistItemId: "reservation:one" })], [checklistItem(overrides)])).not.toContain("提醒-handled");
    });

  it("keeps the current trip day at the China midnight boundary and prioritizes actions", () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime("2026-11-26T16:01:00.000Z");
    const html = renderSummary([advisory("previous", { date: "2026-11-26" }), advisory("today", { date: "2026-11-27" }),
      advisory("critical", { date: "2026-11-29", severity: "action" }), advisory("future", { date: "2026-11-30" }),
      advisory("extra", { date: "2026-12-01" })]);
    expect(html).not.toContain("提醒-previous"); expect(html).toContain("提醒-today");
    expect(html.indexOf("提醒-critical")).toBeLessThan(html.indexOf("提醒-today"));
    expect(html).not.toContain("提醒-extra");
  });

  it("deduplicates repeated reminders and limits weather to a compact summary", () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now);
    const weather = advisory("rain", { category: "weather" });
    const html = renderSummary([weather, { ...weather, id: "same-rain" }, advisory("rain-two", { category: "weather", date: "2026-11-29" }),
      advisory("rain-three", { category: "weather", date: "2026-11-30" })]);
    expect(html.split("天气-rain：小雨，18–23℃</p>")).toHaveLength(2);
    expect(html).toContain("天气-rain-two"); expect(html).not.toContain("天气-rain-three");
  });
});
