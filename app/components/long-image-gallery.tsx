"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Download, X } from "lucide-react";
import { businessFetch } from "@/lib/business-fetch";
import type { ExportFileSummary } from "@/lib/export-snapshot";

type DownloadProgress = { status: "idle" | "running" | "done" | "cancelled" | "failed"; completed: number; failedPart?: number };

export function LongImageGallery({ endpoint, file }: { endpoint: string; file: ExportFileSummary }) {
  const id = useId();
  const parts = file.parts ?? [];
  const [failedImages, setFailedImages] = useState<number[]>([]);
  const [retry, setRetry] = useState(0);
  const [activePosition, setActivePosition] = useState<number | null>(null);
  const [progress, setProgress] = useState<DownloadProgress>({ status: "idle", completed: 0 });
  const dialog = useRef<HTMLDialogElement>(null);
  const scrollArea = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const downloadController = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const blobUrls = useRef(new Set<string>());
  const revokeTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const activePart = activePosition === null ? null : parts[activePosition];
  const downloading = progress.status === "running";
  const imageUrl = (index: number, download = false) => `${endpoint}/${file.id}?part=${index}${download ? "&download=1" : ""}`;

  useEffect(() => {
    mounted.current = true;
    const urls = blobUrls.current, timers = revokeTimers.current;
    return () => {
      mounted.current = false;
      downloadController.current?.abort();
      timers.forEach(clearTimeout);
      urls.forEach(url => URL.revokeObjectURL(url));
    };
  }, []);

  useEffect(() => {
    if (activePosition === null) return;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    scrollArea.current?.scrollTo({ top: 0 });
    return () => { document.body.style.overflow = overflow; };
  }, [activePosition]);

  function retryImages() {
    setFailedImages([]);
    setRetry(value => value + 1);
  }

  function markImageFailed(index: number) {
    setFailedImages(old => old.includes(index) ? old : [...old, index]);
  }

  function openImage(position: number, trigger: HTMLButtonElement) {
    opener.current = trigger;
    setActivePosition(position);
    dialog.current?.showModal();
  }

  async function downloadAll() {
    if (downloadController.current || !parts.length) return;
    const controller = new AbortController();
    downloadController.current = controller;
    setProgress({ status: "running", completed: 0 });
    let completed = 0;
    try {
      for (const part of parts) {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
        const response = await businessFetch(imageUrl(part.index, true), { cache: "no-store", signal });
        if (!response.ok || response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "image/png") throw new Error("Download failed");
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        const url = URL.createObjectURL(blob);
        blobUrls.current.add(url);
        const link = document.createElement("a");
        link.href = url;
        link.download = part.filename;
        document.body.append(link);
        link.click();
        link.remove();
        const timer = setTimeout(() => {
          URL.revokeObjectURL(url);
          blobUrls.current.delete(url);
          revokeTimers.current.delete(timer);
        }, 1000);
        revokeTimers.current.add(timer);
        completed++;
        if (mounted.current) setProgress({ status: "running", completed });
      }
      if (mounted.current) setProgress({ status: "done", completed });
    } catch {
      if (mounted.current) setProgress(controller.signal.aborted ? { status: "cancelled", completed }
        : { status: "failed", completed, failedPart: parts[completed]?.index });
    } finally {
      if (downloadController.current === controller) downloadController.current = null;
    }
  }

  function cancelDownload() {
    downloadController.current?.abort();
    setProgress(old => ({ status: "cancelled", completed: old.completed }));
  }

  function failedImage(index: number) {
    return <div role="alert" className="rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger">
      <p>第 {index} 张没能显示出来。</p>
      <button type="button" className="btn-secondary mt-2" onClick={retryImages}>重新加载</button>
    </div>;
  }

  return <>
    <div role="group" aria-label="长图下载" className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
      <button type="button" disabled={downloading || !parts.length} onClick={downloadAll} className="btn-secondary disabled:cursor-not-allowed disabled:text-ink-disabled"><Download className="size-4" aria-hidden="true" />下载全部（{parts.length} 张）</button>
      {downloading && <button type="button" onClick={cancelDownload} className="min-h-11 text-label text-accent hover:underline">取消下载</button>}
      <p role="status" aria-live="polite" className="text-small text-ink-secondary">
        {progress.status === "running" && <>已发起 {progress.completed} / {parts.length} 张下载</>}
        {progress.status === "done" && <>已发起全部 {parts.length} 张下载</>}
        {progress.status === "cancelled" && <>已取消，已发起 {progress.completed} / {parts.length} 张下载</>}
      </p>
      {progress.status === "failed" && <p role="alert" className="w-full text-small text-danger">第 {progress.failedPart} 张没能下载。已发起 {progress.completed} / {parts.length} 张下载，请重试或逐张下载。</p>}
    </div>
    <p className="mt-3 text-small text-ink-tertiary">点击缩略图查看完整长图。浏览器询问时，请允许下载多个文件。</p>
    <div data-testid="long-image-grid" className="mt-5 grid grid-cols-2 items-start gap-4 xl:grid-cols-3">
      {parts.map((part, position) => <figure key={part.index} className="min-w-0 space-y-2">
        <button type="button" data-testid="long-image-thumbnail" aria-label={`查看第 ${part.index} 张原图`} aria-haspopup="dialog" aria-controls={`${id}-lightbox`} onClick={event => openImage(position, event.currentTarget)} className="relative block h-48 w-full overflow-hidden rounded-lg border border-line bg-sunken text-ink-secondary transition-colors hover:border-accent sm:h-56">
          {failedImages.includes(part.index) ? <span className="px-3 text-small">图片暂未载入</span> :
            // eslint-disable-next-line @next/next/no-img-element -- Authenticated export PNGs must use their original bytes.
            <img key={retry} src={imageUrl(part.index)} alt={`旅行长图第 ${part.index} 张，共 ${parts.length} 张`} width={part.width} height={part.height} onError={() => markImageFailed(part.index)} className="block h-full w-full object-cover object-top" />}
        </button>
        <figcaption className="text-small text-ink-secondary">第 {part.index} / {parts.length} 张 <span className="text-ink-tertiary">· {(part.bytes / 1024 / 1024).toFixed(1)} MB</span></figcaption>
        <a className="inline-flex min-h-11 items-center gap-1 text-small text-accent underline-offset-4 hover:underline" href={imageUrl(part.index, true)} download={part.filename}>下载第 {part.index} 张</a>
        {failedImages.includes(part.index) && failedImage(part.index)}
      </figure>)}
    </div>
    <dialog ref={dialog} id={`${id}-lightbox`} aria-labelledby={`${id}-title`} data-testid="long-image-dialog" onCancel={event => { event.preventDefault(); dialog.current?.close(); }} onClose={() => { setActivePosition(null); opener.current?.focus({ preventScroll: true }); }} className="m-auto max-h-[90dvh] w-[92vw] max-w-5xl flex-col overflow-hidden rounded-xl border-0 bg-surface p-0 text-ink shadow-elev-3 open:flex backdrop:bg-black/60">
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-4 py-3">
        <h3 id={`${id}-title`} className="text-title">长图预览{activePart && ` · 第 ${activePart.index} / ${parts.length} 张`}</h3>
        <button type="button" aria-label="关闭长图预览" onClick={() => dialog.current?.close()} className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-hover"><X className="size-5" aria-hidden="true" /></button>
      </header>
      <div ref={scrollArea} data-testid="long-image-lightbox-scroll" className="min-h-0 flex-1 overflow-auto overscroll-contain p-3 sm:p-5">
        {activePart && (failedImages.includes(activePart.index) ? failedImage(activePart.index) :
          // eslint-disable-next-line @next/next/no-img-element -- The lightbox displays the complete authenticated export PNG.
          <img key={`${activePart.index}-${retry}`} src={imageUrl(activePart.index)} alt={`旅行长图原图第 ${activePart.index} 张，共 ${parts.length} 张`} width={activePart.width} height={activePart.height} onError={() => markImageFailed(activePart.index)} className="block h-auto w-full max-w-none" />)}
      </div>
      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-3">
        <div className="flex items-center gap-1">
          <button type="button" disabled={activePosition === null || activePosition === 0} onClick={() => setActivePosition(position => position === null ? null : Math.max(0, position - 1))} className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-label hover:bg-hover disabled:text-ink-disabled"><ChevronLeft className="size-4" aria-hidden="true" />上一张</button>
          <button type="button" disabled={activePosition === null || activePosition >= parts.length - 1} onClick={() => setActivePosition(position => position === null ? null : Math.min(parts.length - 1, position + 1))} className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 text-label hover:bg-hover disabled:text-ink-disabled">下一张<ChevronRight className="size-4" aria-hidden="true" /></button>
        </div>
        {activePart && <a className="inline-flex min-h-11 items-center gap-1 text-label text-accent hover:underline" href={imageUrl(activePart.index, true)} download={activePart.filename}><Download className="size-4" aria-hidden="true" />下载此张</a>}
      </footer>
    </dialog>
  </>;
}
