"use client";

import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { ChevronRight, RotateCcw, Save, Undo2 } from "lucide-react";
import type { SafeSettings } from "@/lib/settings";
import { DEFAULT_BASE_PROMPT, DEFAULT_SYSTEM_PROMPT } from "@/lib/prompt-defaults";
import { readApiError, type Feedback } from "./ai-presets";

type SectionProps = {
  initialSettings: SafeSettings;
  settings: SafeSettings;
  setSettings: Dispatch<SetStateAction<SafeSettings>>;
  csrfToken: string;
};

export function PromptSettingsSection({ initialSettings, settings, setSettings, csrfToken }: SectionProps) {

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

  const [promptFeedback, setPromptFeedback] = useState<Feedback | null>(null);

  const [isSavingPrompt, setIsSavingPrompt] = useState(false);


  useEffect(() => {
    if (promptFeedback && promptFeedback.tone === "success") {
      const feedback = promptFeedback;
      const timer = window.setTimeout(() => {
        setPromptFeedback((current) => current === feedback ? null : current);
      }, 3000);
      return () => window.clearTimeout(timer);
    }
  }, [promptFeedback]);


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

  const promptDirty =
    basePrompt !== settings.prompts.basePrompt ||
    systemPrompt !== settings.prompts.systemPrompt;
  return <section className="settings-prompts dashboard-card">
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
              placeholder="例如：口味清淡，偏爱在地小馆；每天不超过 8000 步，慢节奏，午后留出喝咖啡或休息的时间。"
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
      </section>;
}
