import { elapsedSince, type AIDiagnostics, type AITimeoutSource } from "./ai-diagnostics";

export const AI_STREAM_TTFB_TIMEOUT_MS = 150_000;
export const AI_STREAM_IDLE_TIMEOUT_MS = 90_000;
export const MAX_SSE_BYTES = 16 * 1024 * 1024;
export const MAX_AI_TEXT_BYTES = 2 * 1024 * 1024;
export const MAX_AI_JSON_BYTES = 4 * 1024 * 1024;

export class AITransportError extends Error {
  constructor(public code: string, message: string,
    public category: "timeout" | "invalid_response" | "service" | "network" = "invalid_response",
    public timeoutSource: AITimeoutSource = null, options?: ErrorOptions) {
    super(message, options);
    this.name = category === "timeout" ? "TimeoutError" : "AITransportError";
  }
}

export function createAIRequestScope(timeoutMs: number, parent?: AbortSignal, idleMs = AI_STREAM_IDLE_TIMEOUT_MS, timeoutSource: "total" | "route_total" = "total", ttfbMs = AI_STREAM_TTFB_TIMEOUT_MS) {
  const controller = new AbortController();
  const signal = parent ? AbortSignal.any([controller.signal, parent]) : controller.signal;
  const total = setTimeout(() => controller.abort(new AITransportError(`${timeoutSource}_timeout`, "AI 请求超过总超时预算。", "timeout", timeoutSource)), timeoutMs);
  let firstByte: ReturnType<typeof setTimeout> | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  function stopIdle() { clearTimeout(firstByte); firstByte = undefined; clearTimeout(idle); idle = undefined; }
  function startStream() {
    stopIdle();
    firstByte = setTimeout(() => controller.abort(new AITransportError("ttfb_timeout", `AI 流等待首字节超过 ${ttfbMs / 1000} 秒，未收到数据。`, "timeout", "ttfb")), ttfbMs);
  }
  function touch() {
    clearTimeout(firstByte); firstByte = undefined;
    clearTimeout(idle);
    idle = setTimeout(() => controller.abort(new AITransportError("idle_timeout", "AI 流超过空闲超时预算，未收到新数据。", "timeout", "idle")), idleMs);
  }
  // Race explicitly: custom transports and mocked readers may ignore AbortSignal.
  async function run<T>(task: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    let abort: () => void = () => {};
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
    });
    try { return await Promise.race([task(), cancelled]); }
    finally { signal.removeEventListener("abort", abort); }
  }
  return { signal, run, touch, startStream, stopIdle, dispose() { clearTimeout(total); stopIdle(); } };
}
export type AIRequestScope = ReturnType<typeof createAIRequestScope>;

export function upstreamFailure(payload: unknown): AITransportError {
  const record = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  const error = record.error && typeof record.error === "object" ? record.error as Record<string, unknown> : record;
  const code = typeof error.code === "string" ? error.code : "upstream_error";
  const message = typeof error.message === "string" ? error.message : "Upstream response failed";
  const timeout = /timeout|timed[ _-]?out/i.test(`${code} ${message}`);
  // Use upstream prose and codes only to classify the error, never as log identifiers.
  return new AITransportError("upstream_error", "AI 上游服务生成失败。", timeout ? "timeout" : "service", timeout ? "upstream" : null,
    { cause: new Error(message) });
}

export function assertResponsesStatus(payload: unknown) {
  const record = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  if (record.status === "failed" || record.error) throw upstreamFailure(record);
  if (record.status === "incomplete") throw new AITransportError("response_incomplete", "AI 输出被模型或网关的长度上限截断，未保存不完整结果。", "invalid_response", null,
    { cause: record.incomplete_details });
  if (record.status === "cancelled" || record.status === "in_progress" || record.status === "queued") {
    throw new AITransportError("response_not_completed", "AI 响应尚未完整结束，未保存部分结果。");
  }
}

export function assertTextSize(text: string) {
  if (Buffer.byteLength(text, "utf8") > MAX_AI_TEXT_BYTES) {
    throw new AITransportError("text_too_large", "AI 组装文本超过 2 MiB，已终止本次请求。", "service");
  }
}

// Parse each SSE event as it arrives. Only the current event and final text
// remain in memory; the raw transport and assembled text have distinct caps.
class ResponsesParser {
  private buffer = "";
  private data: string[] = [];
  private event = "";
  private parts = new Map<string, { output: number; content: number; text: string }>();
  private textBytes = 0;
  completedText: string | undefined;
  constructor(private extractText: (payload: unknown) => string, private onText: (textBytes: number) => void) {}

  private dispatch() {
    const data = this.data.join("\n");
    const event = this.event;
    this.data = []; this.event = "";
    if (!data || data === "[DONE]") return;
    let payload: Record<string, unknown>;
    try { payload = JSON.parse(data); }
    catch (cause) { throw new AITransportError("invalid_sse_json", "AI 流事件不是有效 JSON。", "invalid_response", null, { cause }); }
    if (!payload || typeof payload !== "object") throw new AITransportError("invalid_sse_event", "AI 流事件格式错误。");
    const type = typeof payload.type === "string" ? payload.type : event;
    if (type === "response.failed" || type === "error") throw upstreamFailure(payload.response ?? payload);
    if (type === "response.incomplete") {
      throw new AITransportError("response_incomplete", "AI 输出被模型或网关的长度上限截断，未保存不完整结果。", "invalid_response", null,
        { cause: payload.response });
    }
    if (type === "response.output_text.delta") {
      if (typeof payload.delta !== "string") throw new AITransportError("invalid_text_delta", "AI 文本增量格式错误。");
      this.textBytes += Buffer.byteLength(payload.delta, "utf8");
      if (this.textBytes > MAX_AI_TEXT_BYTES) throw new AITransportError("text_too_large", "AI 组装文本超过 2 MiB，已终止本次请求。", "service");
      if (payload.delta) this.onText(this.textBytes);
      const output = typeof payload.output_index === "number" ? payload.output_index : 0;
      const content = typeof payload.content_index === "number" ? payload.content_index : 0;
      const key = `${output}:${content}`;
      const part = this.parts.get(key) ?? { output, content, text: "" };
      part.text += payload.delta;
      this.parts.set(key, part);
    }
    if (type === "response.completed") {
      if (!payload.response || typeof payload.response !== "object") throw new AITransportError("invalid_completion_event", "AI 完成事件缺少 response。");
      assertResponsesStatus(payload.response);
      const final = this.extractText(payload.response);
      assertTextSize(final);
      const assembled = [...this.parts.values()].sort((a, b) => a.output - b.output || a.content - b.content).map((part) => part.text).join("");
      if (final && assembled && final !== assembled) throw new AITransportError("stream_text_mismatch", "AI 流文本与最终响应不一致，未保存部分结果。");
      this.completedText = final || assembled;
      if (final && !assembled) this.onText(Buffer.byteLength(final, "utf8"));
    }
  }

  push(text: string, eof = false) {
    this.buffer += text;
    while (this.completedText === undefined) {
      const index = this.buffer.search(/[\r\n]/);
      if (index < 0 || (!eof && index === this.buffer.length - 1 && this.buffer[index] === "\r")) break;
      const line = this.buffer.slice(0, index);
      const ending = this.buffer[index] === "\r" && this.buffer[index + 1] === "\n" ? 2 : 1;
      this.buffer = this.buffer.slice(index + ending);
      this.line(line);
    }
    if (eof && this.completedText === undefined) {
      if (this.buffer) this.line(this.buffer);
      this.buffer = "";
      this.dispatch();
    }
  }

  private line(line: string) {
    if (!line) { this.dispatch(); return; }
    if (line.startsWith(":")) return;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "data") this.data.push(value);
    if (field === "event") this.event = value;
  }
}

export async function readAIResponse(response: Response, scope: AIRequestScope, diagnostics: AIDiagnostics,
  startedAt: number, sse: boolean, extractText: (payload: unknown) => string, jsonLimit = MAX_AI_JSON_BYTES) {
  const maxBytes = sse ? MAX_SSE_BYTES : jsonLimit;
  diagnostics.streamed = sse;
  const tooLarge = () => new AITransportError("transport_too_large", `AI 响应传输超过 ${sse ? "16" : String(jsonLimit / 1024 / 1024)} MiB，已终止本次请求。`, "service");
  if (Number(response.headers.get("content-length") ?? 0) > maxBytes) {
    void response.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!response.body) throw new AITransportError("empty_body", "AI 服务没有返回响应内容。");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let lastChunkMs: number | null = null;
  const parser = sse ? new ResponsesParser(extractText, textBytes => {
    diagnostics.textBytes = textBytes;
    diagnostics.lastTextMs = lastChunkMs;
    diagnostics.firstTextMs ??= diagnostics.lastTextMs;
  }) : null;
  let text = "";
  try {
    while (true) {
      const { done, value } = await scope.run(() => reader.read());
      if (done) {
        const tail = decoder.decode();
        if (!parser) return { content: text + tail, lastChunkMs };
        parser.push(tail, true);
        if (parser.completedText !== undefined) return { content: parser.completedText, lastChunkMs };
        throw new AITransportError("stream_interrupted", "AI 流意外中断，未收到完整完成事件，请重试。");
      }
      if (!value?.byteLength) continue;
      lastChunkMs = elapsedSince(startedAt);
      diagnostics.ttfbMs ??= lastChunkMs;
      diagnostics.rawBytes += value.byteLength;
      if (sse) scope.touch();
      if (diagnostics.rawBytes > maxBytes) throw tooLarge();
      const chunk = decoder.decode(value, { stream: true });
      if (!parser) { text += chunk; continue; }
      parser.push(chunk);
      if (parser.completedText !== undefined) return { content: parser.completedText, lastChunkMs };
    }
  } finally {
    // Do not await a hostile stream's cancel implementation indefinitely.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
