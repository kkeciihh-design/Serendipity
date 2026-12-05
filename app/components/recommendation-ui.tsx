"use client";

import { ExternalLink, Images, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import type { AttractionFact, AttractionImage, AttractionSource } from "@/lib/attraction-catalog";
import type { AttractionCard } from "@/lib/attractions";
import { safeReferenceUrl } from "@/lib/transit-reference";
import { savedPlacePhotoMatches, type SavedPlacePhoto } from "@/lib/destination-photo";
import type { PlaceCandidate } from "@/lib/places";
import styles from "./plan-timeline.module.css";

export function DetailDrawer({ review, titleId, eyebrow, title, badge, closeLabel, busy, onClose, bodyRef, footer, children }: {
  review: string; titleId: string; eyebrow: React.ReactNode; title: string; badge?: React.ReactNode; closeLabel: string; busy: boolean;
  onClose: () => void; bodyRef?: React.Ref<HTMLDivElement>; footer: React.ReactNode; children: React.ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null), closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current, previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.showModal(); closeRef.current?.focus();
    return () => { dialog?.close(); if (previous?.isConnected) previous.focus(); };
  }, []);
  // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- Native dialog handles Escape in onCancel and has a visible close button.
  return <dialog ref={dialogRef} data-review={review} aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
    onClick={(event) => { if (event.target === event.currentTarget && !busy) onClose(); }} className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none overflow-hidden bg-transparent p-0 text-ink backdrop:bg-scrim">
    <div className={`${styles.drawerPanel} ml-auto flex h-full w-full max-w-dialog-md flex-col overflow-hidden bg-surface shadow-elev-4 sm:rounded-l-2xl`}>
      <header className="flex shrink-0 items-start gap-3 border-b border-line-hairline px-6 py-5 md:px-8">
        <div className="min-w-0 flex-1"><p className="text-eyebrow text-ink-tertiary">{eyebrow}</p>
          <h2 id={titleId} className="mt-1 break-words font-serif text-h2 text-ink">{title}</h2>{badge}</div>
        <button ref={closeRef} type="button" onClick={onClose} disabled={busy} aria-label={closeLabel} className="inline-flex size-10 shrink-0 items-center justify-center rounded-full text-ink-secondary transition-colors duration-(--dur-fast) hover:bg-hover hover:text-ink active:bg-pressed disabled:cursor-not-allowed disabled:text-ink-disabled max-sm:size-11"><X aria-hidden="true" className="size-5" /></button>
      </header>
      <div ref={bodyRef} className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-6 py-6 [scrollbar-gutter:stable] md:px-8">{children}</div>
      <footer className="flex shrink-0 flex-col gap-2 border-t border-line-hairline px-6 py-4 md:px-8">{footer}</footer>
    </div>
  </dialog>;
}

export function dateLabel(value: string) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "long", day: "numeric",
  }).format(parsed);
}

export function Photo({ photo, sourcePhoto, candidate, compact = false }: { photo: AttractionImage | null; sourcePhoto?: SavedPlacePhoto | null; candidate?: PlaceCandidate | null; compact?: boolean }) {
  const [failed, setFailed] = useState(false);
  const saved = sourcePhoto && candidate && savedPlacePhotoMatches(sourcePhoto, candidate) ? sourcePhoto : null;
  // A saved source photo and a directory asset keep separate identity/path guards.
  const displayed = saved ?? (photo?.displayAllowed && /^\/(?:attractions|restaurants)\/[a-z0-9-]+\.webp$/.test(photo.url) ? photo : null);
  if (!displayed || failed) {
    return null;
  }
  return <Image unoptimized src={displayed.url} alt={`${displayed.city}${displayed.entityName}的照片`} width={displayed.width} height={displayed.height}
    loading="lazy" decoding="async" onError={() => setFailed(true)}
    className={compact ? "size-full rounded-md object-cover" : "aspect-[3/2] w-full rounded-xl object-cover"} />;
}

export function SourceLink({ source }: { source: AttractionSource }) {
  const url = safeReferenceUrl(source.url);
  return url ? <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-(--control-h-sm) items-center gap-1 break-words text-small font-medium text-accent underline decoration-1 underline-offset-3 hover:decoration-2">
    {source.title}<ExternalLink aria-hidden="true" className="size-4 shrink-0" />
  </a> : <span className="text-sm">{source.title}（没有可用链接）</span>;
}

const factTone = { verified: "bg-success-bg text-success", estimated: "bg-sunken text-ink-secondary", pending: "bg-warning-bg text-warning" };
const factStatusLabel = { verified: "已核对", estimated: "估算", pending: "待确认" };

export function FactBox({ title, fact, sources, children }: {
  title: string; fact: Omit<AttractionFact, "status"> & { status: "verified" | "pending" | "estimated" }; sources: AttractionSource[]; children?: React.ReactNode;
}) {
  const linkedSources = sources.filter((source) => fact.sourceIds.includes(source.id));
  return <div className="min-w-0">
    <dt className="flex items-center justify-between gap-2"><span className="text-label text-ink-tertiary">{title}</span>
      <span className={`inline-flex h-6 shrink-0 items-center rounded-full px-2 text-caption font-medium ${factTone[fact.status]}`}>{factStatusLabel[fact.status]}</span></dt>
    <dd className="mt-1 space-y-1 text-body text-ink">
      {children}
      <p>{fact.text}</p>
      {fact.notes ? <p className="text-small text-ink-secondary">{fact.notes}</p> : null}
      {linkedSources.length ? <details>
        <summary className="inline-flex min-h-(--control-h-sm) cursor-pointer items-center gap-1 text-small font-medium text-accent">查看{title}来源（{linkedSources.length}）</summary>
        <ul className="space-y-2">{linkedSources.map((source) => { const retrieved = dateLabel(source.retrievedAt); return <li key={source.id}>
          <SourceLink source={source} />
          <p>{source.publisher}{retrieved ? `，${retrieved} 查阅` : ""}</p>
          {source.quote ? <blockquote className="mt-1 rounded-md bg-sunken px-3 py-2 text-small">{source.quote}</blockquote> : null}
        </li>; })}</ul>
      </details> : null}
    </dd>
  </div>;
}

export function Gallery({ card }: { card: Pick<AttractionCard, "images" | "id" | "name" | "city" | "sourcePhoto" | "location"> }) {
  const sourcePhoto = card.sourcePhoto && card.location && savedPlacePhotoMatches(card.sourcePhoto, card.location) ? card.sourcePhoto : null;
  const directory = card.images.filter((photo) => photo.entryId === card.id && photo.entityName === card.name && photo.city.replace(/市$/, "") === card.city.replace(/市$/, "") && photo.displayAllowed && /^\/(?:attractions|restaurants)\/[a-z0-9-]+\.webp$/.test(photo.url));
  const photos = [...(sourcePhoto ? [sourcePhoto] : []), ...directory].slice(0, 2);
  if (!photos.length) return null;
  return <section aria-label={`${card.name}的照片`} className="space-y-2">
    <div className={`grid gap-3 ${photos.length > 1 ? "sm:grid-cols-2" : ""}`}>
      {photos.map((photo) => { const retrieved = dateLabel(photo.retrievedAt); return <figure key={photo.id} className="min-w-0">
        {"sourceIdentity" in photo ? <Photo photo={null} sourcePhoto={photo} candidate={card.location} /> : <Photo photo={photo} />}
        <figcaption className="mt-2 text-caption text-ink-tertiary">摄影：{photo.author}</figcaption>
        <details className="text-sm text-graphite">
          <summary className="inline-flex min-h-(--control-h-sm) cursor-pointer items-center gap-1 text-small font-medium text-accent"><Images aria-hidden="true" className="size-4" />图片出处与授权</summary>
          <div className="space-y-1 leading-6">
            <p>授权：{photo.license}{retrieved ? `，${retrieved} 查阅` : ""}</p>
            <p>{photo.modification}。{photo.exportAllowed ? "导出时会带上署名" : "只在页面里显示，不放进导出文件"}</p>
            <div className="flex flex-wrap gap-x-4">
              {safeReferenceUrl(photo.sourceUrl) ? <a href={safeReferenceUrl(photo.sourceUrl)!} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-(--control-h-sm) items-center gap-1 text-small font-medium text-accent underline decoration-1 underline-offset-3 hover:decoration-2">原始出处<ExternalLink aria-hidden="true" className="ml-1 size-4" /></a> : null}
              {safeReferenceUrl(photo.licenseUrl) ? <a href={safeReferenceUrl(photo.licenseUrl)!} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-(--control-h-sm) items-center gap-1 text-small font-medium text-accent underline decoration-1 underline-offset-3 hover:decoration-2">授权条款</a> : null}
              <a href={photo.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-(--control-h-sm) items-center gap-1 text-small font-medium text-accent underline decoration-1 underline-offset-3 hover:decoration-2">查看大图</a>
            </div>
          </div>
        </details>
      </figure>; })}
    </div>
  </section>;
}
