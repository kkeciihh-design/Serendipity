"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import dynamic from "next/dynamic";
import { samplePhotography } from "@/lib/destination-gallery";
import type { SampleTrip } from "@/lib/home-samples";
import { LandscapeSketch } from "./landscape-sketch";
import styles from "./sample-trip-card.module.css";

const SampleTripDialog = dynamic(() => import("./sample-trip-dialog").then(module => module.SampleTripDialog));

export type { SampleTrip } from "@/lib/home-samples";

export function SampleTripCard({
  trip,
  mode = "photo",
  onStartPlanning,
}: {
  trip: SampleTrip;
  mode?: "photo" | "sketch";
  onStartPlanning: () => void;
}) {
  const [open, setOpen] = useState(false);
  const startPlanningAfterClose = useRef(false);
  const photo = samplePhotography[trip.destination as keyof typeof samplePhotography];

  useEffect(() => {
    if (open || !startPlanningAfterClose.current) return;
    startPlanningAfterClose.current = false;
    // The dialog has now released its focus trap and restored page scrolling.
    // Focus the composer only after its unmount cleanup restores the opener.
    onStartPlanning();
  }, [open, onStartPlanning]);
  return (
    <>
    <article className={styles.card} data-testid="sample-trip-card" onPointerEnter={() => { void import("./sample-trip-dialog"); }} onFocusCapture={() => { void import("./sample-trip-dialog"); }}>
      <button
        type="button"
        data-review="open-sample"
        className={styles.openButton}
        aria-label={`查看完整规划：${trip.title}`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      />
      <div
        className={styles.preview}
        data-destination={trip.destinationLatin}
        data-testid="sample-trip-preview"
        data-aesthetic={mode}
      >
        <div className={styles.landscape} aria-hidden="true">
          {mode === "photo" && photo ? (
            <Image fill src={photo.src} alt="" sizes="(max-width: 767px) 100vw, (max-width: 1023px) 42vw, 400px" className={styles.photo} style={{ objectPosition: photo.position }} />
          ) : (
            <LandscapeSketch name={trip.destination} scene={trip.destinationLatin.toLowerCase()} crop="card" className={styles.sketch} />
          )}
        </div>
        <div className={styles.ticketHeader}>
          <p className={styles.destination}>
            {trip.destination}
          </p>
          <span className={styles.duration}>{trip.duration}</span>
        </div>
        <ol className={styles.miniTimeline} aria-label={`${trip.destination}路线预览`}>
          {trip.preview.map((stop) => (
            <li key={stop.title}>
              <span className={styles.previewDay}>{stop.day}</span>
              <span className={styles.previewDot} aria-hidden="true" />
              <span className={styles.previewTitle}>{stop.title}</span>
            </li>
          ))}
        </ol>
      </div>
      <div className={styles.body}>
        <h3 className={styles.title}>{trip.title}</h3>
        <p className={styles.description}>{trip.style}</p>
        <div className={styles.summary} aria-hidden="true">
            <span>查看完整规划</span>
        </div>
      </div>
    </article>
    {open ? <SampleTripDialog trip={trip} mode={mode} onClose={() => setOpen(false)} onStartPlanning={() => { startPlanningAfterClose.current = true; setOpen(false); }} /> : null}
    </>
  );
}
