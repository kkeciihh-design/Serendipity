"use client";

import { useMemo, type CSSProperties } from "react";
import type { MapMarker, MapRoute } from "@/lib/map-link";
import { toWgs84 } from "@/lib/places";
import styles from "./route-diagram.module.css";

function markerStatus(marker: MapMarker) {
  return marker.illustrative ? "ai-suggested" : marker.confirmation === "user_confirmed" ? "user-confirmed" : marker.confirmation === "source_resolved" ? "source-resolved" : "unconfirmed";
}

function pinText(marker: MapMarker) {
  return marker.events.map((event) => event.visitLabel === "宿" ? "宿" : String(event.visitNumber)).join("·");
}

function diagramPoints(markers: MapMarker[]) {
  const geographic = markers.map((marker) => marker.latitude != null && marker.longitude != null
    ? toWgs84({ latitude: marker.latitude, longitude: marker.longitude }, marker.coordinateSystem)
    : null);
  const valid = geographic.filter((point): point is NonNullable<typeof point> => point !== null);
  const latitudes = valid.map((point) => point.latitude);
  const longitudes = valid.map((point) => point.longitude);
  const west = valid.length ? Math.min(...longitudes) : 0; const east = valid.length ? Math.max(...longitudes) : 1;
  const south = valid.length ? Math.min(...latitudes) : 0; const north = valid.length ? Math.max(...latitudes) : 1;
  const width = Math.max(east - west, .003); const height = Math.max(north - south, .003);
  const positions = geographic.map((point, index) => point ? {
    x: west === east ? 180 : 40 + (point.longitude - west) / width * 280,
    y: south === north ? 130 : 47 + (north - point.latitude) / height * 163,
  } : {
    x: markers.length === 1 ? 180 : 40 + index / (markers.length - 1) * 280,
    y: index % 2 === 0 ? 83 : 194,
  });
  for (let pass = 0; pass < 40; pass++) {
    for (let a = 0; a < positions.length; a++) {
      for (let b = a + 1; b < positions.length; b++) {
        let dx = positions[b].x - positions[a].x; let dy = positions[b].y - positions[a].y;
        const distance = Math.hypot(dx, dy);
        if (distance >= 40) continue;
        if (distance < .001) { dx = Math.cos(b * 2.4); dy = Math.sin(b * 2.4); }
        const magnitude = Math.hypot(dx, dy);
        const move = (40 - distance) / 2;
        positions[a].x -= dx / magnitude * move; positions[a].y -= dy / magnitude * move;
        positions[b].x += dx / magnitude * move; positions[b].y += dy / magnitude * move;
      }
    }
    for (const position of positions) {
      position.x = Math.max(28, Math.min(332, position.x));
      position.y = Math.max(43, Math.min(221, position.y));
    }
  }
  return positions.map((position) => ({ x: position.x / 3.6, y: position.y / 2.6 }));
}

export function RouteDiagram({ markers, routes, focusEventId, highlightedEventId, onEventHover, onEventSelect, className = "" }: {
  markers: MapMarker[];
  routes: MapRoute[];
  focusEventId: string | null;
  highlightedEventId?: string | null;
  onEventHover?: (eventId: string | null) => void;
  onEventSelect?: (eventId: string) => void;
  className?: string;
}) {
  const positions = useMemo(() => diagramPoints(markers), [markers]);
  const pointByEvent = new Map(markers.flatMap((marker, index) => marker.events.map((event) => [event.id, positions[index]] as const)));
  const city = [...new Set(markers.map((marker) => marker.city).filter((value) => value !== "行程示意"))].join(" · ");
  return <figure className={`${styles.diagram} ${className}`} data-testid="daily-route-diagram">
    <figcaption className={styles.caption}>{city ? `${city}路线示意` : "路线示意"}（不按比例）{routes.some(route => route.illustrative) ? " · 动线示意（路线待查）" : ""}</figcaption>
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" className={styles.lines}>
      {routes.map((route) => {
        const from = pointByEvent.get(route.fromEventId); const to = pointByEvent.get(route.toEventId);
        if (!from || !to || from === to) return null;
        return <line key={route.id} data-testid="daily-route-line" data-kind={route.illustrative ? "sketch" : route.mode}
          data-verified={route.status === "verified"} x1={from.x} y1={from.y} x2={to.x} y2={to.y} vectorEffect="non-scaling-stroke" className={styles.line} />;
      })}
    </svg>
    {markers.map((marker, index) => {
      const point = positions[index];
      const markerStyle = { "--x": `${point.x}%`, "--y": `${point.y}%` } as CSSProperties;
      if (marker.events.length > 1) return <div key={marker.placeId} className={styles.pinGroup} style={markerStyle}>
        {marker.events.map((event) => {
          const number = event.visitLabel === "宿" ? "宿" : String(event.visitNumber);
          return <button key={event.id} type="button" data-testid="daily-route-marker" className={`${styles.pin} ${styles.groupedPin}`}
            data-status={markerStatus(marker)} data-selected={event.id === focusEventId} data-highlighted={event.id === highlightedEventId}
            onMouseEnter={() => onEventHover?.(event.id)} onMouseLeave={() => onEventHover?.(null)} onFocus={() => onEventHover?.(event.id)} onBlur={() => onEventHover?.(null)} onClick={() => onEventSelect?.(event.id)}
            aria-label={`${number} ${event.title}`} title={event.title}>{number}</button>;
        })}
      </div>;
      const selected = marker.events.some((event) => event.id === focusEventId);
      const highlighted = marker.events.some((event) => event.id === highlightedEventId);
      return <button key={marker.placeId} type="button" data-testid="daily-route-marker" className={styles.pin} data-status={markerStatus(marker)}
        data-selected={selected} data-highlighted={highlighted} style={markerStyle}
        onMouseEnter={() => onEventHover?.(marker.events[0].id)} onMouseLeave={() => onEventHover?.(null)} onFocus={() => onEventHover?.(marker.events[0].id)} onBlur={() => onEventHover?.(null)} onClick={() => onEventSelect?.(marker.events[0].id)}
        aria-label={`${pinText(marker)} ${marker.name}`} title={marker.name}><span>{pinText(marker)}</span></button>;
    })}
  </figure>;
}
