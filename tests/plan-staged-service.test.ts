import fs from "node:fs/promises";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { isolatedDatabase } from "./helpers/test-database";
import { requestFixture, planFixture } from "./helpers/plan-fixtures";
import { compactEvent, stagedFixture } from "./helpers/staged-plan-fixtures";
import type { PlanCompletion } from "../lib/plan-generation-contract";
import { getDatabasePath } from "../lib/data-directory";
import { readInstanceState } from "../scripts/restore-core.mjs";
import * as deadlines from "../lib/planning-deadline";
import { completeText } from "../lib/ai-adapter";
import { logAIError, newAIDiagnostics } from "../lib/ai-diagnostics";

let database: ReturnType<typeof isolatedDatabase>, db: PrismaClient;
let trips: typeof import("../lib/trips"), requests: typeof import("../lib/trip-request-service"), plans: typeof import("../lib/plan-service"), settings: typeof import("../lib/settings"), generation: typeof import("../lib/plan-generation");
beforeAll(async () => {
  database = isolatedDatabase("staged-service"); db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  trips = await import("../lib/trips"); requests = await import("../lib/trip-request-service"); plans = await import("../lib/plan-service");
  settings = await import("../lib/settings"); generation = await import("../lib/plan-generation");
  const config = { provider: "openai-responses", baseUrl: "http://127.0.0.1:9/v1", apiKey: "synthetic-only", model: "gpt-5.1" };
  await settings.saveAIConfiguration(config, settings.createTestToken(config));
});
beforeEach(() => { vi.stubEnv("SERENDIPITY_PLAN_ENGINE", "staged"); vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("External model/network forbidden")); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
afterAll(async () => { await Promise.all([db.$disconnect(), trips.closeTripStore(), requests.closeTripRequestStore(), plans.closePlanStore(), settings.closeSettingsStore()]); database.cleanup(); });

async function fixture(days = 3) {
  const snapshot = requestFixture(days, { budgetAmountCents: 1200000 });
  const trip = await trips.createTrip({ originalRequest: "仅合成响应验收" });
  const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1, request: snapshot });
  const confirmed = await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
  return { snapshot, ...stagedFixture(snapshot), input: { tripId: trip.id, expectedPlanVersion: null, expectedRequestRevision: confirmed.requestRevision } };
}
function response(text: string) {
  const data = `data: ${JSON.stringify({ type: "response.output_text.delta", delta: text })}\n\ndata: ${JSON.stringify({ type: "response.completed", response: { status: "completed", output_text: text } })}\n\n`;
  return new Response(data, { headers: { "content-type": "text/event-stream" } });
}

describe("staged engine isolated SQLite acceptance", () => {
  it.each([2, 5, 10])("受控回放 %i 天，写入并重开相同版本", async days => {
    const travelerCount = days === 2 ? 1 : days === 5 ? 4 : 2;
    const snapshot = requestFixture(days, { travelerCount, budgetAmountCents: days === 5 ? 800000 : null,
      budgetScope: days === 5 ? "total" : null, accommodation: days === 5 ? "两间房，住四晚" : "一间房" });
    const { id } = await trips.createTrip({ originalRequest: "长沙合成回放 " + days + " 天，" + travelerCount + " 人" });
    const draft = await requests.saveRequestDraft(id, { expectedRequestRevision: 1, request: snapshot });
    const request = await requests.confirmRequest(id, { expectedRequestRevision: draft.requestRevision });
    const sample = stagedFixture(snapshot);
    if (days === 10) {
      const night = { ...compactEvent("night", "local_transport", "22:30", "01:30"), dayNumber: 5, endsNextDay: true };
      sample.skeleton.transportAnchors.push(night);
      sample.skeleton.stays.push({ ...sample.skeleton.stays[0], key: "second-hotel", locationName: "第二段合成住宿" });
      for (const day of sample.skeleton.days.slice(5)) if (day.stay) day.stay.key = "second-hotel";
      delete sample.skeleton.days[4].stay;
      Object.assign(sample.skeleton.days[4], { overnightTransportKey: night.key });
    }
    const stages: string[] = [];
    const start = performance.now();
    const saved = await generation.generatePlanVersion({ tripId: id, expectedPlanVersion: null, expectedRequestRevision: request.requestRevision,
      completion: async input => { stages.push(input.stage ?? ""); return sample.completion(input); } });
    const reopened = await plans.getPlanVersion(id, 1);
    expect(reopened.id).toBe(saved.id);
    expect(reopened.validationResults.errors).toEqual([]);
    expect(reopened.requestSnapshot).toMatchObject({ travelerCount, budgetAmountCents: snapshot.budgetAmountCents });
    expect(reopened.events.filter(event => event.type === "activity")).toHaveLength(days);
    if (days === 5) {
      const stays = reopened.costs.filter(cost => cost.category === "accommodation");
      expect(stays.reduce((sum, cost) => sum + (cost.nightCount ?? 0), 0)).toBe(4);
      expect(stays.every(cost => cost.roomCount === 2)).toBe(true);
    }
    if (days === 10) expect(reopened.events.find(event => event.type === "local_transport" && event.dayNumber === 5)).toMatchObject({
      startTime: "22:30", endTime: "01:30", endDate: reopened.events.find(event => event.dayNumber === 6)?.date,
    });
    console.log("synthetic", JSON.stringify({ days, stages, version: reopened.versionNumber, elapsedMs: performance.now() - start }));
  });

  it("keeps arrival advice consistent with lunch before the frozen hotel in staged generation", async () => {
    const f = await fixture(2);
    const anchor = f.skeleton.transportAnchors[0];
    Object.assign(anchor, { endTime: "12:00", note: `12:00到站后先午餐，晚上入住。${anchor.note}` });
    f.skeleton.days[0].startTime = "12:00";
    f.days[0].events = f.days[0].events.filter(event => event.key !== "breakfast");
    Object.assign(f.days[0].events.find(event => event.key === "park")!, { startTime: "14:00", endTime: "16:00" });
    const saved = await generation.generatePlanVersion({ ...f.input, completion: f.completion });
    const arrival = saved.events.find(event => event.type === "departure_transport")!;
    expect(arrival).toMatchObject({ startTime: anchor.startTime, endTime: "12:00", locationName: anchor.locationName });
    expect(arrival.note).toContain("先午餐，晚上入住");
    expect(arrival.note).toMatch(/如需寄存.*核实/);
    expect(arrival.note).not.toMatch(/酒店前台|车站寄存柜/);
    expect(saved.events.find(event => event.type === "accommodation")).toMatchObject({
      startTime: "20:00", endTime: "22:00", locationName: f.skeleton.stays[0].locationName, costDraftCents: 10000,
    });
    expect(saved.validationResults.errors).toEqual([]);
  });

  it("persists daily, normalization and cost warnings together and marks the trip for review", async () => {
    const f = await fixture(2);
    f.skeleton.days[0].coreAnchors.push("未落实的博物馆");
    f.days[0].events[1].note = "冻结节点之后办理行李寄存，收费待确认。";
    f.days[0].events[1].generatedCosts = [];
    const saved = await generation.generatePlanVersion({ ...f.input, completion: f.completion });
    const row = await db.planVersion.findUniqueOrThrow({ where: { id: saved.id } });
    const stored = JSON.parse(row.validationResults);
    expect(stored.status).toBe("needs_review");
    for (const phrase of ["DAY_CORE_ANCHOR_SOFT_MISMATCH", "内部规划术语已清理", "房间尚未确认", "费用未定"]) {
      expect(stored.warnings.join("\n")).toContain(phrase);
      expect(saved.validationResults.warnings.join("\n")).toContain(phrase);
    }
    expect(new Set(stored.warnings).size).toBe(stored.warnings.length);
    expect((await db.trip.findUniqueOrThrow({ where: { id: f.input.tripId } })).status).toBe("plan_needs_review");
    expect(saved.events.every(event => !event.note?.includes("冻结节点"))).toBe(true);
  });
  it("preserves business code and safe issues through the service wrapper and route-style logging", async () => {
    const f = await fixture(2);
    f.skeleton.days[1].coreAnchors = ["PRIVATE_MISSING_CORE"];
    f.days[1].events = [];
    let error: unknown;
    try { await generation.generatePlanVersion({ ...f.input, completion: f.completion }); }
    catch (caught) { error = caught; }
    expect(error).toBeInstanceOf(generation.PlanGenerationError);
    expect(error).toMatchObject({ code: "DAY_EMPTY_ITINERARY", category: "invalid_output", validationIssues: [
      { eventId: null, path: "events", code: "DAY_EMPTY_ITINERARY", reason: "DAY_EMPTY_ITINERARY" },
    ] });
    await logAIError(newAIDiagnostics("plan.wrapper-test", "wrapper-test"), error, "invalid_output");
    const text = (await Promise.all((await fs.readdir(path.join(database.directory, "logs")))
      .map(file => fs.readFile(path.join(database.directory, "logs", file), "utf8")))).join("");
    const row = text.trim().split("\n").map(line => JSON.parse(line)).find(row => row.stage === "plan.wrapper-test");
    expect(row.error.code).toBe("DAY_EMPTY_ITINERARY");
    expect(row.validationIssues[0].reason).toBe("DAY_EMPTY_ITINERARY");
    expect(text).not.toContain("PRIVATE_MISSING_CORE");
    const wrapperRows = text.trim().split("\n").map(line => JSON.parse(line)).filter(row => row.stage === "plan.wrapper-test");
    expect(wrapperRows[0].validationIssues.some((issue: { code?: string }) => issue.code === "DAY_CORE_ANCHOR_SOFT_MISMATCH")).toBe(false);
    expect(await plans.listPlanVersions(f.input.tripId)).toHaveLength(0);
  });
  it.each([2, 3])("atomically saves %i complete days and stores no skeleton or confirmation authority", async days => {
    const f = await fixture(days), completion = vi.fn(f.completion);
    const saved = await generation.generatePlanVersion({ ...f.input, completion });
    expect(completion).toHaveBeenCalledTimes(days + 1);
    expect(saved.events.at(-1)?.dayNumber).toBe(days);
    expect(saved.validationResults.errors).toEqual([]);
    expect(await plans.listPlanVersions(f.input.tripId)).toHaveLength(1);
    const row = await db.planVersion.findUniqueOrThrow({ where: { id: saved.id } });
    expect(Object.keys(JSON.parse(row.validationResults)).sort()).toEqual(["errors", "status", "warnings"]);
    expect(row.validationResults).not.toMatch(/skeleton|stays|transportAnchors/);
    expect(saved.events.every(e => !e.placeId && !e.accommodationSelection && !e.locked && e.status === "suggested")).toBe(true);
    expect(saved.costs.every(c => c.paymentStatus === "not_paid")).toBe(true);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("uses the configured legacy engine before calling and never falls back after staged failure", async () => {
    vi.stubEnv("SERENDIPITY_PLAN_ENGINE", ""); expect(generation.selectedPlanEngine()).toBe("staged");
    const failed = await fixture(2); const calls: string[] = [];
    await expect(generation.generatePlanVersion({ ...failed.input, completion: async call => { calls.push(call.stage!); return { ok: true, content: "not-json" }; } })).rejects.toMatchObject({ category: "invalid_output" });
    expect(calls).toEqual(["plan.skeleton.generate", "plan.skeleton.retry"]);
    expect(await plans.listPlanVersions(failed.input.tripId)).toHaveLength(0);
    vi.stubEnv("SERENDIPITY_PLAN_ENGINE", "legacy");
    const legacy = vi.fn<PlanCompletion>(async () => ({ ok: true, content: JSON.stringify(planFixture(failed.snapshot)) }));
    await generation.generatePlanVersion({ ...failed.input, completion: legacy });
    expect(legacy).toHaveBeenCalledTimes(1); expect(legacy.mock.calls[0][0].stage).toBe("plan.generate");
    vi.stubEnv("SERENDIPITY_PLAN_ENGINE", "unknown");
    expect(() => generation.selectedPlanEngine()).toThrow(/只能/);
  });

  it("cancels active days without committing and releases the lock for the next attempt", async () => {
    const f = await fixture(3); const controller = new AbortController(); const calls: string[] = [];
    const pending = generation.generatePlanVersion({ ...f.input, abortSignal: controller.signal, completion: async call => {
      calls.push(call.stage!); if (call.stage?.startsWith("plan.day")) return new Promise(() => {}); return f.completion(call);
    } });
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await vi.waitFor(() => expect(calls).toContain("plan.day.2.generate"));
    controller.abort(); await rejected;
    expect(calls).not.toContain("plan.day.3.generate"); expect(await plans.listPlanVersions(f.input.tripId)).toHaveLength(0);
    const saved = await generation.generatePlanVersion({ ...f.input, completion: f.completion });
    expect(saved.versionNumber).toBe(1);
  });

  it("preserves existing versions when day two exhausts recovery", async () => {
    const f = await fixture(3); await generation.generatePlanVersion({ ...f.input, completion: f.completion });
    const before = await plans.getPlanVersion(f.input.tripId, 1), calls: string[] = [];
    await expect(generation.generatePlanVersion({ ...f.input, expectedPlanVersion: 1, completion: async call => {
      calls.push(call.stage!); if (call.stage?.startsWith("plan.day.2")) return { ok: false, category: "timeout", message: "synthetic timeout" };
      return f.completion(call);
    } })).rejects.toMatchObject({ category: "timeout" });
    expect(calls.filter(s => s.startsWith("plan.day.2"))).toHaveLength(2);
    expect(calls.filter(s => s.startsWith("plan.day.1"))).toHaveLength(1);
    expect(await plans.getPlanVersion(f.input.tripId, 1)).toEqual(before);
    expect(await plans.listPlanVersions(f.input.tripId)).toHaveLength(1);
  });

  it("rechecks a changed confirmed revision at the atomic save boundary", async () => {
    const f = await fixture(2);
    await expect(generation.generatePlanVersion({ ...f.input, completion: async call => {
      if (call.stage === "plan.day.2.generate") {
        await requests.saveRequestDraft(f.input.tripId, { expectedRequestRevision: f.input.expectedRequestRevision, request: { ...f.snapshot, pace: "relaxed" } });
      }
      return f.completion(call);
    } })).rejects.toMatchObject({ name: "PlanConflictError" });
    expect(await plans.listPlanVersions(f.input.tripId)).toHaveLength(0);
  });

  it("sends low only for actual syntax repairs, with default depth for a business retry", async () => {
    const f = await fixture(2), bodies: { stage: string; body: Record<string, unknown> }[] = [];
    const skeletonRaw = JSON.stringify({ ...f.skeleton, fixtureStage: "skeleton" });
    const dayRaw = JSON.stringify({ ...f.days[1], fixtureStage: "day2" });
    vi.mocked(globalThis.fetch).mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      const stage = String(body.input).match(/fixture-call:(\S+)/)![1]; bodies.push({ stage, body });
      const content = stage === "plan.skeleton.generate" ? skeletonRaw.replace('"stays":', '"stays" BROKEN ')
        : stage === "plan.skeleton.json_repair" ? skeletonRaw
          : stage === "plan.day.1.generate" ? '{"events":[]}'
            : stage === "plan.day.2.generate" ? dayRaw.replace('"events":', '"events" BROKEN ')
              : stage === "plan.day.2.json_repair" ? dayRaw : JSON.stringify(f.days[0]);
      return response(content);
    });
    await generation.generatePlanVersion({ ...f.input, completion: call => completeText({ ...call, userPrompt: `${call.userPrompt}\nfixture-call:${call.stage}` }) });
    expect(bodies).toHaveLength(6);
    expect(bodies.filter(({ body }) => body.reasoning).map(({ stage }) => stage).sort()).toEqual(["plan.day.2.json_repair", "plan.skeleton.json_repair"]);
    expect(bodies.find(({ stage }) => stage === "plan.day.1.retry")!.body).not.toHaveProperty("reasoning");
    expect(await plans.listPlanVersions(f.input.tripId)).toHaveLength(1);
  });

  it("keeps the route { plan } response and uses synthetic SSE with default planning reasoning", async () => {
    const f = await fixture(2); vi.stubEnv("SERENDIPITY_LOCAL_PORT", "3201");
    f.skeleton.days[0].coreAnchors.push("PRIVATE_CORE_合理改写后的路线");
    const deadline = vi.spyOn(deadlines, "withPlanningDeadline");
    const bodies: Record<string, unknown>[] = [];
    vi.mocked(globalThis.fetch).mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body)); bodies.push(body);
      const day = String(body.input).match(/仅细化第 (\d+) 天/);
      return response(JSON.stringify(day ? f.days[Number(day[1]) - 1] : f.skeleton));
    });
    const { POST } = await import("../app/api/trips/[id]/plans/generate/route");
    const res = await POST(new Request(`http://localhost:3201/api/trips/${f.input.tripId}/plans/generate`, {
      method: "POST", headers: { origin: "http://localhost:3201", host: "localhost:3201", "content-type": "application/json",
        "x-data-generation": readInstanceState(getDatabasePath()).dataGeneration }, body: JSON.stringify(f.input),
    }), { params: Promise.resolve({ id: f.input.tripId }) });
    expect(res.status).toBe(200); const json = await res.json(); expect(Object.keys(json)).toEqual(["plan"]);
    expect(json.plan.events.some((e: { dayNumber: number }) => e.dayNumber === 2)).toBe(true);
    expect(bodies).toHaveLength(3); for (const body of bodies) expect(body).not.toHaveProperty("reasoning");
    expect(await plans.listPlanVersions(f.input.tripId)).toHaveLength(1);
    expect(deadline.mock.calls[0][3]).toEqual({ days: 2 });
    const logText = (await Promise.all((await fs.readdir(path.join(database.directory, "logs"))).map(file => fs.readFile(path.join(database.directory, "logs", file), "utf8")))).join("");
    expect(logText).not.toContain("synthetic-only");
    expect(logText).toContain('"unmatchedCoreAnchor":"PRIVATE_CORE_合理改写后的路线"');
    const warnings = logText.trim().split("\n").map(line => JSON.parse(line)).filter(row => row.tripId === f.input.tripId && row.level === "warn");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ stage: "plan.day.1.validate", dayNumber: 1, retrying: false,
      validationIssues: [{ path: "days.0.coreAnchors.1", code: "DAY_CORE_ANCHOR_SOFT_MISMATCH", matchedCount: 1, totalCount: 2 }] });
  });
});
