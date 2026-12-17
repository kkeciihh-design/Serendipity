"use client";
import { useEffect, useState } from "react";
import { Download, FileJson, RotateCcw } from "lucide-react";
import { businessFetch } from "@/lib/business-fetch";
import type { previewRestore } from "@/scripts/restore-core.mjs";
import { useInstanceStatus } from "@/app/components/use-instance-status";

type Preview = ReturnType<typeof previewRestore> & { previewToken: string };
type BackupSuccess = { kind: "download" | "restore"; text: string };
export function BackupManager({ csrfToken }: { csrfToken: string }) {
  const [backup, setBackup] = useState<unknown>(null), [filename, setFilename] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null), [confirmed, setConfirmed] = useState(false);
  const { state, error: statusError, refresh, trackRestore } = useInstanceStatus();
  const [busy, setBusy] = useState("");
  const [error, setError] = useState(""), [message, setMessage] = useState<BackupSuccess | null>(null);

  useEffect(() => {
    if (message && message.kind === "download") {
      const timer = window.setTimeout(() => {
        setMessage((current) => current === message ? null : current);
      }, 3000);
      return () => window.clearTimeout(timer);
    }
  }, [message]);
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
    setPreview(null); setConfirmed(false); setBackup(null); setError(""); setMessage(null); setFilename(file?.name ?? "");
    if (!file) return;
    setBusy("正在检查备份文件");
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
      setTimeout(() => URL.revokeObjectURL(url), 1000); setMessage({ kind: "download", text: "旅行备份已生成，请保留下载的JSON文件。" });
    } catch (e) { setError(e instanceof Error ? e.message : "下载失败。"); }
    finally { setBusy(""); }
  }
  async function restore(resume = false) {
    if (!resume && (!confirmed || !preview || !backup)) return;
    setBusy(resume ? "正在接续恢复处理" : "恢复中，业务写入已暂停"); setError(""); setMessage(null);
    let stopWatching: (() => void) | undefined;
    try {
      if (!resume) await checkAvailable();
      stopWatching = trackRestore();
      await post(resume ? { action: "resume" } : { action: "restore", backup, previewToken: preview!.previewToken, confirmed: true });
      setPreview(null); setBackup(null); setConfirmed(false);
      setMessage({ kind: "restore", text: "恢复处理完成。请重新载入页面，读取恢复后的旅行数据。" });
    } catch (e) { setError(e instanceof Error ? e.message : "恢复失败，请查看恢复记录。"); }
    finally { stopWatching?.(); setBusy(""); await refresh(); }
  }
  return <section id="data-management" aria-labelledby="backup-heading" className="dashboard-card settings-backup">
    <div className="settings-card-head"><h3 id="backup-heading">旅行备份</h3></div>
    <p className="settings-help">保存旅行需求、计划历史、票据必要信息、费用、来源、清单和执行进度。升级或换电脑后，可用同一份文件恢复。</p>
    <p className="settings-help">备份包含旅行资料，请妥善保管；服务密钥、登录状态、票据原图与画廊照片不在旅行备份文件（JSON）中。恢复文件最大为 64 MiB。</p>
    <div className="settings-actions">
      <button type="button" className="app-primary-cta settings-btn" disabled={!!busy || !!state?.activeRestoreId} onClick={download}><Download aria-hidden="true" />下载旅行备份</button>
      <label className="settings-btn settings-file-btn" data-variant="secondary"><FileJson aria-hidden="true" />从备份恢复
        <input aria-label="选择旅行备份" type="file" accept=".json,application/json" className="sr-only" disabled={!!busy || !!state?.activeRestoreId} onChange={(e) => { void select(e.target.files?.[0]); e.target.value = ""; }} />
      </label>
    </div>
    {filename && <p className="settings-help break-all">已选择：{filename}</p>}
    {preview && <div className="settings-restore-preview">
      <h4>用这份备份替换现在的旅行？</h4>
      <p>恢复会清除应用里的旧导出记录和生成文件。已下载到设备的文件不受影响，恢复后可重新导出。</p>
      <p>备份包含 <strong>{preview.incoming.trips} 趟旅行</strong>、{preview.incoming.plans} 个计划版本、{preview.incoming.events} 条历史事件。创建于 {new Date(preview.incoming.createdAt).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" })}。</p>
      {!!preview.incoming.titles.length && <p className="break-words">{preview.incoming.titles.join("、")}{preview.incoming.trips > 20 ? "等" : ""}</p>}
      <p>当前 {preview.current.trips} 趟旅行及其全部历史将被备份中的内容替换，不会合并。{preview.incoming.trips === 0 ? "这是一份空备份，恢复后旅行列表将为空。" : ""}</p>
      <p>确认后暂停写入，先在本机制作并验证安全副本。失败时保护原数据或回退；完成处理后，所有旧页面须重新载入。</p>
      <label className="settings-check"><input type="checkbox" checked={confirmed} disabled={!!busy} onChange={(e) => setConfirmed(e.target.checked)} />我已核对，确认用此备份替换当前全部旅行数据。</label>
      <button type="button" disabled={!confirmed || !!busy} onClick={() => restore()} className="settings-btn mt-3" data-variant="danger"><RotateCcw aria-hidden="true" />确认恢复旅行</button>
    </div>}
    {busy && <p role="status" className="settings-feedback">{busy}…</p>}
    {state?.activeRestoreId && <div role="status" className="settings-feedback" data-tone="warning"><p>恢复处理中，业务写入暂停。处理未完成时可接续，安全副本保留在本机。</p><button type="button" disabled={!!busy} className="settings-btn mt-2" data-variant="secondary" data-size="sm" onClick={() => restore(true)}>继续恢复</button></div>}
    {error && <p role="alert" className="settings-feedback" data-tone="error">{error}</p>}
    {statusError && !error && <p role="status" className="settings-help">{statusError}<button type="button" className="settings-btn" data-variant="text" onClick={() => { void refresh(); }}>重新检查</button></p>}
    {message && <p role="status" className="settings-feedback" data-tone="success">
      {message.text}
      {message.kind === "restore" && <> {" "}<button type="button" className="settings-btn" data-variant="text" onClick={() => location.reload()}>刷新页面</button></>}
    </p>}
    {state?.history.length ? <div className="settings-history">
      <h4>恢复记录</h4>
      <ul>{state.history.map((item) => <li key={item.id}>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <time dateTime={item.startedAt}>{new Date(item.startedAt).toLocaleString("zh-CN", { dateStyle: "medium", timeStyle: "short" })}</time>
          <span>· {item.source === "technical" ? "技术恢复" : "网页恢复"}</span>
        </div>
        <p>{item.message}</p>
      </li>)}</ul>
    </div> : null}
  </section>;
}
