import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { attractionCatalog } from "../../lib/attraction-catalog";
import { buildAttractionCard } from "../../lib/attractions";
import { derivePlanCosts } from "../../lib/budget";
import { CURRENT_EVIDENCE_EVALUATION_VERSION, effectiveEvidenceStatus, type EvidenceFactClient } from "../../lib/evidence";
import type { PlanVersionRecord } from "../../lib/plan-service";
import { planFixture, requestFixture } from "../helpers/plan-fixtures";

// Independent review control. Existing assertions and business source stay unchanged.
beforeAll(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime("2026-11-06T04:00:00Z"); });
afterAll(() => vi.useRealTimers());

describe("post-repair review: opening evidence evaluation-version contract", () => {
  it("downgrades old evaluations, accepts current complete evidence, and rejects partial coverage", () => {
    const requestSnapshot = requestFixture(2, { startDate: "2026-11-07", endDate: "2026-11-08" });
    const content = planFixture(requestSnapshot);
    const event = content.events.find(item => item.id === "d1-activity")!;
    event.locationName = "湖南博物院";
    const plan: PlanVersionRecord = { ...content, id: "review-plan", tripId: "review-trip", versionNumber: 1, editRevision: 0,
      requestRevision: 1, requestSnapshot, costs: derivePlanCosts(content.events), places: [], routeLegs: [], tickets: [],
      isCurrent: true, requirementUpToDate: true, validationResults: { status: "valid", errors: [], warnings: [] },
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    const legacy: EvidenceFactClient = { id: "review-opening", planVersionId: plan.id, targetType: "event", targetId: event.id,
      field: "opening_hours", evaluationVersion: 1, status: "verified", effectiveStatus: "verified", sourceTitle: "合成适用日开放规则",
      sourceUrl: "https://www.hnmuseum.com/visit", sourcePublisher: "hnmuseum.com", sourcePublishedAt: null, sourceDateStatus: "applicable",
      extractedValue: "09:00–17:00", searchProvider: "synthetic-review", searchQuery: "synthetic-review", retrievedAt: new Date().toISOString(),
      applicableFrom: `${event.date}T00:00:00+08:00`, applicableUntil: `${event.date}T23:59:59+08:00`,
      lastRefreshAt: null, lastRefreshStatus: "success", lastRefreshError: null, contentQuote: "开放时间：每日09:00–17:00", conflictReason: null };
    const oldBytes = JSON.stringify(legacy);
    const current = { ...legacy, evaluationVersion: CURRENT_EVIDENCE_EVALUATION_VERSION };
    const partial = { ...current, applicableFrom: `${event.date}T11:00:00+08:00`, applicableUntil: `${event.date}T13:00:00+08:00` };
    const actual = [legacy, current, partial].map(fact => ({ evaluationVersion: fact.evaluationVersion, applicableFrom: fact.applicableFrom,
      effectiveStatus: effectiveEvidenceStatus(fact), openingStatus: buildAttractionCard(attractionCatalog[0], plan, event, true, [fact]).opening.status }));
    expect(actual.map(result => result.openingStatus)).toEqual(["pending", "verified", "pending"]);
    expect(actual[0].effectiveStatus).toBe("stale");
    expect(JSON.stringify(legacy)).toBe(oldBytes);
    fs.writeFileSync(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, "post-review-m5-evidence-version.json"),
      JSON.stringify({ source: "synthetic input; production projection functions; fixed Beijing clock", currentVersion: CURRENT_EVIDENCE_EVALUATION_VERSION,
        event, legacy, actual, legacyBytesUnchanged: true }, null, 2));
  });
});
