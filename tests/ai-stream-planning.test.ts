import fs from "node:fs/promises";
import path from "node:path";
import { beforeAll, afterAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { completeText, type AICompletionResult } from "../lib/ai-adapter";
import { isolatedDatabase } from "./helpers/test-database";
import { createTripWithPlan } from "../lib/trip-auto-planning";
import { getDatabasePath } from "../lib/data-directory";
import { readInstanceState } from "../scripts/restore-core.mjs";
import { requestFixture, planFixture } from "./helpers/plan-fixtures";
import { stagedFixture } from "./helpers/staged-plan-fixtures";

let database: ReturnType<typeof isolatedDatabase>;
let trips: typeof import("../lib/trips");
let requests: typeof import("../lib/trip-request-service");
let plans: typeof import("../lib/plan-service");
let generation: typeof import("../lib/plan-generation");
let settings: typeof import("../lib/settings");

beforeAll(async () => {
  database = isolatedDatabase("stream-planning");
  trips = await import("../lib/trips"); requests = await import("../lib/trip-request-service");
  plans = await import("../lib/plan-service"); generation = await import("../lib/plan-generation"); settings = await import("../lib/settings");
  const configuration = { provider: "openai-responses", baseUrl: "http://127.0.0.1:9/v1", model: "test-model", apiKey: "test-stream-key" };
  await settings.saveAIConfiguration(configuration, settings.createTestToken(configuration));
});
beforeEach(() => vi.stubEnv("SERENDIPITY_PLAN_ENGINE", "legacy"));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
afterAll(async () => {
  await Promise.all([trips.closeTripStore(), requests.closeTripRequestStore(), plans.closePlanStore(), settings.closeSettingsStore()]);
  database.cleanup();
});

async function fixture() {
  const trip = await trips.createTrip({ originalRequest: "隔离测试：长沙五天，两人，不自驾。" });
  const snapshot = requestFixture(5, { budgetAmountCents: 1200000 });
  const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1, request: snapshot });
  const confirmed = await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
  const plan = planFixture(snapshot);
  const buffer = plan.events.find((event) => event.id === "d3-rest")!;
  Object.assign(buffer, { id: "d3-buffer", title: "午后机动缓冲", generatedCosts: [] });
  return { input: { tripId: trip.id, expectedRequestRevision: confirmed.requestRevision, expectedPlanVersion: null as number | null },
    text: JSON.stringify(plan), snapshot };
}

function response(text: string, ending = "response.completed") {
  const event = (type: string, data: object) => `data: ${JSON.stringify({ type, ...data })}\n\n`;
  const raw = event("response.output_text.delta", { delta: text.slice(0, 73) }) + event("response.output_text.delta", { delta: text.slice(73) })
    + (ending ? event(ending, { response: { status: ending.split(".")[1], output_text: text } }) : "");
  const bytes = Buffer.from(raw);
  let offset = 0;
  return new Response(new ReadableStream({ pull(controller) {
    if (offset >= bytes.length) { controller.close(); return; }
    controller.enqueue(bytes.subarray(offset, offset += 137));
  } }), { headers: { "content-type": "text/event-stream" } });
}

describe("streamed generation persistence", () => {
  it("joins a click, route responses and committed version in one trace", async () => {
    vi.stubEnv("SERENDIPITY_PLAN_ENGINE", "staged");
    vi.stubEnv("SERENDIPITY_LOCAL_PORT", "3201");
    try {
      const create = await import("../app/api/trips/route");
      const extract = await import("../app/api/trips/[id]/request/extract/route");
      const draft = await import("../app/api/trips/[id]/request/route");
      const confirm = await import("../app/api/trips/[id]/request/confirm/route");
      const generate = await import("../app/api/trips/[id]/plans/generate/route");
      const snapshot = requestFixture(2, { budgetAmountCents: 1200000 });
      const staged = stagedFixture(snapshot);
      let clock = Date.now();
      vi.spyOn(Date, "now").mockImplementation(() => clock);
      const upstream = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(response(JSON.stringify({ request: snapshot, openQuestions: [], defaultAssumptions: [] })))
        .mockImplementation(async (_url, init) => {
          clock += 250;
          const body = JSON.parse(String(init?.body));
          const day = String(body.input).match(/仅细化第 (\d+) 天/);
          return response(JSON.stringify(day ? staged.days[Number(day[1]) - 1] : staged.skeleton));
        });
      const ids: string[] = [];
      let traceId: string | null = null;
      const tripId = await createTripWithPlan({ originalRequest: `两人去长沙玩两天，${snapshot.startDate} 到 ${snapshot.endDate}。`, fetcher: async (url, init) => {
        const headers = new Headers(init?.headers);
        headers.set("origin", "http://localhost:3201");
        headers.set("host", "localhost:3201");
        headers.set("x-data-generation", readInstanceState(getDatabasePath()).dataGeneration);
        const req = new Request("http://localhost:3201" + url, { ...init, headers });
        const context = { params: Promise.resolve({ id: url.split("/")[3] }) };
        const route = url.endsWith("/extract") ? extract.POST : url.endsWith("/confirm") ? confirm.POST : url.endsWith("/generate") ? generate.POST : draft.PATCH;
        const res = url === "/api/trips" ? await create.POST(req) : await route(req, context);
        traceId ??= headers.get("x-trace-id");
        expect(res.headers.get("x-trace-id")).toBe(traceId);
        expect(res.headers.get("x-operation-id")).toMatch(/^[\da-f-]{36}$/i);
        ids.push(res.headers.get("x-operation-id")!);
        return res;
      } });
      expect(upstream).toHaveBeenCalledTimes(4);
      expect(new Set(ids).size).toBe(5);
      const dir = path.join(database.directory, "logs");
      const lines = (await Promise.all((await fs.readdir(dir)).map(file => fs.readFile(path.join(dir, file), "utf8")))).join("");
      const rows = lines.trim().split("\n").map(line => JSON.parse(line)).filter(row => row.traceId === traceId);
      expect(new Set(rows.map(row => row.operationId))).toEqual(new Set(ids));
      expect(rows).toContainEqual(expect.objectContaining({ stage: "trip.create", level: "info", actor: "user" }));
      for (const [index, stage] of [[0, "trip.create.save"], [1, "request.extract"], [1, "request.validate"], [1, "request.extract.save"],
        [2, "request.draft.save"], [3, "request.confirm.save"], [4, "plan.skeleton.validate"], [4, "plan.validate"],
        [4, "plan.persist.validate"], [4, "plan.costs.normalize"], [4, "plan.persist"]] as const) {
        expect(rows).toContainEqual(expect.objectContaining({ stage, operationId: ids[index], actor: "system", level: "info", terminationReason: null }));
        expect(rows).toContainEqual(expect.objectContaining({ stage, operationId: ids[index], tripId, actor: "system", level: "success", terminationReason: "completed" }));
      }
      const model = rows.find(row => row.stage === "plan.skeleton.generate" && row.terminationReason === "response_received");
      const persisted = rows.find(row => row.stage === "plan.persist" && row.level === "success");
      const route = rows.find(row => row.stage === "plan.generate.route" && row.level === "success");
      expect(persisted).toMatchObject({ frontendAttempt: 1, provider: "openai-responses", model: "test-model", targetPlanVersion: 1, savedPlanVersion: 1,
        requestRevision: model.requestRevision, lastTextMs: null, elapsedMs: expect.any(Number) });
      expect(model).toMatchObject({ elapsedMs: 250, lastTextMs: 250, level: "info", terminationReason: "response_received" });
      expect(rows.some(row => row.stage === "plan.skeleton.generate" && row.level === "success")).toBe(false);
      expect(rows.find(row => row.stage === "plan.merge" && row.level === "success")).toMatchObject({
        elapsedMs: 0, completionElapsedMs: null, lastTextMs: null,
      });
      const codeStages = ["plan.merge", "plan.normalize", "plan.validate"];
      expect(rows.filter(row => codeStages.includes(row.stage)).map(row => `${row.stage}:${row.level}`)).toEqual(
        codeStages.flatMap(stage => [`${stage}:info`, `${stage}:success`]));
      for (const stage of [...codeStages, "request.extract.save"]) {
        expect(rows.find(row => row.stage === stage && row.level === "success")).toMatchObject({
          completionElapsedMs: null, ttfbMs: null, firstTextMs: null, lastTextMs: null, rawBytes: 0, textBytes: 0, streamed: false,
        });
      }
      expect(route).toMatchObject({ actor: "system", lastTextMs: null, savedPlanVersion: 1, terminationReason: "completed" });
      expect(route.elapsedMs).toBeGreaterThanOrEqual(model.elapsedMs + persisted.elapsedMs);
      expect(lines).not.toMatch(/test-stream-key|Example Museum|两人去长沙/);
      expect(await plans.listPlanVersions(tripId)).toHaveLength(1);
    } finally { vi.unstubAllEnvs(); }
  });

  it("returns safe unique correlation IDs for missing or malformed trace headers on failed requests", async () => {
    vi.stubEnv("SERENDIPITY_LOCAL_PORT", "3201");
    try {
      const generate = await import("../app/api/trips/[id]/plans/generate/route");
      const upstream = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("No model call expected"));
      const tripId = "test-invalid-generate";
      const replies = await Promise.all([null, "private-client-value"].map(trace => {
        const headers = new Headers({ origin: "http://localhost:3201", host: "localhost:3201", "content-type": "application/json",
          "x-data-generation": readInstanceState(getDatabasePath()).dataGeneration });
        if (trace) headers.set("x-trace-id", trace);
        return generate.POST(new Request(`http://localhost:3201/api/trips/${tripId}/plans/generate`, {
          method: "POST", headers,
          body: JSON.stringify({ expectedRequestRevision: 7, expectedPlanVersion: 2, expectedEditRevision: -1 }),
        }), { params: Promise.resolve({ id: tripId }) });
      }));
      const logDirectory = path.join(database.directory, "logs");
      const text = (await Promise.all((await fs.readdir(logDirectory)).map(file => fs.readFile(path.join(logDirectory, file), "utf8")))).join("");
      const rows = text.trim().split("\n").map(line => JSON.parse(line));
      for (const reply of replies) {
        const traceId = reply.headers.get("x-trace-id");
        const operationId = reply.headers.get("x-operation-id");
        expect(reply.status).toBe(400);
        expect(traceId).toMatch(/^[\da-f-]{36}$/i);
        expect(operationId).toMatch(/^[\da-f-]{36}$/i);
        expect(rows).toContainEqual(expect.objectContaining({ traceId, operationId, tripId, requestRevision: 7, targetPlanVersion: 3,
          actor: "user", level: "error", terminationReason: "error", category: "http_400", savedPlanVersion: null, lastTextMs: null }));
      }
      expect(new Set(replies.map(reply => reply.headers.get("x-trace-id"))).size).toBe(2);
      expect(new Set(replies.map(reply => reply.headers.get("x-operation-id"))).size).toBe(2);
      expect(text).not.toContain("private-client-value");
      expect(upstream).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
  });

  it("runs existing JSON repair and validation after assembly and commits five complete days once", async () => {
    const { input, text, snapshot } = await fixture();
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(response("not-json")).mockResolvedValueOnce(response(text));
    const calls: Parameters<typeof completeText>[0][] = [];
    const completion = async (call: Parameters<typeof completeText>[0]): Promise<AICompletionResult> => { calls.push(call); return completeText(call); };
    const saved = await generation.generatePlanVersion({ ...input, completion });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(calls.map((call) => call.stage)).toEqual(["plan.generate", "plan.repair"]);
    expect(calls[0].operationId).toBe(calls[1].operationId);
    expect(calls.map((call) => call.timeoutMs)).toEqual([300_000, 300_000]);
    expect(new Set(saved.events.map((event) => event.date)).size).toBe(5);
    expect(saved.events.some((event) => event.date === snapshot.endDate && event.type === "return_transport")).toBe(true);
    expect(saved.validationResults.errors).toEqual([]);
    expect(await plans.listPlanVersions(input.tripId)).toHaveLength(1);
    const logs = await fs.readdir(path.join(database.directory, "logs"));
    const records = (await Promise.all(logs.map((file) => fs.readFile(path.join(database.directory, "logs", file), "utf8")))).join("");
    const rows = records.trim().split("\n").map(line => JSON.parse(line)).filter(row => row.tripId === input.tripId);
    expect(rows).toContainEqual(expect.objectContaining({ stage: "plan.normalize", level: "warn", retrying: true, terminationReason: "fallback" }));
    expect(rows).toContainEqual(expect.objectContaining({ stage: "plan.repair", level: "success", actor: "system", terminationReason: "completed" }));
    expect(rows).toContainEqual(expect.objectContaining({ stage: "plan.repair.validate", level: "success", actor: "system" }));
    expect(records).toContain('"stage":"plan.normalize"');
    expect(records).toContain('"eventId":"d3-buffer"');
    expect(records).toContain('"reason":"empty_uncovered_costs_filled_free"');
    expect(saved.events.find((event) => event.id === "d3-buffer")?.generatedCosts?.[0]?.amount).toMatchObject({ minCents: 0, maxCents: 0 });
    expect(saved.costs.find((cost) => cost.linkedEventId === "d3-buffer")).toMatchObject({ unitAmountCents: 0, certainty: "estimated" });
  });

  it.each(["response.failed", "response.incomplete", ""])("does not save partial %s output or start a JSON repair", async (ending) => {
    const { input, text } = await fixture();
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(response(text, ending));
    await expect(generation.generatePlanVersion(input)).rejects.toMatchObject({ name: "PlanGenerationError" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await plans.listPlanVersions(input.tripId)).toHaveLength(0);
  });

  it("cancels the stream without overwriting a plan and releases the generation lock for retry", async () => {
    const { input, text } = await fixture();
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(response(text));
    await generation.generatePlanVersion(input);
    input.expectedPlanVersion = 1;
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(Buffer.from(": heartbeat\n\n")); }, cancel });
    fetcher.mockResolvedValueOnce(new Response(body, { headers: { "content-type": "text/event-stream" } }));
    const controller = new AbortController();
    const pending = generation.generatePlanVersion({ ...input, abortSignal: controller.signal });
    await vi.waitFor(() => expect(body.locked).toBe(true));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(cancel).toHaveBeenCalled();
    expect(await plans.listPlanVersions(input.tripId)).toHaveLength(1);
    fetcher.mockResolvedValueOnce(response(text));
    const retried = await generation.generatePlanVersion(input);
    expect(retried.versionNumber).toBe(2);
    expect(await plans.listPlanVersions(input.tripId)).toHaveLength(2);
  });
});
