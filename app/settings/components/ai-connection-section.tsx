"use client";

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useRouter } from "next/navigation";
import { ExternalLink, Eye, EyeOff, List, PlugZap, Save } from "lucide-react";
import type { SafeSettings } from "@/lib/settings";
import { aiPresets, presetForBaseUrl, readApiError, sameUrlOrigin, type AiPresetId, type ConfigurationSnapshot, type Feedback } from "./ai-presets";

type SectionProps = {
  initialSettings: SafeSettings;
  settings: SafeSettings;
  setSettings: Dispatch<SetStateAction<SafeSettings>>;
  csrfToken: string;
};

export function AiConnectionSection({ initialSettings, settings, setSettings, csrfToken }: SectionProps) {
  const router = useRouter();


  const [provider, setProvider] = useState(initialSettings.ai.provider);

  const [baseUrl, setBaseUrl] = useState(initialSettings.ai.baseUrl);

  const [model, setModel] = useState(initialSettings.ai.model);

  const [selectedAiPreset, setSelectedAiPreset] = useState<AiPresetId | null>(
    () => presetForBaseUrl(initialSettings.ai.baseUrl),
  );

  const [connectionOptionsOpen, setConnectionOptionsOpen] = useState(
    () => presetForBaseUrl(initialSettings.ai.baseUrl) === "custom",
  );

  const [models, setModels] = useState<string[]>([]);

  const modelsRequest = useRef<AbortController | null>(null);

  const modelsRequestVersion = useRef(0);

  const [isFetchingModels, setIsFetchingModels] = useState(false);

  const [modelFeedback, setModelFeedback] = useState<Feedback | null>(null);

  const [apiKey, setApiKey] = useState("");

  const [showApiKey, setShowApiKey] = useState(false);

  const [testToken, setTestToken] = useState<string | null>(null);

  const [testedSnapshot, setTestedSnapshot] =
    useState<ConfigurationSnapshot | null>(null);

  const [connectionFeedback, setConnectionFeedback] =
    useState<Feedback | null>(null);

  const [isTesting, setIsTesting] = useState(false);

  const [isSavingConnection, setIsSavingConnection] = useState(false);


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


  const currentSnapshot: ConfigurationSnapshot = {
    provider,
    baseUrl: baseUrl.trim(),
    model: model.trim(),
    ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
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
    setSelectedAiPreset("custom");
    setConnectionOptionsOpen(true);
    invalidateModels();
  };


  const updateBaseUrl = (value: string) => {
    setBaseUrl(value);
    setSelectedAiPreset("custom");
    setConnectionOptionsOpen(true);
    invalidateModels();
  };


  const updateApiKey = (value: string) => {
    setApiKey(value);
    invalidateModels();
  };


  const selectAiPreset = (preset: (typeof aiPresets)[number]) => {
    if (!sameUrlOrigin(baseUrl, preset.baseUrl)) {
      setApiKey("");
      setShowApiKey(false);
    }
    updateProvider(preset.provider);
    updateBaseUrl(preset.baseUrl);
    setModel(preset.model);
    setSelectedAiPreset(preset.id);
    setConnectionOptionsOpen(preset.id === "custom");
    setTestToken(null);
    setTestedSnapshot(null);
    setConnectionFeedback(null);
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


  const connectionDirty = provider !== settings.ai.provider || baseUrl.trim() !== settings.ai.baseUrl
    || model.trim() !== settings.ai.model || Boolean(apiKey.trim());

  const connectionIncomplete =
    !baseUrl.trim() || !model.trim() ||
    (!apiKey.trim() && !settings.ai.keyConfigured);
  return <section id="model-settings" className="settings-ai dashboard-card">
        <div className="settings-card-head">
          <h3>AI 服务</h3>
          <span
            className="settings-chip"
            data-tone={connectionDirty ? "warning" : settings.ai.keyConfigured ? "success" : "neutral"}
          >
            {connectionDirty ? "有改动未保存" : settings.ai.keyConfigured ? "已设置" : "未设置"}
          </span>
        </div>

        <div className="settings-provider-presets" role="group" aria-label="选择 AI 服务商">
          {aiPresets.map((preset) => <button
            key={preset.id}
            type="button"
            data-testid={`ai-preset-${preset.id}`}
            aria-pressed={selectedAiPreset === preset.id}
            className="settings-provider-preset"
            onClick={() => selectAiPreset(preset)}
          >
            <span className="settings-provider-name">{preset.label}</span>
            <span className="settings-provider-note">{preset.note}</span>
          </button>)}
        </div>
        <p role="status" aria-live="polite" className="settings-help settings-provider-guidance">
          {selectedAiPreset === "custom"
            ? "已填入本机 OpenAI 兼容服务示例；如使用其他模型，请修改服务地址和模型名。"
            : selectedAiPreset
              ? "服务地址、连接方式和推荐模型已填好。通常只需粘贴 API Key，再点测试连接。如需换其他型号，填完 API Key 后可点右侧「获取模型列表」直接挑选。"
              : "选择一个服务商，自动填写连接信息；也可以选自定义或本地模型。"}
        </p>

        <details
          className="settings-advanced settings-connection-advanced"
          open={connectionOptionsOpen}
          onToggle={(event) => setConnectionOptionsOpen(event.currentTarget.open)}
        >
          <summary>高级连接选项</summary>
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
              通常无需调整。{" "}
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
        </details>

        <div className="settings-connection-fields">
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
          <p id="ai-connection-hint" className="settings-help">
            {!baseUrl.trim() || !model.trim()
              ? "先选择服务商自动填写，或补上服务地址和模型名。"
              : "粘贴 API Key 后点“测试连接”即可。"}
          </p>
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
      </section>;
}
