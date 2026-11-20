import { describe, expect, it } from "vitest";
import { applyReplanProposal, assertReplacementGoal } from "../lib/replan";
import { derivePlanCosts } from "../lib/budget";
import { preparePlanForStorage } from "../lib/plan";
import type { PlanVersionRecord } from "../lib/plan-service";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";
import { resolveReplanGoal } from "../lib/replan-goal";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReplanPanel } from "../app/components/replan-panel";

const now = "2026-11-06T04:00:00Z";
function fixture(): PlanVersionRecord {
  const requestSnapshot = requestFixture(2, { destination: "大同", startDate: "2026-11-07", endDate: "2026-11-08" });
  const content = planFixture(requestSnapshot);
  return { ...preparePlanForStorage(content), id: "synthetic-m5", tripId: "synthetic-trip", versionNumber: 1, editRevision: 0,
    requestRevision: 1, requestSnapshot, costs: derivePlanCosts(content.events), places: [], routeLegs: [], tickets: [],
    validationResults: { status: "valid", errors: [], warnings: [] }, requirementUpToDate: true, isCurrent: true, createdAt: now, updatedAt: now };
}
describe("M5 synthetic goal contracts", () => {
  it.each(["改室内", "改成室内", "转室内"])("rejects a note-only replacement for %s", (verb) => {
    const base = fixture();
    const candidate = applyReplanProposal(base, base.requestSnapshot, 1, { requirementChange: null,
      edits: [{ eventId: "d2-activity", remove: false, fields: { note: "雨天留在室内" } }] }, now);
    expect(() => assertReplacementGoal(base, candidate, `第二天${verb}`)).toThrow(/目标|替换/);
  });
  it("rejects a supplied target that conflicts with the named activity or day", () => {
    const base = fixture(), event = base.events.find((item) => item.id === "d2-activity")!;
    event.title = event.locationName = "合成明确目标";
    const goal = { version: 1 as const, kind: "indoor_replacement" as const, targetDate: "2026-11-07", eventIds: ["d1-activity"], quote: "第一天改室内" };
    expect(() => resolveReplanGoal(base, "第二天改室内", goal)).toThrow("日期冲突");
    expect(() => resolveReplanGoal(base, "将合成明确目标改室内", { ...goal, targetDate: null })).toThrow("活动冲突");
  });
  it("keeps the review target hook and presents concrete goal dates without server imports", () => {
    const plan = fixture(), props = { tripId: plan.tripId, plan, requestState: { confirmed: true, hasUnsavedEdits: false, requestRevision: 1 }, onSaved: () => {} };
    const empty = renderToStaticMarkup(createElement(ReplanPanel, props));
    expect(empty).toContain('data-review="replan-goal"'); expect(empty).toContain('data-testid="replan-workbench"');
    const selected = renderToStaticMarkup(createElement(ReplanPanel, { ...props, initialGoal: { version: 1, kind: "indoor_replacement", targetDate: "2026-11-08", eventIds: ["d2-activity"], quote: "第二日下雨则改室内" } }));
    expect(selected).toContain('aria-label="换成室内的活动"'); expect(selected).toContain('value="2026-11-08" selected=""');
    expect(selected).toContain('checked=""');
  });
});
