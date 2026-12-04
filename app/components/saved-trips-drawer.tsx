"use client";

import Link from "next/link";
import { ArrowUpRight, Bookmark, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { TripListEntry } from "@/lib/trips";
import { readTripSummarySnapshot, tripSummaryDates, tripSummaryDays } from "@/lib/trip-summary";
import { tripDisplayTitle } from "@/lib/trip-title";
import { resolveDestination } from "@/lib/destination-inference";
import styles from "./saved-trips-drawer.module.css";

export function SavedTripsDrawer({ triggerClassName }: { triggerClassName: string }) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [trips, setTrips] = useState<TripListEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!open) return;
    const element = dialog.current;
    const opener = trigger.current;
    element?.showModal();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      element?.close();
      document.body.style.overflow = previousOverflow;
      opener?.focus({ preventScroll: true });
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    setError(false);
    void fetch("/api/trips", { signal: controller.signal })
      .then(response => response.ok ? response.json() : Promise.reject(new Error("读取失败")))
      .then((data: { trips: TripListEntry[] }) => { if (!controller.signal.aborted) setTrips(data.trips); })
      .catch(() => { if (!controller.signal.aborted) setError(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [open, attempt]);

  return <>
    <button ref={trigger} type="button" className={triggerClassName} data-review="open-saved-trips"
      aria-haspopup="dialog" aria-expanded={open} aria-controls={id} onClick={() => setOpen(true)}>
      <Bookmark size={14} aria-hidden="true" />已存旅程
    </button>
    {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events -- Native dialog handles Escape through onCancel; backdrop clicks are its pointer equivalent. */}
    <dialog ref={dialog} id={id} className={styles.dialog} data-review="saved-trips-dialog" aria-labelledby={`${id}-title`}
      onCancel={event => { event.preventDefault(); setOpen(false); }}
      onClick={event => { if (event.target === event.currentTarget) {
        const box = event.currentTarget.getBoundingClientRect();
        if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) setOpen(false);
      } }}>
      <header className={styles.header}>
        <div><p>YOUR JOURNEYS</p><h2 id={`${id}-title`}>已存旅程</h2></div>
        <button type="button" aria-label="关闭已存旅程" onClick={() => setOpen(false)}><X size={18} aria-hidden="true" /></button>
      </header>
      <p className={styles.intro}>每一句向往，都在这里留有回响。</p>
      <div className={styles.list}>
        {loading ? <p role="status" data-review-loading>正在读取旅程…</p> : error ? <div role="alert" className={styles.empty}>暂时没能读取旅程。<button type="button" onClick={() => setAttempt(value => value + 1)}>重新读取</button></div> : trips.length === 0 ? <p className={styles.empty}>还没有保存的旅程，先写下一句向往吧。</p> : trips.map(trip => {
          const confirmed = trip.request?.confirmedRevision === trip.request?.requestRevision;
          const snapshot = (confirmed ? readTripSummarySnapshot(trip.request?.confirmedRequest) : null)
            ?? readTripSummarySnapshot(trip.currentPlanVersion?.requestSnapshot)
            ?? readTripSummarySnapshot(trip.request?.extractedRequest);
          const originalRequest = trip.request?.originalRequest ?? trip.originalRequest;
          const title = tripDisplayTitle({ title: trip.title, originalRequest, snapshot, destination: resolveDestination(snapshot?.destination, originalRequest) });
          const days = tripSummaryDays(snapshot);
          return <Link key={trip.id} href={`/trips/${trip.id}`} className={styles.card}>
            <strong title={title}>{title}</strong>
            <p>{originalRequest}</p>
            <div className={styles.meta}><span>{tripSummaryDates(snapshot)}{days ? ` · ${days} 天` : ""}</span><span className={styles.status} data-ready={Boolean(trip.currentPlanVersion)}>{trip.currentPlanVersion ? "已显影" : "待显影"}</span></div>
          </Link>;
        })}
      </div>
      <footer className={styles.footer}><Link href="/trips">管理全部旅程 <ArrowUpRight size={15} aria-hidden="true" /></Link><p>旅行与历史版本保存在本机</p></footer>
    </dialog>
  </>;
}
