"use client";
import { exportDraftMatches, appendExportFile } from "@/lib/export-client-state";
import { readJson, useExportRequest } from "./use-export-request";
import { businessFetch } from "@/lib/business-fetch";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ExportFileSummary } from "@/lib/export-snapshot";
import { formatRedlineTime } from "@/lib/redlines";

type Panel = { plan: { versionNumber: number; editRevision: number; requestRevision: number; dates: string[] } | null; files: ExportFileSummary[] };
export function LongImagePanel({ tripId }: { tripId: string }) {
  const endpoint = `/api/trips/${tripId}/exports`;
  const [data, setData] = useState<Panel | null>(null), [file, setFile] = useState<ExportFileSummary | null>(null);
  const [date, setDate] = useState("all"), [includePrivateAddress, setPrivate] = useState(false), [includeSeats, setSeats] = useState(false), [publicLandmark, setLandmark] = useState("");
  const [includeMap, setMap] = useState(true), [includePhotos, setPhotos] = useState(true), [failedImages, setFailedImages] = useState<number[]>([]), [retry, setRetry] = useState(0);
  const { pending, busy, error, run, cancel } = useExportRequest();
  const [stopped, setStopped] = useState(false);
  const preview = useRef<HTMLElement | null>(null);
  const read = useCallback(async () => {
    setStopped(false);
    await run("read", 15_000, async (controller) => {
      const response = await businessFetch(`${endpoint}?kind=long-image`, { cache: "no-store", signal: controller.signal });
      const body = await readJson<Panel>(response, "没能载入导出记录，请点「刷新」再试。");
      if (!controller.signal.aborted) { setData(body); setFile(body.files[0] ?? null); setFailedImages([]); }
    });
  }, [endpoint, run]);
  useEffect(() => { void read(); return cancel; }, [read, cancel]);
  async function generate() {
    setStopped(false);
    if (!data?.plan) return;
    const versionNumber = data.plan.versionNumber, editRevision = data.plan.editRevision;
    await run("generate", 75_000, async (controller) => {
      const response = await businessFetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ expectedPlanVersion: versionNumber, expectedEditRevision: editRevision, format: "long-image", options: { dates: date === "all" ? null : [date], includePrivateAddress, includeSeats, publicLandmark }, imageContent: { includeMap, includePhotos } }) });
      const body = await readJson<{ file: ExportFileSummary }>(response, "没能生成，请重试。");
      if (controller.signal.aborted) return;
      setFile(body.file); setFailedImages([]); setData((old) => old ? { ...old, files: appendExportFile(old.files, body.file) } : old);
      preview.current?.scrollIntoView({ block: "start" });
    });
  }
  const changed = file && !exportDraftMatches(file, { date, includePrivateAddress, includeSeats, publicLandmark, imageContent: { includeMap, includePhotos } });
  return <div className="mt-6 grid items-start gap-6 lg:grid-cols-[var(--w-aside)_minmax(0,1fr)]">
    <div className="contents lg:block lg:space-y-5">
      <section aria-label="长图导出选项" aria-busy={pending === "read"} className="rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-serif text-h3">准备旅行长图</h2><button disabled={busy} onClick={read} className="btn-ghost min-h-11 text-accent underline-offset-4 hover:underline disabled:cursor-not-allowed disabled:text-ink-disabled disabled:no-underline">重新读取</button></div>
        {pending === "read" ? <div aria-hidden="true" className="mt-4 space-y-4"><div className="h-11 rounded-lg bg-sunken" /><div className="h-11 rounded-lg bg-sunken" /><div className="h-11 rounded-lg bg-sunken" /></div> : error && error.kind === "read" ? <div role="alert" className="mt-3 rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger"><p>{error.message}</p><button disabled={busy} onClick={read} className="btn-secondary mt-2">刷新</button></div> : <p className="mt-1 text-small text-ink-tertiary">{data?.plan ? `当前计划 V${data.plan.versionNumber} · 编辑 E${data.plan.editRevision} · 需求 R${data.plan.requestRevision}` : data ? "请先保存旅行计划。" : "正在读取旅行资料…"}</p>}
        <fieldset hidden={pending === "read"} disabled={busy || !data?.plan} className="mt-4 space-y-4">
          <label className="grid gap-2 text-label text-ink-secondary">导出日期<select value={date} onChange={(e) => setDate(e.target.value)} className="field-control font-normal"><option value="all">全部日期</option>{data?.plan?.dates.map((d, i) => <option key={d} value={d}>第 {i + 1} 天 · {d}</option>)}</select></label>
          <label className="flex min-h-11 items-center gap-3 text-body text-ink"><input type="checkbox" className="size-5 shrink-0 accent-accent" checked={includeMap} onChange={(e) => setMap(e.target.checked)} />包含位置示意图</label>
          <p className="text-small text-ink-tertiary">按行程编号列出公开地点，保留每次回访。待核实地点会注明；顺序不表示方向或距离，私人地点不带出。</p>
          <label className="flex min-h-11 items-center gap-3 text-body text-ink"><input type="checkbox" className="size-5 shrink-0 accent-accent" checked={includePhotos} onChange={(e) => setPhotos(e.target.checked)} />包含许可照片</label>
          <label className="flex min-h-11 items-center gap-3 text-body text-ink"><input type="checkbox" className="size-5 shrink-0 accent-accent" checked={includePrivateAddress} onChange={(e) => setPrivate(e.target.checked)} />包含私人起终点地址</label>
          {!includePrivateAddress && <label className="grid gap-2 text-label text-ink-secondary">附近公共地标（选填）<input value={publicLandmark} maxLength={100} onChange={(e) => setLandmark(e.target.value)} placeholder="例如：市民中心南门" className="field-control font-normal" /><span className="text-small text-ink-tertiary">仅供辨认，红线沿用原起点计算。</span></label>}
          <label className="flex min-h-11 items-center gap-3 text-body text-ink"><input type="checkbox" className="size-5 shrink-0 accent-accent" checked={includeSeats} onChange={(e) => setSeats(e.target.checked)} />包含票面座位</label>
          <p className="text-small text-ink-tertiary">保留时间轴、红线、预算、来源和清单。内容较长时自动分图，保存时请收齐全部图片。</p>
          <button aria-busy={pending === "generate"} onClick={generate} className="app-primary-cta inline-flex h-12 w-full items-center justify-center gap-2 text-label">{pending === "generate" ? "正在生成…" : "生成长图预览"}</button>
        {error && error.kind === "generate" && <p role="alert" className="mt-3 rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger">{error.message}</p>}
        </fieldset>
        <p role="status" aria-live="polite" className="mt-3 flex min-h-6 flex-wrap items-center justify-between gap-2 text-small text-ink-secondary"><span>{stopped && "已停止等待。文件可能仍在生成，稍后点「刷新」看看。"}{!stopped && (pending === "generate" ? "正在准备资料并生成图片，请稍候…" : file ? `已生成，共 ${file.parts?.length ?? 0} 张` : "")}</span>{pending === "generate" && <button onClick={() => { cancel(); setStopped(true); }} className="text-label text-accent hover:underline">停止等待</button>}</p>

      </section>
      {!!data?.files.length && <section aria-label="长图导出记录" className="order-3 rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6"><h2 className="text-title text-ink">最近长图导出</h2><p className="mt-2 text-sm text-graphite">最近20份，保存各自生成时的资料。</p><ul className="mt-3 space-y-3">{data.files.map((f) => <li key={f.id}><button disabled={busy} aria-pressed={f.id === file?.id} onClick={() => { setFile(f); setFailedImages([]); }} className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left hover:bg-hover active:bg-pressed aria-pressed:bg-selected aria-pressed:text-accent disabled:cursor-not-allowed disabled:text-ink-disabled"><span>V{f.planVersion} / R{f.requestRevision} · 共 {f.parts?.length} 张</span><span className="mt-1 text-graphite">{formatRedlineTime(f.generatedAt)}</span></button></li>)}</ul></section>}
    </div>
    <section ref={preview} aria-label="完整长图预览" className="order-1 min-w-0 scroll-mt-6 rounded-xl bg-surface p-5 shadow-elev-1 sm:p-6 lg:order-none">
      <h2 className="font-serif text-h3">完整长图预览</h2>
      {file ? <><p className="mt-3 text-sm leading-7 text-graphite">共 {file.parts?.length} 张 · V{file.planVersion} / R{file.requestRevision} · 清单 {file.checklistRevision} / 执行 {file.executionRevision}<br />{formatRedlineTime(file.generatedAt)} · 静态快照，不自动更新</p>
        <p className="mt-2 text-sm text-graphite">{file.options.dates?.join("、") ?? "全部日期"} · {file.options.includePrivateAddress ? "含私人地址" : "地址隐藏"} · {file.options.includeSeats ? "含座位" : "座位隐藏"}</p>
        {changed && <p role="status" className="mt-3 rounded-lg border border-warning-line bg-warning-bg p-3 text-small text-warning">选项已改变，请生成新预览；当前下载仍是下面展示的旧文件。</p>}
        {(!file.requirementUpToDate || data?.plan?.versionNumber !== file.planVersion || data?.plan?.editRevision !== (file.editRevision ?? 0)) && <p className="mt-3 text-sm text-clay-ink">这份文件沿用生成时的计划资料；请核对是否需要重新生成。</p>}
        <p className="mt-3 text-sm leading-7 text-graphite">点“下载”保存 PNG，也可打开原图放大查看。传到手机后可保存至相册；请按编号收齐全部图片。</p>
        <div className="mt-5 space-y-8">{file.parts?.map((part) => <figure key={`${file.id}-${part.index}-${retry}`} className="min-w-0">
          <figcaption className="mb-3 flex flex-wrap items-center gap-2"><span className="mr-auto font-semibold">第 {part.index} / {file.parts!.length} 张</span><a className="btn-ghost min-h-11 text-accent underline-offset-4 hover:underline disabled:cursor-not-allowed disabled:text-ink-disabled disabled:no-underline" href={`${endpoint}/${file.id}?part=${part.index}`} target="_blank" rel="noreferrer">打开原图 {part.index}</a><a className="btn-secondary disabled:cursor-not-allowed" href={`${endpoint}/${file.id}?part=${part.index}&download=1`} download={part.filename}>下载第 {part.index} 张</a></figcaption>
          <p className="mb-3 text-sm text-graphite">{part.width} × {part.height} 像素 · {(part.bytes / 1024 / 1024).toFixed(2)} MB</p>
          {failedImages.includes(part.index) ? <div role="alert" className="rounded-lg bg-clay-soft p-4 text-clay-ink">第 {part.index} 张预览加载失败。<button className="btn-secondary ml-3 disabled:cursor-not-allowed" onClick={() => { setFailedImages([]); setRetry((n) => n + 1); }}>重试图片加载</button></div> : <img src={`${endpoint}/${file.id}?part=${part.index}`} alt={`旅行长图第 ${part.index} 张，共 ${file.parts!.length} 张`} width={part.width} height={part.height} onError={() => setFailedImages((old) => [...old, part.index])} className="block h-auto w-full rounded-lg border border-sand" />}
        </figure>)}</div>
      </> : <p className="my-20 text-center leading-8 text-graphite">选择日期和内容，<br />生成可以随身保存的旅行长图。</p>}
    </section>
  </div>;
}
