"use client";
import { exportDraftMatches, appendExportFile, describeExportOptions, exportChangeReason, type ExportPlanState } from "@/lib/export-client-state";
import { readJson, useExportRequest } from "./use-export-request";
import { businessFetch } from "@/lib/business-fetch";
import { ExportSettings } from "./export-settings";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ExportFileSummary } from "@/lib/export-snapshot";
import { formatRedlineTime } from "@/lib/redlines";
import { formatMoment } from "@/lib/trip-format";
import { Check, RotateCw } from "lucide-react";
type PanelData = { plan: ExportPlanState & { requestRevision: number; dates: string[] } | null; files: ExportFileSummary[] };
const mobileFormatLabel = "手机一页版";

export function MobileExportPanel({ tripId }: { tripId: string }) {
  const id = useId();
  const [data, setData] = useState<PanelData | null>(null);
  const [date, setDate] = useState("all"), [hidePrivate, setHidePrivate] = useState(true);
  const includeMap = true, includePrivateAddress = !hidePrivate, includeSeats = !hidePrivate, publicLandmark = "";
  const [htmlPreview, setHtmlPreview] = useState<{ url: string; html: string } | null>(null);
  const [previewError, setPreviewError] = useState(""), [previewRetry, setPreviewRetry] = useState(0);
  const [selected, setSelected] = useState<ExportFileSummary | null>(null);
  const { pending, busy, error, run, cancel } = useExportRequest();
  const [stopped, setStopped] = useState(false);
  const [generatedMessage, setGeneratedMessage] = useState("");
  const previewRef = useRef<HTMLElement | null>(null);
  const read = useCallback(async () => {
    setStopped(false);
    await run("read", 15_000, async (controller) => {
      const r = await businessFetch(`/api/trips/${tripId}/exports`, { cache: "no-store", signal: controller.signal });
      const body = await readJson<PanelData>(r, "没能载入导出记录，请点「刷新」再试。");
      if (controller.signal.aborted) return;
      setGeneratedMessage("");
      setData(body); setSelected((old) => old ?? body.files[0] ?? null);
    });
  }, [tripId, run]);
  useEffect(() => { void read(); return cancel; }, [read, cancel]);
  async function generate() {
    setStopped(false);
    setGeneratedMessage("");
    if (!data?.plan) return;
    const versionNumber = data.plan.versionNumber, editRevision = data.plan.editRevision;
    await run("generate", 30_000, async (controller) => {
      const r = await businessFetch(`/api/trips/${tripId}/exports`, { method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ expectedPlanVersion: versionNumber, expectedEditRevision: editRevision, options: { dates: date === "all" ? null : [date], includeMap, includePrivateAddress, includeSeats, publicLandmark } }) });
      const body = await readJson<{ file: ExportFileSummary; plan?: PanelData["plan"] }>(r, "没能生成，请重试。");
      if (controller.signal.aborted) return;
      setSelected(body.file); setData((old) => old ? { ...old, plan: body.plan === undefined ? old.plan : body.plan, files: appendExportFile(old.files, body.file) } : old);
      setGeneratedMessage(`已生成 ${mobileFormatLabel}`);
      if (window.matchMedia("(width < 64rem)").matches) previewRef.current?.scrollIntoView({ block: "start" });
    });
  }
  const url = selected ? `/api/trips/${tripId}/exports/${selected.id}` : "";
  useEffect(() => {
    setHtmlPreview(null); setPreviewError("");
    if (!url) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    let disposed = false;
    void (async () => {
      try {
        const response = await businessFetch(url, { cache: "no-store", signal: controller.signal });
        if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) throw new Error("HTML_UNAVAILABLE");
        // srcDoc otherwise resolves fragment links against the application page.
        // Keep day navigation inside this isolated preview; the saved file is unchanged.
        const html = (await response.text()).replace(/href="#([^"]*)"/g, 'href="about:srcdoc#$1"');
        if (!disposed && !controller.signal.aborted) setHtmlPreview({ url, html });
      } catch {
        if (!disposed) setPreviewError("预览没能加载，请重试或下载文件查看。");
      } finally { clearTimeout(timer); }
    })();
    return () => { disposed = true; controller.abort(); clearTimeout(timer); };
  }, [url, previewRetry]);
  const plan = data && data.plan;
  const changed = selected && !exportDraftMatches(selected, { date, includeMap, includePrivateAddress, includeSeats, publicLandmark });
  const outdated = selected && data && exportChangeReason(selected, plan);
  const loading = !data && !error;
  const reading = pending === "read" || loading;
  function renderHistoryFile(historyFile: ExportFileSummary) {
    const active = selected?.id === historyFile.id;
    return <li key={historyFile.id}><button disabled={busy} onClick={() => { setGeneratedMessage(""); setSelected(historyFile); if (window.matchMedia("(width < 64rem)").matches) previewRef.current?.scrollIntoView({ block: "start" }); }} aria-pressed={active} className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left hover:bg-hover active:bg-pressed aria-pressed:bg-selected aria-pressed:text-accent disabled:cursor-not-allowed disabled:text-ink-disabled">
      <span className="min-w-0"><span className="block text-label text-ink">{formatMoment(historyFile.generatedAt)}</span><span className="block truncate text-small text-ink-tertiary">{describeExportOptions(historyFile)}</span></span>
      <span className="flex shrink-0 items-center gap-2 text-small text-ink-tertiary">{mobileFormatLabel}{active && <Check className="size-4" aria-hidden="true" />}</span>
    </button></li>;
  }
  return <div className="mt-6 grid grid-cols-1 items-start gap-6 lg:grid-cols-[var(--w-aside)_minmax(0,1fr)] lg:grid-rows-[auto_1fr]">
    <section data-review="mobile-export-options" data-review-loading={!data && !error ? "mobile-export" : undefined} aria-labelledby={`${id}-settings`} aria-busy={reading} className="rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6 lg:col-start-1 lg:row-start-1">
      <h2 id={`${id}-settings`} className="font-serif text-h3">导出设置</h2>
      {reading ? <div aria-hidden="true" className="mt-4 space-y-4"><div className="h-11 rounded-lg bg-sunken" /><div className="h-11 rounded-lg bg-sunken" /><div className="h-11 rounded-lg bg-sunken" /></div> : error && error.kind === "read" ? <div role="alert" className="mt-3 rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger"><p>{error.message}</p><button disabled={busy} onClick={read} className="btn-secondary mt-2"><RotateCw className="size-4" aria-hidden="true" />刷新</button></div> : plan ? <p className="mt-1 text-small text-ink-tertiary">基于第 {plan.versionNumber} 版行程</p> : <p className="mt-1 text-small text-ink-tertiary">{data ? "这趟旅行还没有可导出的行程，先回到行程页生成一版。" : "正在载入…"}</p>}
      {!(reading) && <ExportSettings dates={plan?.dates ?? []} date={date} onDateChange={setDate} hidePrivate={hidePrivate} onHidePrivateChange={setHidePrivate} disabled={busy || !plan} generating={pending === "generate"} generateLabel="生成手机一页版" onGenerate={generate} reviewPrefix="mobile-export" />}
      <p role="status" aria-live="polite" className="mt-3 flex min-h-6 flex-wrap items-center justify-between gap-2 text-small text-ink-secondary"><span>{stopped && <>已停止等待。文件可能仍在生成。<button onClick={read} disabled={busy} className="ml-2 min-h-11 text-accent hover:underline">重新载入</button></>}</span>{!stopped && <span>{pending === "generate" ? "正在生成…" : !pending && !error ? generatedMessage : ""}</span>}{pending === "generate" && <button onClick={() => { cancel(); setStopped(true); }} className="inline-flex min-h-11 items-center gap-1 text-label text-accent underline-offset-4 hover:underline">停止等待</button>}</p>
      {error && error.kind === "generate" && <p role="alert" className="mt-3 rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger">{error.message}</p>}
    </section>
    <section ref={previewRef} aria-labelledby={`${id}-preview`} aria-busy={loading} className="min-w-0 scroll-mt-6 rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6 lg:sticky lg:top-6 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-start">
      <div className="flex flex-wrap items-center justify-between gap-3"><h2 id={`${id}-preview`} className="font-serif text-h3">预览</h2>{selected && <a className="app-primary-cta inline-flex h-10 items-center justify-center gap-2 px-4 text-label" href={`${url}?download=1`} download={selected.filename}>下载文件</a>}</div>
      {loading ? <div aria-hidden="true" className="mt-4 aspect-[3/4] rounded-lg bg-sunken" /> : data && !data.plan ? <div className="my-16 px-5 text-center leading-8 text-ink-secondary"><p>这趟旅行还没有可导出的行程，先回到行程页生成一版。</p><a href={`/trips/${tripId}`} className="btn-secondary mt-4">回到行程</a></div> : selected ? <>
        <p className="mt-3 text-sm leading-6 text-ink-secondary">{formatRedlineTime(selected.generatedAt)} 生成；{describeExportOptions(selected)}</p>
        {(changed || outdated) && <div role="status" className="mt-3 rounded-lg border border-warning-line bg-warning-bg p-3 text-small text-warning">{changed && <p>设置改过了，下面还是旧文件。点「生成手机一页版」更新。</p>}{outdated && <p>{outdated}</p>}{plan?.requirementUpToDate === false ? <a className="inline-flex min-h-11 items-center text-label text-accent" href={`/trips/${tripId}`}>返回行程</a> : <button disabled={busy || !plan} onClick={generate} className="inline-flex min-h-11 items-center gap-1 text-label text-accent underline-offset-4 hover:underline disabled:cursor-not-allowed disabled:text-ink-disabled disabled:no-underline">重新生成</button>}</div>}
        <a className="btn-secondary mt-4" href={url} target="_blank" rel="noreferrer">在新标签页打开</a>
        {previewError ? <div role="alert" className="mt-4 rounded-lg bg-danger-bg p-4 text-danger">{previewError}<button onClick={() => setPreviewRetry(value => value + 1)} className="btn-secondary mt-3">重新加载</button></div> : htmlPreview?.url === url ? <div className="mt-4 min-w-0 rounded-xl border border-line bg-sunken p-1"><iframe key={selected.id} title="手机一页版预览" srcDoc={htmlPreview.html} sandbox="" referrerPolicy="no-referrer" className="block h-[65dvh] min-h-80 w-full rounded-lg border-0 bg-surface" /></div> : <p role="status" className="py-12 text-center text-ink-secondary">正在加载预览…</p>}
      </> : plan ? <div className="my-16 px-5 text-center leading-8 text-ink-secondary">选好日期和隐私设置，点「生成手机一页版」，预览会出现在这里。</div> : null}
      <p className="mt-4 text-small text-ink-tertiary">下载后可发送到手机，用浏览器离线查看。</p>
    </section>
    {data && data.files.length > 0 && <section aria-labelledby={`${id}-history`} className="rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6 lg:col-start-1 lg:row-start-2"><h2 id={`${id}-history`} className="text-title text-ink">最近生成</h2><ul className="mt-3 space-y-1">{data.files.slice(0, 3).map(renderHistoryFile)}</ul></section>}
  </div>;
}
