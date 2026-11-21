"use client";
import { exportDraftMatches, appendExportFile, describeExportOptions, isExportOutdated } from "@/lib/export-client-state";
import { readJson, useExportRequest } from "./use-export-request";
import { businessFetch } from "@/lib/business-fetch";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { exportFormatLabels, type ExportFileSummary } from "@/lib/export-snapshot";
import { formatRedlineTime } from "@/lib/redlines";
import { formatDayDate, formatMoment } from "@/lib/trip-format";
import { Check, LoaderCircle, RotateCw } from "lucide-react";
type PanelData = { plan: { versionNumber: number; editRevision: number; requestRevision: number; dates: string[] } | null; files: ExportFileSummary[] };
export function MobileExportPanel({ tripId }: { tripId: string }) {
  const id = useId();
  const [data, setData] = useState<PanelData | null>(null);
  const [date, setDate] = useState("all"), [includeMap, setIncludeMap] = useState(true), [includePrivateAddress, setPrivate] = useState(false), [includeSeats, setSeats] = useState(false), [publicLandmark, setLandmark] = useState("");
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
      const body = await readJson<{ file: ExportFileSummary }>(r, "没能生成，请重试。");
      if (controller.signal.aborted) return;
      setSelected(body.file); setData((old) => old ? { ...old, files: appendExportFile(old.files, body.file) } : old);
      setGeneratedMessage(`已生成 ${exportFormatLabels[body.file.format]}`);
      if (window.matchMedia("(width < 64rem)").matches) previewRef.current?.scrollIntoView({ block: "start" });
    });
  }
  const url = selected ? `/api/trips/${tripId}/exports/${selected.id}` : "";
  const plan = data && data.plan;
  const changed = selected && !exportDraftMatches(selected, { date, includeMap, includePrivateAddress, includeSeats, publicLandmark });
  const outdated = selected && data && isExportOutdated(selected, plan);
  const loading = pending === "read" || (!data && !error);
  function renderHistoryFile(historyFile: ExportFileSummary) {
    const active = selected?.id === historyFile.id;
    return <li key={historyFile.id}><button disabled={busy} onClick={() => { setGeneratedMessage(""); setSelected(historyFile); if (window.matchMedia("(width < 64rem)").matches) previewRef.current?.scrollIntoView({ block: "start" }); }} aria-pressed={active} className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left hover:bg-hover active:bg-pressed aria-pressed:bg-selected aria-pressed:text-accent disabled:cursor-not-allowed disabled:text-ink-disabled">
      <span className="min-w-0"><span className="block text-label text-ink">{formatMoment(historyFile.generatedAt)}</span><span className="block truncate text-small text-ink-tertiary">{describeExportOptions(historyFile)}</span></span>
      <span className="flex shrink-0 items-center gap-2 text-small text-ink-tertiary">{exportFormatLabels[historyFile.format]}{active && <Check className="size-4" aria-hidden="true" />}</span>
    </button></li>;
  }
  return <div className="mt-6 grid items-start gap-6 lg:grid-cols-[var(--w-aside)_minmax(0,1fr)] lg:grid-rows-[auto_1fr]">
    <section data-review="mobile-export-options" data-review-loading={!data && !error ? "mobile-export" : undefined} aria-labelledby={`${id}-settings`} aria-busy={loading} className="rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6 lg:col-start-1 lg:row-start-1">
      <div className="flex flex-wrap items-center justify-between gap-2"><h2 id={`${id}-settings`} className="font-serif text-h3">下一份资料的设置</h2><button onClick={read} disabled={busy} className="inline-flex min-h-11 items-center gap-1 text-label text-accent underline-offset-4 hover:underline disabled:cursor-not-allowed disabled:text-ink-disabled disabled:no-underline"><RotateCw className="size-4" aria-hidden="true" />刷新</button></div>
      {loading ? <div aria-hidden="true" className="mt-4 space-y-4"><div className="h-11 rounded-lg bg-sunken" /><div className="h-11 rounded-lg bg-sunken" /><div className="h-11 rounded-lg bg-sunken" /></div> : error && error.kind === "read" ? <div role="alert" className="mt-3 rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger"><p>{error.message}</p><button disabled={busy} onClick={read} className="btn-secondary mt-2"><RotateCw className="size-4" aria-hidden="true" />刷新</button></div> : plan ? <p className="mt-1 text-small text-ink-tertiary">基于第 {plan.versionNumber} 版行程</p> : <p className="mt-1 text-small text-ink-tertiary">{data ? "这趟旅行还没有可导出的行程，先回到行程页生成一版。" : "正在载入…"}</p>}
      <div hidden={loading} className="mt-4 space-y-6">
        <fieldset disabled={!plan || pending === "generate"} className="space-y-4">
          <legend className="text-label text-ink-secondary">内容</legend>
          <label className="grid gap-2 text-label text-ink-secondary">导出日期<select value={date} onChange={(e) => { setDate(e.target.value); }} className="field-control font-normal"><option value="all">全部日期</option>{plan && plan.dates.map((d, i) => <option key={d} value={d}>第 {i + 1} 天 · {formatDayDate(d)}</option>)}</select></label>
          <label className="flex min-h-11 items-center gap-3 text-body text-ink"><input data-review="mobile-export-map" type="checkbox" className="size-5 shrink-0 accent-accent" checked={includeMap} onChange={(e) => { setIncludeMap(e.target.checked); }} />包含离线位置示意图<span className="text-small text-ink-tertiary">（许可不足时按日说明并保留文字）</span></label>
        </fieldset>
        <fieldset disabled={!plan || pending === "generate"} className="space-y-4">
          <legend className="text-label text-ink-secondary">隐私</legend>
          <label className="flex min-h-11 items-center gap-3 text-body text-ink"><input type="checkbox" className="size-5 shrink-0 accent-accent" checked={includePrivateAddress} onChange={(e) => { setPrivate(e.target.checked); }} />显示家和住处等私人地址</label>
          {!includePrivateAddress && <label className="grid gap-2 text-label text-ink-secondary">用附近地标代替（选填）<input maxLength={100} value={publicLandmark} onChange={(e) => { setLandmark(e.target.value); }} placeholder="例如：市民中心南门" className="field-control font-normal" /><span className="text-small text-ink-tertiary">仅供辨认。红线沿用原起点计算，不会按地标重算。</span></label>}
          <label className="flex min-h-11 items-center gap-3 text-body text-ink"><input type="checkbox" className="size-5 shrink-0 accent-accent" checked={includeSeats} onChange={(e) => { setSeats(e.target.checked); }} />显示座位号</label>
        </fieldset>
        <p className="text-small text-ink-tertiary">默认隐藏私人地址和座位；地图不可用时仍保留公共站点与完整文字资料，断网也能阅读。</p>
        <button data-review="mobile-export-generate" disabled={busy || !plan} aria-busy={pending === "generate"} onClick={generate} className="app-primary-cta inline-flex h-12 w-full items-center justify-center gap-2 text-label">{pending === "generate" && <LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden="true" />}{pending === "generate" ? "正在生成…" : "生成预览"}</button>
      </div>
      <p role="status" aria-live="polite" className="mt-3 flex min-h-6 flex-wrap items-center justify-between gap-2 text-small text-ink-secondary"><span>{stopped && "已停止等待。文件可能仍在生成，稍后点「刷新」看看。"}</span>{!stopped && <span>{pending === "generate" ? "正在生成…" : !pending && !error ? generatedMessage : ""}</span>}{pending === "generate" && <button onClick={() => { cancel(); setStopped(true); }} className="inline-flex min-h-11 items-center gap-1 text-label text-accent underline-offset-4 hover:underline">停止等待</button>}</p>
      {error && error.kind === "generate" && <p role="alert" className="mt-3 rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger">{error.message}</p>}
    </section>
    <section ref={previewRef} aria-labelledby={`${id}-preview`} aria-busy={loading} className="min-w-0 scroll-mt-6 rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6 lg:sticky lg:top-6 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-start">
      <div className="flex flex-wrap items-center justify-between gap-3"><h2 id={`${id}-preview`} className="font-serif text-h3">随身预览</h2>{selected && <a className="app-primary-cta inline-flex h-10 items-center justify-center gap-2 px-4 text-label" href={`${url}?download=1`} download={selected.filename}>下载此 HTML</a>}</div>
      {loading ? <div aria-hidden="true" className="mt-4 aspect-[3/4] rounded-lg bg-sunken" /> : data && !data.plan ? <div className="my-16 px-5 text-center leading-8 text-ink-secondary"><p>这趟旅行还没有可导出的行程，先回到行程页生成一版。</p><a href={`/trips/${tripId}`} className="btn-secondary mt-4">回到行程</a></div> : selected ? <>
        <p className="mt-3 text-sm leading-6 text-graphite">预览文件 V{selected.planVersion} / R{selected.requestRevision} · {formatRedlineTime(selected.generatedAt)} · {describeExportOptions(selected)}</p><p className="mt-2 text-sm text-graphite">这是生成时的快照，最新修改需重新生成。</p>
        {(changed || outdated) && <div role="status" className="mt-3 rounded-lg border border-warning-line bg-warning-bg p-3 text-small text-warning">{changed && <p>选项已修改，请生成新预览；下载按钮仍对应当前展示的旧文件。</p>}{outdated && <p>行程在这之后改过，这份可能不是最新的。</p>}<button disabled={busy || !plan} onClick={generate} className="inline-flex min-h-11 items-center gap-1 text-label text-accent underline-offset-4 hover:underline disabled:cursor-not-allowed disabled:text-ink-disabled disabled:no-underline">重新生成</button></div>}
        <a className="btn-secondary mt-4 disabled:cursor-not-allowed" href={url} target="_blank" rel="noreferrer">单独打开预览 ↗</a><iframe key={selected.id} title="独立手机 HTML 预览" src={url} sandbox="" className="mt-4 h-[60dvh] min-h-48 w-full rounded-xl border border-sand" />
      </> : plan ? <div className="my-16 px-5 text-center leading-8 text-graphite">选择日期与隐私选项，<br />生成可以随身保存的行动资料。</div> : null}
      <section className="mt-6"><h2 className="font-semibold">保存与打开</h2><ol className="mt-3 list-decimal space-y-2 pl-5 text-sm leading-6 text-graphite"><li>生成后核对预览，再下载 .html 文件。</li><li>已验证 Windows Edge：在下载列表中打开文件，断网仍可阅读。</li><li>手机文件应用支持有差异。Android / iOS 真机打开方式尚待验证，暂不能承诺在所有手机上直接打开。</li></ol><p className="mt-3 text-sm leading-6 text-graphite">保存的文件不会自动同步旅行变化；应用里的预览需要本机服务，下载文件可独立阅读。</p></section>
    </section>
    {data && data.files.length > 0 && <section aria-labelledby={`${id}-history`} className="rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6 lg:col-start-1 lg:row-start-2"><h2 id={`${id}-history`} className="text-title text-ink">最近导出</h2><p className="mt-2 text-small text-ink-tertiary">保留原版本与选项，最多展示最近20份。</p><ul className="mt-3 space-y-1">{data.files.slice(0, 5).map(renderHistoryFile)}</ul>{data.files.length > 5 && <details className="mt-3"><summary className="min-h-11 cursor-pointer py-3 text-label text-accent hover:underline">更早的 {data.files.length - 5} 份</summary><ul className="mt-3 space-y-1">{data.files.slice(5).map(renderHistoryFile)}</ul></details>}</section>}
  </div>;
}
