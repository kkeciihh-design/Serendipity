"use client";
import { exportDraftMatches, appendExportFile, describeExportOptions, isExportOutdated } from "@/lib/export-client-state";
import { readJson, useExportRequest } from "./use-export-request";
import { businessFetch } from "@/lib/business-fetch";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Check, LoaderCircle, RotateCw } from "lucide-react";
import { formatDayDate, formatMoment } from "@/lib/trip-format";
import type { ExportFileSummary } from "@/lib/export-snapshot";
import { formatRedlineTime } from "@/lib/redlines";

type Panel = { plan: { versionNumber: number; editRevision: number; requestRevision: number; dates: string[] } | null; files: ExportFileSummary[] };
export function PdfPanel({ tripId }: { tripId: string }) {
  const id = useId();
  const endpoint = `/api/trips/${tripId}/exports`;
  const [data, setData] = useState<Panel | null>(null), [file, setFile] = useState<ExportFileSummary | null>(null);
  const [date, setDate] = useState("all"), [mode, setMode] = useState("complete"), [photos, setPhotos] = useState(true);
  const [address, setAddress] = useState(false), [seats, setSeats] = useState(false), [landmark, setLandmark] = useState(""), [confirmed, setConfirmed] = useState(false);
  const [previewUrl, setPreviewUrl] = useState(""), [previewError, setPreviewError] = useState(""), [retry, setRetry] = useState(0);
  const { pending, busy, error, run, cancel } = useExportRequest();
  const [stopped, setStopped] = useState(false);
  const [generatedMessage, setGeneratedMessage] = useState("");
  const preview = useRef<HTMLElement | null>(null);
  const read = useCallback(async () => {
    setStopped(false);
    await run("read", 15_000, async (controller) => {
      const r = await businessFetch(`${endpoint}?kind=pdf`, { cache: "no-store", signal: controller.signal });
      const body = await readJson<Panel>(r, "没能载入导出记录，请点「刷新」再试。");
      if (!controller.signal.aborted) { setData(body); setFile(body.files[0] ?? null); setGeneratedMessage(""); }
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
    setGeneratedMessage("");
    const versionNumber = data.plan.versionNumber, editRevision = data.plan.editRevision;
    await run("generate", 75_000, async (controller) => {
      const r = await businessFetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ expectedPlanVersion: versionNumber, expectedEditRevision: editRevision, format: "pdf", options: { dates: date === "all" ? null : [date], includePrivateAddress: address, includeSeats: seats, publicLandmark: landmark }, pdfContent: { mode, includePhotos: photos } }) });
      const body = await readJson<{ file: ExportFileSummary }>(r, "没能生成，请重试。");
      if (!controller.signal.aborted) { setFile(body.file); setData((old) => old ? { ...old, files: appendExportFile(old.files, body.file) } : old); setGeneratedMessage(`已生成，共 ${body.file.pdf?.pages} 页`); }
    });
  }
  const plan = data && data.plan;
  const changed = file && !exportDraftMatches(file, { date, includePrivateAddress: address, includeSeats: seats, publicLandmark: landmark, pdfContent: { mode, includePhotos: photos } });
  const outdated = file && isExportOutdated(file, plan);
  const loading = !data && !error;
  function renderHistoryFile(f: ExportFileSummary) {
    return <li key={f.id}><button disabled={busy} aria-pressed={f.id === file?.id} onClick={() => { setFile(f); setGeneratedMessage(""); if (window.matchMedia("(width < 64rem)").matches) preview.current?.scrollIntoView({ block: "start" }); }} className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left hover:bg-hover active:bg-pressed aria-pressed:bg-selected aria-pressed:text-accent disabled:cursor-not-allowed disabled:text-ink-disabled">
      <span className="min-w-0"><span className="block text-label text-ink">{formatMoment(f.generatedAt)}</span><span className="block truncate text-small text-ink-tertiary">{describeExportOptions(f)}</span></span>
      <span className="flex shrink-0 items-center gap-2 text-small text-ink-tertiary"><span>{f.pdf?.pages} 页</span>{f.id === file?.id && <Check className="size-4 shrink-0" aria-hidden="true" />}</span>
    </button></li>;
  }
  return <div className="mt-6 grid items-start gap-6 lg:grid-cols-[var(--w-aside)_minmax(0,1fr)] lg:grid-rows-[auto_1fr]">
    <section aria-labelledby={`${id}-settings`} aria-busy={pending === "read" || loading} className="rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6 lg:col-start-1 lg:row-start-1">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 id={`${id}-settings`} className="font-serif text-h3">准备旅行手册</h2><button onClick={read} disabled={busy} className="inline-flex min-h-11 items-center gap-1 text-label text-accent underline-offset-4 hover:underline disabled:cursor-not-allowed disabled:text-ink-disabled disabled:no-underline"><RotateCw className="size-4" aria-hidden="true" />刷新</button></div>
      {pending === "read" || loading ? <div aria-hidden="true" className="mt-4 space-y-4"><div className="h-11 rounded-lg bg-sunken" /><div className="h-11 rounded-lg bg-sunken" /><div className="h-11 rounded-lg bg-sunken" /></div> : error && error.kind === "read" ? <div role="alert" className="mt-3 rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger"><p>{error.message}</p><button disabled={busy} onClick={read} className="btn-secondary mt-2 disabled:cursor-not-allowed"><RotateCw className="size-4" aria-hidden="true" />刷新</button></div> : <p className="mt-1 text-small text-ink-tertiary">{plan ? `基于第 ${plan.versionNumber} 版行程` : data ? "这趟旅行还没有可导出的行程，先回到行程页生成一版。" : "正在载入…"}</p>}
      <div hidden={pending === "read" || loading} className="mt-4 space-y-6">
        <fieldset disabled={!plan || pending === "generate"}>
          <legend className="text-label text-ink-secondary">内容</legend>
          <div className="mt-4 space-y-4">
            <label className="grid gap-2 text-label text-ink-secondary">资料内容<select value={mode} onChange={(e) => { setMode(e.target.value); setConfirmed(false); }} className="field-control font-normal"><option value="complete">完整手册 · 含每日地图</option><option value="simplified">简化资料 · 无地图</option></select></label>
            <p className="text-small text-ink-tertiary">完整手册包含每日动线、行程、天气、预算和清单。建议地点按当日顺序绘制，出发前请核对入口。</p>
            <label className="grid gap-2 text-label text-ink-secondary">导出日期<select value={date} onChange={(e) => { setDate(e.target.value); setConfirmed(false); }} className="field-control font-normal"><option value="all">全部日期</option>{plan && plan.dates.map((d, i) => <option key={d} value={d}>第 {i + 1} 天 · {formatDayDate(d)}</option>)}</select></label>
            <label className="flex min-h-11 items-center gap-3 text-body text-ink"><input type="checkbox" className="size-5 shrink-0 accent-accent" checked={photos} onChange={(e) => setPhotos(e.target.checked)} />附上景点照片</label>
          </div>
        </fieldset>
        <fieldset disabled={!plan || pending === "generate"}>
          <legend className="text-label text-ink-secondary">隐私</legend>
          <div className="mt-4 space-y-4">
            <label className="flex min-h-11 items-center gap-3 text-body text-ink"><input type="checkbox" className="size-5 shrink-0 accent-accent" checked={address} onChange={(e) => { setAddress(e.target.checked); setConfirmed(false); }} />显示家和住处等私人地址</label>
            {!address && <label className="grid gap-2 text-label text-ink-secondary">用附近地标代替（选填）<input value={landmark} maxLength={100} onChange={(e) => { setLandmark(e.target.value); setConfirmed(false); }} placeholder="例如：市民中心南门" className="field-control font-normal" /><span className="text-small text-ink-tertiary">只用来帮你认路，出发时间仍按原出发地计算。</span></label>}
            <label className="flex min-h-11 items-center gap-3 text-body text-ink"><input type="checkbox" className="size-5 shrink-0 accent-accent" checked={seats} onChange={(e) => { setSeats(e.target.checked); setConfirmed(false); }} />显示座位号</label>
            <p className="text-small text-ink-tertiary">私人地图标点始终隐藏；红线沿用原起点计算。地图为公开地点的当日动线示意图，虚线按日程顺序连接。下载后资料不自动更新。</p>
            <label className="flex min-h-11 items-center gap-3 text-body font-semibold text-ink"><input type="checkbox" className="size-5 shrink-0 accent-accent" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />已确认以上隐私选项</label>
          </div>
        </fieldset>
        <button disabled={busy || !plan || !confirmed} aria-busy={pending === "generate"} onClick={generate} className="app-primary-cta inline-flex h-12 w-full items-center justify-center gap-2 text-label">{pending === "generate" && <LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden="true" />}{pending === "generate" ? "正在生成…" : "生成PDF预览"}</button>
      </div>
      <p role="status" aria-live="polite" className="mt-3 flex min-h-6 flex-wrap items-center justify-between gap-2 text-small text-ink-secondary"><span>{stopped && "已停止等待。文件可能仍在生成，稍后点「刷新」看看。"}{!stopped && (pending === "generate" ? "正在准备旅行资料，请稍候…" : !pending && !error ? generatedMessage : "")}</span>{pending === "generate" && <button onClick={() => { cancel(); setStopped(true); }} className="inline-flex min-h-11 items-center gap-1 text-label text-accent underline-offset-4 hover:underline">停止等待</button>}</p>
      {error && error.kind === "generate" && <p role="alert" className="mt-3 rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger">{error.message}</p>}
    </section>
    <section ref={preview} aria-labelledby={`${id}-preview`} aria-busy={loading} className="min-w-0 scroll-mt-6 rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6 lg:sticky lg:top-6 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-start">
      <h2 id={`${id}-preview`} className="font-serif text-h3">PDF手册预览</h2>
      {loading ? <div aria-hidden="true" className="mt-4 aspect-[3/4] rounded-lg bg-sunken" /> : data && !data.plan ? <div className="my-20 text-center"><p className="text-body text-ink-secondary">这趟旅行还没有可导出的行程，先回到行程页生成一版。</p><a href={`/trips/${tripId}`} className="btn-secondary mt-4">回到行程</a></div> : file ? <><p className="mt-3 text-sm leading-7 text-graphite">{file.pdfContent?.mode === "complete" ? "完整手册" : "简化资料 · 无地图"} · 共 {file.pdf?.pages} 页 · {((file.pdf?.bytes ?? 0) / 1024 / 1024).toFixed(2)} MB<br />V{file.planVersion} / R{file.requestRevision} · 清单 {file.checklistRevision} / 执行 {file.executionRevision}<br />{formatRedlineTime(file.generatedAt)} · 静态快照，不自动更新</p>
        <p className="mt-2 text-small text-ink-tertiary">{describeExportOptions(file)}</p>
        {(changed || outdated) && <div role="status" className="mt-3 rounded-lg border border-warning-line bg-warning-bg p-3 text-small text-warning">{changed && <p>设置改过了，下面还是旧文件。点「生成 PDF」更新。</p>}{outdated && <p>行程在这之后改过，这份可能不是最新的。</p>}<button disabled={busy || !plan || !confirmed} onClick={generate} className="inline-flex min-h-11 items-center gap-1 text-label text-accent underline-offset-4 hover:underline disabled:cursor-not-allowed disabled:text-ink-disabled disabled:no-underline">重新生成</button></div>}
        <div className="my-4 flex flex-wrap gap-3"><a href={`${endpoint}/${file.id}`} target="_blank" rel="noreferrer" className="btn-secondary disabled:cursor-not-allowed">打开PDF</a><a href={`${endpoint}/${file.id}?download=1`} download={file.filename} className="app-primary-cta inline-flex h-10 items-center justify-center gap-2 px-4 text-label">下载PDF</a></div>
        <p className="mb-4 text-sm leading-6 text-graphite">A4纵向，可保存后离线阅读或打印。若浏览器不支持内嵌预览，请打开或下载至文件查看器。</p>
        {previewError ? <div role="alert" className="rounded-lg bg-clay-soft p-4 text-clay-ink">{previewError}<button onClick={() => setRetry((v) => v + 1)} className="btn-secondary mt-3 disabled:cursor-not-allowed">重试PDF预览</button></div> : previewUrl ? <iframe title="PDF旅行手册全部页面" src={previewUrl} className="h-[75vh] min-h-96 w-full rounded-lg border border-sand" /> : <p className="py-16 text-center text-graphite">正在加载PDF预览…</p>}
      </> : plan ? <p className="my-20 text-center leading-8 text-graphite">选择内容并确认隐私选项，<br />生成可以保存和打印的旅行手册。</p> : null}
    </section>
    {!!data?.files.length && <section aria-labelledby={`${id}-history`} className="rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6 lg:col-start-1 lg:row-start-2">
      <h2 id={`${id}-history`} className="text-title text-ink">最近PDF导出</h2>
      <p className="mt-2 text-small text-ink-tertiary">保留最近 20 份，每份都是生成时的内容。</p>
      <ul className="mt-3 space-y-1">{data.files.slice(0, 5).map(renderHistoryFile)}</ul>
      {data.files.length > 5 && <details className="mt-3"><summary className="min-h-11 cursor-pointer py-3 text-label text-accent">更早的 {data.files.length - 5} 份</summary><ul className="mt-1 space-y-1">{data.files.slice(5).map(renderHistoryFile)}</ul></details>}
    </section>}
  </div>;
}
