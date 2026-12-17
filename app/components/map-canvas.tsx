"use client";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { MapPin } from "lucide-react";
import Link from "next/link";
import { isGeographicMapMarker, type MapMarker, type MapRoute } from "@/lib/map-link";
import { RouteDiagram } from "./route-diagram";

export function MapCanvas({ markers, routes = [], focusEventId, highlightedEventId = null, onEventHover, preview = false, compact = false, title, onReady, onEventSelect, fill = false, bleed = false, empty, className = "" }: {
  markers: MapMarker[];
  routes?: MapRoute[];
  focusEventId: string | null;
  highlightedEventId?: string | null;
  onEventHover?: (eventId: string | null) => void;
  preview?: boolean;
  compact?: boolean;
  title?: string;
  onReady?: (ready: boolean) => void;
  onEventSelect?: (eventId: string) => void;
  fill?: boolean;
  bleed?: boolean;
  empty?: ReactNode;
  className?: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const frameTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [activated, setActivated] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const geographicMarkers = useMemo(() => markers.filter(isGeographicMapMarker), [markers]);
  const geographicRoutes = useMemo(() => {
    const eventIds = new Set(geographicMarkers.flatMap((marker) => marker.events.map((event) => event.id)));
    return routes.filter((route) => eventIds.has(route.fromEventId) && eventIds.has(route.toEventId) && route.polyline.length > 1);
  }, [geographicMarkers, routes]);
  const diagramOnly = markers.length > 0 && geographicMarkers.length === 0;
  const isEmpty = markers.length === 0 && empty !== undefined && empty !== null;
  const unlocatedCount = markers.length - geographicMarkers.length;
  const parameters = new URLSearchParams();
  if (preview) parameters.set("preview", "1");
  if (compact) parameters.set("compact", "1");
  const frameUrl = `/map/frame${parameters.size ? `?${parameters}` : ""}`;
  const highlighted = useRef(highlightedEventId);
  highlighted.current = highlightedEventId;
  useEffect(() => {
    if (isEmpty || diagramOnly || activated || !container.current) return;
    if (typeof IntersectionObserver === "undefined") { setActivated(true); return; }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      setActivated(true);
      observer.disconnect();
    }, { rootMargin: "200px" });
    observer.observe(container.current);
    return () => observer.disconnect();
  }, [activated, diagramOnly, isEmpty]);
  useEffect(() => {
    frame.current?.contentWindow?.postMessage({ type: "serendipity-map-highlight", eventId: highlightedEventId }, window.location.origin);
  }, [highlightedEventId]);
  useEffect(() => {
    if (isEmpty || diagramOnly || !activated) return;
    frameTimer.current = setTimeout(() => {
      setError("地图加载较慢，行程示意图仍可查看。请检查地图服务设置或重试。");
      onReady?.(false);
    }, 20_000);
    return () => { if (frameTimer.current) clearTimeout(frameTimer.current); };
  }, [attempt, diagramOnly, isEmpty, activated, onReady]);
  useEffect(() => {
    if (isEmpty || diagramOnly || !activated) return;
    const send = () => frame.current?.contentWindow?.postMessage({
      type: "serendipity-markers",
      markers: geographicMarkers,
      routes: geographicRoutes,
      focusEventId,
      highlightedEventId: highlighted.current,
    }, window.location.origin);
    const receive = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow || event.data?.type !== "serendipity-map") return;
      if (event.data.state === "initialized") {
        if (frameTimer.current) clearTimeout(frameTimer.current);
        send();
      }
      if (event.data.state === "loading") { setReady(false); onReady?.(false); }
      if (event.data.state === "ready") {
        if (frameTimer.current) clearTimeout(frameTimer.current);
        setError(null); setReady(true); onReady?.(true);
      }
      if (event.data.state === "error") {
        if (frameTimer.current) clearTimeout(frameTimer.current);
        setReady(false); setError(event.data.error ?? "没能加载地图，地点安排不受影响。"); onReady?.(false);
      }
      if (event.data.state === "event-selected" && typeof event.data.eventId === "string") {
        onEventSelect?.(event.data.eventId);
      }
      if (event.data.state === "event-hovered" && (event.data.eventId === null || typeof event.data.eventId === "string")) {
        onEventHover?.(event.data.eventId);
      }
    };
    send();
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [geographicMarkers, geographicRoutes, focusEventId, onReady, onEventSelect, onEventHover, attempt, diagramOnly, isEmpty, activated]);
  const box = compact ? "h-(--map-h-sm)" : fill ? "aspect-[4/3] max-h-[60svh] lg:aspect-auto lg:h-full lg:max-h-none" : "aspect-[4/3] max-h-[60svh]";
  const shell = `relative isolate w-full overflow-hidden ${bleed ? "border-y border-line-hairline" : "rounded-xl border border-line-hairline"} bg-sunken ${box}`;
  const diagram = <RouteDiagram markers={markers} routes={routes} focusEventId={focusEventId} highlightedEventId={highlightedEventId} onEventHover={onEventHover} onEventSelect={onEventSelect} />;
  const retry = () => {
    onReady?.(false);
    setReady(false);
    setError(null);
    setAttempt((value) => value + 1);
  };
  return <div className={`${className} ${fill ? "lg:flex lg:min-h-0 lg:flex-1 lg:flex-col" : ""}`}>
    <div ref={container} className={`${shell} ${fill ? "lg:min-h-0 lg:flex-1" : ""}`}>
      {isEmpty ? <div className="grid h-full place-items-center">{empty}</div>
        : diagramOnly ? <div className="h-full">{diagram}</div>
          : <>
            {activated && <iframe ref={frame} key={attempt} title={title ?? (preview ? "地图预览" : "行程地点地图")} src={frameUrl} className="absolute inset-0 size-full" referrerPolicy="strict-origin-when-cross-origin" />}
            {!ready && !error && <div aria-hidden data-review-loading={activated || undefined} className="absolute inset-0 grid place-items-center bg-sunken transition-opacity duration-(--dur-base) delay-(--delay-loading) starting:opacity-0 motion-reduce:transition-none"><MapPin className="size-(--icon-lg) text-ink-disabled" /></div>}
            {error && markers.length > 0 && <div className="absolute inset-0">{diagram}</div>}
            {error && <div role="alert" className="absolute inset-x-(--space-3) bottom-(--space-3) z-(--z-raised) flex flex-wrap items-center justify-between gap-(--space-2) rounded-lg border border-danger-line bg-danger-bg px-(--space-3) py-(--space-2) text-small text-danger"><span>{error}</span><div className="flex flex-wrap items-center gap-(--space-2)"><Link href="/settings#sources" className="btn-secondary">配置免费高德地图 Key</Link><button type="button" className="btn-secondary" onClick={retry}>重试地图</button></div></div>}
          </>}
    </div>
    {unlocatedCount > 0 && <section className="mt-(--space-2) rounded-lg bg-sunken p-(--space-3) text-caption text-ink-tertiary" aria-label="尚未定位的地点"><p>{unlocatedCount} 个地方还没定位，没画在地图上。可以直接用高德地图查看。</p><ul className="mt-(--space-1) grid gap-(--space-1)">{markers.filter(marker => !isGeographicMapMarker(marker)).map(marker => <li key={marker.placeId} className="flex flex-wrap items-center justify-between gap-(--space-2)"><span>{marker.name}</span><a href={`https://www.amap.com/search?query=${encodeURIComponent(`${marker.city} ${marker.name}`)}`} target="_blank" rel="noopener noreferrer" className="text-accent underline">高德查看</a></li>)}</ul></section>}
  </div>;
}
