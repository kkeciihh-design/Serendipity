"use client";
import { exportDraftMatches, appendExportFile, describeExportOptions, isExportOutdated } from "@/lib/export-client-state";
import { readJson, useExportRequest } from "./use-export-request";
import { businessFetch } from "@/lib/business-fetch";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { exportFormatLabels, type ExportFileSummary, type TextExportFormat } from "@/lib/export-snapshot";
import { formatRedlineTime } from "@/lib/redlines";
import { formatDayDate, formatMoment } from "@/lib/trip-format";
import { Check, LoaderCircle, RotateCw } from "lucide-react";

type PanelData = { plan: { versionNumber: number; editRevision: number; requestRevision: number; dates: string[] } | null; files: ExportFileSummary[] };
export function TextExportPanel({ tripId }: { tripId: string }) {
  const id = useId();
  const [data, setData] = useState<PanelData | null>(null);
  const [format, setFormat] = useState<TextExportFormat>("plain-text"), [date, setDate] = useState("all");
  const [includePrivateAddress, setPrivate] = useState(false), [includeSeats, setSeats] = useState(false), [publicLandmark, setLandmark] = useState("");
  const [preview, setPreview] = useState<{ file: ExportFileSummary; text: string } | null>(null);
  const [copyStatus, setCopyStatus] = useState(""), [copying, setCopying] = useState(false);
  const { pending, busy, error, run, cancel } = useExportRequest();
  const [stopped, setStopped] = useState(false);
  const [generatedMessage, setGeneratedMessage] = useState("");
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
  const read = useCallback(async () => {
    setStopped(false);
    await run("read", 15_000, async (controller) => {
      const response = await businessFetch(`${endpoint}?kind=text`, { cache: "no-store", signal: controller.signal });
      const body = await readJson<PanelData>(response, "没能载入导出记录，请点「刷新」再试。");
      if (controller.signal.aborted) return;
      setGeneratedMessage("");
      setData(body);
      if (body.files[0]) await loadFile(body.files[0], controller.signal); else setPreview(null);
    });
  }, [endpoint, loadFile, run]);
  useEffect(() => { void read(); return cancel; }, [read, cancel]);

  async function selectFile(file: ExportFileSummary) {
    setStopped(false); setOpeningFileId(file.id);
    await run("file", 15_000, async (controller) => {
      await loadFile(file, controller.signal);
      if (!controller.signal.aborted) setGeneratedMessage("");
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
      const body = await readJson<{ file: ExportFileSummary }>(response, "没能生成，请重试。");
      if (controller.signal.aborted) return;
      setData((old) => old ? { ...old, files: appendExportFile(old.files, body.file) } : old);
      await loadFile(body.file, controller.signal);
      if (controller.signal.aborted) return;
      setGeneratedMessage(`已生成 ${exportFormatLabels[body.file.format]}`);
      if (window.matchMedia("(width < 64rem)").matches) previewRegion.current?.scrollIntoView({ block: "start" });
    });
  }
  function selectAll() {
    textarea.current?.focus(); textarea.current?.select();
    setCopyStatus("已全选完整文字。请按 Ctrl+C（Mac 为 ⌘C），或使用系统的复制菜单；也可以直接下载文件。");
  }
  async function copy() {
    if (!preview || copying) return;
    setCopying(true); setCopyStatus("");
    try {
      if (!navigator.clipboard?.writeText) throw new Error("unavailable");
      await navigator.clipboard.writeText(preview.text);
      setCopyStatus(`已复制完整${exportFormatLabels[preview.file.format]}，可粘贴到备忘录或聊天输入框。`);
    } catch {
      textarea.current?.focus(); textarea.current?.select();
      setCopyStatus("自动复制不可用或权限被拒绝。已全选完整文字，请手动复制，或下载文件。");
    } finally { setCopying(false); }
  }
  const file = preview?.file;
  const plan = data && data.plan;
  const changed = file && !exportDraftMatches(file, { date, includePrivateAddress, includeSeats, publicLandmark, format });
  const outdated = file && data && isExportOutdated(file, plan);
  const loading = pending === "read" || (!data && !error);
  function renderHistoryFile(historyFile: ExportFileSummary) {
    const active = file?.id === historyFile.id;
    return <li key={historyFile.id}><button disabled={busy || copying} onClick={() => selectFile(historyFile)} aria-pressed={active} className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left hover:bg-hover active:bg-pressed aria-pressed:bg-selected aria-pressed:text-accent disabled:cursor-not-allowed disabled:text-ink-disabled">
      <span className="min-w-0"><span className="block text-label text-ink">{formatMoment(historyFile.generatedAt)}</span><span className="block truncate text-small text-ink-tertiary">{describeExportOptions(historyFile)}</span></span>
      <span className="flex shrink-0 items-center gap-2 text-small text-ink-tertiary">{exportFormatLabels[historyFile.format]}{active && <Check className="size-4" aria-hidden="true" />}</span>
    </button>{error && error.kind === "file" && openingFileId === historyFile.id && <p role="alert" className="mt-3 rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger">{error.message}</p>}</li>;
  }
  return <div className="mt-6 grid items-start gap-6 lg:grid-cols-[var(--w-aside)_minmax(0,1fr)] lg:grid-rows-[auto_1fr]">
    <section aria-labelledby={`${id}-settings`} aria-busy={loading} className="rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6 lg:col-start-1 lg:row-start-1">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 id={`${id}-settings`} className="font-serif text-h3">准备文字资料</h2><button onClick={read} disabled={busy || copying} className="inline-flex min-h-11 items-center gap-1 text-label text-accent underline-offset-4 hover:underline disabled:cursor-not-allowed disabled:text-ink-disabled disabled:no-underline"><RotateCw className="size-4" aria-hidden="true" />刷新</button></div>
      {loading ? <div aria-hidden="true" className="mt-4 space-y-4"><div className="h-11 rounded-lg bg-sunken" /><div className="h-11 rounded-lg bg-sunken" /><div className="h-11 rounded-lg bg-sunken" /></div> : error && error.kind === "read" ? <div role="alert" className="mt-3 rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger"><p>{error.message}</p><button disabled={busy} onClick={read} className="btn-secondary mt-2"><RotateCw className="size-4" aria-hidden="true" />刷新</button></div> : <p className="mt-1 text-small text-ink-tertiary">{plan ? `基于第 ${plan.versionNumber} 版行程` : data ? "这趟旅行还没有可导出的行程，先回到行程页生成一版。" : "正在载入…"}</p>}
      <div hidden={loading} className="mt-4 space-y-6">
        <fieldset disabled={!plan || pending === "generate"} className="space-y-4">
          <legend className="text-label text-ink-secondary">内容</legend>
          <label className="grid gap-2 text-label text-ink-secondary">文字格式<select value={format} onChange={(e) => setFormat(e.target.value as TextExportFormat)} className="field-control font-normal"><option value="plain-text">纯文字（.txt）</option><option value="markdown">Markdown（.md）</option></select></label>
          <label className="grid gap-2 text-label text-ink-secondary">导出日期<select value={date} onChange={(e) => setDate(e.target.value)} className="field-control font-normal"><option value="all">全部日期</option>{plan && plan.dates.map((d, i) => <option key={d} value={d}>第 {i + 1} 天 · {formatDayDate(d)}</option>)}</select></label>
        </fieldset>
        <fieldset disabled={!plan || pending === "generate"} className="space-y-4">
          <legend className="text-label text-ink-secondary">隐私</legend>
          <label className="flex min-h-11 items-center gap-3 text-body text-ink"><input type="checkbox" className="size-5 shrink-0 accent-accent" checked={includePrivateAddress} onChange={(e) => setPrivate(e.target.checked)} />显示家和住处等私人地址</label>
          {!includePrivateAddress && <label className="grid gap-2 text-label text-ink-secondary">用附近地标代替（选填）<input maxLength={100} value={publicLandmark} onChange={(e) => setLandmark(e.target.value)} placeholder="例如：市民中心南门" className="field-control font-normal" /><span className="text-small text-ink-tertiary">只用来帮你认路，出发时间仍按原出发地计算。</span></label>}
          <label className="flex min-h-11 items-center gap-3 text-body text-ink"><input type="checkbox" className="size-5 shrink-0 accent-accent" checked={includeSeats} onChange={(e) => setSeats(e.target.checked)} />显示座位号</label>
        </fieldset>
        <p className="text-small text-ink-tertiary">默认隐藏地址和座位，保留来源名称与待确认提示。文件使用 UTF-8 编码。</p>
        <button disabled={busy || copying || !plan} aria-busy={pending === "generate"} onClick={generate} className="app-primary-cta inline-flex h-12 w-full items-center justify-center gap-2 text-label">{pending === "generate" && <LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden="true" />}{pending === "generate" ? "正在处理…" : "生成文字预览"}</button>
      </div>
      <p role="status" aria-live="polite" className="mt-3 flex min-h-6 flex-wrap items-center justify-between gap-2 text-small text-ink-secondary"><span>{stopped && "已停止等待。文件可能仍在生成，稍后点「刷新」看看。"}</span>{!stopped && <span>{pending === "generate" ? "正在处理…" : !pending && !error ? generatedMessage : ""}</span>}{pending === "generate" && <button onClick={() => { cancel(); setStopped(true); }} className="inline-flex min-h-11 items-center gap-1 text-label text-accent underline-offset-4 hover:underline">停止等待</button>}</p>
      {error && error.kind === "generate" && <p role="alert" className="mt-3 rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger">{error.message}</p>}
    </section>
    <section ref={previewRegion} aria-labelledby={`${id}-preview`} aria-busy={loading} className="min-w-0 scroll-mt-6 rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6 lg:sticky lg:top-6 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-start">
      <h2 id={`${id}-preview`} className="font-serif text-h3">文字预览</h2>
      {loading ? <div aria-hidden="true" className="mt-4 aspect-[3/4] rounded-lg bg-sunken" /> : data && !data.plan ? <div className="my-20 text-center leading-8 text-ink-secondary"><p>这趟旅行还没有可导出的行程，先回到行程页生成一版。</p><a href={`/trips/${tripId}`} className="btn-secondary mt-4">回到行程</a></div> : preview && file ? <>
        <p className="mt-3 text-sm leading-6 text-graphite">{exportFormatLabels[file.format]} · V{file.planVersion} / R{file.requestRevision} · 清单 {file.checklistRevision} / 执行 {file.executionRevision} · {formatRedlineTime(file.generatedAt)}</p>
        <p className="mt-1 text-sm text-graphite">{describeExportOptions(file)}。当前复制与下载均对应这份快照。</p>
        {(changed || outdated) && <div role="status" className="mt-3 rounded-lg border border-warning-line bg-warning-bg p-3 text-small text-warning">{changed && <p>选项与当前文件不同，请生成新预览；复制和下载仍对应当前展示的旧文件。</p>}{outdated && <p>计划待更新：文件沿用该计划自己的需求依据。</p>}<button disabled={busy || copying || !plan} onClick={generate} className="inline-flex min-h-11 items-center gap-1 text-label text-accent underline-offset-4 hover:underline disabled:cursor-not-allowed disabled:text-ink-disabled disabled:no-underline">重新生成</button></div>}
        <div className="mt-4 flex flex-wrap gap-2"><button disabled={busy || copying} onClick={copy} className="btn-secondary disabled:cursor-not-allowed">{copying ? "正在复制…" : "复制全文"}</button><button onClick={selectAll} className="btn-secondary disabled:cursor-not-allowed">全选文字</button><a href={`${endpoint}/${file.id}?download=1`} download={file.filename} className="app-primary-cta inline-flex h-10 items-center justify-center gap-2 px-4 text-label">下载 {file.format === "markdown" ? ".md" : ".txt"}</a></div>
        <p role="status" aria-live="polite" className="mt-3 min-h-6 text-sm leading-6 text-sage">{copyStatus}</p>
        <textarea ref={textarea} aria-label="导出文字" readOnly spellCheck={false} value={preview.text} className="mt-3 h-[70dvh] min-h-[480px] w-full resize-y rounded-xl border border-sand bg-white p-4 text-base leading-8 text-charcoal focus:outline-2 focus:outline-sage" />
      </> : plan ? <p className="my-20 text-center leading-8 text-graphite">选择格式与隐私选项，<br />生成一份可以独立阅读的行程。</p> : null}
      <section className="mt-6"><h2 className="font-semibold">复制后随身带走</h2><p className="mt-3 text-sm leading-7 text-graphite">纯文字适合备忘录和聊天；Markdown 保留标题与清单标记。复制后可自行粘贴，或下载文件保存。文字不会自动同步旅行的后续修改。</p></section>
    </section>
    {!!data?.files.length && <section aria-labelledby={`${id}-history`} aria-busy={pending === "file"} className="rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6 lg:col-start-1 lg:row-start-2"><h2 id={`${id}-history`} className="text-title text-ink">最近文字导出</h2><p className="mt-2 text-small text-ink-tertiary">展示最近20份，各自保留生成时的选项。</p><ul className="mt-3 space-y-1">{data.files.slice(0, 5).map(renderHistoryFile)}</ul>{data.files.length > 5 && <details className="mt-3"><summary className="min-h-11 cursor-pointer py-3 text-label text-accent hover:underline">更早的 {data.files.length - 5} 份</summary><ul className="mt-3 space-y-1">{data.files.slice(5).map(renderHistoryFile)}</ul></details>}</section>}
  </div>;
}
