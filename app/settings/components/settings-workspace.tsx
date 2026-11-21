"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ChevronRight,
  ExternalLink,
  Eye,
  EyeOff,
  LogOut,
  PlugZap,
  RotateCcw,
  List,
  Save,
  Undo2,
} from "lucide-react";
import { SettingsTabs } from "./settings-tabs";
import type { SafeSettings } from "@/lib/settings";
import { MapSettings } from "./map-settings";
import { WeatherSettings } from "./weather-settings";
import { BackupManager } from "./backup-manager";
import { SettingsGallery } from "@/app/components/gallery-studio";
import {
  DEFAULT_BASE_PROMPT,
  DEFAULT_SYSTEM_PROMPT,
} from "@/lib/prompt-defaults";

type Feedback = {
  tone: "error" | "info" | "success";
  message: string;
};

type ConfigurationSnapshot = {
  provider: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
};
type SearchConfigurationSnapshot = {
  provider: string;
  language: string;
};

const readApiError = async (response: Response, fallback: string) => {
  const payload = (await response.json().catch(() => null)) as {
    error?: string;
  } | null;
  return payload?.error ?? fallback;
};

export function SettingsWorkspace({
  initialSettings,
  csrfToken,
}: {
  initialSettings: SafeSettings;
  csrfToken: string;
}) {
  const router = useRouter();
  const [settings, setSettings] = useState(initialSettings);
  const [provider, setProvider] = useState(initialSettings.ai.provider);
  const [baseUrl, setBaseUrl] = useState(initialSettings.ai.baseUrl);
  const [model, setModel] = useState(initialSettings.ai.model);
  const [models, setModels] = useState<string[]>([]);
  const modelsRequest = useRef<AbortController | null>(null);
  const modelsRequestVersion = useRef(0);
  const [isFetchingModels, setIsFetchingModels] = useState(false);
  const [modelFeedback, setModelFeedback] = useState<Feedback | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [showApiKey, setShowApiKey] = useState(false);
  const [basePrompt, setBasePrompt] = useState(
    initialSettings.prompts.basePrompt,
  );
  const [systemPrompt, setSystemPrompt] = useState(
    initialSettings.prompts.systemPrompt,
  );
  const [promptBackup, setPromptBackup] = useState<{
    basePrompt: string;
    systemPrompt: string;
  } | null>(null);
  const [testToken, setTestToken] = useState<string | null>(null);
  const [testedSnapshot, setTestedSnapshot] =
    useState<ConfigurationSnapshot | null>(null);
  const [connectionFeedback, setConnectionFeedback] =
    useState<Feedback | null>(null);
  const [promptFeedback, setPromptFeedback] = useState<Feedback | null>(null);
  const [isTesting, setIsTesting] = useState(false);
  const [isSavingConnection, setIsSavingConnection] = useState(false);
  const [searchLanguage, setSearchLanguage] = useState(
    initialSettings.search.language,
  );
  const [searchTestToken, setSearchTestToken] = useState<string | null>(null);
  const [testedSearchSnapshot, setTestedSearchSnapshot] =
    useState<SearchConfigurationSnapshot | null>(null);
  const [searchFeedback, setSearchFeedback] = useState<Feedback | null>(null);
  const [isTestingSearch, setIsTestingSearch] = useState(false);
  const [isSavingSearch, setIsSavingSearch] = useState(false);
  const [isSavingPrompt, setIsSavingPrompt] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  useEffect(() => () => {
    modelsRequestVersion.current++;
    modelsRequest.current?.abort();
  }, []);

  useEffect(() => {
    if (modelFeedback && modelFeedback.tone === "success") {
      const feedback = modelFeedback;
      const timer = window.setTimeout(() => {
        setModelFeedback((current) => current === feedback ? null : current);
      }, 3000);
      return () => window.clearTimeout(timer);
    }
  }, [modelFeedback]);

  useEffect(() => {
    if (connectionFeedback && connectionFeedback.tone === "success") {
      const feedback = connectionFeedback;
      const timer = window.setTimeout(() => {
        setConnectionFeedback((current) => current === feedback ? null : current);
      }, 3000);
      return () => window.clearTimeout(timer);
    }
  }, [connectionFeedback]);

  useEffect(() => {
    if (promptFeedback && promptFeedback.tone === "success") {
      const feedback = promptFeedback;
      const timer = window.setTimeout(() => {
        setPromptFeedback((current) => current === feedback ? null : current);
      }, 3000);
      return () => window.clearTimeout(timer);
    }
  }, [promptFeedback]);

  const currentSnapshot: ConfigurationSnapshot = {
    provider,
    baseUrl: baseUrl.trim(),
    model: model.trim(),
    ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
  };
  const currentSearchSnapshot: SearchConfigurationSnapshot = {
    provider: "duckduckgo",
    language: searchLanguage,
  };

  const providerHelp = provider === "openai-chat-completions"
    ? {
        href: "https://platform.openai.com/docs/api-reference/chat",
        label: "查看 Chat Completions 文档",
      }
    : provider === "openai-responses"
      ? {
          href: "https://platform.openai.com/docs/api-reference/responses",
          label: "查看 Responses 文档",
        }
      : {
          href: "https://docs.anthropic.com/en/api/messages",
          label: "查看 Anthropic Messages 文档",
        };

  const invalidateModels = () => {
    modelsRequestVersion.current++;
    modelsRequest.current?.abort();
    modelsRequest.current = null;
    setIsFetchingModels(false);
    setModels([]);
    setModelFeedback(null);
  };

  const updateProvider = (value: string) => {
    setProvider(value);
    invalidateModels();
  };

  const updateBaseUrl = (value: string) => {
    setBaseUrl(value);
    invalidateModels();
  };

  const updateApiKey = (value: string) => {
    setApiKey(value);
    invalidateModels();
  };

  const fetchModels = async () => {
    if (isFetchingModels || !baseUrl.trim()) {
      return;
    }

    const version = ++modelsRequestVersion.current;
    const controller = new AbortController();
    modelsRequest.current = controller;
    setIsFetchingModels(true);
    setModelFeedback({
      tone: "info",
      message: "正在获取模型列表…",
    });

    try {
      const response = await fetch("/api/settings/models", {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          provider,
          baseUrl: baseUrl.trim(),
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        }),
      });
      const payload = (await response.json()) as {
        ok?: boolean;
        models?: string[];
        error?: string;
      };

      if (version !== modelsRequestVersion.current || controller.signal.aborted) return;
      if (!response.ok || !payload.ok || !Array.isArray(payload.models)) {
        throw new Error(payload.error ?? "没能获取模型列表。检查一下服务地址和密钥，也可以直接填写模型名。");
      }

      setModels(payload.models);
      setModelFeedback({
        tone: "success",
        message: `已找到 ${payload.models.length} 个模型`,
      });
    } catch (error) {
      if (version !== modelsRequestVersion.current || controller.signal.aborted) return;
      setModels([]);
      setModelFeedback({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "没能获取模型列表。检查一下服务地址和密钥，也可以直接填写模型名。",
      });
    } finally {
      if (version === modelsRequestVersion.current) {
        modelsRequest.current = null;
        setIsFetchingModels(false);
      }
    }
  };
  const connectionTested =
    Boolean(testToken) &&
    JSON.stringify(testedSnapshot) === JSON.stringify(currentSnapshot);

  const testConnection = async () => {
    if (isTesting) {
      return;
    }

    setIsTesting(true);
    setConnectionFeedback({
      tone: "info",
      message: "正在测试连接…",
    });

    try {
      const response = await fetch("/api/settings/test", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify(currentSnapshot),
      });
      const payload = (await response.json()) as {
        ok?: boolean;
        testToken?: string;
        responsePreview?: string;
        error?: string;
      };

      if (!response.ok || !payload.ok || !payload.testToken) {
        throw new Error(
          payload.error ?? "没能连上 AI 服务。检查一下服务地址、密钥和模型名是否填对。",
        );
      }

      setTestToken(payload.testToken);
      setTestedSnapshot(currentSnapshot);
      setConnectionFeedback({
        tone: "success",
        message: "已连上 AI 服务",
      });
    } catch (error) {
      setTestToken(null);
      setTestedSnapshot(null);
      setConnectionFeedback({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "没能连上 AI 服务。检查一下服务地址、密钥和模型名是否填对。",
      });
    } finally {
      setIsTesting(false);
    }
  };

  const saveConnection = async () => {
    if (isSavingConnection || isTesting) {
      return;
    }

    setIsSavingConnection(true);
    setConnectionFeedback({
      tone: "info",
      message: "正在保存…",
    });

    try {
      let verifiedToken = connectionTested ? testToken : null;
      if (!verifiedToken) {
        const tested = await fetch("/api/settings/test", {method:"POST",headers:{"Content-Type":"application/json","x-csrf-token":csrfToken},body:JSON.stringify(currentSnapshot)});
        const result = await tested.json();
        if (!tested.ok || !result.ok || !result.testToken) throw new Error(result.error ?? "没能连上 AI 服务。检查一下服务地址和密钥是否填对。");
        verifiedToken = result.testToken;
      }
      const response = await fetch("/api/settings", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({ ...currentSnapshot, testToken: verifiedToken }),
      });
      if (!response.ok) {
        throw new Error(await readApiError(response, "没能保存，原来的设置还在。稍后再试一次。"));
      }

      const savedSettings = (await response.json()) as SafeSettings;
      invalidateModels();
      setSettings(savedSettings);
      setProvider(savedSettings.ai.provider);
      setBaseUrl(savedSettings.ai.baseUrl);
      setModel(savedSettings.ai.model);
      setApiKey("");
      setShowApiKey(false);
      setTestToken(null);
      setTestedSnapshot(null);
      setConnectionFeedback({
        tone: "success",
        message: "已保存",
      });
      router.refresh();
    } catch (error) {
      setConnectionFeedback({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "没能保存，原来的设置还在。稍后再试一次。",
      });
    } finally {
      setIsSavingConnection(false);
    }
  };

  const testSearchConnection = async () => {
    if (isTestingSearch) {
      return;
    }

    setIsTestingSearch(true);
    setSearchFeedback({
      tone: "info",
      message: "正在连接搜索服务...",
    });
    try {
      const response = await fetch("/api/settings/search/test", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify(currentSearchSnapshot),
      });
      const payload = (await response.json()) as {
        ok?: boolean;
        testToken?: string;
        resultCount?: number;
        error?: string;
      };
      if (!response.ok || !payload.ok || !payload.testToken) {
        throw new Error(payload.error ?? "搜索服务连接失败。");
      }

      setSearchTestToken(payload.testToken);
      setTestedSearchSnapshot(currentSearchSnapshot);
      setSearchFeedback({
        tone: "success",
        message: `搜索服务连接通过，返回 ${payload.resultCount ?? 0} 个结果。`,
      });
    } catch (error) {
      setSearchTestToken(null);
      setTestedSearchSnapshot(null);
      setSearchFeedback({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "搜索服务连接失败，原配置保持不变。",
      });
    } finally {
      setIsTestingSearch(false);
    }
  };

  const saveSearchSettings = async () => {
    if (isSavingSearch) {
      return;
    }
    setIsSavingSearch(true);
    setSearchFeedback({
      tone: "info",
      message: "正在保存搜索配置...",
    });
    try {
      let verifiedToken = JSON.stringify(testedSearchSnapshot) === JSON.stringify(currentSearchSnapshot) ? searchTestToken : null;
      if (!verifiedToken) {
        const tested = await fetch("/api/settings/search/test", {method:"POST",headers:{"Content-Type":"application/json","x-csrf-token":csrfToken},body:JSON.stringify(currentSearchSnapshot)});
        const result = await tested.json();
        if (!tested.ok || !result.ok || !result.testToken) throw new Error(result.error ?? "搜索连接检测失败，请稍后重试。");
        verifiedToken = result.testToken;
      }
      const response = await fetch("/api/settings/search", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          ...currentSearchSnapshot,
          testToken: verifiedToken,
        }),
      });
      if (!response.ok) {
        throw new Error(await readApiError(response, "保存搜索配置失败。"));
      }

      const savedSettings = (await response.json()) as SafeSettings;
      setSettings(savedSettings);
      setSearchLanguage(savedSettings.search.language);
      setSearchTestToken(null);
      setTestedSearchSnapshot(null);
      setSearchFeedback({
        tone: "success",
        message: "搜索已配置就绪。",
      });
      router.refresh();
    } catch (error) {
      setSearchFeedback({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "保存搜索配置失败，原配置保持不变。",
      });
    } finally {
      setIsSavingSearch(false);
    }
  };

  const savePrompts = async () => {
    if (isSavingPrompt) {
      return;
    }

    setIsSavingPrompt(true);
    setPromptFeedback({
      tone: "info",
      message: "正在保存…",
    });

    try {
      const response = await fetch("/api/settings/prompt", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          basePrompt: basePrompt.trim(),
          systemPrompt: systemPrompt.trim(),
        }),
      });
      if (!response.ok) {
        throw new Error(await readApiError(response, "没能保存偏好，稍后再试一次。"));
      }

      const savedSettings = (await response.json()) as SafeSettings;
      setSettings(savedSettings);
      setBasePrompt(savedSettings.prompts.basePrompt);
      setSystemPrompt(savedSettings.prompts.systemPrompt);
      setPromptBackup(null);
      setPromptFeedback({
        tone: "success",
        message: "已保存",
      });
    } catch (error) {
      setPromptFeedback({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "没能保存偏好，你写的内容还在。稍后再试一次。",
      });
    } finally {
      setIsSavingPrompt(false);
    }
  };

  const logout = async () => {
    if (isLoggingOut) {
      return;
    }

    setIsLoggingOut(true);
    try {
      await fetch("/api/settings/session", {
        method: "DELETE",
        headers: { "x-csrf-token": csrfToken },
      });
      if (new URLSearchParams(window.location.search).get("locked") === "1") window.location.reload();
      else window.location.assign(`/settings?locked=1${window.location.hash}`);
    } finally {
      setIsLoggingOut(false);
    }
  };

  const connectionDirty = provider !== settings.ai.provider || baseUrl.trim() !== settings.ai.baseUrl
    || model.trim() !== settings.ai.model || Boolean(apiKey.trim());
  const promptDirty =
    basePrompt !== settings.prompts.basePrompt ||
    systemPrompt !== settings.prompts.systemPrompt;
  const connectionIncomplete =
    !baseUrl.trim() || !model.trim() ||
    (!apiKey.trim() && !settings.ai.keyConfigured);

  return <SettingsTabs panels={{
    "ai-service": <>
      <section id="model-settings" className="settings-ai dashboard-card">
        <div className="settings-card-head">
          <h3>AI 服务</h3>
          <span
            className="settings-chip"
            data-tone={connectionDirty ? "warning" : settings.ai.keyConfigured ? "success" : "neutral"}
          >
            {connectionDirty ? "有改动未保存" : settings.ai.keyConfigured ? "已设置" : "未设置"}
          </span>
        </div>

        <div className="settings-connection-fields">
          <div className="settings-field">
            <label htmlFor="ai-provider">连接方式</label>
            <select
              id="ai-provider"
              name="ai-provider"
              value={provider}
              onChange={(event) => updateProvider(event.target.value)}
              className="settings-input"
            >
              <option value="openai-chat-completions">多数服务通用：Chat Completions</option>
              <option value="openai-responses">OpenAI 新版：Responses</option>
              <option value="anthropic-messages">Claude 专用：Anthropic Messages</option>
            </select>
            <p className="settings-help">
              按服务商文档选择；拿不准就选第一项。{" "}
              <a
                href={providerHelp.href}
                target="_blank"
                rel="noreferrer"
                className="settings-btn"
                data-variant="text"
              >
                {providerHelp.label}
                <ExternalLink aria-hidden="true" />
              </a>
            </p>
          </div>
          <div className="settings-field">
            <label htmlFor="ai-base-url">服务地址</label>
            <input
              id="ai-base-url"
              name="ai-base-url"
              value={baseUrl}
              onChange={(event) => updateBaseUrl(event.target.value)}
              maxLength={2048}
              required
              className="settings-input"
            />
            <p className="settings-help">填服务商文档里写的 Base URL，例如 https://api.openai.com/v1。</p>
          </div>
          <div className="settings-field">
            <label htmlFor="ai-api-key">密钥</label>
            <div className="settings-field-row">
              <input
                id="ai-api-key"
                name="ai-api-key"
                type={showApiKey ? "text" : "password"}
                value={apiKey}
                onChange={(event) => updateApiKey(event.target.value)}
                placeholder={settings.ai.keyConfigured ? "已保存，不改就留空" : "粘贴服务商给的 API Key"}
                maxLength={400}
                autoComplete="new-password"
                className="settings-input flex-1 min-w-0"
              />
              <button
                type="button"
                onClick={() => setShowApiKey((visible) => !visible)}
                aria-label="显示密钥"
                aria-pressed={showApiKey}
                className="settings-btn w-(--input-h)"
                data-variant="secondary"
                data-size="field"
              >
                {showApiKey ? (
                  <EyeOff aria-hidden="true" />
                ) : (
                  <Eye aria-hidden="true" />
                )}
              </button>
            </div>
            <p className="settings-help">
              {settings.ai.keyConfigured
                ? `${settings.ai.keyMasked}。换了服务地址要重新填写。`
                : "在服务商控制台生成 API Key，粘贴到这里。"}
            </p>
          </div>
          <div className="settings-field">
            <label htmlFor="ai-model">模型</label>
            <div className="settings-field-row">
              <input
                id="ai-model"
                name="ai-model"
                list="ai-model-options"
                value={model}
                onChange={(event) => setModel(event.target.value)}
                maxLength={160}
                required
                className="settings-input flex-1 min-w-0"
              />
              <button
                type="button"
                onClick={fetchModels}
                disabled={
                  isFetchingModels ||
                  !baseUrl.trim() ||
                  (!apiKey.trim() && !settings.ai.keyConfigured)
                }
                aria-busy={isFetchingModels}
                className="settings-btn"
                data-variant="secondary"
                data-size="field"
              >
                <List aria-hidden="true" />
                {isFetchingModels ? "正在获取…" : "获取模型列表"}
              </button>
            </div>
            {models.length > 0 ? (
              <datalist id="ai-model-options">
                {models.map((modelName) => (
                  <option key={modelName} value={modelName}>
                    {modelName}
                  </option>
                ))}
              </datalist>
            ) : null}
            <p className="settings-help">填服务商给的模型名，或点「获取模型列表」挑选。</p>
            {modelFeedback ? (
              <p
                role={modelFeedback.tone === "error" ? "alert" : "status"}
                className="settings-help"
                data-tone={modelFeedback.tone}
              >
                {modelFeedback.message}
              </p>
            ) : null}
          </div>
        </div>

        {connectionIncomplete ? (
          <p id="ai-connection-hint" className="settings-help">填好服务地址、密钥和模型名，就能测试和保存。</p>
        ) : null}
        <div className="settings-card-actions settings-actions">
          <button
            type="button"
            onClick={testConnection}
            disabled={isTesting || !baseUrl.trim() || !model.trim()}
            aria-describedby={connectionIncomplete ? "ai-connection-hint" : undefined}
            aria-busy={isTesting}
            className="settings-btn"
            data-variant="secondary"
          >
            <PlugZap aria-hidden="true" />
            {isTesting ? "正在测试…" : "测试连接"}
          </button>
          <button
            type="button"
            onClick={saveConnection}
            disabled={isSavingConnection || isTesting || !baseUrl.trim() || !model.trim() || (!apiKey.trim() && !settings.ai.keyConfigured)}
            aria-describedby={connectionIncomplete ? "ai-connection-hint" : undefined}
            aria-busy={isSavingConnection}
            className="app-primary-cta settings-btn"
          >
            <Save aria-hidden="true" />
            {isSavingConnection ? "正在测试并保存…" : "保存连接"}
          </button>
        </div>
        {connectionFeedback ? (
          <p
            role={connectionFeedback.tone === "error" ? "alert" : "status"}
            className="settings-feedback"
            data-tone={connectionFeedback.tone}
          >
            {connectionFeedback.message}
          </p>
        ) : null}
      </section>

      <section className="settings-prompts dashboard-card">
        <div className="settings-card-head">
          <h3>规划偏好</h3>
          <span data-testid="prompt-readiness" data-revision={settings.prompts.version} className="settings-chip" data-tone={settings.prompts.basePrompt !== DEFAULT_BASE_PROMPT || settings.prompts.systemPrompt !== DEFAULT_SYSTEM_PROMPT ? "success" : "neutral"}>
            {settings.prompts.basePrompt !== DEFAULT_BASE_PROMPT || settings.prompts.systemPrompt !== DEFAULT_SYSTEM_PROMPT ? "已自定义" : "使用默认"}
          </span>
        </div>
        <div className="settings-prompt-fields">
          <div className="settings-field">
            <label htmlFor="base-prompt">旅行偏好</label>
            <textarea
              id="base-prompt"
              name="base-prompt"
              aria-describedby="base-prompt-guidance"
              placeholder="例如：偏爱慢节奏与在地老字号小馆，每天步行不超过 6 公里，午后留出喝咖啡或回住处小憩的时间。"
              value={basePrompt}
              onChange={(event) => setBasePrompt(event.target.value)}
              rows={4}
              maxLength={6000}
              className="settings-input"
            />
            <p id="base-prompt-guidance" className="settings-help">写下你喜欢的节奏、口味和体力，AI 排行程时会照着来。</p>
          </div>
          <details className="settings-advanced">
            <summary><ChevronRight aria-hidden="true" />高级设置</summary>
            <div className="settings-field">
              <label htmlFor="system-prompt">规划准则</label>
              <textarea
                id="system-prompt"
                name="system-prompt"
                aria-describedby="system-prompt-guidance"
                placeholder="例如：拿不准的信息要说明；不要替我承诺预约和价格。"
                value={systemPrompt}
                onChange={(event) => setSystemPrompt(event.target.value)}
                rows={6}
                maxLength={6000}
                className="settings-input"
              />
              <p id="system-prompt-guidance" className="settings-help">AI 每次规划都会遵守这些规则。默认规则能防止它乱承诺，一般不用改。</p>
            </div>
          </details>
        </div>
        <div className="settings-card-actions settings-actions">
          <button
            type="button"
            onClick={() => {
              setPromptBackup({ basePrompt, systemPrompt });
              setBasePrompt(DEFAULT_BASE_PROMPT);
              setSystemPrompt(DEFAULT_SYSTEM_PROMPT);
            }}
            className="settings-btn settings-actions-start"
            data-variant="text"
          >
            <RotateCcw aria-hidden="true" />
            恢复默认
          </button>
          <button
            type="button"
            onClick={savePrompts}
            disabled={isSavingPrompt || !promptDirty}
            aria-busy={isSavingPrompt}
            className="app-primary-cta settings-btn"
          >
            <Save aria-hidden="true" />
            {isSavingPrompt ? "正在保存…" : "保存偏好"}
          </button>
        </div>
        {promptBackup ? (
          <p role="status" className="settings-feedback" data-tone="neutral">
            已换回默认内容，保存后生效。{" "}
            <button
              type="button"
              onClick={() => {
                setBasePrompt(promptBackup.basePrompt);
                setSystemPrompt(promptBackup.systemPrompt);
                setPromptBackup(null);
              }}
              className="settings-btn"
              data-variant="text"
            >
              <Undo2 aria-hidden="true" />
              撤销
            </button>
          </p>
        ) : null}
        {promptFeedback ? (
          <p
            role={promptFeedback.tone === "error" ? "alert" : "status"}
            className="settings-feedback"
            data-tone={promptFeedback.tone}
          >
            {promptFeedback.message}
          </p>
        ) : null}
      </section>
    </>,
    sources: <div className="settings-sources">
      <MapSettings csrfToken={csrfToken}/>
      <div className="settings-panel-sources settings-source-stack">
        <WeatherSettings csrfToken={csrfToken}/>
        <section id="search-settings" className="settings-search dashboard-card">
        <div className="settings-search-heading settings-card-head">
          <h2 className="text-xl font-semibold text-charcoal">来源搜索</h2>
          <span
            className="settings-chip"
            data-tone={settings.search.status === "connected" ? "success" : "neutral"}
          >
            {settings.search.status === "connected" ? "● 已配置就绪" : "可选 · 保存后启用"}
          </span>
        </div>

        <p id="search-provider" className="settings-help">DuckDuckGo</p>
        <div className="settings-search-fields settings-field">
          <label htmlFor="search-language" className="block text-base font-semibold text-charcoal">
            搜索语言
            <select
              id="search-language"
              value={searchLanguage}
              onChange={(event) => {
                setSearchLanguage(
                  event.target.value === "zh-CN" ? "zh-CN" : "en",
                );
                setSearchTestToken(null);
                setTestedSearchSnapshot(null);
              }}
              className="settings-input mt-3"
            >
              <option value="en">English</option>
              <option value="zh-CN">中文</option>
            </select>
          </label>
        </div>

        <div className="settings-search-actions settings-actions">
          <button
            type="button"
            onClick={testSearchConnection}
            disabled={isTestingSearch}
            className="settings-btn"
            data-variant="secondary"
          >
            <PlugZap aria-hidden="true" />
            {isTestingSearch ? "正在测试..." : "测试搜索"}
          </button>
          <button
            type="button"
            onClick={saveSearchSettings}
            disabled={isSavingSearch || isTestingSearch}
            className="app-primary-cta settings-btn"
          >
            <Save aria-hidden="true" />
            {isSavingSearch ? "正在保存..." : "保存搜索配置"}
          </button>
        </div>
        {searchFeedback ? (
          <p
            aria-live="polite"
            className="settings-feedback"
            data-tone={searchFeedback.tone}
          >
            {searchFeedback.message}
          </p>
        ) : null}
      </section>

      </div>
    </div>,
    gallery: <SettingsGallery/>,
    "data-management": <><BackupManager csrfToken={csrfToken}/>
      <section className="settings-session dashboard-card settings-health-overview">
        <div>
          <h2 className="text-xl font-semibold text-charcoal">会话</h2>
          <p className="settings-help">
            设置会话已解锁，结束后可随时重新登录。
          </p>
          <p className="settings-help">
            本机直接访问默认免密直通；个人密码用于远程访问或本机锁定状态下的安全保护。
          </p>
          <h2>配置与运行信息</h2>
          <p className="source-ready">服务状态以最近检测结果为准</p>
          <p className="settings-help settings-health-summary">{settings.passwordConfigured ? "个人密码已启用" : "个人密码未设置"}</p>
          <p className="settings-help settings-health-capsules">服务密钥受保护</p>
          <a className="settings-health-link settings-btn" data-variant="text" href="/runtime">查看运行状态 ↗</a>
        </div>
        <button
          type="button"
          onClick={logout}
          disabled={isLoggingOut}
          className="settings-btn"
          data-variant="secondary"
        >
          <LogOut aria-hidden="true" />
          {isLoggingOut ? "正在退出..." : "退出设置"}
        </button>
      </section>
</>,
  }}/>;
}
