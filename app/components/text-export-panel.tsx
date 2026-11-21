"use client";
import { exportDraftMatches, appendExportFile } from "@/lib/export-client-state";
import { readJson, useExportRequest } from "./use-export-request";
import { businessFetch } from "@/lib/business-fetch";
import { useCallback, useEffect, useRef, useState } from "react";
import { exportFormatLabels, type ExportFileSummary, type TextExportFormat } from "@/lib/export-snapshot";
import { formatRedlineTime } from "@/lib/redlines";

type PanelData = { plan: { versionNumber: number; editRevision: number; requestRevision: number; dates: string[] } | null; files: ExportFileSummary[] };
export function TextExportPanel({ tripId }: { tripId: string }) {
  const [data, setData] = useState<PanelData | null>(null);
  const [format, setFormat] = useState<TextExportFormat>("plain-text"), [date, setDate] = useState("all");
  const [includePrivateAddress, setPrivate] = useState(false), [includeSeats, setSeats] = useState(false), [publicLandmark, setLandmark] = useState("");
  const [preview, setPreview] = useState<{ file: ExportFileSummary; text: string } | null>(null);
  const [copyStatus, setCopyStatus] = useState(""), [copying, setCopying] = useState(false);
  const { pending, busy, error, run, cancel } = useExportRequest();
  const [stopped, setStopped] = useState(false);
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
      setData(body);
      if (body.files[0]) await loadFile(body.files[0], controller.signal); else setPreview(null);
    });
  }, [endpoint, loadFile, run]);
  useEffect(() => { void read(); return cancel; }, [read, cancel]);

  async function selectFile(file: ExportFileSummary) {
    setStopped(false); setOpeningFileId(file.id);
    await run("file", 15_000, async (controller) => {
      await loadFile(file, controller.signal);
      if (!controller.signal.aborted) previewRegion.current?.scrollIntoView({ block: "start" });
    });
  }
  async function generate() {
    setStopped(false);
    if (!data?.plan) return;
    const versionNumber = data.plan.versionNumber, editRevision = data.plan.editRevision;
    await run("generate", 30_000, async (controller) => {
      const response = await businessFetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ expectedPlanVersion: versionNumber, expectedEditRevision: editRevision, format, options: { dates: date === "all" ? null : [date], includePrivateAddress, includeSeats, publicLandmark } }) });
      const body = await readJson<{ file: ExportFileSummary }>(response, "没能生成，请重试。");
      if (controller.signal.aborted) return;
      setData((old) => old ? { ...old, files: appendExportFile(old.files, body.file) } : old);
      await loadFile(body.file, controller.signal);
      if (!controller.signal.aborted && window.matchMedia("(width < 64rem)").matches) previewRegion.current?.scrollIntoView({ block: "start" });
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
  const changed = file && !exportDraftMatches(file, { date, includePrivateAddress, includeSeats, publicLandmark, format });
  return <div className="mt-6 grid items-start gap-6 lg:grid-cols-[var(--w-aside)_minmax(0,1fr)]">
    <div className="contents lg:block lg:space-y-5">
      <section aria-label="文字导出选项" aria-busy={pending === "read"} className="rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-serif text-h3">准备文字资料</h2><button onClick={read} disabled={busy || copying} className="btn-ghost min-h-11 text-accent underline-offset-4 hover:underline disabled:cursor-not-allowed disabled:text-ink-disabled disabled:no-underline">重新读取</button></div>
        {pending === "read" ? <div aria-hidden="true" className="mt-4 space-y-4"><div className="h-11 rounded-lg bg-sunken" /><div className="h-11 rounded-lg bg-sunken" /><div className="h-11 rounded-lg bg-sunken" /></div> : error && error.kind === "read" ? <div role="alert" className="mt-3 rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger"><p>{error.message}</p><button disabled={busy} onClick={read} className="btn-secondary mt-2">刷新</button></div> : <p className="mt-1 text-small text-ink-tertiary">{data?.plan ? `当前计划 V${data.plan.versionNumber} · 编辑 E${data.plan.editRevision} · 需求 R${data.plan.requestRevision}` : data ? "还没有已保存的计划，请返回旅行先生成。" : "正在读取旅行资料…"}</p>}
        <fieldset hidden={pending === "read"} disabled={busy || copying || !data?.plan} className="mt-4 space-y-4">
          <label className="grid gap-2 text-label text-ink-secondary">文字格式<select value={format} onChange={(e) => setFormat(e.target.value as TextExportFormat)} className="field-control font-normal"><option value="plain-text">纯文字（.txt）</option><option value="markdown">Markdown（.md）</option></select></label>
          <label className="grid gap-2 text-label text-ink-secondary">导出日期<select value={date} onChange={(e) => setDate(e.target.value)} className="field-control font-normal"><option value="all">全部日期</option>{data?.plan?.dates.map((d, i) => <option key={d} value={d}>第 {i + 1} 天 · {d}</option>)}</select></label>
          <label className="flex min-h-11 items-center gap-3 text-body text-ink"><input type="checkbox" className="size-5 shrink-0 accent-accent" checked={includePrivateAddress} onChange={(e) => setPrivate(e.target.checked)} />包含私人起终点地址</label>
          {!includePrivateAddress && <label className="grid gap-2 text-label text-ink-secondary">附近公共地标（选填）<input maxLength={100} value={publicLandmark} onChange={(e) => setLandmark(e.target.value)} placeholder="例如：市民中心南门" className="field-control font-normal" /><span className="text-small text-ink-tertiary">仅供辨认，红线沿用原起点计算。</span></label>}
          <label className="flex min-h-11 items-center gap-3 text-body text-ink"><input type="checkbox" className="size-5 shrink-0 accent-accent" checked={includeSeats} onChange={(e) => setSeats(e.target.checked)} />包含票面座位</label>
          <p className="text-small text-ink-tertiary">默认隐藏地址和座位，保留来源名称与待确认提示。文件使用 UTF-8 编码。</p>
          <button aria-busy={pending === "generate"} onClick={generate} className="app-primary-cta inline-flex h-12 w-full items-center justify-center gap-2 text-label">{pending === "generate" ? "正在处理…" : "生成文字预览"}</button>
        {error && error.kind === "generate" && <p role="alert" className="mt-3 rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger">{error.message}</p>}
        </fieldset>
        {(stopped || pending === "generate") && <p role="status" aria-live="polite" className="mt-3 flex min-h-6 flex-wrap items-center justify-between gap-2 text-small text-ink-secondary"><span>{stopped && "已停止等待。文件可能仍在生成，稍后点「刷新」看看。"}</span>{pending === "generate" && <button onClick={() => { cancel(); setStopped(true); }} className="text-label text-accent hover:underline">停止等待</button>}</p>}
      </section>
      <section className="order-2 rounded-2xl border border-sand p-5"><h2 className="font-semibold">复制后随身带走</h2><p className="mt-3 text-sm leading-7 text-graphite">纯文字适合备忘录和聊天；Markdown 保留标题与清单标记。复制后可自行粘贴，或下载文件保存。文字不会自动同步旅行的后续修改。</p></section>
      {!!data?.files.length && <section aria-label="文字导出记录" aria-busy={pending === "file"} className="order-3 rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6"><h2 className="text-title text-ink">最近文字导出</h2><p className="mt-2 text-sm text-graphite">展示最近20份，各自保留生成时的选项。</p><ul className="mt-3 space-y-3">{data.files.map((f) => <li key={f.id}><button disabled={busy || copying} onClick={() => selectFile(f)} aria-pressed={file?.id === f.id} className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left hover:bg-hover active:bg-pressed aria-pressed:bg-selected aria-pressed:text-accent disabled:cursor-not-allowed disabled:text-ink-disabled"><span>{exportFormatLabels[f.format]} · V{f.planVersion} / R{f.requestRevision}</span><span className="mt-1 block text-graphite">{formatRedlineTime(f.generatedAt)}</span><span className="mt-1 block text-graphite">{f.options.dates?.join("、") ?? "全部日期"} · {f.options.includePrivateAddress ? "含私人地址" : "地址隐藏"} · {f.options.includeSeats ? "含座位" : "座位隐藏"}</span></button>{error && error.kind === "file" && openingFileId === f.id && <p role="alert" className="mt-3 rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger">{error.message}</p>}</li>)}</ul></section>}
    </div>
    <section ref={previewRegion} aria-label="文字预览" className="order-1 min-w-0 scroll-mt-6 rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6 lg:order-none">
      <h2 className="font-serif text-h3">文字预览</h2>
      {preview && file ? <>
        <p className="mt-3 text-sm leading-6 text-graphite">{exportFormatLabels[file.format]} · V{file.planVersion} / R{file.requestRevision} · 清单 {file.checklistRevision} / 执行 {file.executionRevision} · {formatRedlineTime(file.generatedAt)}</p>
        <p className="mt-1 text-sm text-graphite">{file.options.dates?.join("、") ?? "全部日期"} · {file.options.includePrivateAddress ? "含私人地址" : "地址已隐藏"} · {file.options.includeSeats ? "含座位" : "座位已隐藏"}。当前复制与下载均对应这份快照。</p>
        {changed && <p role="status" className="mt-3 rounded-lg border border-warning-line bg-warning-bg p-3 text-small text-warning">选项与当前文件不同，请生成新预览；复制和下载仍对应当前展示的旧文件。</p>}
        {!file.requirementUpToDate && <p className="mt-3 text-sm text-clay-ink">计划待更新：文件沿用该计划自己的需求依据。</p>}
        <div className="mt-4 flex flex-wrap gap-2"><button disabled={busy || copying} onClick={copy} className="btn-secondary disabled:cursor-not-allowed">{copying ? "正在复制…" : "复制全文"}</button><button onClick={selectAll} className="btn-secondary disabled:cursor-not-allowed">全选文字</button><a href={`${endpoint}/${file.id}?download=1`} download={file.filename} className="app-primary-cta inline-flex h-10 items-center justify-center gap-2 px-4 text-label">下载 {file.format === "markdown" ? ".md" : ".txt"}</a></div>
        <p role="status" aria-live="polite" className="mt-3 min-h-6 text-sm leading-6 text-sage">{copyStatus}</p>
        <textarea ref={textarea} aria-label="导出文字" readOnly spellCheck={false} value={preview.text} className="mt-3 h-[70dvh] min-h-[480px] w-full resize-y rounded-xl border border-sand bg-white p-4 text-base leading-8 text-charcoal focus:outline-2 focus:outline-sage" />
      </> : <p className="my-20 text-center leading-8 text-graphite">选择格式与隐私选项，<br />生成一份可以独立阅读的行程。</p>}
    </section>
  </div>;
}
