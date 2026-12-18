"use client";
import { exportDraftMatches, describeExportOptions } from "@/lib/export-client-state";
import { readJson, useExportRequest } from "./use-export-request";
import { businessFetch } from "@/lib/business-fetch";
import { ExportSettings } from "./export-settings";
import { ExportPreviewPlaceholder } from "./export-preview-placeholder";
import { useCallback, useId, useRef, useState } from "react";
import { exportFormatLabels, type ExportFileSummary, type TextExportFormat } from "@/lib/export-snapshot";
import { formatRedlineTime } from "@/lib/redlines";
import { formatMoment } from "@/lib/trip-format";
import { Check, RotateCw } from "lucide-react";
import { useExportPanelState, type ExportPanelData } from "./use-export-panel-state";

export function TextExportPanel({ tripId, destination, tripTitle }: { tripId: string; destination?: string | null; tripTitle?: string | null }) {
  const id = useId();
  const [date, setDate] = useState("all"), [hidePrivate, setHidePrivate] = useState(true);
  const [format, setFormat] = useState<TextExportFormat>("plain-text");
  const includePrivateAddress = !hidePrivate, includeSeats = !hidePrivate, publicLandmark = "";
  const [preview, setPreview] = useState<{ file: ExportFileSummary; text: string } | null>(null);
  const [copyStatus, setCopyStatus] = useState(""), [copying, setCopying] = useState(false);
  const { pending, busy, error, run, cancel } = useExportRequest();
  const [openingFileId, setOpeningFileId] = useState<string | null>(null);
  const textarea = useRef<HTMLTextAreaElement | null>(null), previewRegion = useRef<HTMLElement | null>(null);
  const endpoint = `/api/trips/${tripId}/exports`;

  const loadFile = useCallback(async (file: ExportFileSummary, signal: AbortSignal) => {
    const response = await businessFetch(`${endpoint}/${file.id}`, { cache: "no-store", signal });
    if (!response.ok) await readJson<unknown>(response, "没能打开这份文件，请重试。");
    const text = await response.text();
    if (signal.aborted) return;
    setPreview({ file, text }); setCopyStatus("");
  }, [endpoint]);
  const loadInitialFile = useCallback(async (panel: ExportPanelData, signal: AbortSignal) => {
    const firstFile = panel.files[0];
    if (!firstFile) { setPreview(null); return null; }
    await loadFile(firstFile, signal);
    return firstFile;
  }, [loadFile]);
  const {
    data, setFile, plan, outdated, loading, read,
    stopped, setStopped, generatedMessage, setGeneratedMessage, appendGeneratedFile,
  } = useExportPanelState<ExportPanelData>({
    endpoint,
    kind: "text",
    run,
    cancel,
    error,
    afterRead: loadInitialFile,
  });

  async function selectFile(file: ExportFileSummary) {
    setStopped(false); setOpeningFileId(file.id);
    await run("file", 15_000, async (controller) => {
      await loadFile(file, controller.signal);
      if (!controller.signal.aborted) { setFile(file); setGeneratedMessage(""); }
      if (!controller.signal.aborted && window.matchMedia("(width < 64rem)").matches) previewRegion.current?.scrollIntoView({ block: "start" });
    });
  }
  async function generate() {
    setStopped(false);
    setGeneratedMessage("");
    if (!data?.plan) return;
    const versionNumber = data.plan.versionNumber, editRevision = data.plan.editRevision;
    await run("generate", 30_000, async (controller) => {
      const response = await businessFetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ expectedPlanVersion: versionNumber, expectedEditRevision: editRevision, format, options: { dates: date === "all" ? null : [date], includePrivateAddress, includeSeats, publicLandmark } }) });
      const body = await readJson<{ file: ExportFileSummary; plan?: ExportPanelData["plan"] }>(response, "没能生成，请重试。");
      if (controller.signal.aborted) return;
      appendGeneratedFile(body.file, body.plan);
      await loadFile(body.file, controller.signal);
      if (controller.signal.aborted) return;
      setGeneratedMessage(`已生成 ${exportFormatLabels[body.file.format]}`);
      if (window.matchMedia("(width < 64rem)").matches) previewRegion.current?.scrollIntoView({ block: "start" });
    });
  }
  function selectAll() {
    textarea.current?.focus(); textarea.current?.select();
    setCopyStatus("已全选，按 Ctrl+C（Mac 按 ⌘C）复制。");
  }
  async function copy() {
    if (!preview || copying) return;
    setCopying(true); setCopyStatus("");
    try {
      if (!navigator.clipboard?.writeText) throw new Error("unavailable");
      await navigator.clipboard.writeText(preview.text);
      setCopyStatus("已复制全文");
    } catch {
      textarea.current?.focus(); textarea.current?.select();
      setCopyStatus("没能自动复制，文字已全选，按 Ctrl+C（Mac 按 ⌘C）复制。");
    } finally { setCopying(false); }
  }
  const file = preview?.file;
  const changed = file && !exportDraftMatches(file, { date, includePrivateAddress, includeSeats, publicLandmark, format });
  const reading = pending === "read" || loading;
  const previewLoading = !preview && reading;
  function renderHistoryFile(historyFile: ExportFileSummary) {
    const active = file?.id === historyFile.id;
    return <li key={historyFile.id}><button disabled={busy || copying} onClick={() => selectFile(historyFile)} aria-pressed={active} className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left hover:bg-hover active:bg-pressed aria-pressed:bg-selected aria-pressed:text-accent disabled:cursor-not-allowed disabled:text-ink-disabled">
      <span className="min-w-0"><span className="block text-label text-ink">{formatMoment(historyFile.generatedAt)}</span><span className="block truncate text-small text-ink-secondary">{describeExportOptions(historyFile)}</span></span>
      <span className="flex shrink-0 items-center gap-2 text-small text-ink-secondary">{exportFormatLabels[historyFile.format]}{active && <Check className="size-4" aria-hidden="true" />}</span>
    </button>{error && error.kind === "file" && openingFileId === historyFile.id && <p role="alert" className="mt-3 rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger">{error.message}</p>}</li>;
  }
  return <div className="mt-6 grid grid-cols-1 items-start gap-6 lg:grid-cols-[var(--w-aside)_minmax(0,1fr)] lg:grid-rows-[auto_1fr]">
    <section aria-labelledby={`${id}-settings`} aria-busy={reading} className="rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6 lg:col-start-1 lg:row-start-1">
      <h2 id={`${id}-settings`} className="font-serif text-h3">导出设置</h2>
      <p className="mt-1 text-small text-ink-tertiary">方便复制到备忘录或笔记软件。</p>
      <div role="group" aria-label="文本格式" className="mt-4 grid grid-cols-2 gap-2">
        {([{ value: "plain-text", label: "纯文本 TXT" }, { value: "markdown", label: "Markdown MD" }] as const).map((option) =>
          <button key={option.value} type="button" data-testid={`text-format-${option.value}`} aria-pressed={format === option.value}
            onClick={() => setFormat(option.value)}
            className="min-h-11 rounded-full border border-line-default px-3 text-small text-ink-secondary transition-colors hover:bg-hover aria-pressed:border-accent-line aria-pressed:bg-selected aria-pressed:text-accent">
            {option.label}
          </button>)}
      </div>
      {(format === "markdown" || preview?.file.format === "markdown") && <p role="note" className="mt-3 rounded-lg bg-sunken p-3 text-small leading-6 text-ink-secondary">部分手机自带阅读器不支持离线打开 Markdown（.md）。外出断网查看，建议优先导出手机离线 HTML 或纯文本 TXT。</p>}
      {reading ? <div aria-hidden="true" className="mt-4 space-y-4"><div className="h-11 rounded-lg bg-sunken" /><div className="h-11 rounded-lg bg-sunken" /><div className="h-11 rounded-lg bg-sunken" /></div> : error && error.kind === "read" ? <div role="alert" className="mt-3 rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger"><p>{error.message}</p><button disabled={busy} onClick={read} className="btn-secondary mt-2"><RotateCw className="size-4" aria-hidden="true" />刷新</button></div> : <p className="mt-1 text-small text-ink-tertiary">{plan ? `基于第 ${plan.versionNumber} 版行程` : data ? "这趟旅行还没有可导出的行程，先回到行程页生成一版。" : "正在载入…"}</p>}
      {!(reading) && <ExportSettings dates={plan?.dates ?? []} date={date} onDateChange={setDate} hidePrivate={hidePrivate} onHidePrivateChange={setHidePrivate} disabled={busy || copying || !plan} generating={pending === "generate"} generateLabel={format === "markdown" ? "生成 Markdown" : "生成文字"} onGenerate={generate} />}
      <p role="status" aria-live="polite" className="mt-3 flex min-h-6 flex-wrap items-center justify-between gap-2 text-small text-ink-secondary"><span>{stopped && <>已停止等待。文件可能仍在生成。<button onClick={read} disabled={busy} className="ml-2 min-h-11 text-accent hover:underline">重新载入</button></>}</span>{!stopped && <span>{pending === "generate" ? "正在生成…" : !pending && !error ? generatedMessage : ""}</span>}{pending === "generate" && <button onClick={() => { cancel(); setStopped(true); }} className="inline-flex min-h-11 items-center gap-1 text-label text-accent underline-offset-4 hover:underline">停止等待</button>}</p>
      {error && error.kind === "generate" && <p role="alert" className="mt-3 rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger">{error.message}</p>}
    </section>
    <section ref={previewRegion} aria-labelledby={`${id}-preview`} aria-busy={previewLoading} className="min-w-0 scroll-mt-6 rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6 lg:sticky lg:top-6 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-start">
      <h2 id={`${id}-preview`} className="font-serif text-h3">预览</h2>
      {previewLoading ? <div aria-hidden="true" className="mt-4 aspect-[3/4] rounded-lg bg-sunken" /> : data && !data.plan ? <div className="my-20 text-center leading-8 text-ink-secondary"><p>这趟旅行还没有可导出的行程，先回到行程页生成一版。</p><a href={`/trips/${tripId}`} className="btn-secondary mt-4">回到行程</a></div> : preview && file ? <>
        <p className="mt-3 text-sm leading-6 text-ink-secondary">{exportFormatLabels[file.format]}，{formatRedlineTime(file.generatedAt)} 生成</p>
        <p className="mt-1 text-sm text-ink-secondary">{describeExportOptions(file)}</p>
        {(changed || outdated) && <div role="status" className="mt-3 rounded-lg border border-warning-line bg-warning-bg p-3 text-small text-warning">{changed && <p>设置改过了，下面还是旧的文字。点「重新生成」更新。</p>}{outdated && <p>{outdated}</p>}{plan?.requirementUpToDate === false ? <a className="inline-flex min-h-11 items-center text-label text-accent" href={`/trips/${tripId}`}>返回行程</a> : <button disabled={busy || copying || !plan} onClick={generate} className="inline-flex min-h-11 items-center gap-1 text-label text-accent underline-offset-4 hover:underline disabled:cursor-not-allowed disabled:text-ink-disabled disabled:no-underline">重新生成</button>}</div>}
        <div className="mt-4 flex flex-wrap gap-2"><button disabled={busy || copying} onClick={copy} className="btn-secondary disabled:cursor-not-allowed">{copying ? "正在复制…" : "复制全文"}</button><button onClick={selectAll} className="btn-secondary disabled:cursor-not-allowed">全选文字</button><a href={`${endpoint}/${file.id}?download=1`} download={file.filename} className="app-primary-cta inline-flex h-10 items-center justify-center gap-2 px-4 text-label">下载文件</a></div>
        <p role="status" aria-live="polite" className="mt-3 min-h-6 text-sm leading-6 text-accent">{copyStatus}</p>
        <textarea ref={textarea} aria-label="行程文字" readOnly spellCheck={false} value={preview.text} className="mt-3 h-[70dvh] min-h-[480px] w-full resize-y rounded-xl border border-line bg-surface p-4 text-base leading-8 text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--focus-color)" />
      </> : plan ? <ExportPreviewPlaceholder kind="text" destination={destination} tripTitle={tripTitle} /> : null}
    </section>
    {!!data?.files.length && <section aria-labelledby={`${id}-history`} aria-busy={pending === "file"} className="rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6 lg:col-start-1 lg:row-start-2"><h2 id={`${id}-history`} className="text-title text-ink">最近生成</h2><ul className="mt-3 space-y-1">{data.files.slice(0, 3).map(renderHistoryFile)}</ul></section>}
  </div>;
}
