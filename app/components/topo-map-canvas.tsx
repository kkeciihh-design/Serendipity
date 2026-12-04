"use client";

import { useEffect, useState } from "react";
import styles from "./topo-map-canvas.module.css";

/** Decorative, pointer-inert topography shared by the home and itinerary canvas. */
export function TopoMapCanvas({ active = false, compact = false, destinationId = "jiuzhaigou", sliceDestinationIds = ["jiuzhaigou", "west-lake", "li-river", "hongcun"] }: { active?: boolean; compact?: boolean; destinationId?: string; sliceDestinationIds?: readonly string[] }) {
  const points: Record<string, [number, number]> = { "jiuzhaigou": [1052,317], "west-lake": [913,348], "li-river": [1007,467], "hongcun": [835,384], "xiapu": [1190,398] };
  const [beaconX, beaconY] = points[destinationId] ?? points.jiuzhaigou;
  const beaconFallbacks: [number, number][] = [[1052, 317], [913, 348], [1007, 467], [835, 384]];
  const sliceBeacons = sliceDestinationIds.slice(0, 4).map((id, index) => ({ id, point: points[id] ?? beaconFallbacks[index] }));
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const move = (event: PointerEvent) => setOffset({
      x: Math.max(-9, Math.min(9, (event.clientX / window.innerWidth - .5) * 15)),
      y: Math.max(-7, Math.min(7, (event.clientY / window.innerHeight - .5) * 12)),
    });
    window.addEventListener("pointermove", move, { passive: true });
    return () => window.removeEventListener("pointermove", move);
  }, []);
  return <div aria-hidden="true" className={`${styles.layer} ${compact ? styles.compact : ""} ${active ? styles.active : ""}`}>
    <svg viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice" style={{ transform: `translate3d(${offset.x}px,${offset.y}px,0)` }}>
      <defs><pattern id="traceme-grid" width="112" height="112" patternUnits="userSpaceOnUse"><path d="M112 0H0V112" fill="none" stroke="currentColor" strokeWidth=".6" opacity=".55" /></pattern><radialGradient id="traceme-wash"><stop stopColor="#14B8A6" stopOpacity=".12"/><stop offset="1" stopColor="#0EA5E9" stopOpacity="0"/></radialGradient></defs>
      <rect width="1440" height="900" fill="url(#traceme-grid)" />
      <ellipse cx="740" cy="440" rx="520" ry="390" fill="url(#traceme-wash)" />
      <g fill="none" stroke="currentColor" strokeWidth="1.1" opacity=".56">
        <path d="M-90 250C80 130 155 330 318 238S548 96 682 217s263 119 387 12 253-121 466-18"/><path d="M-90 272C81 151 154 349 320 260S549 118 681 239s262 118 391 14 250-121 463-20"/><path d="M-90 296C80 173 157 375 322 284S550 143 681 263s265 120 393 17 249-120 460-22"/><path d="M-40 605C108 487 214 680 365 585s213-115 331-26 208 130 344 38 243-131 440-17"/><path d="M-39 629C108 511 215 704 367 609s212-115 329-27 209 131 346 40 240-132 438-19"/><path d="M-35 653C107 535 217 727 369 633s210-115 326-28 211 131 348 41 238-132 435-20"/>
      </g>
      <path className={styles.route} d={`M420 550C520 470 557 402 659 440S817 511 891 426 962 304 ${beaconX} ${beaconY}`} fill="none" stroke="#0EA5E9" strokeWidth="2" strokeDasharray="7 9"/>
      <g className={styles.sliceBeacons} data-testid="home-slice-beacons">{sliceBeacons.map(({ id, point: [x, y] }, index) => <g key={id} transform={`translate(${x} ${y})`} style={{ animationDelay: `${index * .55}s` }}><circle r="8" fill="#14B8A6" opacity=".1"/><circle r="2.8" fill="#0EA5E9" opacity=".55"/></g>)}</g><g className={styles.beacon} transform={`translate(${beaconX} ${beaconY})`}><circle r="14" fill="#14B8A6" opacity=".16"/><circle r="4.5" fill="#0EA5E9" stroke="white" strokeWidth="2"/></g>
    </svg>
  </div>;
}
