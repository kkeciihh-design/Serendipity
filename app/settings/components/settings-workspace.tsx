"use client";

import { useRef, useState } from "react";
import { SettingsTabs } from "./settings-tabs";
import { RuntimeLogs } from "./runtime-logs";
import type { SafeSettings } from "@/lib/settings";
import { MapSettings } from "./map-settings";
import { WeatherSettings } from "./weather-settings";
import { SourceCheck } from "./source-check";
import { BackupManager } from "./backup-manager";
import { SettingsGallery } from "@/app/components/gallery-studio";
import { AiConnectionSection } from "./ai-connection-section";
import { PromptSettingsSection } from "./prompt-settings-section";
import { SearchSettingsSection } from "./search-settings-section";
import { AccessSessionSection } from "./access-session-section";

export function SettingsWorkspace({
  initialSettings,
  csrfToken,
}: {
  initialSettings: SafeSettings;
  csrfToken: string;
}) {
  const initialSettingsRef = useRef(initialSettings);
  const [settings, setSettings] = useState(initialSettings);

  return <SettingsTabs panels={{
    "ai-service": <>
      <AiConnectionSection initialSettings={initialSettingsRef.current} settings={settings} setSettings={setSettings} csrfToken={csrfToken} />

      <PromptSettingsSection initialSettings={initialSettingsRef.current} settings={settings} setSettings={setSettings} csrfToken={csrfToken} />
    </>,
    sources: <div className="settings-sources">
      <MapSettings csrfToken={csrfToken}/>
      <details className="dashboard-card settings-advanced settings-diagnostics">
        <summary>网络与数据源诊断（高级）</summary>
        <div className="settings-panel-sources settings-source-stack">
          <p className="settings-help">遇到地图、天气或资料加载问题时，可在这里手动检测各项服务。</p>
          <SourceCheck source="osm" name="OpenStreetMap · 地图" csrfToken={csrfToken}/>
          <SourceCheck source="nominatim" name="Nominatim · 地理编码" csrfToken={csrfToken}/>
          <SourceCheck source="osrm" name="OSRM · 路线" csrfToken={csrfToken}/>
          <SourceCheck source="commons" name="Wikimedia Commons · 图库" csrfToken={csrfToken}/>
          <WeatherSettings csrfToken={csrfToken}/>
          <SearchSettingsSection initialSettings={initialSettingsRef.current} settings={settings} setSettings={setSettings} csrfToken={csrfToken} />

        </div>
      </details>
    </div>,
    gallery: <SettingsGallery/>,
    "runtime-logs": <RuntimeLogs />,
    "data-management": <>
      <BackupManager csrfToken={csrfToken} />
      <AccessSessionSection settings={settings} csrfToken={csrfToken} />
    </>,
  }}/>;
}
