"use client";

import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { useRouter } from "next/navigation";
import { PlugZap, Save } from "lucide-react";
import type { SafeSettings } from "@/lib/settings";
import { readApiError, type Feedback, type SearchConfigurationSnapshot } from "./ai-presets";

type SectionProps = {
  initialSettings: SafeSettings;
  settings: SafeSettings;
  setSettings: Dispatch<SetStateAction<SafeSettings>>;
  csrfToken: string;
};

export function SearchSettingsSection({ initialSettings, settings, setSettings, csrfToken }: SectionProps) {
  const router = useRouter();


  const [searchLanguage, setSearchLanguage] = useState(
    initialSettings.search.language,
  );

  const [searchTestToken, setSearchTestToken] = useState<string | null>(null);

  const [testedSearchSnapshot, setTestedSearchSnapshot] =
    useState<SearchConfigurationSnapshot | null>(null);

  const [searchFeedback, setSearchFeedback] = useState<Feedback | null>(null);

  const [isTestingSearch, setIsTestingSearch] = useState(false);

  const [isSavingSearch, setIsSavingSearch] = useState(false);


  useEffect(() => {
    if (searchFeedback && searchFeedback.tone === "success") {
      const feedback = searchFeedback;
      const timer = window.setTimeout(() => {
        setSearchFeedback((current) => current === feedback ? null : current);
      }, 3000);
      return () => window.clearTimeout(timer);
    }
  }, [searchFeedback]);

  const currentSearchSnapshot: SearchConfigurationSnapshot = {
    provider: "duckduckgo",
    language: searchLanguage,
  };


  const testSearchConnection = async () => {
    if (isTestingSearch) {
      return;
    }

    setIsTestingSearch(true);
    setSearchFeedback({
      tone: "info",
      message: "正在测试搜索…",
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
        error?: string;
      };
      if (!response.ok || !payload.ok || !payload.testToken) {
        throw new Error(payload.error ?? "没能连上搜索服务，稍后再试一次。");
      }

      setSearchTestToken(payload.testToken);
      setTestedSearchSnapshot(currentSearchSnapshot);
      setSearchFeedback({
        tone: "success",
        message: "已连上搜索服务",
      });
    } catch (error) {
      setSearchTestToken(null);
      setTestedSearchSnapshot(null);
      setSearchFeedback({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "没能连上搜索服务，原来的设置还在。",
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
      message: "正在保存…",
    });
    try {
      let verifiedToken = JSON.stringify(testedSearchSnapshot) === JSON.stringify(currentSearchSnapshot) ? searchTestToken : null;
      if (!verifiedToken) {
        const tested = await fetch("/api/settings/search/test", {method:"POST",headers:{"Content-Type":"application/json","x-csrf-token":csrfToken},body:JSON.stringify(currentSearchSnapshot)});
        const result = await tested.json();
        if (!tested.ok || !result.ok || !result.testToken) throw new Error(result.error ?? "没能连上搜索服务，稍后再试一次。");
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
        throw new Error(await readApiError(response, "没能保存，稍后再试一次。"));
      }

      const savedSettings = (await response.json()) as SafeSettings;
      setSettings(savedSettings);
      setSearchLanguage(savedSettings.search.language);
      setSearchTestToken(null);
      setTestedSearchSnapshot(null);
      setSearchFeedback({
        tone: "success",
        message: "已开启资料搜索",
      });
      router.refresh();
    } catch (error) {
      setSearchFeedback({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "没能保存，原来的设置还在。稍后再试一次。",
      });
    } finally {
      setIsSavingSearch(false);
    }
  };
  return <section id="search-settings" className="settings-search">
            <div className="settings-search-heading settings-card-head">
              <h3>来源搜索</h3>
              <span
                className="settings-chip"
                data-tone={settings.search.status === "connected" ? "success" : "neutral"}
              >
                {settings.search.status === "connected" ? "● 已配置就绪" : "可选 · 保存后启用"}
              </span>
            </div>

            <p id="search-provider" className="settings-help">DuckDuckGo</p>
            <div className="settings-search-fields settings-field">
              <label htmlFor="search-language">搜索语言</label>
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
                className="settings-input"
              >
                <option value="en">English</option>
                <option value="zh-CN">中文</option>
              </select>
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
          </section>;
}
