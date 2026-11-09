import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "@prisma/client";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { isolatedDatabase } from "./helpers/test-database";
import { emptyRequestSnapshot } from "../lib/trip-request";
import { completeAutoPlanningRequest } from "../lib/trip-auto-planning";
import { persistBudgetPolicy } from "../lib/budget-policy";
import { assertTestDataPath } from "../scripts/test-data-safety.mjs";

const model = vi.hoisted(() => ({ complete: vi.fn() }));
vi.mock("../lib/ai-adapter", () => ({ completeText: model.complete }));
vi.mock("../lib/settings", () => ({ storedAIConfiguration: async () => ({ provider: "openai_compatible", baseUrl: "https://synthetic.invalid/v1", apiKey: "synthetic-only", model: "fixed-response", systemPrompt: "" }) }));
let database: ReturnType<typeof isolatedDatabase>;
let trips: typeof import("../lib/trips");
let requests: typeof import("../lib/trip-request-service");
let extraction: typeof import("../lib/requirement-extraction");
const originalRequest = "我带父母共三人，周六到大同、周一下午四点高铁走，三天两晚";
const response = { ok: true, content: JSON.stringify({ request: { ...emptyRequestSnapshot(), destination: "大同", travelerCount: null } }) };

beforeAll(async () => {
  database = isolatedDatabase("m1-extraction");
  [trips, requests, extraction] = await Promise.all([import("../lib/trips"), import("../lib/trip-request-service"), import("../lib/requirement-extraction")]);
});
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-05T04:00:00Z")); model.complete.mockReset().mockResolvedValue(response); });
afterEach(() => vi.useRealTimers());
afterAll(async () => { await Promise.all([trips?.closeTripStore(), requests?.closeTripRequestStore()]); database?.cleanup(); });

describe("M1 extraction: real services and temporary SQLite, synthetic model", () => {
  it.each([
    ["three-dates", "2026-11-07从西安出发，2026-11-10夜车去敦煌，2026-11-16从张掖返程，共10天", "2026-11-07", "2026-11-16", true],
    ["booking", "下周去深圳玩两天；明天先订车票", "2026-11-09", "2026-11-10", true],
    ["weekday-null", "周六到大同、周一16:00高铁走、三天两晚", "2026-11-07", "2026-11-09", false],
    ["weekday-correct", "周六到大同、周一16:00高铁走、三天两晚", "2026-11-07", "2026-11-09", true],
  ] as const)("persists every request transformation for %s", async (name, text, startDate, endDate, modelDates) => {
    const rawResponse = JSON.stringify({ request: { ...emptyRequestSnapshot(), destination: name === "booking" ? "深圳" : name === "three-dates" ? "敦煌、张掖" : "大同", startDate: modelDates ? startDate : null, endDate: modelDates ? endDate : null, travelerCount: 3 } });
    model.complete.mockResolvedValueOnce({ ok: true, content: rawResponse });
    const trip = await trips.createTrip({ originalRequest: text });
    const extracted = await extraction.extractTripRequest(trip.id, 1);
    const completed = completeAutoPlanningRequest(text, extracted.extractedRequest!, new Date("2026-11-05T04:00:00Z"));
    const saved = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: extracted.requestRevision, request: completed });
    const confirmed = await requests.confirmRequest(trip.id, { expectedRequestRevision: saved.requestRevision });
    const reread = await requests.getTripRequestRecord(trip.id);
    for (const snapshot of [extracted.extractedRequest, completed, saved.extractedRequest, confirmed.confirmedRequest, reread.confirmedRequest]) expect(snapshot).toMatchObject({ startDate, endDate });
    expect(reread.confirmedRequest).toEqual(persistBudgetPolicy(completed));
    if (name.startsWith("weekday")) expect(reread.confirmedRequest?.timeFacts).toEqual(expect.arrayContaining([expect.objectContaining({ date: endDate, time: "16:00", direction: "return" })]));
    if (name === "booking") expect(reread.confirmedRequest?.timeFacts).toEqual(expect.arrayContaining([expect.objectContaining({ date: "2026-11-06", role: "booking" })]));
    const artifactDirectory = process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR;
    if (!artifactDirectory) throw new Error("This service chain must run through the external golden runner.");
    fs.writeFileSync(assertTestDataPath(path.join(artifactDirectory, `request-chain-${name}.json`)), JSON.stringify({ clock: "2026-11-05T04:00:00Z", source: "synthetic model; real request services and temporary SQLite", original: text, rawResponse, responseSha256: createHash("sha256").update(rawResponse).digest("hex"), extracted, completed, saved, confirmed, reread }, null, 2));
  });
  it("drops a valid late response after abort, keeps revision/current state, then retries and rereads facts", async () => {
    const trip = await trips.createTrip({ originalRequest });
    const controller = new AbortController();
    let release!: (value: unknown) => void;
    let entered!: () => void;
    const reached = new Promise<void>((resolve) => { entered = resolve; });
    model.complete.mockImplementationOnce(() => { entered(); return new Promise((resolve) => { release = resolve; }); });
    const pending = extraction.extractTripRequest(trip.id, 1, { signal: controller.signal });
    await reached;
    controller.abort(); release(response);
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(await requests.getTripRequestRecord(trip.id)).toMatchObject({ requestRevision: 1, extractedRequest: null, confirmedRequest: null });
    const retryController = new AbortController();
    const saved = await extraction.extractTripRequest(trip.id, 1, { signal: retryController.signal });
    expect(saved).toMatchObject({ requestRevision: 2, extractedRequest: { startDate: "2026-11-07", endDate: "2026-11-09", travelerCount: 3 } });
    const confirmed = await requests.confirmRequest(trip.id, { expectedRequestRevision: 2 });
    expect(confirmed.confirmedRequest?.timeFacts).toEqual(expect.arrayContaining([expect.objectContaining({ role: "transport_departure", date: "2026-11-09", time: "16:00", direction: "return" })]));
    expect((await requests.getTripRequestRecord(trip.id)).confirmedRequest).toEqual(confirmed.confirmedRequest);
    retryController.abort();
    expect((await requests.getTripRequestRecord(trip.id)).requestRevision).toBe(2);
  });
  it("retains original-request plus revision CAS when the model is late", async () => {
    const trip = await trips.createTrip({ originalRequest });
    let release!: (value: unknown) => void;
    let entered!: () => void;
    const reached = new Promise<void>((resolve) => { entered = resolve; });
    model.complete.mockImplementationOnce(() => { entered(); return new Promise((resolve) => { release = resolve; }); });
    const pending = extraction.extractTripRequest(trip.id, 1);
    await reached;
    await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1, originalRequest: "新原话：景德镇五天" });
    release(response);
    await expect(pending).rejects.toMatchObject({ name: "TripRequestConflictError" });
    expect(await requests.getTripRequestRecord(trip.id)).toMatchObject({ requestRevision: 2, originalRequest: "新原话：景德镇五天", extractedRequest: null });
  });
  it("replaces structured transport facts when the user explicitly corrects the constraint text", async () => {
    const trip = await trips.createTrip({ originalRequest });
    const saved = await extraction.extractTripRequest(trip.id, 1);
    const snapshot = saved.extractedRequest!;
    const updated = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 2, request: {
      ...snapshot, constraints: ["最后一天下午五点高铁返程"], fieldSources: { ...snapshot.fieldSources, constraints: "user_confirmed" },
    } });
    expect(updated.extractedRequest?.timeFacts?.filter((fact) => fact.time)).toMatchObject([{ date: "2026-11-09", time: "17:00", direction: "return" }]);
    expect(updated.extractedRequest?.fieldSources.constraints).toBe("user_confirmed");
  });
  it("rolls back a cancellation after the SQL update but before transaction completion", async () => {
    const trip = await trips.createTrip({ originalRequest });
    const controller = new AbortController();
    const client = (globalThis as typeof globalThis & { serendipityTripRequestPrisma: PrismaClient }).serendipityTripRequestPrisma;
    const transact = client.$transaction.bind(client);
    const cancelDuringTransaction = async <T>(operation: (tx: Prisma.TransactionClient) => Promise<T>) => transact(async (transaction) => {
      const proxy = new Proxy(transaction, { get(target, name) {
        if (name !== "tripRequest") return Reflect.get(target, name);
        return new Proxy(target.tripRequest, { get(delegate, method) {
          if (method !== "updateMany") return Reflect.get(delegate, method);
          return async (args: Prisma.TripRequestUpdateManyArgs) => { const result = await delegate.updateMany(args); controller.abort(); return result; };
        } });
      } });
      return operation(proxy);
    });
    const spy = vi.spyOn(client, "$transaction").mockImplementationOnce(cancelDuringTransaction as PrismaClient["$transaction"]);
    try {
      await expect(extraction.extractTripRequest(trip.id, 1, { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
      expect(await requests.getTripRequestRecord(trip.id)).toMatchObject({ requestRevision: 1, extractedRequest: null, confirmedRequest: null });
    } finally { spy.mockRestore(); }
  });
});
