import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { isolatedDatabase } from "./helpers/test-database";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";
import { validatePlan } from "../lib/plan";
import { clearRouteCache } from "../lib/routes";
import { applyReplanProposal } from "../lib/replan";
import type { AICompletionResult } from "../lib/ai-adapter";

// Independent audit reproduction. Real services and SQLite; synthetic model and
// OSRM. The routed variant intentionally asserts the required preview behavior.
vi.mock("../lib/settings", async (importOriginal) => ({ ...await importOriginal<typeof import("../lib/settings")>(), storedAIConfiguration: async () => ({ provider: "openai-chat-completions", baseUrl: "http://127.0.0.1:9999", model: "synthetic-audit", apiKey: "synthetic", basePrompt: "", systemPrompt: "" }) }));
const now = "2026-11-06T04:00:00Z";
let database: ReturnType<typeof isolatedDatabase>, db: PrismaClient;
let trips: typeof import("../lib/trips"), requests: typeof import("../lib/trip-request-service"), plans: typeof import("../lib/plan-service"), service: typeof import("../lib/replan-service");
beforeAll(async () => {
  database = isolatedDatabase("post-repair-m3-m5");
  db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  trips = await import("../lib/trips"); requests = await import("../lib/trip-request-service"); plans = await import("../lib/plan-service"); service = await import("../lib/replan-service");
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); clearRouteCache(); });
afterAll(async () => {
  await Promise.all([db?.$disconnect(), trips?.closeTripStore(), requests?.closeTripRequestStore(), plans?.closePlanStore(), service?.closeReplanStore(), (await import("../lib/map-settings")).closeMapSettingsStore(), (await import("../lib/settings")).closeSettingsStore()]);
  database?.cleanup();
});
const replacement = { requirementChange: null, edits: [{ eventId: "d2-activity", remove: false, fields: {
  title: "合成陶艺研究中心拉坯体验", locationName: "合成陶艺研究中心", exposure: "indoor", exposureSource: { kind: "model_suggested", quote: "合成模型建议：活动在中心工作室内完成" }, note: "营业与预约待核对。", costDraftCents: null,
} }], additions: [
  { type: "local_transport", dayNumber: 2, date: "2026-11-08", startTime: "09:30", endTime: "10:00", title: "前往合成陶艺研究中心", locationName: "合成陶艺研究中心", costDraftCents: null, note: "接驳待定位" },
  { type: "local_transport", dayNumber: 2, date: "2026-11-08", startTime: "12:00", endTime: "12:30", title: "从合成陶艺研究中心去午餐", locationName: "合成午餐地点", costDraftCents: null, note: "接驳待定位" },
] };

it.each([false, true])("offers a reviewable indoor replacement with an existing valid route=%s", async (withRoute) => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(now)); clearRouteCache();
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input)); calls.push(url.hostname);
    if (url.hostname !== "routing.openstreetmap.de") throw new Error("Audit blocks unknown provider");
    return Response.json({ code: "Ok", routes: [{ duration: 600, distance: 1000, geometry: "_p~iF~ps|U_ulLnnqC_mqNvxq`@", legs: [{ steps: [{ name: "合成道路", duration: 600, distance: 1000, maneuver: { type: "depart" } }] }] }] });
  }));
  const trip = await trips.createTrip({ originalRequest: "独立M3→M5跨批路线替换对照；合成" });
  const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1, request: requestFixture(2, { destination: "长沙", startDate: "2026-11-07", endDate: "2026-11-08" }) });
  await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
  const capture = await plans.getPlanGenerationContext(trip.id, draft.requestRevision), content = planFixture(capture.requestSnapshot);
  Object.assign(content.events.find(event => event.id === "d2-activity")!, { title: "合成城南露天参观", locationName: "合成城南步道", exposure: "outdoor", exposureSource: { kind: "model_suggested", quote: "合成步道户外参观" } });
  let plan = await plans.savePlanVersion({ capture, plan: content, validationResults: validatePlan(content, capture.requestSnapshot) });
  for (const [index, id, name] of [[0, "d2-activity", "合成城南步道"], ...(withRoute ? [[1, "d2-lunch", "合成午餐地点"]] : [])] as [number, string, string][]) {
    plan = await plans.savePlanPlaceEdit({ tripId: trip.id, expectedPlanVersion: plan.versionNumber, expectedEditRevision: plan.editRevision, eventId: id, precision: "poi", resolution: "source_resolved", candidate: {
      provider: "osm", poiId: `node:auditm3m5${index}`, name, city: "长沙", district: "", address: "合成", adcode: "", category: "tourism", coordinateSystem: "WGS84", longitude: 112.98 + index / 100, latitude: 28.2 + index / 100, retrievedAt: now,
    } });
  }
  if (withRoute) {
    let directRoute, directError;
    try { directRoute = await (await import("../lib/route-service")).queryPlanRoute(plan, { fromEventId: "d2-activity", toEventId: "d2-lunch", mode: "driving", departureTime: "12:00", forceRefresh: true }); }
    catch (caught) { directError = caught instanceof Error ? { message: caught.message, stack: caught.stack } : caught; }
    fs.writeFileSync(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, "m3-m5-route-seed-diagnostic.json"), JSON.stringify({ plan, directRoute, directError, calls }, null, 2));
    expect(plan.routeLegs[0]).toMatchObject({ sourceStatus: "valid_reference", applicability: "applicable", durationSeconds: 600, arrivalTime: "12:10", conflict: null });
  }
  else expect(plan.routeLegs).toHaveLength(0);
  const rawBefore = await db.planVersion.findUniqueOrThrow({ where: { id: plan.id } });
  const proposed = applyReplanProposal(plan, plan.requestSnapshot, plan.requestRevision, replacement, now);
  const refreshed = await service.refreshReplanRoutes(plan, proposed, undefined, now);
  let candidate: Awaited<ReturnType<typeof service.previewReplan>> | undefined, error: { message: string; status?: number } | undefined;
  try {
    candidate = await service.previewReplan({ tripId: trip.id, reason: "第二天改室内", expectedPlanVersion: plan.versionNumber, expectedEditRevision: plan.editRevision, expectedRequestRevision: plan.requestRevision }, {
      now: () => now, completion: async (): Promise<AICompletionResult> => ({ ok: true, content: JSON.stringify(replacement) }), redlines: async () => [],
    });
  } catch (caught) { const value = caught as Error & { status?: number }; error = { message: value.message, status: value.status }; }
  const state = { versionsBefore: plan.versionNumber, versionsAfter: await db.planVersion.count({ where: { tripId: trip.id } }), candidates: await db.replanCandidate.count({ where: { tripId: trip.id } }), oldRowUnchanged: JSON.stringify(await db.planVersion.findUniqueOrThrow({ where: { id: plan.id } })) === JSON.stringify(rawBefore) };
  fs.writeFileSync(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, `m3-m5-${withRoute ? "valid-route" : "no-route"}.json`), JSON.stringify({ source: "Synthetic model and OSRM; real services and isolated SQLite; redlines stubbed empty to isolate route review gate", withRoute, plan, refreshed, candidate, error, state, calls }, null, 2));
  expect(state.oldRowUnchanged).toBe(true); expect(state.versionsAfter).toBe(state.versionsBefore);
  expect(error, "A missing replacement location should be reviewable with pending routes, per M5 cross-batch acceptance").toBeUndefined();
  expect(candidate?.goalReview?.confirmationEventIds).toContain("d2-activity");
  expect(state.candidates).toBe(1);
  if (withRoute) {
    expect(candidate!.plan.routeLegs).toHaveLength(1);
    expect(candidate!.plan.routeLegs[0]).toMatchObject({ sourceStatus: "unknown", applicability: "reconfirmation_required",
      durationSeconds: null, arrivalTime: null, polyline: [], conflict: null });
    expect(candidate!.warnings.join(" ")).toContain("确认具体入口");
    expect(candidate!.plan.costs.find(cost => cost.id.startsWith("route-"))?.unitAmountCents).toBeNull();
    // A proven timing conflict must still reject without adding a candidate.
    await expect(service.previewReplan({ tripId: trip.id, reason: "第二天改室内", expectedPlanVersion: plan.versionNumber, expectedEditRevision: plan.editRevision, expectedRequestRevision: plan.requestRevision }, {
      now: () => now, completion: async (): Promise<AICompletionResult> => ({ ok: true, content: JSON.stringify(replacement) }), redlines: async () => [],
      routes: async () => ({ ...refreshed, plan: { ...refreshed.plan, routeLegs: [{ ...refreshed.plan.routeLegs[0],
        durationSeconds: 7200, arrivalTime: "14:00", sourceStatus: "valid_reference", applicability: "applicable", conflict: "到达晚于后续活动开始" }] } }),
    })).rejects.toThrow("路线与活动时刻冲突");
    expect(await db.replanCandidate.count({ where: { tripId: trip.id } })).toBe(1);
    expect(await db.planVersion.findUniqueOrThrow({ where: { id: plan.id } })).toEqual(rawBefore);
  }
});
