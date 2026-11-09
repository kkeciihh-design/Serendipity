import { describe, expect, it } from "vitest";
import { attractionCatalog } from "../lib/attraction-catalog";
import { restaurantCatalog } from "../lib/restaurant-catalog";
import { attractionFromPlace, candidateCatalogConflict, candidateKindMatches, restaurantFromPlace, sourceCandidateId } from "../lib/candidate-source";
import { attractionExclusionReasons, attractionProtectionReasons, buildAttractionCard, buildAttractionRecommendations, catalogEntryForEvent } from "../lib/attractions";
import { restaurantExclusions, restaurantForEvent, restaurantProtectionReasons } from "../lib/restaurants";
import { resolvedPlace } from "../lib/place-resolution";
import { derivePlanCosts } from "../lib/budget";
import type { PlanVersionRecord } from "../lib/plan-service";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";

function fixture(): PlanVersionRecord {
  const request = requestFixture(2, { destination: "长沙", startDate: "2026-10-08", endDate: "2026-10-09" });
  const plan = planFixture(request);
  return { ...plan, id: "plan", tripId: "trip", versionNumber: 1, editRevision: 0, requestRevision: 1, requestSnapshot: request,
    costs: derivePlanCosts(plan.events), places: [], routeLegs: [], tickets: [], isCurrent: true, requirementUpToDate: true,
    validationResults: { status: "needs_review", errors: [], warnings: [] }, createdAt: "2026-10-01T04:00:00Z", updatedAt: "2026-10-01T04:00:00Z" };
}

describe("M2 catalog supplements cannot be bypassed by provider identities", () => {
  it("retains the official October 8 closure for the same museum returned by a live-source adapter", () => {
    const plan = fixture(), event = plan.events.find((item) => item.id === "d1-activity")!, candidate = attractionCatalog[0].location!;
    const dynamic = attractionFromPlace(candidate, event);
    expect(dynamic.id).toBe(sourceCandidateId(candidate)); expect(dynamic.opening.confirmedClosedDates).toEqual(attractionCatalog[0].opening.confirmedClosedDates);
    expect(attractionExclusionReasons(dynamic, plan, event).join(" ")).toContain("官方公告明确闭馆");
    const result = buildAttractionRecommendations(plan, event.id, [], [{ ...buildAttractionCard(dynamic, plan, event, false), selectionToken: "synthetic-only" }]);
    expect(result.candidates.some((card) => card.location?.poiId === candidate.poiId)).toBe(false);
    expect(result.excluded.some((card) => card.id === dynamic.id)).toBe(true);
    expect(dynamic.images).toEqual([]);
  });
  it("does not reinterpret a changed known ID as an unrelated unknown entity", () => {
    const candidate = attractionCatalog[0].location!;
    expect(candidateCatalogConflict(candidate, "attraction")).toBe(false);
    for (const change of [{ city: "杭州" }, { longitude: candidate.longitude + 0.1 }, { name: "同城另一家博物馆" }, { entranceName: "另一个入口" }]) {
      expect(candidateCatalogConflict({ ...candidate, ...change }, "attraction")).toBe(true);
    }
  });
  it("retains known restaurant rules for the exact source branch while keeping other branches unknown", () => {
    const plan = fixture(), event = plan.events.find((item) => item.id === "d1-lunch")!, known = restaurantCatalog[2], original = structuredClone(known.opening), originalSources = structuredClone(known.sources);
    try {
      known.sources.push({ id: "synthetic-official-hours", title: "合成门店营业公告", publisher: "合成测试门店", kind: "official", url: "https://example.invalid/hours", retrievedAt: "2026-10-01T04:00:00Z", quote: "仅测试夹具：适用日期晚间17点到20点营业。" });
      known.opening = { ...known.opening, status: "verified", sourceIds: ["synthetic-official-hours"], periods: [{ start: "17:00", end: "20:00" }], applicableFrom: event.date, applicableUntil: event.date };
      const dynamic = restaurantFromPlace(known.location!, event);
      expect(restaurantExclusions(dynamic, plan, event, { dinerCount: 2, minCents: null, maxCents: null }).join(" ")).toContain("完整用餐时间");
      const other = restaurantFromPlace({ ...known.location!, poiId: "node:998877", name: "同品牌另一分店" }, event);
      expect(other.opening.periods).toEqual([]); expect(other.images).toEqual([]);
    } finally { known.opening = original; known.sources = originalSources; }
  });
  it.each(["attraction", "restaurant"] as const)("does not lend catalog facts or photos to a changed persisted %s identity", (kind) => {
    const plan = fixture(), event = plan.events.find((item) => item.id === (kind === "attraction" ? "d1-activity" : "d1-lunch"))!;
    const candidate = (kind === "attraction" ? attractionCatalog[0] : restaurantCatalog[2]).location!;
    for (const change of [{ name: "同城另一地点" }, { branchName: "其他分店" }, { entranceName: "东门" }, { coordinateSystem: candidate.coordinateSystem === "WGS84" ? "GCJ-02" as const : "WGS84" as const }]) {
      const place = resolvedPlace({ ...candidate, ...change });
      plan.places = [place]; event.placeId = place.id;
      expect(kind === "attraction" ? catalogEntryForEvent(plan, event) : restaurantForEvent(plan, event)).toBeNull();
    }
  });
  it("keeps public tower and attraction candidates while rejecting a named hamlet area", () => {
    const candidate = attractionCatalog[0].location!;
    expect(candidateKindMatches({ ...candidate, name: "释迦塔", category: "man_made:tower" }, "attraction")).toBe(true);
    expect(candidateKindMatches({ ...candidate, name: "篁岭", category: "tourism:attraction" }, "attraction")).toBe(true);
    expect(candidateKindMatches({ ...candidate, name: "篁岭", category: "place:hamlet" }, "attraction")).toBe(false);
    expect(candidateKindMatches({ ...candidate, name: "释迦塔", category: "man_made:tower" }, "restaurant")).toBe(false);
  });
  it.each(["activity", "lunch"] as const)("protects paid and unpaid shared bills whose primary link is another %s event", (suffix) => {
    const plan = fixture(), event = plan.events.find((item) => item.id === `d1-${suffix}`)!;
    const cost = plan.costs.find((item) => item.linkedEventId === `d2-${suffix}`)!;
    cost.paymentStatus = "paid";
    cost.generation = { version: 1, derivedQuantity: 1, diagnostics: [], input: { version: 1, id: "shared-paid", category: cost.category,
      currency: "CNY", unit: "one_time", amount: { kind: "total", minCents: 1800, maxCents: 1800 },
      coverage: { id: "shared", eventIds: [`d1-${suffix}`, `d2-${suffix}`] }, basis: "合成已付共享费用" } };
    expect(suffix === "activity" ? attractionProtectionReasons(plan, event) : restaurantProtectionReasons(plan, event)).not.toEqual([]);
    cost.paymentStatus = "not_paid"; cost.certainty = "estimated";
    expect((suffix === "activity" ? attractionProtectionReasons(plan, event) : restaurantProtectionReasons(plan, event)).join(" ")).toContain("先拆分费用");
  });
});
