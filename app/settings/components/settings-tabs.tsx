"use client";
import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";

const tabs = [
  { id: "ai-service", label: "AI 模型与偏好", note: "选一位旅途助手，写下你的规划风格。" },
  { id: "sources", label: "地图、天气与联网源", note: "地图指引来路，天气陪伴启程。" },
  { id: "gallery", label: "山河壁纸画廊", note: "在实景与笔墨之间，收藏下一程向往。" },
  { id: "data-management", label: "数据备份与安全", note: "留一份旅行备份，安心继续下一程。" },
] as const;
export type SettingsTabId = (typeof tabs)[number]["id"];

const sectionTabs: Record<string, SettingsTabId> = {
  "model-settings": "ai-service",
  "map-settings": "sources",
  "weather-settings": "sources",
  "search-settings": "sources",
  "travel-backup": "data-management",
};

export function SettingsTabs({ panels, preservePanels = true }: {
  panels: Record<SettingsTabId, ReactNode>;
  preservePanels?: boolean;
}) {
  const [active, setActive] = useState<SettingsTabId>("ai-service");
  const [visited, setVisited] = useState<SettingsTabId[]>(["ai-service"]);
  const [horizontal, setHorizontal] = useState(false);
  const [anchor, setAnchor] = useState<{ id: string } | null>(null);
  useEffect(() => {
    const read = () => {
      let hash = window.location.hash.slice(1);
      try { hash = decodeURIComponent(hash); } catch { /* Unknown fragments use the default tab. */ }
      const id = sectionTabs[hash] ?? tabs.find(tab => tab.id === hash)?.id ?? "ai-service";
      setActive(id);
      setVisited(current => current.includes(id) ? current : [...current, id]);
      setAnchor(hash ? { id: hash === "travel-backup" ? "data-management" : hash } : null);
    };
    read(); window.addEventListener("hashchange", read);
    window.addEventListener("popstate", read);
    return () => { window.removeEventListener("hashchange", read); window.removeEventListener("popstate", read); };
  }, []);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 760px)");
    const update = () => setHorizontal(query.matches);
    update(); query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (!anchor) return;
    // Hash navigation can arrive before its lazily visited panel exists.
    // Wait for this commit, then reveal the requested section in that panel.
    const frame = requestAnimationFrame(() => {
      const panel = document.getElementById(`panel-${active}`);
      const section = document.getElementById(anchor.id);
      const target = section && panel?.contains(section) ? section : panel;
      target?.scrollIntoView({ block: "start", behavior: "instant" });
      if (target) {
        if (target !== panel) target.tabIndex = -1;
        target.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [active, anchor]);
  useEffect(() => { document.getElementById(`tab-${active}`)?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [active]);
  function select(id: SettingsTabId) {
    setActive(id);
    setVisited(current => current.includes(id) ? current : [...current, id]);
    setAnchor(null);
    if (window.location.hash !== `#${id}`) window.history.pushState(null, "", `#${id}`);
  }
  return <div className="settings-layout settings-tab-workspace">
    <aside className="settings-sidebar"><p className="studio-eyebrow" aria-hidden="true">WORKSPACE INDEX</p>
      <div role="tablist" aria-label="设置分类" aria-orientation={horizontal ? "horizontal" : "vertical"}>{tabs.map((item, index) =>
        <button key={item.id} id={`tab-${item.id}`} type="button" role="tab" aria-selected={active === item.id}
          aria-controls={`panel-${item.id}`} tabIndex={active === item.id ? 0 : -1} onClick={() => select(item.id)}
          onKeyDown={event => {
            const forward = horizontal ? "ArrowRight" : "ArrowDown";
            const backward = horizontal ? "ArrowLeft" : "ArrowUp";
            if (![forward, backward, "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + (event.key === forward ? 1 : -1) + tabs.length) % tabs.length;
            select(tabs[next].id); document.getElementById(`tab-${tabs[next].id}`)?.focus();
          }}><span>{String(index + 1).padStart(2, "0")}</span>{item.label}</button>)}</div>
      <div className="settings-health"><span className="health-dot" /><span className="settings-desk-motto">山水之间，自有方向。</span><Link href="/trips">我的旅行 ↗</Link></div>
    </aside>
    {tabs.filter(tab => active === tab.id || (preservePanels && visited.includes(tab.id))).map(tab => <div key={tab.id} className="settings-main" role="tabpanel" id={`panel-${tab.id}`} aria-labelledby={`tab-${tab.id}`} hidden={active !== tab.id} tabIndex={0}>
        <div className="settings-panel-intro"><p className="studio-eyebrow">PERSONAL ATLAS</p><h2>{tab.label}</h2><p>{tab.note}</p></div>
        <div className={`settings-modules ${tab.id === "sources" ? "settings-source-columns" : `settings-panel-${tab.id}`}`}>{panels[tab.id]}</div>
    </div>)}
  </div>;
}
