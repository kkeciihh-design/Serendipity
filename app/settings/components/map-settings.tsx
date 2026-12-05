"use client";
import { useEffect, useState } from "react";
import type { SafeMapSettings } from "@/lib/map-settings";
import { MapCanvas } from "@/app/components/map-canvas";

const fields = [ ["browserKey", "浏览器 Key（Web 端 JS API）"], ["webServiceKey", "Web 服务 Key"], ["securityCode", "JS API 安全密钥"] ] as const;
const emptyMarkers: [] = [];
export function MapSettings({ csrfToken }: { csrfToken: string }) {
  const [settings, setSettings] = useState<SafeMapSettings | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [keys, setKeys] = useState({ browserKey: "", webServiceKey: "", securityCode: "" });
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [testToken, setTestToken] = useState("");
  const [previewId, setPreviewId] = useState(0);
  const [ready, setReady] = useState(false);
  const [freePreview, setFreePreview] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/settings/map", { signal: controller.signal }).then(async (response) => {
      const data = await response.json(); if (!response.ok) throw new Error(data.error ?? "地图设置读取失败。");
      if (!controller.signal.aborted) setSettings(data);
    }).catch((error) => { if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : "地图设置读取失败。"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [loadAttempt]);
  const post = async (url: string, body: object) => {
    const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken }, body: JSON.stringify(body) });
    const data = await response.json(); if (!response.ok) throw new Error(data.error ?? "地图配置操作失败。"); return data;
  };
  const test = async () => {
    setBusy(true); setTestToken(""); setReady(false); setFreePreview(false); setFeedback("正在测试地点搜索与静态图…");
    try { const data = await post("/api/settings/map/test", keys); setTestToken(data.testToken); setPreviewId((value) => value + 1); setFeedback("地点搜索与静态图已返回，请等待下方浏览器地图加载后保存。"); }
    catch (error) { setFeedback(error instanceof Error ? error.message : "测试失败，原配置保留。"); }
    finally { setBusy(false); }
  };
  const save = async (free = false) => {
    setBusy(true);
    try { const data = await post("/api/settings/map", free ? { provider: "osm" } : { testToken, browserMapLoaded: ready }); setSettings(data); setKeys({ browserKey: "", webServiceKey: "", securityCode: "" }); setTestToken(""); setFreePreview(false); setReady(false); setFeedback(free ? "已启用免费地图，无需 Key。" : "高德地图已配置就绪。"); }
    catch (error) { setFeedback(error instanceof Error ? error.message : "保存失败，原配置保留。"); }
    finally { setBusy(false); }
  };
  return <section id="map-settings" className="dashboard-card" aria-label="地图服务设置">
    <div className="settings-card-head"><h2>地图服务</h2>{settings ? <span className="settings-chip" data-tone="success">{settings.provider === "amap" ? "高德地图" : "OpenStreetMap"}</span> : null}</div>
    {loading ? <p role="status" data-review-loading className="settings-help">正在读取地图设置…</p> : null}
    {loadError ? <div role="alert" className="settings-feedback" data-tone="error"><p>{loadError}</p><button type="button" className="settings-btn mt-3" data-variant="secondary" onClick={() => { setLoadError(""); setLoading(true); setLoadAttempt((value) => value + 1); }}>重试读取地图设置</button></div> : null}
    <p className="settings-help">默认使用免费地图，无需 Key；也可按需配置高德地图。</p>
    <details className="source-details settings-advanced"><summary>使用范围与许可</summary><p>适合本机个人旅行规划。公共地点搜索由 Nominatim 提供，手动提交、每秒最多一次，缓存 24 小时。请使用公共地标；不提供批量离线下载。</p><div className="settings-links"><a href="https://operations.osmfoundation.org/policies/nominatim/" target="_blank" rel="noreferrer">搜索使用规则</a><a href="https://operations.osmfoundation.org/policies/tiles/" target="_blank" rel="noreferrer">地图使用规则</a><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">署名与许可</a></div></details>
    <div className="settings-actions">
      {settings?.provider === "amap" ? <button disabled={busy} onClick={() => void save(true)} className="settings-btn" data-variant="secondary">切回免费地图</button> : <button disabled={busy || !settings} className="settings-btn" data-variant="secondary" onClick={() => { setTestToken(""); setReady(false); setFreePreview(true); setPreviewId((value) => value + 1); }}>测试免费地图加载</button>}
    </div>
    {freePreview ? <div className="mt-4"><MapCanvas key={previewId} markers={emptyMarkers} focusEventId={null} onReady={setReady} /><p role="status" className="settings-help mt-2">{ready ? "免费地图已加载，可拖动、缩放。地点搜索在旅行详情中按需使用。" : "等待地图加载…"}</p></div> : null}
    <details className="settings-advanced"><summary>可选：高德地图</summary>
      <p className="settings-help">当前免费方案无需填写。高德需自行取得对应类型的 Key，并核对账号额度、域名和用途权限。已保存项可留空沿用；服务端密钥不会发送给地图页面。</p>
      <a href="https://console.amap.com/dev/key/app" target="_blank" rel="noreferrer" className="settings-links">高德控制台</a>
      <div className="mt-3 grid gap-3">{fields.map(([name, label]) => <label key={name} className="settings-field">{label}<input type="password" autoComplete="new-password" value={keys[name]} disabled={busy} maxLength={160} className="settings-input" onChange={(event) => { setKeys({ ...keys, [name]: event.target.value }); setTestToken(""); setReady(false); }} /></label>)}</div>
      {!ready || !testToken ? <p id="map-save-help" className="settings-help mt-4">请先测试高德配置，并等待下方地图预览加载完成后保存。</p> : null}
      <div className="settings-actions"><button type="button" className="settings-btn" data-variant="secondary" disabled={busy || !settings} onClick={() => void test()}>{busy ? "处理中…" : "测试高德配置"}</button><button type="button" className="app-primary-cta settings-btn" aria-describedby={!ready || !testToken ? "map-save-help" : undefined} disabled={busy || !ready || !testToken} onClick={() => void save()}>保存并使用高德</button></div>
      {testToken ? <div className="mt-4"><MapCanvas key={previewId} markers={emptyMarkers} focusEventId={null} preview onReady={setReady} /><p className="settings-help mt-2">{ready ? "浏览器地图已加载，可以保存。" : "等待浏览器地图测试；失败时不会覆盖当前配置。"}</p></div> : null}
    </details>
    {feedback ? <p role="status" className="settings-feedback">{feedback}</p> : null}
  </section>;
}
