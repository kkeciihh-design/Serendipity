import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { isolatedDatabase } from "../helpers/test-database";
import { planFixture, requestFixture } from "../helpers/plan-fixtures";
import { validatePlan } from "../../lib/plan";
import { projectActivityExposure } from "../../lib/activity-conditions";
import { projectAdvisories, weatherTarget } from "../../lib/advisory-rules";

let db: PrismaClient;
let trips: typeof import("../../lib/trips"), requests: typeof import("../../lib/trip-request-service"), plans: typeof import("../../lib/plan-service");
let advisories: typeof import("../../lib/advisory-service");
const now = new Date("2026-11-06T04:00:00Z");
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now);
  const isolated = isolatedDatabase("post-review-m5-negation"); db = new PrismaClient({ datasources: { db: { url: isolated.databaseUrl } } });
  [trips, requests, plans] = await Promise.all([import("../../lib/trips"), import("../../lib/trip-request-service"), import("../../lib/plan-service")]);
  advisories = await import("../../lib/advisory-service");
});
afterAll(async () => {
  await Promise.all([trips?.closeTripStore(), requests?.closeTripRequestStore(), plans?.closePlanStore(), db?.$disconnect(),
    import("../../lib/settings").then(m => m.closeSettingsStore()), import("../../lib/checklist-service").then(m => m.closeChecklistStore()), advisories?.closeAdvisoryStore()]);
  vi.useRealTimers();
});

describe("independent M5 review: legacy negation is not indoor confirmation", () => {
  it.each(["并非全程室内参观", "不在室内参观"])("retains uncertain rain applicability for %s after saving and reopening", async note => {
    const trip = await trips.createTrip({ originalRequest: "独立审查合成天气与环境负例" });
    const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1,
      request: requestFixture(2, { startDate: "2026-11-07", endDate: "2026-11-08", destination: "合成地区" }) });
    await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
    const capture = await plans.getPlanGenerationContext(trip.id, draft.requestRevision), content = planFixture(capture.requestSnapshot);
    const activity = content.events.find(event => event.id === "d2-activity")!;
    activity.note = note;
    const saved = await plans.savePlanVersion({ capture, plan: content, validationResults: validatePlan(content, capture.requestSnapshot) });
    const located = await plans.savePlanPlaceEdit({ tripId: trip.id, expectedPlanVersion: saved.versionNumber, expectedEditRevision: saved.editRevision,
      eventId: activity.id, precision: "poi", resolution: "source_resolved", candidate: { provider: "osm", poiId: "node:991234",
        name: activity.locationName!, city: "合成地区", district: "合成区", address: "独立审查合成地址", adcode: "", category: "tourism:attraction",
        latitude: 39.7, longitude: 113.1, coordinateSystem: "WGS84", retrievedAt: now.toISOString() } });
    await plans.closePlanStore();
    const reopened = await plans.getPlanVersion(trip.id, located.versionNumber);
    const event = reopened.events.find(event => event.id === activity.id)!;
    const target = weatherTarget(reopened, event)!;
    expect(target).toBeTruthy();
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const request = new URL(url);
      if (request.hostname !== "api.open-meteo.com") throw new Error("Unexpected provider in synthetic review");
      return Response.json({ daily: { time: [request.searchParams.get("start_date")], temperature_2m_max: [15], temperature_2m_min: [6],
        precipitation_sum: [30], precipitation_probability_max: [90], weather_code: [61], wind_speed_10m_max: [10] } });
    }));
    try { await advisories.saveAdvisories(trip.id, { action: "refresh", expectedPlanVersion: reopened.versionNumber, expectedEditRevision: reopened.editRevision, expectedRevision: 0 }); }
    finally { vi.unstubAllGlobals(); }
    await advisories.closeAdvisoryStore();
    const advisoryView = await advisories.getAdvisories(trip.id, reopened.versionNumber);
    const weather = advisoryView.weather.find(record => record.id === target.id)!;
    expect(weather).toMatchObject({ status: "fresh", precipitationSumMm: 30, precipitationProbabilityMax: 90 });
    const items = projectAdvisories({ plan: reopened, checklist: [], facts: [], weather: [weather], previous: [], now });
    const result = { input: note, event, projection: projectActivityExposure(event), weather,
      weatherItems: items.filter(item => item.category === "weather"), advisoryView, planId: located.id, tripId: trip.id };
    fs.writeFileSync(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, `post-review-m5-negated-${trip.id}.json`), JSON.stringify(result, null, 2));
    expect(result.weatherItems.some(item => item.eventIds.includes(event.id)), "否定室内的备注必须保留降水适用性提醒，不得被当作纯室内而完全消失").toBe(true);
  });
});
