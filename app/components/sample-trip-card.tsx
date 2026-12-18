"use client";

import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import type { SampleTrip } from "@/lib/home-samples";
import styles from "./sample-trip-card.module.css";

const SampleTripDialog = dynamic(() => import("./sample-trip-dialog").then(module => module.SampleTripDialog));

export type { SampleTrip } from "@/lib/home-samples";

export function SampleTripCard({ trip, mode = "photo", onStartPlanning, disabled = false }: { trip: SampleTrip; mode?: "photo" | "sketch"; onStartPlanning: () => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const startPlanningAfterClose = useRef(false);
  const dayCount = Number.parseInt(trip.duration, 10);
  const dayNumerals = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
  const label = `${trip.destination}${dayNumerals[dayCount] ?? dayCount}日`;

  useEffect(() => {
    if (open || !startPlanningAfterClose.current) return;
    startPlanningAfterClose.current = false;
    // The dialog has now released its focus trap and restored page scrolling.
    // Focus the composer only after its unmount cleanup restores the opener.
    onStartPlanning();
  }, [open, onStartPlanning]);

  return (
    <>
      <button type="button" data-review="open-sample" disabled={disabled} className={styles.sampleTextLink} aria-label={`查看完整规划：${trip.title}`} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {label}
      </button>
      {open ? <SampleTripDialog trip={trip} mode={mode} onClose={() => setOpen(false)} onStartPlanning={() => { startPlanningAfterClose.current = true; setOpen(false); }} /> : null}
    </>
  );
}
