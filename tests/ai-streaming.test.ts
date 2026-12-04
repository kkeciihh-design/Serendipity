import fs from "node:fs/promises";
import path from "node:path";
import { beforeAll, afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { completeText, testTextConnection } from "../lib/ai-adapter";
import { AI_STREAM_IDLE_TIMEOUT_MS, AI_STREAM_TTFB_TIMEOUT_MS, MAX_AI_TEXT_BYTES, MAX_SSE_BYTES } from "../lib/ai-transport";
import { logAIError, newAIDiagnostics } from "../lib/ai-diagnostics";
import { withPlanningDeadline } from "../lib/planning-deadline";
import { PLANNING_COMPLETION_TIMEOUT_MS, PLANNING_ROUTE_TIMEOUT_MS, PLANNING_REQUEST_TIMEOUT_MS } from "../lib/planning-timeouts";
import { assertTestDataTree, isolatedTestRoot } from "../scripts/test-data-safety.mjs";

let directory: string;
const oldDirectory = process.env.SERENDIPITY_DATA_DIR;
beforeAll(async () => {
  directory = await fs.mkdtemp(path.join(isolatedTestRoot(), "ai-stream-"));
  process.env.SERENDIPITY_DATA_DIR = directory;
});
afterAll(async () => {
  if (oldDirectory === undefined) delete process.env.SERENDIPITY_DATA_DIR; else process.env.SERENDIPITY_DATA_DIR = oldDirectory;
  await fs.rm(assertTestDataTree(directory), { recursive: true, force: true });
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

const input = { provider: "openai-responses" as const, baseUrl: "http://127.0.0.1:9/v1", apiKey: "synthetic-secret", model: "test",
  systemPrompt: "test", userPrompt: "test", timeoutMs: PLANNING_COMPLETION_TIMEOUT_MS };
const event = (type: string, fields = {}) => `event: ${type}\r\ndata: ${JSON.stringify({ type, ...fields })}\r\n\r\n`;
const delta = (text: string) => event("response.output_text.delta", { delta: text, output_index: 0, content_index: 0 });
const done = (text?: string) => event("response.completed", { response: { status: "completed", ...(text === undefined ? {} : { output_text: text }) } });
const answer = '{"events":[{"title":"你好🌸"}]}';

function stream(chunks: (string | Uint8Array)[], options: { open?: boolean; headers?: HeadersInit } = {}) {
  const cancel = vi.fn();
  let controller: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(value) { controller = value; },
    pull(value) { const next = chunks.shift(); if (next !== undefined) value.enqueue(typeof next === "string" ? Buffer.from(next) : next); else if (!options.open) value.close(); },
    cancel,
  });
  return { response: new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8", "x-request-id": "req_test", ...options.headers } }),
    cancel, push: (text: string) => controller.enqueue(Buffer.from(text)) };
}
function mock(response: Response) { return vi.spyOn(globalThis, "fetch").mockResolvedValue(response); }

describe("Responses streaming", () => {
  it("parses byte-by-byte UTF-8, CRLF, comments, multiline data, unknown events and the final snapshot without duplication", async () => {
    const raw = `: heartbeat\r\n\r\n${event("response.created", { response: {} })}${delta(answer)}data: {"type":"response.completed",\r\ndata: "response":{"status":"completed","output_text":${JSON.stringify(answer)}}}\r\n\r\ndata: [DONE]\r\n\r\n`;
    const source = stream([...Buffer.from(raw)].map((byte) => Uint8Array.of(byte)));
    const request = mock(source.response);
    const result = await completeText(input);
    expect(result).toMatchObject({ ok: true, content: answer, diagnostics: { streamed: true, requestId: "req_test", upstreamStatus: 200 } });
    expect(JSON.parse(String(request.mock.calls[0][1]?.body)).stream).toBe(true);
    expect(source.cancel).toHaveBeenCalled();
    expect(result.diagnostics?.ttfbMs).toBeTypeOf("number");
  });

  it.each(["request.extract", "request.repair", "plan.json_repair", "plan.skeleton.json_repair", "plan.day.1.json_repair", "plan.day.12.json_repair"])(
    "allows low reasoning for the explicit stage %s", async stage => {
    const request = mock(stream([done(answer)]).response);
    expect(await completeText({ ...input, model: "gpt-5.1", stage })).toMatchObject({ ok: true });
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toMatchObject({ reasoning: { effort: "low" } });
  });

  it.each([undefined, "", "plan.generate", "plan.repair", "plan.retry", "plan.review", "plan.review.repair",
    "plan.skeleton.generate", "plan.skeleton.retry", "plan.skeleton.validate", "plan.skeleton.repair", "plan.merge", "plan.validate",
    "plan.day.2.generate", "plan.day.2.retry", "plan.day.2.repair", "plan.day.2.validate", "plan.day.2.review",
    "request.repair.validate", "future.repair", "plan.json_repair.extra", "plan.json_repair\n", "request.extract\n",
    "plan.day.0.json_repair", "plan.day.-1.json_repair", "plan.day.01.json_repair", "plan.day.1.5.json_repair",
    "plan.day.1e2.json_repair", "plan.day.１.json_repair", "plan.day.1.json_repair\n", "plan.day.9007199254740992.json_repair"])(
    "keeps default reasoning for non-allowlisted stage %j", async stage => {
    const request = mock(stream([done(answer)]).response);
    expect(await completeText({ ...input, model: "gpt-5.1", stage })).toMatchObject({ ok: true });
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).not.toHaveProperty("reasoning");
  });

  it.each(["test", "gpt-4.1", "claude-sonnet", "tenant/gpt-5.1"])(
    "keeps the existing model-name support guard for %s", async model => {
    const request = mock(stream([done(answer)]).response);
    expect(await completeText({ ...input, model, stage: "plan.day.2.json_repair" })).toMatchObject({ ok: true });
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).not.toHaveProperty("reasoning");
  });

  it.each(["openai-chat-completions", "anthropic-messages"] as const)("does not add Responses reasoning parameters to %s", async provider => {
    const request = mock(Response.json(provider === "anthropic-messages"
      ? { content: [{ text: answer }] } : { choices: [{ message: { content: answer } }] }));
    expect(await completeText({ ...input, provider, model: "gpt-5.1", stage: "plan.json_repair" })).toMatchObject({ ok: true });
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).not.toHaveProperty("reasoning");
  });

  it("strips an unsupported low reasoning parameter and retries a 4xx once", async () => {
    const request = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ error: { message: "Unknown parameter: reasoning" } }, { status: 400 }))
      .mockResolvedValueOnce(stream([done(answer)]).response);
    expect(await completeText({ ...input, model: "o3", stage: "request.extract" })).toMatchObject({ ok: true, content: answer });
    expect(request).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toMatchObject({ reasoning: { effort: "low" } });
    expect(JSON.parse(String(request.mock.calls[1][1]?.body))).not.toHaveProperty("reasoning");
  });

  it("handles interleaved output indexes in canonical order", async () => {
    mock(stream([event("response.output_text.delta", { delta: "B", output_index: 1 }), event("response.output_text.delta", { delta: "A", output_index: 0 }), done("AB")]).response);
    expect(await completeText(input)).toMatchObject({ ok: true, content: "AB" });
  });

  it("accepts a completed snapshot without deltas and finishes without waiting for EOF", async () => {
    const source = stream([done(answer)], { open: true });
    mock(source.response);
    expect(await completeText(input)).toMatchObject({ ok: true, content: answer });
    expect(source.cancel).toHaveBeenCalled();
  });

  it.each([
    ["response.failed", { response: { status: "failed", error: { code: "server_error", message: "failed" } } }, "service"],
    ["response.failed", { response: { status: "failed", error: { code: "upstream_timeout", message: "timed out" } } }, "timeout"],
    ["error", { code: "server_error", message: "failed" }, "service"],
    ["response.incomplete", { response: { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } } }, "invalid_response"],
  ])("rejects %s after valid-looking partial JSON", async (type, fields, category) => {
    mock(stream([delta(answer), event(type as string, fields as object)]).response);
    const result = await completeText(input);
    expect(result).toMatchObject({ ok: false, category });
    if (category === "timeout") expect(result.diagnostics?.timeoutSource).toBe("upstream");
    expect(result).not.toHaveProperty("content");
  });

  it.each(["", "data: [DONE]\n\n", "data: {bad json}\n\n", done("different")])("rejects EOF, DONE-only, malformed events and text mismatches (%s)", async (tail) => {
    mock(stream([delta(answer), tail]).response);
    expect(await completeText(input)).toMatchObject({ ok: false, category: "invalid_response" });
  });

  it("reports a socket error and cancels the reader", async () => {
    const source = new ReadableStream({ start(controller) { controller.enqueue(Buffer.from(delta(answer))); }, pull(controller) { controller.error(new Error("socket closed")); } });
    mock(new Response(source, { headers: { "content-type": "text/event-stream" } }));
    expect(await completeText(input)).toMatchObject({ ok: false, category: "network" });
  });

  it("accepts over 2.4 MiB of transport overhead for a small final answer", async () => {
    const heartbeat = `:${"x".repeat(1024)}\n\n`;
    mock(stream([heartbeat.repeat(2600), delta(answer), done(answer)]).response);
    const result = await completeText(input);
    expect(result).toMatchObject({ ok: true, content: answer });
    expect(result.diagnostics?.rawBytes).toBeGreaterThan(2.4 * 1024 * 1024);
  });

  it("stops a raw stream at 16 MiB and cancels the body", async () => {
    const source = stream([":" + "x".repeat(MAX_SSE_BYTES), done(answer)]);
    mock(source.response);
    expect(await completeText(input)).toMatchObject({ ok: false, category: "service", message: expect.stringContaining("16 MiB") });
    expect(source.cancel).toHaveBeenCalled();
  });

  it("checks content-length before reading and cancels oversized responses", async () => {
    const source = stream([], { open: true, headers: { "content-length": String(MAX_SSE_BYTES + 1) } });
    mock(source.response);
    expect(await completeText(input)).toMatchObject({ ok: false, category: "service" });
    expect(source.cancel).toHaveBeenCalled();
  });

  it.each(["deltas", "snapshot", "json"])("applies the 2 MiB UTF-8 text cap to %s", async (mode) => {
    const text = "旅".repeat(Math.ceil(MAX_AI_TEXT_BYTES / 3));
    mock(mode === "json" ? Response.json({ output_text: text }) : stream([mode === "snapshot" ? done(text) : delta(text)]).response);
    expect(await completeText(input)).toMatchObject({ ok: false, category: "service", message: expect.stringContaining("2 MiB") });
  });
});

describe("idle, total and cancellation budgets", () => {
  it.each([
    ["headers", AI_STREAM_TTFB_TIMEOUT_MS, "ttfb"],
    ["first byte", AI_STREAM_TTFB_TIMEOUT_MS, "ttfb"],
    ["next chunk", AI_STREAM_IDLE_TIMEOUT_MS, "idle"],
  ] as const)("aborts a stalled %s at its phase-specific timeout", async (phase, timeoutMs, timeoutSource) => {
    vi.useFakeTimers();
    const source = stream(phase === "next chunk" ? [": ping\n\n"] : [], { open: true });
    if (phase === "headers") vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {})); else mock(source.response);
    const pending = completeText(input);
    await vi.advanceTimersByTimeAsync(timeoutMs + 1);
    expect(await pending).toMatchObject({ ok: false, category: "timeout", diagnostics: { timeoutSource } });
    if (phase !== "headers") expect(source.cancel).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps the final nonempty text timestamp across heartbeats, empty deltas and a delayed completed snapshot", async () => {
    vi.useFakeTimers();
    const source = stream([], { open: true });
    mock(source.response);
    const pending = completeText(input);
    await vi.advanceTimersByTimeAsync(7);
    source.push(": ping\n\n");
    await vi.advanceTimersByTimeAsync(4);
    source.push(delta("one"));
    await vi.advanceTimersByTimeAsync(20);
    source.push(delta("two"));
    await vi.advanceTimersByTimeAsync(10);
    source.push(delta(""));
    await vi.advanceTimersByTimeAsync(10);
    source.push(done("onetwo"));
    expect(await pending).toMatchObject({ ok: true, diagnostics: { ttfbMs: 7, firstTextMs: 11, lastTextMs: 31, elapsedMs: 51 } });
  });

  it("retains the last partial text timing in the timeout event", async () => {
    vi.useFakeTimers();
    const source = stream([], { open: true });
    mock(source.response);
    const operationId = "timeout_after_text";
    const pending = completeText({ ...input, operationId, idleTimeoutMs: 100 });
    await vi.advanceTimersByTimeAsync(8);
    source.push(delta("one"));
    await vi.advanceTimersByTimeAsync(20);
    source.push(delta("two"));
    await vi.advanceTimersByTimeAsync(101);
    expect(await pending).toMatchObject({ ok: false, category: "timeout", diagnostics: { firstTextMs: 8, lastTextMs: 28, textBytes: 6 } });
    const dir = path.join(directory, "logs");
    const text = (await Promise.all((await fs.readdir(dir)).map(file => fs.readFile(path.join(dir, file), "utf8")))).join("");
    const rows = text.trim().split("\n").map(line => JSON.parse(line));
    expect(rows).toContainEqual(expect.objectContaining({ operationId, level: "error", actor: "system", terminationReason: "timeout",
      timeoutSource: "idle", ttfbMs: 8, firstTextMs: 8, lastTextMs: 28, elapsedMs: 128 }));
  });

  it("resets idle on raw status and reasoning events, not only text deltas", async () => {
    vi.useFakeTimers();
    const source = stream([], { open: true }); mock(source.response);
    const pending = completeText(input);
    await vi.advanceTimersByTimeAsync(60_000);
    source.push(event("response.in_progress", { response: { status: "in_progress" } }));
    await vi.advanceTimersByTimeAsync(80_000);
    source.push(event("response.reasoning_summary_text.delta", { delta: "thinking" }));
    await vi.advanceTimersByTimeAsync(80_000);
    source.push(done(answer));
    expect(await pending).toMatchObject({ ok: true, content: answer, diagnostics: { firstTextMs: 220_000, lastTextMs: 220_000 } });
  });

  it("resets idle on heartbeat bytes while enforcing the 300 second total cap", async () => {
    vi.useFakeTimers();
    const source = stream([], { open: true }); mock(source.response);
    const pending = completeText(input);
    for (let index = 0; index < 5; index++) { await vi.advanceTimersByTimeAsync(50_000); source.push(": ping\n\n"); }
    await vi.advanceTimersByTimeAsync(50_001);
    expect(await pending).toMatchObject({ ok: false, category: "timeout", diagnostics: { timeoutSource: "total" } });
    expect(source.cancel).toHaveBeenCalled();
  });

  it("shares the total budget across stream fallback and does not use idle for non-stream retry", async () => {
    vi.useFakeTimers();
    const request = vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40_000));
      return Response.json({ error: { message: "Unsupported parameter: stream" } }, { status: 400 });
    }).mockImplementation(() => new Promise(() => {}));
    const pending = completeText({ ...input, timeoutMs: 120_000 });
    await vi.advanceTimersByTimeAsync(40_001);
    // Allow the asynchronous error log to finish before advancing the retry.
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    await vi.advanceTimersByTimeAsync(80_000);
    expect(await pending).toMatchObject({ ok: false, category: "timeout", diagnostics: { timeoutSource: "total" } });
  });

  it("cancels an active read, sends no retry and permits the next call", async () => {
    const controller = new AbortController();
    const source = stream([delta("partial")], { open: true });
    const request = mock(source.response);
    const pending = completeText({ ...input, signal: controller.signal });
    await vi.waitFor(() => expect(source.response.body?.locked).toBe(true));
    controller.abort("user cancelled");
    expect(await pending).toMatchObject({ ok: false, category: "aborted" });
    expect(source.cancel).toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce(stream([done(answer)]).response);
    expect(await completeText(input)).toMatchObject({ ok: true, content: answer });
  });

  it("does not dispatch already-cancelled requests", async () => {
    const request = vi.spyOn(globalThis, "fetch");
    expect(await completeText({ ...input, signal: AbortSignal.abort() })).toMatchObject({ ok: false, category: "aborted" });
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps connection tests at 15 seconds and disables their streaming", async () => {
    vi.useFakeTimers();
    const request = vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
    const pending = testTextConnection({ ...input, timeoutMs: undefined, basePrompt: "test" });
    await vi.advanceTimersByTimeAsync(15_001);
    expect(await pending).toMatchObject({ ok: false, category: "timeout" });
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).not.toHaveProperty("stream");
  });

  it("enforces the route deadline and leaves headroom for two calls and the browser", async () => {
    expect(PLANNING_COMPLETION_TIMEOUT_MS).toBe(300_000);
    expect(PLANNING_ROUTE_TIMEOUT_MS).toBeGreaterThan(2 * PLANNING_COMPLETION_TIMEOUT_MS);
    expect(PLANNING_REQUEST_TIMEOUT_MS).toBeGreaterThan(PLANNING_ROUTE_TIMEOUT_MS);
    vi.useFakeTimers();
    const pending = withPlanningDeadline(new AbortController().signal, "plan.route", () => new Promise(() => {}));
    const assertion = expect(pending).rejects.toMatchObject({ timeoutSource: "route_total" });
    await vi.advanceTimersByTimeAsync(PLANNING_ROUTE_TIMEOUT_MS + 1);
    await assertion;
  });
});

describe("safe protocol compatibility and diagnostics", () => {
  it.each([400, 422])("retries an explicit HTTP %i stream rejection only once", async (status) => {
    const request = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ error: { message: "Unsupported parameter: stream" } }, { status }))
      .mockResolvedValueOnce(Response.json({ output_text: answer }));
    expect(await completeText(input)).toMatchObject({ ok: true, content: answer, diagnostics: { attempt: 2, streamed: false } });
    expect(JSON.parse(String(request.mock.calls[1][1]?.body))).not.toHaveProperty("stream");
  });

  it.each([400, 401, 403, 408, 429, 500, 504])("does not retry an unrelated HTTP %i failure", async (status) => {
    const request = mock(Response.json({ error: { message: "service unavailable" } }, { status }));
    expect(await completeText(input)).toMatchObject({ ok: false });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("accepts ordinary JSON from a stream-ignoring gateway without resending", async () => {
    const request = mock(Response.json({ output_text: answer }));
    expect(await completeText(input)).toMatchObject({ ok: true, content: answer, diagnostics: { streamed: false } });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each(["stream is supported; unsupported model", "unsupported model for stream requests"])("does not interpret unrelated parameter prose as stream rejection: %s", async (message) => {
    const request = mock(Response.json({ error: { message } }, { status: 400 }));
    expect(await completeText(input)).toMatchObject({ ok: false });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("classifies a native upstream headers timeout and records its nested cause", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed", { cause: Object.assign(new Error("Headers Timeout Error"), { code: "UND_ERR_HEADERS_TIMEOUT" }) }));
    expect(await completeText(input)).toMatchObject({ ok: false, category: "timeout", diagnostics: { timeoutSource: "upstream" } });
  });

  it.each(["openai-chat-completions", "anthropic-messages"] as const)("does not add stream to %s", async (provider) => {
    const request = mock(Response.json(provider === "anthropic-messages" ? { content: [{ text: answer }] } : { choices: [{ message: { content: answer } }] }));
    expect(await completeText({ ...input, provider })).toMatchObject({ ok: true, content: answer });
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).not.toHaveProperty("stream");
  });

  it("writes correlation, timings and error causes without persisting private error prose", async () => {
    const diagnostics = newAIDiagnostics("plan.generate", "operation_test");
    Object.assign(diagnostics, { elapsedMs: 140, ttfbMs: 20, upstreamStatus: 502, requestId: "req_test", timeoutSource: "upstream" });
    await logAIError(diagnostics, Object.assign(new Error("Bearer secret-token; https://private.invalid?key=secret; traveller details"),
      { code: "UND_ERR_SOCKET", cause: new Error("address and private prompt") }), "network");
    const files = await fs.readdir(path.join(directory, "logs"));
    const text = (await Promise.all(files.map((file) => fs.readFile(path.join(directory, "logs", file), "utf8")))).join("");
    const entry = text.trim().split("\n").map((line) => JSON.parse(line)).find((item) => item.operationId === "operation_test");
    expect(entry).toMatchObject({ stage: "plan.generate", elapsedMs: 140, ttfbMs: 20, upstreamStatus: 502, requestId: "req_test", timeoutSource: "upstream",
      error: { name: "Error", code: "UND_ERR_SOCKET", cause: { name: "Error" } } });
    expect(text).not.toMatch(/secret-token|private\.invalid|traveller details|private prompt/);
  });

  it("serializes only approved metadata and scrubs echoed secrets on success and console fallback", async () => {
    const model = "tenant/" + input.apiKey;
    const logs = async () => {
      const files = await fs.readdir(path.join(directory, "logs"));
      expect(files.every(file => /^runtime-events-\d{4}-\d{2}-\d{2}\.jsonl$/.test(file))).toBe(true);
      return (await Promise.all(files.map(file => fs.readFile(path.join(directory, "logs", file), "utf8")))).join("");
    };
    const run = async () => {
      mock(new Response(JSON.stringify({ output_text: "private model output" }), { headers: { "x-request-id": input.apiKey } }));
      return completeText({ ...input, model, userPrompt: "private prompt", operationId: "success_scrubbing" });
    };
    expect(await run()).toMatchObject({ ok: true });
    const text = await logs();
    const entry = text.trim().split("\n").map(line => JSON.parse(line)).find(row => row.operationId === "success_scrubbing" && row.level === "success");
    expect(entry).toMatchObject({ level: "success", actor: "system", provider: input.provider, model: "tenant/[REDACTED]", requestId: "[REDACTED]",
      traceId: expect.any(String), lastTextMs: expect.any(Number), terminationReason: "completed" });
    expect(text).not.toContain(input.apiKey);
    expect(text).not.toMatch(/private model output|private prompt/);
    const unavailable = path.join(directory, "not-a-directory");
    await fs.writeFile(unavailable, "");
    const fallback = vi.spyOn(console, "error").mockImplementation(() => {});
    process.env.SERENDIPITY_DATA_DIR = unavailable;
    try { expect(await run()).toMatchObject({ ok: true }); }
    finally { process.env.SERENDIPITY_DATA_DIR = directory; }
    const output = JSON.stringify(fallback.mock.calls);
    expect(output).toContain("success_scrubbing");
    expect(output).not.toContain(input.apiKey);
    expect(output).not.toMatch(/private model output|private prompt/);
  });

  it("redacts keys even if the gateway echoes them into metadata instead of prose", async () => {
    mock(new Response(event("response.failed", { response: { error: { code: "private-output-as-error-code", message: "private-output-as-message" } } }),
      { headers: { "content-type": "text/event-stream", "x-request-id": input.apiKey } }));
    expect(await completeText(input)).toMatchObject({ ok: false, category: "service" });
    const files = await fs.readdir(path.join(directory, "logs"));
    const text = (await Promise.all(files.map((file) => fs.readFile(path.join(directory, "logs", file), "utf8")))).join("");
    expect(text).not.toContain(input.apiKey);
    expect(text).toContain("[REDACTED]");
    expect(text).not.toContain("private-output-as-");
  });
});
