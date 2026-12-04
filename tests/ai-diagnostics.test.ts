import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lastFailureReason, logAIError, logRuntimeEvent, newAIDiagnostics, recordCompletion, runWithDiagnosticSpan,
  startRuntimeOperation, stepDiagnostics, updateOperation, type DiagnosticSpanFields } from "../lib/ai-diagnostics";
import { assertTestDataTree, isolatedTestRoot } from "../scripts/test-data-safety.mjs";

let directory: string;
beforeEach(async () => {
  const root = isolatedTestRoot();
  await fs.mkdir(root, { recursive: true });
  directory = await fs.mkdtemp(path.join(root, "diagnostic-spans-"));
  vi.stubEnv("SERENDIPITY_DATA_DIR", directory);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(assertTestDataTree(directory), { recursive: true, force: true });
});
async function readLogs() {
  const logDirectory = path.join(directory, "logs");
  const text = (await Promise.all((await fs.readdir(logDirectory)).map(file => fs.readFile(path.join(logDirectory, file), "utf8")))).join("");
  return { text, rows: text.trim().split("\n").map(line => JSON.parse(line)) };
}

describe("isolated diagnostic spans", () => {
  it("keeps interleaved day timings, models and failures separate under the same operation", async () => {
    const correlation = { traceId: "trace-concurrent", operationId: "operation-concurrent" };
    const metadata = { tripId: "trip-concurrent", requestRevision: 7, targetPlanVersion: 3, savedPlanVersion: 2, frontendAttempt: 4 };
    const days = [
      { dayNumber: 1, dayAttempt: 2, elapsedMs: 111, provider: "openai-responses", model: "model-one", requestId: "request-one" },
      { dayNumber: 2, dayAttempt: 1, elapsedMs: 222, provider: "anthropic-messages", model: "model-two", requestId: "request-two" },
    ];
    let arrived = 0;
    let release!: () => void;
    const bothRecorded = new Promise<void>(resolve => { release = resolve; });
    await startRuntimeOperation(async () => {
      updateOperation(metadata);
      await Promise.all(days.map(day => runWithDiagnosticSpan(async () => {
        updateOperation({ provider: day.provider, model: day.model });
        const completion = { ...newAIDiagnostics(`plan.day.${day.dayNumber}.generate`), elapsedMs: day.elapsedMs,
          lastTextMs: day.elapsedMs - 10, requestId: day.requestId };
        recordCompletion(completion);
        // Neither task can log until both have mutated their own context.
        if (++arrived === 2) release();
        await bothRecorded;
        if (day.dayNumber === 1) {
          await logAIError(completion, Object.assign(new Error("private model failure"), { name: "TimeoutError" }), "timeout");
        } else {
          await logRuntimeEvent(completion, "success");
        }
        expect(lastFailureReason()).toBe(day.dayNumber === 1 ? "timeout" : undefined);
        await logRuntimeEvent(stepDiagnostics(`plan.day.${day.dayNumber}.validate`, Date.now()), "success");
      }, { dayNumber: day.dayNumber, dayAttempt: day.dayAttempt })));

      expect(lastFailureReason()).toBeUndefined();
      await logRuntimeEvent(stepDiagnostics("plan.merge", Date.now()), "success");
      await runWithDiagnosticSpan(() => logRuntimeEvent(stepDiagnostics("plan.validate", Date.now()), "success"));
    }, correlation);

    const { rows, text } = await readLogs();
    expect(rows).toHaveLength(6);
    for (const row of rows) expect(row).toMatchObject({ ...correlation, ...metadata });
    const spanIds = days.map(day => {
      const childRows = rows.filter(row => row.dayNumber === day.dayNumber);
      expect(childRows).toHaveLength(2);
      for (const row of childRows) expect(row).toMatchObject({ spanId: expect.stringMatching(/^[\da-f-]{36}$/i),
        dayAttempt: day.dayAttempt, provider: day.provider, model: day.model });
      expect(new Set(childRows.map(row => row.spanId)).size).toBe(1);
      expect(childRows.find(row => row.stage.endsWith(".generate"))).toMatchObject({ elapsedMs: day.elapsedMs,
        requestId: day.requestId, lastTextMs: day.elapsedMs - 10,
        level: day.dayNumber === 1 ? "error" : "info", terminationReason: day.dayNumber === 1 ? "timeout" : "response_received" });
      expect(childRows.find(row => row.stage.endsWith(".validate"))).toMatchObject({ completionElapsedMs: null, lastTextMs: null, ttfbMs: null, requestId: null });
      return childRows[0].spanId;
    });
    expect(new Set(spanIds).size).toBe(2);
    for (const stage of ["plan.merge", "plan.validate"]) {
      expect(rows.find(row => row.stage === stage)).toMatchObject({ dayNumber: null, dayAttempt: null, provider: null, model: null,
        completionElapsedMs: null, lastTextMs: null, ttfbMs: null, requestId: null, terminationReason: "completed" });
    }
    expect(text).not.toContain("private model failure");
    expect(rows.filter(row => row.dayNumber === 2).every(row => row.error === undefined)).toBe(true);
  });

  it("starts nested code-only spans clean and restores the parent after async rejection", async () => {
    await startRuntimeOperation(async () => {
      updateOperation({ tripId: "parent-trip", provider: "openai-responses", model: "parent-model", savedPlanVersion: 1 });
      recordCompletion({ ...newAIDiagnostics("plan.generate"), elapsedMs: 999, lastTextMs: 900 });
      await logAIError(stepDiagnostics("plan.generate", Date.now()), Object.assign(new Error("parent timeout"), { name: "TimeoutError" }), "timeout");
      const error = new Error("child failed");
      await expect(runWithDiagnosticSpan(async () => {
        expect(lastFailureReason()).toBeUndefined();
        expect(stepDiagnostics("plan.day.3.generate", Date.now())).toMatchObject({ completionElapsedMs: undefined, lastTextMs: null });
        updateOperation({ provider: "anthropic-messages", model: "child-model", savedPlanVersion: 8 });
        recordCompletion({ ...newAIDiagnostics("plan.day.3.generate"), elapsedMs: 333 });
        const outerSpan = newAIDiagnostics().spanId;
        await runWithDiagnosticSpan(async () => {
          expect(newAIDiagnostics()).toMatchObject({ dayNumber: 3, dayAttempt: 2 });
          expect(newAIDiagnostics().spanId).not.toBe(outerSpan);
          await logRuntimeEvent(stepDiagnostics("plan.merge", Date.now()), "success");
        });
        await logAIError(stepDiagnostics("plan.day.3.generate", Date.now()), error, "service");
        throw error;
      }, { dayNumber: 3, dayAttempt: 2 })).rejects.toBe(error);
      expect(lastFailureReason()).toBe("timeout");
      expect(stepDiagnostics("parent.after", Date.now())).toMatchObject({ spanId: undefined, completionElapsedMs: 999, lastTextMs: 900 });
      await logRuntimeEvent(stepDiagnostics("parent.after", Date.now()), "success");
    }, {});
    const { rows } = await readLogs();
    expect(rows.find(row => row.stage === "plan.merge")).toMatchObject({ model: null, provider: null, completionElapsedMs: null, lastTextMs: null });
    expect(rows.find(row => row.stage === "parent.after")).toMatchObject({ model: "parent-model", provider: "openai-responses", savedPlanVersion: 1 });
  });

  it("allowlists span observations and inherits secret scrubbing without serializing content", async () => {
    await startRuntimeOperation(async () => {
      updateOperation({ tripId: "real-trip" }, "parent-key");
      const untrustedFields = { dayNumber: 2, dayAttempt: 1, spanId: "caller-controlled", traceId: "fake-trace", tripId: "fake-trip",
        prompt: "private-prompt", skeleton: "private-skeleton", output: "private-output", apiKey: "private-credential" };
      await runWithDiagnosticSpan(async () => {
        updateOperation({ model: "parent-key/child-key" }, "child-key");
        await logAIError({ ...newAIDiagnostics("plan.day.2.generate"), ...{ output: "private-output" } },
          new Error("private-prompt private-skeleton private-output private-credential parent-key child-key"), "service");
      }, untrustedFields);
    }, { traceId: "real-trace", operationId: "real-operation" });
    const { text, rows } = await readLogs();
    expect(rows[0]).toMatchObject({ traceId: "real-trace", operationId: "real-operation", tripId: "real-trip", dayNumber: 2, dayAttempt: 1,
      model: "[REDACTED]/[REDACTED]", spanId: expect.stringMatching(/^[\da-f-]{36}$/i) });
    expect(text).not.toMatch(/private-|parent-key|child-key|fake-|caller-controlled|"prompt"|"skeleton"|"output"|"apiKey"/);
  });

  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "private-content"])(
    "drops invalid numeric span observations %s", async value => {
      await runWithDiagnosticSpan(() => logRuntimeEvent(newAIDiagnostics("plan.merge"), "success"),
        { dayNumber: value, dayAttempt: value } as DiagnosticSpanFields);
      const { rows, text } = await readLogs();
      expect(rows[0]).toMatchObject({ spanId: expect.any(String), traceId: expect.any(String), operationId: expect.any(String), dayNumber: null, dayAttempt: null });
      expect(text).not.toContain("private-content");
    });

  it("preserves synchronous return and throw behavior without leaving a span active", () => {
    expect(runWithDiagnosticSpan(() => 42)).toBe(42);
    const error = new Error("synchronous failure");
    expect(() => runWithDiagnosticSpan(() => { throw error; })).toThrow(error);
    expect(newAIDiagnostics().spanId).toBeUndefined();
  });
});
