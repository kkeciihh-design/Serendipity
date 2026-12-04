"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";

const tabs = [
  { id: "ai-service", label: "AI 与偏好", note: "连接 AI 服务，告诉它你喜欢怎么玩。" },
  { id: "sources", label: "地图与联网服务", note: "选地图，看看天气、路线和图片服务能不能用。" },
  { id: "gallery", label: "首页风景", note: "挑选首页和封面用的风景图。" },
  { id: "data-management", label: "备份与密码", note: "备份和恢复旅行数据，查看密码与运行情况。" },
  { id: "runtime-logs", label: "运行日志", note: "只读查看运行记录，按状态、来源和链路排查问题。" },
] as const;
export type SettingsTabId = (typeof tabs)[number]["id"];

const sectionTabs: Record<string, SettingsTabId> = {
  "model-settings": "ai-service",
  "map-settings": "sources",
  "weather-settings": "sources",
  "search-settings": "sources",
  "travel-backup": "data-management",
};

export function SettingsTabs({ panels, preservePanels = true, locked = false }: {
  panels: Record<SettingsTabId, ReactNode>;
  preservePanels?: boolean;
  locked?: boolean;
}) {
  const [active, setActive] = useState<SettingsTabId>("ai-service");
  const [visited, setVisited] = useState<SettingsTabId[]>(["ai-service"]);
  const [horizontal, setHorizontal] = useState(false);
  const [anchor, setAnchor] = useState<{ id: string } | null>(null);
  const tablistRef = useRef<HTMLDivElement>(null);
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
    const query = window.matchMedia("(width < 48rem)");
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
      for (let parent = target?.parentElement; parent; parent = parent.parentElement) {
        if (parent instanceof HTMLDetailsElement) parent.open = true;
      }
      target?.scrollIntoView({ block: "start", behavior: "instant" });
      if (target) {
        if (target !== panel) target.tabIndex = -1;
        target.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [active, anchor]);
  useEffect(() => {
    const tablist = tablistRef.current;
    const tab = tablist?.querySelector<HTMLButtonElement>(`#tab-${active}`);
    if (horizontal && tablist && tab) {
      const left = tablist.scrollLeft + tab.getBoundingClientRect().left - tablist.getBoundingClientRect().left
        - tablist.clientWidth / 2 + tab.offsetWidth / 2;
      tablist.scrollTo({
        left,
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
      });
    }
  }, [active, horizontal]);
  function select(id: SettingsTabId) {
    setActive(id);
    setVisited(current => current.includes(id) ? current : [...current, id]);
    setAnchor(null);
    if (window.location.hash !== `#${id}`) window.history.pushState(null, "", `#${id}`);
  }
  return <div className="settings-layout">
    <aside className="settings-sidebar">
      <div ref={tablistRef} role="tablist" aria-label="设置分类" aria-orientation={horizontal ? "horizontal" : "vertical"}>{tabs.map((item, index) =>
        <button key={item.id} id={`tab-${item.id}`} type="button" role="tab" aria-selected={active === item.id}
          aria-controls={`panel-${item.id}`} tabIndex={active === item.id ? 0 : -1} onClick={() => select(item.id)}
          onKeyDown={event => {
            const forward = horizontal ? "ArrowRight" : "ArrowDown";
            const backward = horizontal ? "ArrowLeft" : "ArrowUp";
            if (![forward, backward, "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : (index + (event.key === forward ? 1 : -1) + tabs.length) % tabs.length;
            select(tabs[next].id); document.getElementById(`tab-${tabs[next].id}`)?.focus({ preventScroll: true });
          }}>{item.label}</button>)}</div>
      <Link className="settings-btn settings-sidebar-link" data-variant="text" href="/trips">已存旅程</Link>
    </aside>
    {tabs.filter(tab => active === tab.id || (preservePanels && visited.includes(tab.id))).map(tab => <div key={tab.id} className="settings-main" role="tabpanel" id={`panel-${tab.id}`} aria-labelledby={`tab-${tab.id}`} hidden={active !== tab.id} tabIndex={0}>
        <div className="settings-panel-intro"><h2>{tab.label}</h2><p>{locked ? "输入密码后才能修改这里的设置。" : tab.note}</p></div>
        <div className={`settings-modules settings-panel-${tab.id}`}>{panels[tab.id]}</div>
    </div>)}
  </div>;
}
