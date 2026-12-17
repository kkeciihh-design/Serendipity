

export type Feedback = {
  tone: "error" | "info" | "success";
  message: string;
};


export type ConfigurationSnapshot = {
  provider: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
};

export type SearchConfigurationSnapshot = {
  provider: string;
  language: string;
};


export type AiPresetId = "deepseek" | "kimi" | "qwen" | "siliconflow" | "openai" | "anthropic" | "custom";

export const aiPresets = [
  { id: "deepseek", label: "DeepSeek", note: "DeepSeek Chat", provider: "openai-chat-completions", baseUrl: "https://api.deepseek.com", model: "deepseek-chat" },
  { id: "kimi", label: "Kimi", note: "月之暗面 · 国内站", provider: "openai-chat-completions", baseUrl: "https://api.moonshot.cn/v1", model: "moonshot-v1-auto" },
  { id: "qwen", label: "通义千问", note: "阿里云百炼 · Qwen Plus", provider: "openai-chat-completions", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" },
  { id: "siliconflow", label: "硅基流动", note: "硅基流动 · DeepSeek V3", provider: "openai-chat-completions", baseUrl: "https://api.siliconflow.cn/v1", model: "deepseek-ai/DeepSeek-V3" },
  { id: "openai", label: "OpenAI", note: "OpenAI · GPT-4.1 mini", provider: "openai-responses", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1-mini" },
  { id: "anthropic", label: "Anthropic", note: "Claude Sonnet 4.5", provider: "anthropic-messages", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-5" },
  { id: "custom", label: "自定义 / 本地模型", note: "自定义或本地兼容服务", provider: "openai-chat-completions", baseUrl: "http://127.0.0.1:1234/v1", model: "local-model" },
] as const satisfies ReadonlyArray<{
  id: AiPresetId;
  label: string;
  note: string;
  provider: string;
  baseUrl: string;
  model: string;
}>;


export function presetForBaseUrl(baseUrl: string): AiPresetId | null {
  if (!baseUrl.trim()) return null;
  try {
    const hostname = new URL(baseUrl).hostname.toLowerCase();
    if (hostname === "api.deepseek.com") return "deepseek";
    if (hostname === "api.moonshot.ai" || hostname === "api.moonshot.cn") return "kimi";
    if (hostname.endsWith("dashscope.aliyuncs.com")) return "qwen";
    if (hostname === "api.siliconflow.cn" || hostname === "api.siliconflow.com") return "siliconflow";
    if (hostname === "api.openai.com") return "openai";
    if (hostname === "api.anthropic.com") return "anthropic";
  } catch { /* Custom URLs can still be selected and edited directly. */ }
  return "custom";
}


export function sameUrlOrigin(first: string, second: string) {
  try { return new URL(first).origin === new URL(second).origin; }
  catch { return false; }
}


export const readApiError = async (response: Response, fallback: string) => {
  const payload = (await response.json().catch(() => null)) as {
    error?: string;
  } | null;
  return payload?.error ?? fallback;
};
