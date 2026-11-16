"use client";
import { businessFetch } from "@/lib/business-fetch";

import { useEffect, useRef, useState } from "react";
import { ImageUp, Loader2, RotateCw, ShieldCheck } from "lucide-react";
import { formatMoneyValue } from "@/lib/budget";
import { formatDayDate } from "@/lib/trip-format";
import type { Ticket } from "@/lib/tickets";
import type { RecognitionDraft, RecognizedTicket } from "@/lib/ticket-ocr";
import { ticketDuplicateHints, type ImportResolution, type TicketImportSource } from "@/lib/ticket-import";

type Result = RecognitionDraft & Omit<TicketImportSource, "imageFingerprint">;
type Crop = { left: number; top: number; right: number; bottom: number };
export type ImportReview = { fields: RecognizedTicket; source: TicketImportSource; resolution: ImportResolution; targetId?: string };

export function TicketImportPanel({ id, tickets, disabled, onReview, onRefund, onDiscard }: {
  id: string; tickets: Ticket[]; disabled: boolean; onReview: (review: ImportReview) => void; onRefund: (id: string) => void; onDiscard: () => void;
}) {
  const [bitmap, setBitmap] = useState<ImageBitmap | null>(null);
  const [crop, setCrop] = useState<Crop>({ left: 0, top: 0, right: 100, bottom: 100 });
  const [draftCrop, setDraftCrop] = useState<Crop | null>(null);
  const [fingerprint, setFingerprint] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [documentKind, setDocumentKind] = useState<TicketImportSource["documentKind"]>("unknown");
  const [segment, setSegment] = useState(0);
  const [resolution, setResolution] = useState<ImportResolution | "same" | "refund" | "">("");
  const [targetId, setTargetId] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadingVisible, setLoadingVisible] = useState(false);
  const [message, setMessage] = useState<{ tone: "error" | "info"; text: string } | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const controller = useRef<AbortController | null>(null);
  const sequence = useRef(0);
  const discard = useRef(onDiscard);
  discard.current = onDiscard;
  const selectionStart = useRef<{ x: number; y: number } | null>(null);
  const cropFrame = useRef(0);
  const clear = () => { sequence.current++; controller.current?.abort(); cancelAnimationFrame(cropFrame.current); selectionStart.current = null; setDraftCrop(null); setBusy(false); setLoadingVisible(false); setBitmap(null); setResult(null); setFingerprint(""); setResolution(""); setTargetId(""); discard.current(); };
  useEffect(() => () => { bitmap?.close(); }, [bitmap]);
  useEffect(() => () => { sequence.current++; controller.current?.abort(); cancelAnimationFrame(cropFrame.current); }, []);
  useEffect(() => {
    if (busy) {
      const delay = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--delay-loading"));
      const loading = setTimeout(() => setLoadingVisible(true), delay);
      return () => clearTimeout(loading);
    }
  }, [busy]);
  useEffect(() => {
    if (!bitmap) return;
    const expiry = setTimeout(() => { clear(); setMessage({ tone: "info", text: "临时票图已在 30 分钟后清除，请重新选择。" }); }, 30 * 60_000);
    return () => clearTimeout(expiry);
    // The expiry belongs to this image, not to edits in its review form.
  }, [bitmap]);
  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context || !bitmap) return;
    element.width = bitmap.width; element.height = bitmap.height;
    context.drawImage(bitmap, 0, 0);
    const css = getComputedStyle(element);
    context.fillStyle = css.getPropertyValue("--scrim");
    const selection = draftCrop ?? crop;
    const x = bitmap.width * selection.left / 100, y = bitmap.height * selection.top / 100;
    const width = bitmap.width * (selection.right - selection.left) / 100, height = bitmap.height * (selection.bottom - selection.top) / 100;
    context.fillRect(0, 0, bitmap.width, y); context.fillRect(0, y + height, bitmap.width, bitmap.height - y - height);
    context.fillRect(0, y, x, height); context.fillRect(x + width, y, bitmap.width - x - width, height);
    context.strokeStyle = css.getPropertyValue("--focus-color"); context.lineWidth = Math.max(3, bitmap.width / 200); context.strokeRect(x, y, width, height);
  }, [bitmap, crop, draftCrop]);

  const choose = async (file?: File) => {
    clear(); setMessage(null);
    if (!file) return;
    const run = sequence.current;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024 || !file.size) { setMessage({ tone: "error", text: "请选择不超过 10 MB 的 PNG、JPEG 或 WebP 静态图片。" }); return; }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const signature = file.type === "image/png" ? bytes.slice(0, 8).join() === "137,80,78,71,13,10,26,10" : file.type === "image/jpeg" ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 : new TextDecoder().decode(bytes.slice(0, 4)) === "RIFF" && new TextDecoder().decode(bytes.slice(8, 12)) === "WEBP";
      if (!signature) throw new Error("文件实际格式与图片类型不符，请选择 PNG、JPEG 或 WebP。");
      const image = await createImageBitmap(file);
      if (image.width * image.height > 20_000_000) { image.close(); throw new Error("图片超过 2000 万像素，请先缩小图片。"); }
      const hash = await crypto.subtle.digest("SHA-256", bytes);
      if (run !== sequence.current) { image.close(); return; }
      setFingerprint([...new Uint8Array(hash)].map((n) => n.toString(16).padStart(2, "0")).join(""));
      setBitmap(image); setCrop({ left: 0, top: 0, right: 100, bottom: 100 });
    } catch (error) { if (run === sequence.current) setMessage({ tone: "error", text: error instanceof Error ? error.message : "图片无法读取。" }); }
  };
  const rotate = async () => {
    if (!bitmap) return;
    const run = sequence.current;
    const element = document.createElement("canvas"); element.width = bitmap.height; element.height = bitmap.width;
    const context = element.getContext("2d")!; context.translate(element.width, 0); context.rotate(Math.PI / 2); context.drawImage(bitmap, 0, 0);
    const rotated = await createImageBitmap(element);
    if (run !== sequence.current) { rotated.close(); return; }
    setBitmap(rotated); setCrop({ left: 0, top: 0, right: 100, bottom: 100 }); setResult(null); onDiscard();
  };
  const recognize = async () => {
    if (!bitmap || busy || crop.right <= crop.left || crop.bottom <= crop.top) return;
    const run = ++sequence.current;
    setBusy(true); setLoadingVisible(false); setMessage(null); setResult(null); onDiscard();
    const element = document.createElement("canvas");
    const width = bitmap.width * (crop.right - crop.left) / 100, height = bitmap.height * (crop.bottom - crop.top) / 100;
    const scale = Math.min(1, 2400 / Math.max(width, height));
    element.width = Math.max(1, Math.round(width * scale)); element.height = Math.max(1, Math.round(height * scale));
    element.getContext("2d")!.drawImage(bitmap, bitmap.width * crop.left / 100, bitmap.height * crop.top / 100, width, height, 0, 0, element.width, element.height);
    controller.current = new AbortController();
    try {
      const response = await businessFetch("/api/ticket-import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ image: element.toDataURL("image/png") }), signal: controller.current.signal });
      const payload = await response.json();
      if (run !== sequence.current) return;
      if (!response.ok || !payload.draft) throw new Error(payload.error ?? "识别失败，请重试。");
      setResult(payload.draft); setDocumentKind(payload.draft.documentKind); setSegment(0); setTargetId(""); setResolution("");
    } catch (error) { if (run === sequence.current) setMessage(error instanceof Error && error.name === "AbortError" ? { tone: "info", text: "识别已取消。" } : { tone: "error", text: error instanceof Error ? error.message : "识别失败。" }); }
    finally { if (run === sequence.current) { setBusy(false); setLoadingVisible(false); } element.width = element.height = 0; }
  };
  const selected = result?.segments[segment];
  const source = result ? { engine: result.engine, recognizedAt: result.recognizedAt, documentKind: result.documentKind, confirmedDocumentKind: documentKind, cropFingerprint: result.cropFingerprint, imageFingerprint: fingerprint } : null;
  const duplicates = selected && source ? ticketDuplicateHints(tickets, selected.fields, source) : [];
  const active = tickets.filter((ticket) => ticket.status === "active");
  const positions = { left: "左边界", top: "上边界", right: "右边界", bottom: "下边界" };
  const point = (event: React.PointerEvent<HTMLCanvasElement>) => { const rect = event.currentTarget.getBoundingClientRect(); return { x: Math.max(0, Math.min(100, (event.clientX - rect.left) / rect.width * 100)), y: Math.max(0, Math.min(100, (event.clientY - rect.top) / rect.height * 100)) }; };
  const imageInput = <label className={bitmap ? "btn-secondary cursor-pointer has-[:focus-visible]:shadow-ring-focus has-[:disabled]:cursor-not-allowed has-[:disabled]:bg-sunken" : "grid cursor-pointer place-items-center gap-2 rounded-lg border border-dashed border-line-strong bg-surface px-4 py-8 text-center transition-colors duration-(--dur-fast) hover:border-accent hover:bg-hover has-[:focus-visible]:shadow-ring-focus has-[:disabled]:cursor-not-allowed has-[:disabled]:bg-sunken"}>
    <input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy || disabled} className="sr-only" onChange={(event) => { void choose(event.target.files?.[0]); event.target.value = ""; }} />
    {bitmap ? "换一张" : <><ImageUp aria-hidden="true" className="size-(--icon-lg) text-ink-tertiary" /><span className="text-label text-ink">选一张车票截图</span><span className="text-caption text-ink-tertiary">PNG、JPEG 或 WebP，10 MB 以内</span></>}
  </label>;
  return <section id={id} aria-label="截图导入" className="mt-4 grid gap-4 rounded-lg bg-sunken p-4 sm:p-5">
      <p className="flex gap-2 text-caption text-ink-tertiary"><ShieldCheck aria-hidden="true" className="size-(--icon-sm) shrink-0" /><span>先裁剪票面、移除姓名和证件等无关区域。仅选中区域发送到本机 OCR，不发往第三方。图片只在内存中使用，关闭、提交或 30 分钟后清除；不会进入相册或日志。</span></p>
      {!bitmap ? imageInput : null}
      {bitmap ? <>
        <p className="text-caption text-ink-tertiary">拖动画出票面区域，或用下方百分比调整边界。旋转至文字朝上后识别。</p>
        <div aria-busy={busy} className={`grid place-items-center rounded-lg border border-line bg-surface p-2 ${busy ? "opacity-60" : ""}`}>
          <canvas ref={canvas} role="img" aria-label="本机票图裁剪预览" className="block h-auto max-h-[min(500px,60dvh)] max-w-full cursor-crosshair touch-none" onPointerDown={(event) => { if (busy) return; cancelAnimationFrame(cropFrame.current); setDraftCrop(null); selectionStart.current = point(event); event.currentTarget.setPointerCapture(event.pointerId); }} onPointerMove={(event) => {
            const start = selectionStart.current;
            if (start && !busy) {
              const end = point(event);
              cancelAnimationFrame(cropFrame.current);
              cropFrame.current = requestAnimationFrame(() => setDraftCrop({ left: Math.min(start.x, end.x), right: Math.max(start.x, end.x), top: Math.min(start.y, end.y), bottom: Math.max(start.y, end.y) }));
            }
          }} onPointerUp={(event) => {
            cancelAnimationFrame(cropFrame.current); setDraftCrop(null);
            const start = selectionStart.current; if (!start || busy) return; const end = point(event); selectionStart.current = null;
            if (Math.abs(end.x - start.x) > 1 && Math.abs(end.y - start.y) > 1) { setCrop({ left: Math.min(start.x, end.x), right: Math.max(start.x, end.x), top: Math.min(start.y, end.y), bottom: Math.max(start.y, end.y) }); setResult(null); onDiscard(); }
          }} />
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{(Object.keys(positions) as Array<keyof typeof crop>).map((key) => <label key={key} className="grid min-w-0 text-label text-ink-secondary">{positions[key]}（%）<input type="number" min={0} max={100} step={1} value={Math.round(crop[key])} disabled={busy || disabled} className="field-control mt-1 min-w-0" onChange={(event) => { setCrop({ ...crop, [key]: Math.max(0, Math.min(100, Number(event.target.value))) }); setResult(null); onDiscard(); }} /></label>)}</div>
        <div className="flex flex-wrap items-center gap-2">
          {imageInput}
          <button type="button" className="btn-secondary" disabled={busy || disabled} onClick={() => void rotate()}><RotateCw aria-hidden="true" className="size-(--icon-sm)" />顺时针旋转 90°</button>
          <button type="button" className={result ? "btn-secondary" : "app-primary-cta inline-flex h-(--control-h-md) items-center justify-center gap-2 px-4 text-label font-semibold focus-visible:shadow-ring-focus"} disabled={busy || disabled || crop.right <= crop.left || crop.bottom <= crop.top} onClick={() => void recognize()}>{busy && loadingVisible ? <Loader2 aria-hidden="true" className="size-(--icon-sm) animate-spin motion-reduce:animate-none" /> : null}{busy ? "正在识别…" : "识别选中区域"}</button>
          {busy ? <button type="button" className="btn-ghost h-(--control-h-md) rounded-lg" onClick={() => { sequence.current++; controller.current?.abort(); setBusy(false); setLoadingVisible(false); setMessage({ tone: "info", text: "识别已取消，计划没有改变。" }); }}>取消识别</button> : null}
        </div>
      </> : null}
      {message ? <p role={message.tone === "error" ? "alert" : "status"} className={message.tone === "error" ? "rounded-lg border border-danger-line bg-danger-bg px-4 py-3 text-small text-danger" : "text-small text-ink-secondary"}>{message.text}</p> : null}
      {selected && source ? <section aria-labelledby={`${id}-result`} className="grid gap-4 border-t border-line pt-4">
        <h5 id={`${id}-result`} className="text-label font-semibold text-ink">识别完成 · 等待核对</h5>
        <p className={result!.documentKind === "refund" || result!.documentKind === "change" ? "rounded-lg border border-warning-line bg-warning-bg px-4 py-3 text-small text-warning" : "text-small text-ink-secondary"}>{result!.documentKind === "refund" ? "检测到退票资料，需指定原票并确认已退事实。" : result!.documentKind === "change" ? "检测到改签资料，请裁剪新票，指定原票后确认替换。" : "识别不会自动生效，接下来可修正票面。"}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid min-w-0 text-label text-ink-secondary">这是什么票<select className="field-control mt-1 min-w-0" value={documentKind} disabled={disabled} onChange={(event) => { setDocumentKind(event.target.value as typeof documentKind); setResolution(""); setTargetId(""); onDiscard(); }}>
            <option value="unknown">暂不确定，继续核对</option><option value="ticket">有效票面（包括退改未成功或仅有规则说明）</option><option value="refund">已办妥退票的资料</option><option value="change">已办妥改签的新票资料</option>
          </select></label>
          {result!.segments.length > 1 ? <label className="grid min-w-0 text-label text-ink-secondary">导入哪一程<select className="field-control mt-1 min-w-0" value={segment} onChange={(event) => { setSegment(Number(event.target.value)); setResolution(""); onDiscard(); }}>{result!.segments.map((item, index) => <option key={index} value={index}>第 {index + 1} 段 · {item.fields.serviceNumber ?? "车次待补"}</option>)}</select></label> : null}
        </div>
        <p className="text-caption text-ink-tertiary">识别种类可能出错，可按实际状态修正。退票、改签仍须核对指定原票并另行确认已办妥；规则、按钮或失败提示不是已退改事实。</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-lg bg-surface p-4 text-small">
          <dt>车次</dt><dd className={selected.fields.serviceNumber === null ? "text-ink-tertiary" : "break-words"}>{selected.fields.serviceNumber ?? "未识别"}</dd>
          <dt>出发</dt><dd className={selected.fields.fromName && selected.fields.date && selected.fields.departureTime ? "break-words" : "break-words text-ink-tertiary"}>{selected.fields.fromName ?? "未识别"} · {selected.fields.date ? formatDayDate(selected.fields.date) : "未识别"} · {selected.fields.departureTime ?? "未识别"}</dd>
          <dt>到达</dt><dd className={selected.fields.toName && selected.fields.arrivalDate && selected.fields.arrivalTime ? "break-words" : "break-words text-ink-tertiary"}>{selected.fields.toName ?? "未识别"} · {selected.fields.arrivalDate ? formatDayDate(selected.fields.arrivalDate) : "未识别"} · {selected.fields.arrivalTime ?? "未识别"}</dd>
          <dt>座位</dt><dd className={selected.fields.seat === null ? "text-ink-tertiary" : "break-words"}>{selected.fields.seat ?? "未识别"}</dd>
          <dt>票价</dt><dd className={selected.fields.fareCents === null ? "text-ink-tertiary" : ""}>{selected.fields.fareCents === null ? "未识别" : `¥${formatMoneyValue(selected.fields.fareCents)}`}</dd>
        </dl>
        <ul className="grid list-disc gap-1 pl-5 text-caption text-ink-secondary">{selected.notices.map((notice) => <li key={notice}>{notice}</li>)}</ul>
        {duplicates.length ? <div role="status" className="rounded-lg border border-warning-line bg-warning-bg px-4 py-3 text-small text-warning">{duplicates.map((hint) => <p key={hint.ticketId}>{hint.reason} · {tickets.find((ticket) => ticket.id === hint.ticketId)?.seat ?? "座位未知"}</p>)}<p>同一张票不重复记账；同行票请确认人数与座位。</p></div> : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid min-w-0 text-label text-ink-secondary">这张截图用于<select className="field-control mt-1 min-w-0" value={resolution} disabled={disabled} onChange={(event) => { setResolution(event.target.value as typeof resolution); setTargetId(""); onDiscard(); }}>
          <option value="">请选择处理方式</option>
          {documentKind !== "refund" && documentKind !== "change" ? <><option value="new">我的新票</option><option value="companion">同行者的新票（核对费用归属）</option></> : null}
          <option value="same">同一张票（不重复保存）</option>
          {documentKind !== "refund" ? <option value="replacement">替换指定原票</option> : null}
          <option value="refund">记录指定原票已退票</option>
          </select></label>
          {resolution === "replacement" || resolution === "refund" ? <label className="grid min-w-0 text-label text-ink-secondary">原来的票<select value={targetId} className="field-control mt-1 min-w-0" onChange={(event) => { setTargetId(event.target.value); onDiscard(); }}><option value="">请选择当前方向的一张有效票</option>{active.map((ticket, index) => <option key={ticket.id} value={ticket.id}>票 {index + 1} · {ticket.serviceNumber} · {formatDayDate(ticket.date)} · {ticket.seat || "座位未知"}</option>)}</select></label> : null}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-3">
          <p className="mr-auto text-caption text-warning empty:hidden">{(resolution === "replacement" || resolution === "refund") && !targetId ? "再选出原来的票" : resolution === "new" && duplicates.length > 0 ? "这张票好像录过了，换成『已经录过的票』或『同行人的新票』" : null}</p>
          <button type="button" className="app-primary-cta inline-flex h-(--control-h-md) items-center justify-center gap-2 px-4 text-label font-semibold focus-visible:shadow-ring-focus" disabled={disabled || !resolution || (resolution === "replacement" || resolution === "refund") && !targetId || resolution === "new" && duplicates.length > 0} onClick={() => {
          if (resolution === "same") { clear(); setMessage({ tone: "info", text: "已跳过同一张票，票据与费用没有变化。" }); }
          else if (resolution === "refund") onRefund(targetId);
          else if (resolution) onReview({ fields: selected.fields, source, resolution, targetId: targetId || undefined });
          }}>{resolution === "same" ? "跳过重复票" : resolution === "refund" ? "前往退票事实确认" : "修正并核对票面"}</button>
        </div>
      </section> : null}
  </section>;
}
