"use client";

import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, BrushCleaning, CalendarDays, Check, MapPinned, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { businessFetch } from "@/lib/business-fetch";
import { coverPhotoForDestination } from "@/lib/cover-destination";
import type { GalleryPhoto } from "@/lib/destination-gallery";
import styles from "./trips.module.css";

type TripCard = {
  id: string;
  title: string;
  /** Card-only display title: the detail heading joined to a duration phrase. */
  tripTitle: string;
  originalQuote: string;
  destination: string;
  coverPhoto?: GalleryPhoto;
  days: number | null;
  dates: string;
  status: string;
  statusTone: string;
  isReady: boolean;
  stops: string[];
};

export function TripCollection({ trips }: { trips: TripCard[] }) {
  const router = useRouter();
  const [deletedIds, setDeletedIds] = useState<string[]>([]);
  const [deletingTrip, setDeletingTrip] = useState<TripCard | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isCleanupOpen, setIsCleanupOpen] = useState(false);
  const [isCleaning, setIsCleaning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cleanupDialogRef = useRef<HTMLDialogElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const cleanupCancelButtonRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const pendingRef = useRef(false);
  const cleanupPendingRef = useRef(false);
  const visibleTrips = trips.filter((trip) => !deletedIds.includes(trip.id));

  useEffect(() => {
    const timer = window.setTimeout(() => setAnnouncement(""), 3000);
    return () => window.clearTimeout(timer);
  }, [announcement]);

  useEffect(() => {
    if (!deletingTrip) return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const heading = headingRef.current;
    const opener = document.activeElement as HTMLElement | null;
    dialog.showModal();
    // React's autoFocus runs while the newly mounted dialog is still closed.
    // Choose the non-destructive action after showModal makes it focusable.
    cancelButtonRef.current?.focus({ preventScroll: true });
    return () => {
      dialog.close();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      else heading?.focus({ preventScroll: true });
    };
  }, [deletingTrip]);

  useEffect(() => {
    if (!isCleanupOpen) return;
    const dialog = cleanupDialogRef.current;
    if (!dialog) return;
    const heading = headingRef.current;
    const opener = document.activeElement as HTMLElement | null;
    dialog.showModal();
    cleanupCancelButtonRef.current?.focus({ preventScroll: true });
    return () => {
      dialog.close();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      else heading?.focus({ preventScroll: true });
    };
  }, [isCleanupOpen]);

  const dismissDelete = () => {
    if (pendingRef.current) return;
    setDeletingTrip(null);
    setError(null);
  };

  const dismissCleanup = () => {
    if (cleanupPendingRef.current) return;
    setIsCleanupOpen(false);
    setError(null);
  };

  const confirmCleanup = async () => {
    if (cleanupPendingRef.current) return;
    cleanupPendingRef.current = true;
    setIsCleaning(true);
    setError(null);
    try {
      const response = await businessFetch("/api/trips/cleanup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(payload?.error ?? "没能清理草稿，旅行都还在。稍后再试一次。");
      }
      const payload = await response.json() as { deletedCount: number; deletedTripIds: string[] };
      setDeletedIds((ids) => Array.from(new Set([...ids, ...payload.deletedTripIds])));
      setAnnouncement(payload.deletedCount
        ? `已清理 ${payload.deletedCount} 份草稿`
        : "没有重复或空白的草稿");
      setIsCleanupOpen(false);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "没能清理草稿，旅行都还在。稍后再试一次。");
    } finally {
      cleanupPendingRef.current = false;
      setIsCleaning(false);
    }
  };

  const confirmDelete = async () => {
    if (!deletingTrip || pendingRef.current) return;
    const trip = deletingTrip;
    pendingRef.current = true;
    setIsDeleting(true);
    setError(null);
    try {
      const response = await businessFetch(`/api/trips/${trip.id}`, { method: "DELETE" });
      // A trip removed in another tab should also disappear from this list.
      if (!response.ok && response.status !== 404) {
        const payload = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(payload?.error ?? "没能删除，这趟旅行还在。稍后再试一次。");
      }
      setDeletedIds((ids) => [...ids, trip.id]);
      setAnnouncement(`已删除「${trip.title}」。`);
      setDeletingTrip(null);
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "没能删除，这趟旅行还在。稍后再试一次。");
    } finally {
      pendingRef.current = false;
      setIsDeleting(false);
    }
  };

  return (
    <>
    <section className={`${styles.collection} page-container`} aria-labelledby="trips-title">
      <div className={styles.collectionHead}>
        <div className={styles.collectionHeading}>
          <h2 ref={headingRef} id="trips-title" tabIndex={-1} className={styles.title}>全部行程</h2>
          <p className={styles.collectionCount} data-testid="trip-collection-count" aria-live="polite">共 {visibleTrips.length} 趟</p>
        </div>
        {visibleTrips.length > 0 ? <button
          type="button"
          className={styles.cleanupButton}
          disabled={isCleaning}
          onClick={() => { setError(null); setIsCleanupOpen(true); }}
        >
          <BrushCleaning aria-hidden="true" className="size-(--icon-sm)" />清理草稿
        </button> : null}
      </div>
      <p className={styles.notice} role="status">{announcement ? <Check aria-hidden="true" className="size-(--icon-sm)" /> : null}{announcement}</p>

      {visibleTrips.length === 0 ? (
        <div className={styles.emptyState}>
          <MapPinned aria-hidden="true" className="size-(--icon-lg)" />
          <h2>还没有旅行计划</h2>
          <p>说一句想去哪儿，从这里开始。</p>
          <Link href="/#trip-input" className={`app-primary-cta ${styles.emptyPrimaryLink}`}>写下第一趟旅行<ArrowRight aria-hidden="true" className="size-(--icon-sm)" /></Link>
          <div className={styles.emptySecondaryLinks}>
            <Link href="/#featured-samples">先翻看示范旅程</Link>
            <Link href="/settings#data-management">导入旅行备份</Link>
          </div>
        </div>
      ) : (
        <ul className={styles.tripGrid}>
          {visibleTrips.map((trip) => {
            // Resolved once per card: the same landscape drives both the image
            // and its object-position.
            const cover = trip.coverPhoto ?? coverPhotoForDestination(trip.destination, trip.originalQuote);
            return (
            <li key={trip.id}>
              <article className={styles.tripCard} data-trip-id={trip.id}>
                <Link href={`/trips/${trip.id}`} tabIndex={-1} className={styles.cardLink}>
                  <div className={styles.cardPhoto}>
                    <Image fill sizes="(width < 40rem) 100vw, (width < 64rem) 50vw, 400px" src={cover.src} alt="" className={styles.cardPhotoImage} style={{ objectPosition: cover.position }} />
                    <div className={styles.cardTopline}>
                      <span className={styles.destinationLine}>
                        {trip.stops.length >= 3 && !(trip.tripTitle || trip.title).includes(trip.destination) ? <span className={styles.destinationName}>{trip.destination}</span> : null}
                      </span>
                      <span className={styles.cardPills}>
                        {trip.days ? <span className={styles.pill} data-tone="draft">{trip.days} 天</span> : null}
                        <span className={styles.pill} data-tone={trip.statusTone}>{trip.status}</span>
                      </span>
                    </div>
                    {trip.stops.length >= 3 ? (
                      <ol className={styles.miniTimeline} aria-label={`${trip.destination}的前 ${trip.stops.length} 站`}>
                        {trip.stops.map((stop) => (
                          <li key={stop}>
                            <span className={styles.previewStop}>{stop}</span>
                            <span className={styles.previewDot} aria-hidden="true" />
                          </li>
                        ))}
                      </ol>
                    ) : <p className={styles.cardPhotoDestination}>{trip.destination}</p>}
                  </div>
                  <div className={styles.cardBody}>
                    <h2 className={styles.cardTitle}>{trip.tripTitle || trip.title}</h2>
                    {trip.originalQuote !== trip.title ? <blockquote className={styles.cardDescription} title={trip.originalQuote} aria-label="出发灵感">“{trip.originalQuote}”</blockquote> : null}
                  </div>
                </Link>
                {cover.identity ? <p className={`${styles.photoCredit} text-caption text-ink-tertiary`}>照片：<a href={cover.source} target="_blank" rel="noreferrer" className="underline underline-offset-2">{cover.author}</a>，<a href={cover.licenseUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2">{cover.license}</a><span title={cover.modification}>，已裁切</span></p> : cover.src.endsWith("/neutral-cover.svg") ? <p className={`${styles.photoCredit} text-caption text-ink-tertiary`}>示意图</p> : null}
                <div className={styles.cardBottom}>
                  <span className={styles.tripFacts}><CalendarDays aria-hidden="true" className="size-(--icon-sm)" />{trip.dates}</span>
                  <button type="button" className={styles.deleteButton} aria-label={`删除旅行：${trip.title}`} onClick={() => { setError(null); setDeletingTrip(trip); }}><Trash2 aria-hidden="true" className="size-(--icon-sm)" />删除</button>
                  <Link href={`/trips/${trip.id}`} className={styles.openLink}>打开行程<ArrowRight aria-hidden="true" className="size-(--icon-sm)" /></Link>
                </div>
              </article>
            </li>
            );
          })}
        </ul>
      )}

      {deletingTrip ? (
        <dialog ref={dialogRef} role="alertdialog" aria-modal="true" aria-labelledby="delete-collection-trip-title" aria-describedby="delete-collection-trip-description" className={styles.deleteDialog} onCancel={(event) => { event.preventDefault(); dismissDelete(); }}>
          <div className={styles.dialogHeading}><h2 id="delete-collection-trip-title">删除「{deletingTrip.title}」？</h2><button type="button" className={styles.dialogClose} aria-label="关闭" disabled={isDeleting} onClick={dismissDelete}><X aria-hidden="true" size={18} /></button></div>
          <p id="delete-collection-trip-description">这趟旅行的所有行程版本会一起删除，删除后无法恢复。</p>
          {error ? <p role="alert" className={styles.deleteError}>{error}</p> : null}
          <div className={styles.dialogActions}>
            <button ref={cancelButtonRef} type="button" className={styles.cancelButton} disabled={isDeleting} onClick={dismissDelete}>保留旅行</button>
            <button type="button" className={styles.confirmDeleteButton} disabled={isDeleting} onClick={confirmDelete}><Trash2 aria-hidden="true" size={14} />{isDeleting ? "正在删除…" : "确认删除"}</button>
          </div>
        </dialog>
      ) : null}

      {isCleanupOpen ? (
        <dialog
          ref={cleanupDialogRef}
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="cleanup-duplicate-trips-title"
          aria-describedby="cleanup-duplicate-trips-description"
          className={styles.deleteDialog}
          onCancel={(event) => { event.preventDefault(); dismissCleanup(); }}
        >
          <div className={styles.dialogHeading}>
            <h2 id="cleanup-duplicate-trips-title">清理重复和空白的草稿？</h2>
            <button type="button" className={styles.dialogClose} aria-label="关闭" disabled={isCleaning} onClick={dismissCleanup}><X aria-hidden="true" size={18} /></button>
          </div>
          <p id="cleanup-duplicate-trips-description">名字或原话相同的旅行只留最新、已排好行程的一份，还没开始规划的空白草稿会删除。删除后无法恢复。</p>
          {error ? <p role="alert" className={styles.deleteError}>{error}</p> : null}
          <div className={styles.dialogActions}>
            <button ref={cleanupCancelButtonRef} type="button" className={styles.cancelButton} disabled={isCleaning} onClick={dismissCleanup}>保留全部</button>
            <button type="button" className={styles.confirmDeleteButton} disabled={isCleaning} onClick={confirmCleanup}><Trash2 aria-hidden="true" size={14} />{isCleaning ? "正在清理…" : "确认清理"}</button>
          </div>
        </dialog>
      ) : null}
    </section>
    </>
  );
}
