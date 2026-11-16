import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi, afterEach } from "vitest";
import { ManualTransitForm } from "../app/components/manual-transit-form";
import type { PlanVersionClient } from "../app/components/plan-overview";

afterEach(() => vi.useRealTimers());
describe("M3 manual transit draft form", () => {
  function render() {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-06T04:00:00Z"));
    return renderToStaticMarkup(createElement(ManualTransitForm, {
      tripId: "synthetic-trip", plan: { id: "synthetic-plan", versionNumber: 1, events: [], places: [] } as unknown as PlanVersionClient,
      fromEventId: "visit-a", toEventId: "visit-b", date: "2026-11-07", departureTime: "09:00", disabled: false, onSaved() {},
    }));
  }
  it("does not fabricate a read timestamp or acknowledgement for a new record", () => {
    const html = render();
    expect(html).toMatch(/type="datetime-local"[^>]*value=""/);
    expect(html).not.toContain("checked=\"\"");
    expect(html).not.toContain("2026-11-06T12:00");
  });
  it("keeps an editable manual fallback beside the explicitly invoked share parser", () => {
    const html = render();
    expect(html).toContain('data-review="transit-share-text"');
    expect(html).toContain('data-review="parse-transit-draft"');
    expect(html).toContain('data-review="manual-transit-form"');
    expect(html).toContain("线路、换乘与步骤");
    expect(html).toContain("这个票价是");
    expect(html).toContain("每人");
    expect(html).toContain("整组总价");
  });
});
