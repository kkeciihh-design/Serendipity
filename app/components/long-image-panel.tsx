"use client";
import { exportDraftMatches, appendExportFile, describeExportOptions, exportChangeReason, type ExportPlanState } from "@/lib/export-client-state";
import { readJson, useExportRequest } from "./use-export-request";
import { businessFetch } from "@/lib/business-fetch";
import { ExportSettings } from "./export-settings";
import { LongImageGallery } from "./long-image-gallery";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Check, RotateCw } from "lucide-react";
import { formatMoment } from "@/lib/trip-format";
import type { ExportFileSummary } from "@/lib/export-snapshot";
import { formatRedlineTime } from "@/lib/redlines";

type Panel = { plan: ExportPlanState & { requestRevision: number; dates: string[] } | null; files: ExportFileSummary[] };
export function LongImagePanel({ tripId }: { tripId: string }) {
  const id = useId();
  const endpoint = `/api/trips/${tripId}/exports`;
  const [data, setData] = useState<Panel | null>(null), [file, setFile] = useState<ExportFileSummary | null>(null);
  const [date, setDate] = useState("all"), [hidePrivate, setHidePrivate] = useState(true);
  const includePrivateAddress = !hidePrivate, includeSeats = !hidePrivate, publicLandmark = "", includeMap = true, includePhotos = true;
  const { pending, busy, error, run, cancel } = useExportRequest();
  const [stopped, setStopped] = useState(false);
  const [generatedMessage, setGeneratedMessage] = useState("");
  const preview = useRef<HTMLElement | null>(null);
  const read = useCallback(async () => {
    setStopped(false);
    await run("read", 15_000, async (controller) => {
      const response = await businessFetch(`${endpoint}?kind=long-image`, { cache: "no-store", signal: controller.signal });
      const body = await readJson<Panel>(response, "没能载入导出记录，请点「刷新」再试。");
      if (!controller.signal.aborted) { setData(body); setFile(body.files[0] ?? null); setGeneratedMessage(""); }
    });
  }, [endpoint, run]);
  useEffect(() => { void read(); return cancel; }, [read, cancel]);
  async function generate() {
    setStopped(false);
    if (!data?.plan) return;
    setGeneratedMessage("");
    const versionNumber = data.plan.versionNumber, editRevision = data.plan.editRevision;
    await run("generate", 75_000, async (controller) => {
      const response = await businessFetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ expectedPlanVersion: versionNumber, expectedEditRevision: editRevision, format: "long-image", options: { dates: date === "all" ? null : [date], includePrivateAddress, includeSeats, publicLandmark }, imageContent: { includeMap, includePhotos } }) });
      const body = await readJson<{ file: ExportFileSummary; plan?: Panel["plan"] }>(response, "没能生成，请重试。");
      if (controller.signal.aborted) return;
      setFile(body.file); setData((old) => old ? { ...old, plan: body.plan === undefined ? old.plan : body.plan, files: appendExportFile(old.files, body.file) } : old);
      setGeneratedMessage(`已生成 ${body.file.parts?.length ?? 0} 张图`);
      preview.current?.scrollIntoView({ block: "start" });
    });
  }
  const plan = data && data.plan;
  const changed = file && !exportDraftMatches(file, { date, includePrivateAddress, includeSeats, publicLandmark, imageContent: { includeMap, includePhotos } });
  const outdated = file && exportChangeReason(file, plan);
  const loading = !data && !error;
  function renderHistoryFile(f: ExportFileSummary) {
    return <li key={f.id}><button disabled={busy} aria-pressed={f.id === file?.id} onClick={() => { setFile(f); setGeneratedMessage(""); if (window.matchMedia("(width < 64rem)").matches) preview.current?.scrollIntoView({ block: "start" }); }} className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left hover:bg-hover active:bg-pressed aria-pressed:bg-selected aria-pressed:text-accent disabled:cursor-not-allowed disabled:text-ink-disabled">
      <span className="min-w-0"><span className="block text-label text-ink">{formatMoment(f.generatedAt)}</span><span className="block truncate text-small text-ink-tertiary">{describeExportOptions(f)}</span></span>
      <span className="flex shrink-0 items-center gap-2 text-small text-ink-tertiary"><span>{f.parts?.length} 张图</span>{f.id === file?.id && <Check className="size-4 shrink-0" aria-hidden="true" />}</span>
    </button></li>;
  }
  return <div className="mt-6 grid grid-cols-1 items-start gap-6 lg:grid-cols-[var(--w-aside)_minmax(0,1fr)] lg:grid-rows-[auto_1fr]">
    <section aria-labelledby={`${id}-settings`} aria-busy={pending === "read" || loading} className="rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6 lg:col-start-1 lg:row-start-1">
      <h2 id={`${id}-settings`} className="font-serif text-h3">导出设置</h2>
      {pending === "read" || loading ? <div aria-hidden="true" className="mt-4 space-y-4"><div className="h-11 rounded-lg bg-sunken" /><div className="h-11 rounded-lg bg-sunken" /><div className="h-11 rounded-lg bg-sunken" /></div> : error && error.kind === "read" ? <div role="alert" className="mt-3 rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger"><p>{error.message}</p><button disabled={busy} onClick={read} className="btn-secondary mt-2 disabled:cursor-not-allowed"><RotateCw className="size-4" aria-hidden="true" />刷新</button></div> : <p className="mt-1 text-small text-ink-tertiary">{plan ? `基于第 ${plan.versionNumber} 版行程` : data ? "这趟旅行还没有可导出的行程，先回到行程页生成一版。" : "正在载入…"}</p>}
      {!(pending === "read" || loading) && <ExportSettings dates={plan?.dates ?? []} date={date} onDateChange={setDate} hidePrivate={hidePrivate} onHidePrivateChange={setHidePrivate} disabled={busy || !plan} generating={pending === "generate"} generateLabel="生成长图" onGenerate={generate} />}
      <p role="status" aria-live="polite" className="mt-3 flex min-h-6 flex-wrap items-center justify-between gap-2 text-small text-ink-secondary"><span>{stopped && <>已停止等待。文件可能仍在生成。<button onClick={read} disabled={busy} className="ml-2 min-h-11 text-accent hover:underline">重新载入</button></>}{!stopped && (pending === "generate" ? "正在生成长图，内容多时要一分钟左右…" : !pending && !error ? generatedMessage : "")}</span>{pending === "generate" && <button onClick={() => { cancel(); setStopped(true); }} className="inline-flex min-h-11 items-center gap-1 text-label text-accent underline-offset-4 hover:underline">停止等待</button>}</p>
      {error && error.kind === "generate" && <p role="alert" className="mt-3 rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger">{error.message}</p>}
    </section>
    <section ref={preview} aria-labelledby={`${id}-preview`} aria-busy={loading} className="min-w-0 scroll-mt-6 rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6 lg:sticky lg:top-6 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-start">
      <h2 id={`${id}-preview`} className="font-serif text-h3">预览</h2>
      {loading ? <div aria-hidden="true" className="mt-4 aspect-[3/4] rounded-lg bg-sunken" /> : data && !data.plan ? <div className="my-20 text-center"><p className="text-body text-ink-secondary">这趟旅行还没有可导出的行程，先回到行程页生成一版。</p><a href={`/trips/${tripId}`} className="btn-secondary mt-4">回到行程</a></div> : file ? <><p className="mt-3 text-sm leading-7 text-ink-secondary">共 {file.parts?.length} 张<br />{formatRedlineTime(file.generatedAt)} 生成</p>
        <p className="mt-2 text-small text-ink-tertiary">{describeExportOptions(file)}</p>
        {(changed || outdated) && <div role="status" className="mt-3 rounded-lg border border-warning-line bg-warning-bg p-3 text-small text-warning">{changed && <p>设置改过了，下面还是旧的图。点「生成长图」更新。</p>}{outdated && <p>{outdated}</p>}{plan?.requirementUpToDate === false ? <a className="inline-flex min-h-11 items-center text-label text-accent" href={`/trips/${tripId}`}>返回行程</a> : <button disabled={busy || !plan} onClick={generate} className="inline-flex min-h-11 items-center gap-1 text-label text-accent underline-offset-4 hover:underline disabled:cursor-not-allowed disabled:text-ink-disabled disabled:no-underline">重新生成</button>}</div>}
        <LongImageGallery key={file.id} endpoint={endpoint} file={file} />
      </> : plan ? <p className="my-20 text-center leading-8 text-ink-secondary">选好日期和内容，点「生成长图」，预览会出现在这里。</p> : null}
    </section>
    {!!data?.files.length && <section aria-labelledby={`${id}-history`} className="rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6 lg:col-start-1 lg:row-start-2">
      <h2 id={`${id}-history`} className="text-title text-ink">最近生成</h2>
      <ul className="mt-3 space-y-1">{data.files.slice(0, 3).map(renderHistoryFile)}</ul>
    </section>}
  </div>;
}
