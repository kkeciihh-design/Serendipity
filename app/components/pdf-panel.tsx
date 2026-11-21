"use client";
import { exportDraftMatches, appendExportFile } from "@/lib/export-client-state";
import { readJson, useExportRequest } from "./use-export-request";
import { businessFetch } from "@/lib/business-fetch";
import { useCallback, useEffect, useState } from "react";
import type { ExportFileSummary } from "@/lib/export-snapshot";
import { formatRedlineTime } from "@/lib/redlines";

type Panel = { plan: { versionNumber: number; editRevision: number; requestRevision: number; dates: string[] } | null; files: ExportFileSummary[] };
export function PdfPanel({ tripId }: { tripId: string }) {
  const endpoint = `/api/trips/${tripId}/exports`;
  const [data, setData] = useState<Panel | null>(null), [file, setFile] = useState<ExportFileSummary | null>(null);
  const [date, setDate] = useState("all"), [mode, setMode] = useState("complete"), [photos, setPhotos] = useState(true);
  const [address, setAddress] = useState(false), [seats, setSeats] = useState(false), [landmark, setLandmark] = useState(""), [confirmed, setConfirmed] = useState(false);
  const [previewUrl, setPreviewUrl] = useState(""), [previewError, setPreviewError] = useState(""), [retry, setRetry] = useState(0);
  const { pending, busy, error, run, cancel } = useExportRequest();
  const [stopped, setStopped] = useState(false);
  const read = useCallback(async () => {
    setStopped(false);
    await run("read", 15_000, async (controller) => {
      const r = await businessFetch(`${endpoint}?kind=pdf`, { cache: "no-store", signal: controller.signal });
      const body = await readJson<Panel>(r, "没能载入导出记录，请点「刷新」再试。");
      if (!controller.signal.aborted) { setData(body); setFile(body.files[0] ?? null); }
    });
  }, [endpoint, run]);
  useEffect(() => { void read(); return cancel; }, [read, cancel]);
  useEffect(() => {
    setPreviewUrl(""); setPreviewError(""); if (!file) return;
    const controller = new AbortController(); let url = "", disposed = false;
    const timer = setTimeout(() => controller.abort(), 20_000);
    void (async () => {
      try {
        const r = await businessFetch(`${endpoint}/${file.id}`, { cache: "no-store", signal: controller.signal });
        if (!r.ok || r.headers.get("content-type") !== "application/pdf") throw new Error("PDF预览加载失败，请重试或下载文件。");
        const blob = await r.blob(); if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob); setPreviewUrl(url);
      } catch { if (!disposed) setPreviewError(controller.signal.aborted ? "PDF预览读取超时，请重试。" : "PDF预览加载失败，请重试或下载文件。"); }
      finally { clearTimeout(timer); }
    })();
    return () => { disposed = true; controller.abort(); clearTimeout(timer); if (url) URL.revokeObjectURL(url); };
  }, [endpoint, file, retry]);
  async function generate() {
    setStopped(false);
    if (!data?.plan || !confirmed) return;
    const versionNumber = data.plan.versionNumber, editRevision = data.plan.editRevision;
    await run("generate", 75_000, async (controller) => {
      const r = await businessFetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ expectedPlanVersion: versionNumber, expectedEditRevision: editRevision, format: "pdf", options: { dates: date === "all" ? null : [date], includePrivateAddress: address, includeSeats: seats, publicLandmark: landmark }, pdfContent: { mode, includePhotos: photos } }) });
      const body = await readJson<{ file: ExportFileSummary }>(r, "没能生成，请重试。");
      if (!controller.signal.aborted) { setFile(body.file); setData((old) => old ? { ...old, files: appendExportFile(old.files, body.file) } : old); }
    });
  }
  const changed = file && !exportDraftMatches(file, { date, includePrivateAddress: address, includeSeats: seats, publicLandmark: landmark, pdfContent: { mode, includePhotos: photos } });
  return <div className="mt-6 grid items-start gap-6 lg:grid-cols-[var(--w-aside)_minmax(0,1fr)]">
    <div className="contents lg:block lg:space-y-5">
      <section aria-label="PDF导出选项" aria-busy={pending === "read"} className="rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-serif text-h3">准备旅行手册</h2><button onClick={read} disabled={busy} className="btn-ghost min-h-11 text-accent underline-offset-4 hover:underline disabled:cursor-not-allowed disabled:text-ink-disabled disabled:no-underline">重新读取</button></div>
        {pending === "read" ? <div aria-hidden="true" className="mt-4 space-y-4"><div className="h-11 rounded-lg bg-sunken" /><div className="h-11 rounded-lg bg-sunken" /><div className="h-11 rounded-lg bg-sunken" /></div> : error && error.kind === "read" ? <div role="alert" className="mt-3 rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger"><p>{error.message}</p><button disabled={busy} onClick={read} className="btn-secondary mt-2">刷新</button></div> : <p className="mt-1 text-small text-ink-tertiary">{data?.plan ? `当前计划 V${data.plan.versionNumber} · 编辑 E${data.plan.editRevision} · 需求 R${data.plan.requestRevision}` : data ? "请先保存旅行计划。" : "正在读取旅行资料…"}</p>}
        <fieldset hidden={pending === "read"} disabled={busy || !data?.plan} className="mt-4 space-y-4">
          <label className="grid gap-2 text-label text-ink-secondary">资料内容<select value={mode} onChange={(e) => { setMode(e.target.value); setConfirmed(false); }} className="field-control font-normal"><option value="complete">完整手册 · 含每日地图</option><option value="simplified">简化资料 · 无地图</option></select></label>
        <p className="text-small text-ink-tertiary">完整手册包含每日动线、行程、天气、预算和清单。建议地点按当日顺序绘制，出发前请核对入口。</p>
          <label className="grid gap-2 text-label text-ink-secondary">导出日期<select value={date} onChange={(e) => { setDate(e.target.value); setConfirmed(false); }} className="field-control font-normal"><option value="all">全部日期</option>{data?.plan?.dates.map((d, i) => <option key={d} value={d}>第 {i + 1} 天 · {d}</option>)}</select></label>
          <label className="flex min-h-11 items-center gap-3 text-body text-ink"><input type="checkbox" className="size-5 shrink-0 accent-accent" checked={photos} onChange={(e) => setPhotos(e.target.checked)} />包含许可照片</label>
          <label className="flex min-h-11 items-center gap-3 text-body text-ink"><input type="checkbox" className="size-5 shrink-0 accent-accent" checked={address} onChange={(e) => { setAddress(e.target.checked); setConfirmed(false); }} />包含私人起终点地址</label>
          {!address && <label className="grid gap-2 text-label text-ink-secondary">附近公共地标（选填）<input value={landmark} maxLength={100} onChange={(e) => { setLandmark(e.target.value); setConfirmed(false); }} placeholder="例如：市民中心南门" className="field-control font-normal" /></label>}
          <label className="flex min-h-11 items-center gap-3 text-body text-ink"><input type="checkbox" className="size-5 shrink-0 accent-accent" checked={seats} onChange={(e) => { setSeats(e.target.checked); setConfirmed(false); }} />包含票面座位</label>
          <p className="text-small text-ink-tertiary">私人地图标点始终隐藏；红线沿用原起点计算。地图为公开地点的当日动线示意图，虚线按日程顺序连接。下载后资料不自动更新。</p>
          <label className="flex min-h-11 items-center gap-3 font-semibold"><input type="checkbox" className="size-5 shrink-0 accent-accent" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />已确认以上隐私选项</label>
          <button disabled={!confirmed} aria-busy={pending === "generate"} onClick={generate} className="app-primary-cta inline-flex h-12 w-full items-center justify-center gap-2 text-label">{pending === "generate" ? "正在生成…" : "生成PDF预览"}</button>
        {error && error.kind === "generate" && <p role="alert" className="mt-3 rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger">{error.message}</p>}
        </fieldset>
        <p role="status" aria-live="polite" className="mt-3 flex min-h-6 flex-wrap items-center justify-between gap-2 text-small text-ink-secondary"><span>{stopped && "已停止等待。文件可能仍在生成，稍后点「刷新」看看。"}{!stopped && (pending === "generate" ? "正在准备旅行资料，请稍候…" : file ? `已生成，共 ${file.pdf?.pages} 页` : "")}</span>{pending === "generate" && <button onClick={() => { cancel(); setStopped(true); }} className="text-label text-accent hover:underline">停止等待</button>}</p>

      </section>
      {!!data?.files.length && <section aria-label="PDF导出记录" className="order-3 rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6"><h2 className="text-title text-ink">最近PDF导出</h2><p className="mt-2 text-sm text-graphite">最近20份，保存各自生成时的资料。</p><ul className="mt-3 space-y-3">{data.files.map((f) => <li key={f.id}><button disabled={busy} aria-pressed={f.id === file?.id} onClick={() => setFile(f)} className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left hover:bg-hover active:bg-pressed aria-pressed:bg-selected aria-pressed:text-accent disabled:cursor-not-allowed disabled:text-ink-disabled"><span>{f.pdfContent?.mode === "complete" ? "完整手册" : "简化资料"} · {f.pdf?.pages} 页</span><span>V{f.planVersion} / R{f.requestRevision} · {formatRedlineTime(f.generatedAt)}</span></button></li>)}</ul></section>}
    </div>
    <section aria-label="PDF手册预览" className="order-1 min-w-0 scroll-mt-6 rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6 lg:order-none">
      <h2 className="font-serif text-h3">PDF手册预览</h2>
      {file ? <><p className="mt-3 text-sm leading-7 text-graphite">{file.pdfContent?.mode === "complete" ? "完整手册" : "简化资料 · 无地图"} · 共 {file.pdf?.pages} 页 · {((file.pdf?.bytes ?? 0) / 1024 / 1024).toFixed(2)} MB<br />V{file.planVersion} / R{file.requestRevision} · 清单 {file.checklistRevision} / 执行 {file.executionRevision}<br />{formatRedlineTime(file.generatedAt)} · 静态快照，不自动更新</p>
        <p className="mt-2 text-sm text-graphite">{file.options.dates?.join("、") ?? "全部日期"} · {file.options.includePrivateAddress ? "含私人地址" : "地址隐藏"} · {file.options.includeSeats ? "含座位" : "座位隐藏"}</p>
        {changed && <p role="status" className="mt-3 rounded-lg border border-warning-line bg-warning-bg p-3 text-small text-warning">选项已改变，请生成新预览；当前下载仍是下面展示的旧文件。</p>}
        {(!file.requirementUpToDate || data?.plan?.versionNumber !== file.planVersion || data?.plan?.editRevision !== (file.editRevision ?? 0)) && <p className="mt-3 text-sm text-clay-ink">这份文件沿用生成时的计划资料；请核对是否需要重新生成。</p>}
        <div className="my-4 flex flex-wrap gap-3"><a href={`${endpoint}/${file.id}`} target="_blank" rel="noreferrer" className="btn-secondary disabled:cursor-not-allowed">打开PDF</a><a href={`${endpoint}/${file.id}?download=1`} download={file.filename} className="app-primary-cta inline-flex h-10 items-center justify-center gap-2 px-4 text-label">下载PDF</a></div>
        <p className="mb-4 text-sm leading-6 text-graphite">A4纵向，可保存后离线阅读或打印。若浏览器不支持内嵌预览，请打开或下载至文件查看器。</p>
        {previewError ? <div role="alert" className="rounded-lg bg-clay-soft p-4 text-clay-ink">{previewError}<button onClick={() => setRetry((v) => v + 1)} className="btn-secondary mt-3 disabled:cursor-not-allowed">重试PDF预览</button></div> : previewUrl ? <iframe title="PDF旅行手册全部页面" src={previewUrl} className="h-[75vh] min-h-96 w-full rounded-lg border border-sand" /> : <p className="py-16 text-center text-graphite">正在加载PDF预览…</p>}
      </> : <p className="my-20 text-center leading-8 text-graphite">选择内容并确认隐私选项，<br />生成可以保存和打印的旅行手册。</p>}
    </section>
  </div>;
}
