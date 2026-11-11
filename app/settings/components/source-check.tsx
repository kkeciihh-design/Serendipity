"use client";
import { useState } from "react";
export type BuiltinSource = "osm" | "nominatim" | "osrm" | "weather" | "commons";
export function SourceCheck({ source, name, csrfToken }: { source: BuiltinSource; name: string; csrfToken: string }) {
  const [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  const [state, setState] = useState<"unchecked" | "checking" | "success" | "error">("unchecked");
  async function check() {
    if (busy) return;
    setBusy(true); setState("checking"); setMessage("");
    try {
      const response = await fetch("/api/settings/sources/check", { method: "POST", headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken }, body: JSON.stringify({ source }), signal: AbortSignal.timeout(16000) });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error ?? "连接暂时不畅，请稍后重试。");
      setState("success");
    } catch (error) { setState("error"); setMessage(error instanceof Error && error.name !== "TimeoutError" ? error.message : "连接超时，请稍后重试。"); }
    finally { setBusy(false); }
  }
  const labels = { unchecked: "未检测", checking: "检测中…", success: "检测通过", error: "检测失败" };
  return <div className="builtin-source" data-source={source} data-check-state={state}>
    <div><strong>{name}</strong><span className="source-ready" role="status" data-state={state === "success" ? "success" : state === "error" ? "error" : "pending"}>免配置直连 · {labels[state]}</span></div>
    <button type="button" className="settings-btn" data-variant="secondary" data-size="sm" onClick={() => void check()} disabled={busy}>{busy ? "检测中…" : "连通检测"}</button>
    {state === "error" && <p className="settings-help" data-tone="error" role="alert">{message}</p>}
  </div>;
}
