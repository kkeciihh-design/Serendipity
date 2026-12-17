import { describe, expect, it } from "vitest";
import { derivePlanCosts } from "../lib/budget";
import { compactReplanContext } from "../lib/replan-service";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";

describe("compact AI replan context", () => {
  it("keeps target-day guidance and costs while reducing other days to boundary fields", () => {
    const events = planFixture(requestFixture(3)).events;
    events.find(event => event.id === "d2-activity")!.note = "目标日攻略说明。".repeat(40);
    events.find(event => event.dayNumber === 1)!.note = "跨日说明不应发送";
    const summary = compactReplanContext(events, derivePlanCosts(events), 2);
    const target = summary.events.find(event => event.id === "d2-activity")!;
    const boundary = summary.events.find(event => event.id === "d1-activity")!;
    expect(target).toHaveProperty("locationName");
    expect(target).toHaveProperty("status");
    expect(target.note!.length).toBeLessThanOrEqual(120);
    expect(Object.keys(boundary).sort()).toEqual(["dayNumber", "endTime", "id", "locked", "startTime", "title"]);
    expect(boundary).not.toHaveProperty("date");
    expect(boundary).not.toHaveProperty("note");
    expect(summary.costs.items.every(cost => summary.events.find(event => event.id === cost.linkedEventId)?.dayNumber === 2)).toBe(true);
    expect(JSON.stringify(summary)).not.toContain("suggestedDurationSeconds");
    expect(JSON.stringify(summary)).not.toContain("eventRemoved");
  });
});
