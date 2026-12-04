import { isLoopbackHost } from "./request-security";
import { randomUUID } from "node:crypto";
import { asModelRecord, stripModelReasoning } from "./ai-normalizer";
import { elapsedSince, logAIError, logRuntimeEvent, newAIDiagnostics, recordCompletion, updateOperation, withRuntimeOperation, type AIDiagnostics } from "./ai-diagnostics";
import { AITransportError, assertResponsesStatus, assertTextSize, createAIRequestScope, readAIResponse, upstreamFailure, type AIRequestScope } from "./ai-transport";

export type AIConnectionTestResult =
  | {
      ok: true;
      responsePreview: string;
      challenge: string;
    }
  | {
      ok: false;
      category:
        | "invalid_url"
        | "auth"
        | "model"
        | "rate_limit"
        | "timeout"
        | "network"
        | "service"
        | "invalid_response";
      message: string;
    };

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;

export type AIModelListResult =
  | { ok: true; models: string[] }
  | { ok: false; message: string };

export type AIProvider =
  | "openai-chat-completions"
  | "openai-responses"
  | "anthropic-messages";

function normalizeBaseUrl(baseUrl: string) {
  return baseUrl.trim().replace(/\/+$/, "");
}

function endpointUrl(baseUrl: string, provider: AIProvider) {
  const normalized = normalizeBaseUrl(baseUrl);
  switch (provider) {
    case "openai-chat-completions":
      return normalized.endsWith("/chat/completions")
        ? normalized
        : `${normalized}/chat/completions`;
    case "openai-responses":
      return normalized.endsWith("/responses")
        ? normalized
        : `${normalized}/responses`;
    case "anthropic-messages":
      return normalized.endsWith("/messages")
        ? normalized
        : `${normalized}/messages`;
  }
}

function modelsUrl(baseUrl: string) {
  return `${normalizeBaseUrl(baseUrl)}/models`;
}

function providerHeaders(
  provider: AIProvider,
  apiKey: string,
): Record<string, string> {
  if (provider === "anthropic-messages") {
    return {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    };
  }

  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${apiKey}`,
  };
}

function createConnectionChallenge() {
  return `SRD-${randomUUID().slice(0, 8)}`;
}

function parseModels(payload: unknown) {
  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data)) {
    return [];
  }

  return data
    .map((item) => (item as { id?: unknown }).id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);
}

function visibleText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => {
    if (typeof part === "string") return part;
    const block = asModelRecord(part);
    if (block.type && !["text", "output_text"].includes(String(block.type))) return "";
    return typeof block.text === "string" ? block.text
      : typeof asModelRecord(block.text).value === "string" ? String(asModelRecord(block.text).value) : "";
  }).join("");
}

export function textFromResponse(payload: unknown, provider: AIProvider) {
  const response = asModelRecord(payload);
  if (provider === "openai-chat-completions") {
    const choices = response.choices;
    const message = Array.isArray(choices)
      ? asModelRecord(asModelRecord(choices[0]).message) : {};
    const content = visibleText(message.content);
    if (content.trim()) return content;
    if (message.parsed && typeof message.parsed === "object") return JSON.stringify(message.parsed);
    return Array.isArray(choices) ? visibleText(asModelRecord(choices[0]).text) : "";
  }

  if (provider === "openai-responses") {
    const direct = response.output_text;
    if (typeof direct === "string" && direct.trim()) {
      return direct;
    }

    const output = response.output;
    if (!Array.isArray(output)) {
      return "";
    }

    return output.map((item) => {
      const block = asModelRecord(item);
      if (block.type && !["message", "output_text", "text"].includes(String(block.type))) return "";
      return visibleText(block.content) || visibleText([block]);
    }).join("");
  }

  return visibleText(response.content);
}

function responseWasTruncated(payload: unknown, provider: AIProvider) {
  const response = asModelRecord(payload);
  if (provider === "anthropic-messages") return response.stop_reason === "max_tokens";
  if (provider === "openai-responses") return response.status === "incomplete" || asModelRecord(response.incomplete_details).reason === "max_output_tokens";
  return Array.isArray(response.choices) && asModelRecord(response.choices[0]).finish_reason === "length";
}

const lowReasoningStages = new Set(["request.extract", "request.repair", "plan.json_repair", "plan.skeleton.json_repair"]);
function allowsLowReasoning(stage: string | undefined) {
  if (!stage) return false;
  if (lowReasoningStages.has(stage)) return true;
  // Only pure JSON repair is eligible. Business repairs/retries keep the default.
  const day = stage.match(/^plan\.day\.([1-9]\d*)\.json_repair$/);
  return !!day && day[0] === stage && Number.isSafeInteger(Number(day[1]));
}

function completionBody(input: { provider: AIProvider; model: string; systemPrompt: string; userPrompt: string; stage?: string }, maxTokens: number): Record<string, unknown> {
  if (input.provider === "anthropic-messages") return {
    model: input.model, system: input.systemPrompt, max_tokens: maxTokens,
    messages: [{ role: "user", content: input.userPrompt }],
  };
  if (input.provider === "openai-responses") {
    const reasoningModel = /^(?:o[1-9](?:-|$)|gpt-(?:[5-9]|[1-9]\d)(?:[.-]|$))/i.test(input.model);
    return {
      model: input.model, instructions: input.systemPrompt, input: input.userPrompt,
      max_output_tokens: maxTokens,
      ...(reasoningModel && allowsLowReasoning(input.stage) ? { reasoning: { effort: "low" } } : {}),
    };
  }
  return {
    model: input.model,
    messages: [{ role: "system", content: input.systemPrompt }, { role: "user", content: input.userPrompt }],
    // Reasoning models reject legacy max_tokens and temperature=0. Keep the
    // request minimal; JSON is normalized locally instead of strict API formats.
    [/^(?:o[1-9](?:-|$)|gpt-(?:[5-9]|[1-9]\d)(?:[.-]|$))/i.test(input.model) ? "max_completion_tokens" : "max_tokens"]: maxTokens,
  };
}

async function requestCompletion(url: URL, provider: AIProvider, apiKey: string, body: Record<string, unknown>,
  scope: AIRequestScope, diagnostics: AIDiagnostics, startedAt: number, stream = false, jsonLimit?: number) {
  if (stream && provider === "openai-responses") body = { ...body, stream: true };
  let streamFallback = false;
  let reasoningFallback = false;
  let parameterRetries = 0;
  for (let attempt = 0; ; attempt += 1) {
    const attemptStartedAt = Date.now();
    diagnostics.attempt = attempt + 1;
    diagnostics.streamed = false;
    diagnostics.rawBytes = 0;
    diagnostics.textBytes = 0;
    diagnostics.ttfbMs = null;
    diagnostics.firstTextMs = null;
    diagnostics.lastTextMs = null;
    diagnostics.headersMs = null;
    diagnostics.upstreamStatus = null;
    diagnostics.requestId = null;
    if (body.stream === true) scope.startStream(); else scope.stopIdle();
    const response = await scope.run(() => fetch(url, { method: "POST", headers: providerHeaders(provider, apiKey),
      body: JSON.stringify(body), signal: scope.signal, cache: "no-store", redirect: "error" }));
    diagnostics.headersMs = elapsedSince(startedAt);
    diagnostics.upstreamStatus = response.status;
    diagnostics.requestId = response.headers.get("x-request-id") ?? response.headers.get("request-id") ?? response.headers.get("x-amzn-requestid");
    const sse = provider === "openai-responses" && response.ok && /^text\/event-stream(?:;|$)/i.test(response.headers.get("content-type") ?? "");
    if (!sse) scope.stopIdle();
    const { content, lastChunkMs } = await readAIResponse(response, scope, diagnostics, startedAt, sse, (value) => textFromResponse(value, provider), jsonLimit);
    scope.stopIdle();
    const responseText = sse ? JSON.stringify({ status: "completed", output_text: content }) : content;
    if (!reasoningFallback && response.status >= 400 && response.status < 500 && "reasoning" in body
      && /reasoning(?:\.effort|_effort)?/i.test(responseText)
      && /unsupported|not[ _-]?supported|not[ _-]?allowed|unrecognized|unknown[ _-]?parameter|invalid[ _-]?(?:parameter|request)|extra[ _-]?inputs?/i.test(responseText)) {
      await logAIError({ ...diagnostics, elapsedMs: elapsedSince(attemptStartedAt) }, new AITransportError("reasoning_parameter_unsupported", "Upstream rejected reasoning parameter", "service"), "service", true, [apiKey]);
      body = { ...body }; delete body.reasoning;
      reasoningFallback = true;
      continue;
    }
    // Retry only a clear stream parameter rejection. Authentication, rate
    // limiting, 5xx and ambiguous errors must never trigger a second generation.
    if (body.stream === true && !streamFallback && streamParameterRejected(response.status, responseText)) {
      await logAIError({ ...diagnostics, elapsedMs: elapsedSince(attemptStartedAt) }, new AITransportError("stream_unsupported", "Upstream rejected stream parameter", "service"), "service", true, [apiKey]);
      body = { ...body }; delete body.stream;
      streamFallback = true;
      continue;
    }
    if (response.status === 400 && parameterRetries < 2) {
      // Compatible gateways differ on the standard token-limit parameter.
      // Retry only an explicit parameter rejection, not arbitrary service errors.
      const key = "max_output_tokens" in body ? "max_output_tokens" : "max_completion_tokens" in body ? "max_completion_tokens" : "max_tokens";
      if (provider === "openai-chat-completions" && responseText.includes(key) && /unsupported|not.support|not.allowed|unrecognized|unknown.parameter/i.test(responseText)) {
        const alternate = key === "max_tokens" ? "max_completion_tokens" : "max_tokens";
        body = { ...body, [alternate]: body[key] };
        delete body[key];
        parameterRetries += 1;
        await logAIError({ ...diagnostics, elapsedMs: elapsedSince(attemptStartedAt) }, new AITransportError("token_parameter_unsupported", "Upstream rejected token parameter", "service"), "service", true, [apiKey]);
        continue;
      }
      const bound = responseText.match(/(?:at most|up to|less than or equal to|no more than|maximum(?: allowed)?(?: value)?(?: is| of|:)?|<=)\s*(\d[\d,]*)/i)
        ?? responseText.match(/between\s*\d+\s*and\s*(\d[\d,]*)/i)
        ?? responseText.match(/\[\s*\d+\s*,\s*(\d+)\s*\]/);
      const limit = bound ? Number(bound[1].replaceAll(",", "")) : null;
      if (responseText.includes(key) && limit !== null && limit >= 1024 && limit < Number(body[key])) {
        body = { ...body, [key]: limit };
        parameterRetries += 1;
        await logAIError({ ...diagnostics, elapsedMs: elapsedSince(attemptStartedAt) }, new AITransportError("token_limit_rejected", "Upstream rejected token limit", "service"), "service", true, [apiKey]);
        continue;
      }
    }
    return { response, responseText, lastChunkMs };
  }
}

function streamParameterRejected(status: number, text: string) {
  if (![400, 404, 409, 415, 422].includes(status)) return false;
  let payload: Record<string, unknown>;
  try { payload = asModelRecord(JSON.parse(text)); } catch { return false; }
  const error = asModelRecord(payload.error);
  const message = String(error.message ?? payload.message ?? "");
  const rejection = "(?:unsupported|not[ _-]?supported|not[ _-]?allowed|unrecognized|unknown|unexpected)";
  if (error.param === "stream" && new RegExp(rejection, "i").test(`${error.code ?? ""} ${message}`)) return true;
  return new RegExp(`\\b${rejection}\\s+(?:(?:parameter|argument|keyword|field|value)\\s*[:=]?\\s*)?[\\x22'\\x60]*stream(?:ing)?\\b|\\bstream(?:ing)?[\\x22'\\x60]*\\s+(?:(?:parameter|mode)\\s+)?(?:(?:is|are)\\s+)?${rejection}\\b|\\bstream[\\x22'\\x60]*\\s+(?:must be|only supports?)\\s+false\\b`, "i").test(message);
}

function requestUrl(baseUrl: string, provider: AIProvider) {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  return endpointUrl(trimmed, provider);
}

function limitText(text: string, maxLength: number) {
  const characters = Array.from(text);
  return characters.length <= maxLength
    ? text
    : `${characters.slice(0, maxLength).join("")}...`;
}

function missingModel(status: number, message: string) {
  return status === 404 || (status === 400 && /model|模型/i.test(message)
    && /not.found|does.not.exist|unknown.model|invalid.model|不存在|未找到/i.test(message));
}

async function readResponseText(response: Response) {
  const contentLength = Number(response.headers.get("content-length") ?? 0);
  if (contentLength > MAX_RESPONSE_BYTES) {
    throw new Error("response too large");
  }

  if (!response.body) {
    return await response.text();
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (!value) {
      continue;
    }

    totalBytes += value.byteLength;
    if (totalBytes > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new Error("response too large");
    }
    chunks.push(value);
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

export async function testTextConnection(input: {
  provider: AIProvider;
  baseUrl: string;
  apiKey: string;
  model: string;
  systemPrompt: string;
  basePrompt: string;
  timeoutMs?: number;
}): Promise<AIConnectionTestResult> {
  let url: URL;
  const challenge = createConnectionChallenge();
  try {
    url = new URL(requestUrl(input.baseUrl, input.provider));
  } catch {
    return {
      ok: false,
      category: "invalid_url",
      message: "Base URL 不正确，请填写服务接口地址。",
    };
  }

  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    (url.protocol === "http:" && !isLoopbackHost(url.host))
  ) {
    return {
      ok: false,
      category: "invalid_url",
      message:
        "仅允许 HTTPS 地址；本机模型服务可使用回环 HTTP 地址。",
    };
  }

  const startedAt = Date.now();
  const diagnostics = newAIDiagnostics("connection_test");
  const scope = createAIRequestScope(input.timeoutMs ?? REQUEST_TIMEOUT_MS);
  try {
    const { response, responseText } = await requestCompletion(url, input.provider, input.apiKey,
      completionBody({ ...input, userPrompt: `${input.basePrompt}\n请只回复：${challenge}` }, 2048),
      scope, diagnostics, startedAt, false, MAX_RESPONSE_BYTES);

    if (responseText.length > MAX_RESPONSE_BYTES) {
      return {
        ok: false,
        category: "service",
        message: "服务响应过大，已终止本次测试。",
      };
    }

    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        category: "auth",
        message: "服务拒绝了这个 API Key，请核对密钥权限。",
      };
    }

    if (response.status === 429) {
      return {
        ok: false,
        category: "rate_limit",
        message: "服务限流，请稍后再试。",
      };
    }

    let payload: unknown;
    try {
      payload = JSON.parse(responseText);
    } catch {
      payload = null;
    }

    const serviceErrorMessage =
      typeof payload === "object" && payload !== null
        ? String(
            (
              payload as {
                error?: { message?: unknown };
                message?: unknown;
              }
            ).error?.message ??
              (payload as { message?: unknown }).message ??
            "",
          )
        : "";

    if (missingModel(response.status, serviceErrorMessage)) {
      return {
        ok: false,
        category: "model",
        message: "服务没有找到这个模型，请核对模型名称。",
      };
    }

    if (!response.ok) {
      return {
        ok: false,
        category: "service",
        message: `服务返回 HTTP ${response.status}，请稍后再试。`,
      };
    }

    if (payload === null) {
      return {
        ok: false,
        category: "invalid_response",
        message: "服务没有返回可识别的 JSON 响应。",
      };
    }

    const content = stripModelReasoning(textFromResponse(payload, input.provider));
    if (typeof content !== "string" || content.trim().length === 0) {
      return {
        ok: false,
        category: "invalid_response",
        message: "服务响应中没有文本结果。",
      };
    }

    if (content.trim() !== challenge) {
      return {
        ok: false,
        category: "invalid_response",
        message: "服务没有返回本次测试要求的标识，连接测试未通过，请检查服务、模型或余额。",
      };
    }

    return {
      ok: true,
      responsePreview: limitText(content.trim(), 120),
      challenge,
    };
  } catch (error) {
    diagnostics.elapsedMs = Date.now() - startedAt;
    diagnostics.timeoutSource = error instanceof AITransportError ? error.timeoutSource : null;
    await logAIError(diagnostics, error, error instanceof AITransportError ? error.category : "network", false, [input.apiKey]);
    if (error instanceof Error && (error.message === "response too large" || error instanceof AITransportError && error.code === "transport_too_large")) {
      return { ok: false, category: "service", message: "服务响应过大，已终止本次测试。" };
    }
    if (error instanceof Error && error.name === "TimeoutError") {
      return {
        ok: false,
        category: "timeout",
        message: "连接超时，请确认服务地址和网络状态。",
      };
    }

    return {
      ok: false,
      category: "network",
      message: "无法连接到服务，请确认地址或服务是否已启动。",
    };
  } finally {
    scope.dispose();
  }
}

export type AICompletionResult = (
  | { ok: true; content: string }
  | {
      ok: false;
      category:
        | "invalid_url"
        | "aborted"
        | "auth"
        | "model"
        | "rate_limit"
        | "timeout"
        | "network"
        | "service"
        | "invalid_response";
      message: string;
    }) & { diagnostics?: AIDiagnostics };

type CompletionInput = {
  provider: AIProvider;
  baseUrl: string;
  apiKey: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  maxTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  idleTimeoutMs?: number;
  ttfbTimeoutMs?: number;
  stage?: string;
  operationId?: string;
  /** Staged orchestration owns start/receipt/terminal logs; adapter still reports transport fallbacks. */
  diagnosticOwner?: "stage";
};

export function completeText(input: CompletionInput): Promise<AICompletionResult> {
  return withRuntimeOperation(() => runCompletion(input), { operationId: input.operationId });
}

async function runCompletion(input: CompletionInput): Promise<AICompletionResult> {
  updateOperation({ provider: input.provider, model: input.model }, input.apiKey);
  const diagnostics = newAIDiagnostics(input.stage, input.operationId);
  // Keep partial transport observations available if an outer cancellation wins.
  // The staged owner measures elapsed time itself in that race.
  recordCompletion(diagnostics);
  if (input.diagnosticOwner !== "stage") {
    void logRuntimeEvent(diagnostics, "info");
  }
  const startedAt = Date.now();
  let url: URL;
  try {
    url = new URL(requestUrl(input.baseUrl, input.provider));
  } catch {
    diagnostics.elapsedMs = elapsedSince(startedAt);
    if (input.diagnosticOwner !== "stage") await logAIError(diagnostics, new Error("Invalid model URL"), "invalid_url");
    return {
      ok: false,
      category: "invalid_url",
      message: "AI 服务地址不正确，请在设置页核对 Base URL。",
      diagnostics,
    };
  }

  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    (url.protocol === "http:" && !isLoopbackHost(url.host))
  ) {
    diagnostics.elapsedMs = elapsedSince(startedAt);
    if (input.diagnosticOwner !== "stage") await logAIError(diagnostics, new Error("Invalid model URL"), "invalid_url");
    return {
      ok: false,
      category: "invalid_url",
      message: "仅允许 HTTPS AI 服务；本机模型服务可使用回环 HTTP 地址。",
      diagnostics,
    };
  }

  const maxTokens = input.maxTokens ?? 8192;
  const scope = createAIRequestScope(input.timeoutMs ?? REQUEST_TIMEOUT_MS, input.signal, input.idleTimeoutMs, "total", input.ttfbTimeoutMs);
  const fail = async (category: Extract<AICompletionResult, { ok: false }>["category"], message: string, error: unknown) => {
    diagnostics.elapsedMs = elapsedSince(startedAt);
    if (error instanceof AITransportError) diagnostics.timeoutSource = error.timeoutSource;
    scope.dispose();
    if (input.diagnosticOwner !== "stage") await logAIError(diagnostics, error, category, false, [input.apiKey]);
    return { ok: false as const, category, message, diagnostics };
  };
  try {
    const { response, responseText, lastChunkMs } = await requestCompletion(url, input.provider, input.apiKey,
      completionBody(input, maxTokens), scope, diagnostics, startedAt, input.provider === "openai-responses");
    if (response.status === 401 || response.status === 403) {
      return await fail("auth", "AI 服务拒绝了这个 API Key，请在设置页核对密钥权限。", new AITransportError("http_auth", "Upstream rejected authentication", "service"));
    }
    if (response.status === 429) {
      return await fail("rate_limit", "AI 服务限流，请稍后再试。", new AITransportError("http_rate_limit", "Upstream rate limit", "service"));
    }

    let payload: unknown;
    try {
      payload = JSON.parse(responseText);
    } catch {
      payload = null;
    }
    const serviceErrorMessage =
      typeof payload === "object" && payload !== null
        ? String(
            (
              payload as {
                error?: { message?: unknown };
                message?: unknown;
              }
            ).error?.message ??
              (payload as { message?: unknown }).message ??
              "",
          )
        : "";
    if (missingModel(response.status, serviceErrorMessage)) {
      return await fail("model", "AI 服务没有找到这个模型，请在设置页核对模型名称。", upstreamFailure(payload));
    }
    if (response.status === 408 || response.status === 504) {
      return await fail("timeout", "AI 服务响应超时，请稍后重试。", new AITransportError("upstream_http_timeout", serviceErrorMessage, "timeout", "upstream"));
    }
    if (!response.ok) {
      const error = upstreamFailure(payload);
      return await fail(error.category, `AI 服务返回 HTTP ${response.status}，请稍后再试。`, error);
    }
    if (payload === null) {
      return await fail("invalid_response", "AI 服务没有返回可识别的 JSON 响应。", new AITransportError("invalid_json", "Invalid upstream JSON"));
    }

    if (input.provider === "openai-responses") assertResponsesStatus(payload);
    if (responseWasTruncated(payload, input.provider)) {
      throw new AITransportError("response_incomplete", "AI 输出被模型或网关的长度上限截断。请提高输出长度上限，或缩短旅行天数后重试。");
    }
    const content = textFromResponse(payload, input.provider);
    if (!content.trim()) {
      throw new AITransportError("empty_text", "AI 服务响应中没有文本结果。");
    }

    assertTextSize(content);
    scope.signal.throwIfAborted();
    diagnostics.textBytes = Buffer.byteLength(content, "utf8");
    diagnostics.elapsedMs = elapsedSince(startedAt);
    if (!diagnostics.streamed) {
      diagnostics.firstTextMs = lastChunkMs;
      diagnostics.lastTextMs = lastChunkMs;
    }
    scope.dispose();
    if (input.diagnosticOwner !== "stage") await logRuntimeEvent(diagnostics, "success");
    return { ok: true, content, diagnostics };
  } catch (error) {
    const reason: unknown = scope.signal.aborted ? scope.signal.reason : error;
    if (reason instanceof AITransportError) return await fail(reason.category, reason.message, reason);
    if (input.signal?.aborted) {
      if (reason instanceof Error && reason.name === "TimeoutError") {
        diagnostics.timeoutSource = "route_total";
        return await fail("timeout", "规划请求已超过路由总预算，请重试。", reason);
      }
      return await fail("aborted", "本次 AI 请求已取消，结果不会保存。", reason);
    }
    if (reason instanceof Error && reason.name === "TimeoutError") return await fail("timeout", "AI 请求超时，请确认服务状态后重试。", reason);
    const causeCode = asModelRecord(asModelRecord(reason).cause).code ?? asModelRecord(reason).code;
    if (typeof causeCode === "string" && /TIMEOUT|TIMEDOUT/.test(causeCode)) {
      return await fail("timeout", "AI 上游连接响应超时，请稍后重试。", new AITransportError("upstream_transport_timeout", "Upstream transport timed out", "timeout", "upstream", { cause: reason }));
    }
    return await fail("network", "无法连接到 AI 服务，请确认设置或网络状态。", reason);
  } finally {
    scope.dispose();
  }
}

export async function fetchModelList(input: {
  provider: AIProvider;
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
}): Promise<AIModelListResult> {
  let url: URL;
  try {
    url = new URL(modelsUrl(input.baseUrl));
  } catch {
    return {
      ok: false,
      message: "Base URL 不正确，请填写服务接口地址。",
    };
  }

  if (
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    (url.protocol === "http:" && !isLoopbackHost(url.host))
  ) {
    return {
      ok: false,
      message: "仅允许 HTTPS 地址；本机模型服务可使用回环 HTTP 地址。",
    };
  }

  try {
    const response = await fetch(url, {
      method: "GET",
      headers: providerHeaders(input.provider, input.apiKey),
      signal: AbortSignal.timeout(input.timeoutMs ?? REQUEST_TIMEOUT_MS),
      cache: "no-store",
      redirect: "error",
    });

    const responseText = await readResponseText(response);
    if (responseText.length > MAX_RESPONSE_BYTES) {
      return {
        ok: false,
        message: "模型列表响应过大，已终止本次请求。",
      };
    }

    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        message: "服务拒绝了这个 API Key，请核对密钥权限。",
      };
    }

    if (!response.ok) {
      return {
        ok: false,
        message: `获取模型列表失败（HTTP ${response.status}）。`,
      };
    }

    let payload: unknown;
    try {
      payload = JSON.parse(responseText);
    } catch {
      return {
        ok: false,
        message: "服务没有返回可识别的模型列表。",
      };
    }

    const models = parseModels(payload);
    if (models.length === 0) {
      return {
        ok: false,
        message: "服务没有返回可用模型。",
      };
    }

    return {
      ok: true,
      models,
    };
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      return {
        ok: false,
        message: "获取模型列表超时，请确认服务地址和网络状态。",
      };
    }

    return {
      ok: false,
      message: "无法连接到服务，请确认地址或服务是否已启动。",
    };
  }
}
