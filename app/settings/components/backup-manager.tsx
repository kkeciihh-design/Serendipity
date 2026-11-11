"use client";
import { useState } from "react";
import { Download, FileJson, RotateCcw } from "lucide-react";
import { businessFetch } from "@/lib/business-fetch";
import type { previewRestore } from "@/scripts/restore-core.mjs";
import { useInstanceStatus } from "@/app/components/use-instance-status";

type Preview = ReturnType<typeof previewRestore> & { previewToken: string };
export function BackupManager({ csrfToken }: { csrfToken: string }) {
  const [backup, setBackup] = useState<unknown>(null), [filename, setFilename] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null), [confirmed, setConfirmed] = useState(false);
  const { state, error: statusError, refresh, trackRestore } = useInstanceStatus();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState(""), [message, setMessage] = useState("");
  async function checkAvailable() {
    const latest = await refresh();
    if (!latest) throw new Error("暂时无法确认恢复状态，请检查连接后重试。");
    if (latest.activeRestoreId) throw new Error("旅行数据正在恢复，请等待处理完成后重试。");
  }
  async function post(body: unknown) {
    const response = await businessFetch("/api/settings/backup", { method: "POST", headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken }, body: JSON.stringify(body) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error ?? "恢复处理失败。");
    return result;
  }
  async function select(file?: File) {
    setPreview(null); setConfirmed(false); setBackup(null); setError(""); setMessage(""); setFilename(file?.name ?? "");
    if (!file) return;
    setBusy("正在校验备份");
    try {
      await checkAvailable();
      if (file.size > 64 * 1024 * 1024) throw new Error("备份超过64 MiB上限。");
      let content; try { content = JSON.parse(await file.text()); } catch { throw new Error("文件不是有效的JSON旅行备份。"); }
      const result = await post({ action: "preview", backup: content });
      setBackup(content); setPreview(result);
    } catch (e) { setError(e instanceof Error ? e.message : "校验失败。"); }
    finally { setBusy(""); }
  }
  async function download() {
    setBusy("正在生成备份"); setError("");
    try {
      await checkAvailable();
      const r = await fetch("/api/settings/backup", { cache: "no-store" });
      if (!r.ok) throw new Error((await r.json()).error ?? "下载失败。");
      const url = URL.createObjectURL(await r.blob()), a = document.createElement("a");
      a.href = url; a.download = `Serendipity-backup-${new Date().toISOString().slice(0, 10)}.json`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000); setMessage("旅行备份已生成，请保留下载的JSON文件。");
    } catch (e) { setError(e instanceof Error ? e.message : "下载失败。"); }
    finally { setBusy(""); }
  }
  async function restore(resume = false) {
    if (!resume && (!confirmed || !preview || !backup)) return;
    setBusy(resume ? "正在接续恢复处理" : "恢复中，业务写入已暂停"); setError(""); setMessage("");
    let stopWatching: (() => void) | undefined;
    try {
      if (!resume) await checkAvailable();
      stopWatching = trackRestore();
      await post(resume ? { action: "resume" } : { action: "restore", backup, previewToken: preview!.previewToken, confirmed: true });
      setPreview(null); setBackup(null); setConfirmed(false);
      setMessage("恢复处理完成。请重新载入页面，读取恢复后的旅行数据。");
    } catch (e) { setError(e instanceof Error ? e.message : "恢复失败，请查看恢复记录。"); }
    finally { stopWatching?.(); setBusy(""); await refresh(); }
  }
  return <section id="data-management" aria-labelledby="backup-heading" className="dashboard-card">
    <div className="settings-card-head"><div>
      <p className="text-sm font-medium text-sage">数据管理</p><h2 id="backup-heading" className="mt-1 text-title font-semibold text-ink">留一份旅行备份</h2>
      <p className="settings-help">保存旅行需求、计划历史、票据必要信息、费用、来源、清单和执行进度。升级或换电脑后，可用同一份文件恢复。</p>
    </div></div>
    <p className="settings-help">备份包含旅行资料，请妥善保管；服务密钥、会话、票据原图与画廊照片不在旅行 JSON 中。恢复后可重新导出旅途资料。</p>
    <div className="settings-actions">
      <button type="button" className="app-primary-cta settings-btn" disabled={!!busy || !!state?.activeRestoreId} onClick={download}><Download aria-hidden="true" />下载旅行备份</button>
      <label className="settings-btn settings-file-btn" data-variant="secondary"><FileJson aria-hidden="true" />从备份恢复
        <input aria-label="选择旅行备份" type="file" accept=".json,application/json" className="sr-only" disabled={!!busy || !!state?.activeRestoreId} onChange={(e) => { void select(e.target.files?.[0]); e.target.value = ""; }} />
      </label>
    </div>
    {filename && <p className="settings-help break-all">已选择：{filename}</p>}
    {preview && <div className="settings-restore-preview">
      <h3 className="text-title font-semibold text-ink">恢复摘要与影响范围</h3>
      <p>备份包含 <strong>{preview.incoming.trips} 趟旅行</strong>、{preview.incoming.plans} 个计划版本、{preview.incoming.events} 条历史事件。创建于 {new Date(preview.incoming.createdAt).toLocaleString("zh-CN")}。</p>
      {!!preview.incoming.titles.length && <p className="break-words">{preview.incoming.titles.join("、")}{preview.incoming.trips > 20 ? "等" : ""}</p>}
      <p>当前 {preview.current.trips} 趟旅行及其全部历史将被备份中的内容替换，不会合并。{preview.incoming.trips === 0 ? "这是一份空备份，恢复后旅行列表将为空。" : ""}</p>
      <p>确认后暂停写入，先在本机制作并验证安全副本。失败时保护原数据或回退；完成处理后，所有旧页面须重新载入。</p>
      <label className="settings-check"><input type="checkbox" checked={confirmed} disabled={!!busy} onChange={(e) => setConfirmed(e.target.checked)} />我已核对，确认用此备份替换当前全部旅行数据。</label>
      <button type="button" disabled={!confirmed || !!busy} onClick={() => restore()} className="settings-btn mt-3" data-variant="danger"><RotateCcw aria-hidden="true" />确认恢复旅行</button>
    </div>}
    {busy && <p role="status" className="settings-feedback">{busy}…</p>}
    {state?.activeRestoreId && <div role="status" className="settings-feedback" data-tone="warning"><p>恢复处理中，业务写入暂停。处理未完成时可接续，安全副本保留在本机。</p><button disabled={!!busy} className="settings-btn mt-2" data-variant="secondary" data-size="sm" onClick={() => restore(true)}>接续未完成的恢复</button></div>}
    {error && <p role="alert" className="settings-feedback" data-tone="error">{error}</p>}
    {statusError && !error && <p role="status" className="settings-help">{statusError}<button type="button" className="settings-btn" data-variant="text" onClick={() => { void refresh(); }}>重试状态检查</button></p>}
    {message && <p role="status" className="settings-feedback" data-tone="success">{message}</p>}
    {state?.history.length ? <div className="settings-history"><h3 className="text-title font-semibold text-ink">恢复记录</h3><ul>{state.history.map((item) => <li key={item.id}><span className="text-graphite">{new Date(item.startedAt).toLocaleString("zh-CN")} · {item.source === "technical" ? "技术恢复" : "网页恢复"}</span><p>{item.message}</p></li>)}</ul></div> : null}
  </section>;
}
