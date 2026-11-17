"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { isGeographicMapMarker, type MapMarker, type MapRoute } from "@/lib/map-link";
import { RouteDiagram } from "./route-diagram";

export function MapCanvas({ markers, routes = [], focusEventId, highlightedEventId = null, onEventHover, preview = false, compact = false, title, onReady, onEventSelect, fill = false, className = "" }: {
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
  className?: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const frameTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [activated, setActivated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A compact card still renders a geographic basemap. Synthetic positions
  // without geographic meaning must stay in the non-geographic fallback.
  const geographicMarkers = useMemo(() => markers.filter(isGeographicMapMarker), [markers]);
  const geographicRoutes = useMemo(() => {
    const eventIds = new Set(geographicMarkers.flatMap((marker) => marker.events.map((event) => event.id)));
    return routes.filter((route) => eventIds.has(route.fromEventId) && eventIds.has(route.toEventId) && route.polyline.length > 1);
  }, [geographicMarkers, routes]);
  const diagramOnly = markers.length > 0 && geographicMarkers.length === 0;
  const hasUnlocated = geographicMarkers.length < markers.length;
  const parameters = new URLSearchParams();
  if (preview) parameters.set("preview", "1");
  if (compact) parameters.set("compact", "1");
  const frameUrl = `/map/frame${parameters.size ? `?${parameters}` : ""}`;
  const highlighted = useRef(highlightedEventId);
  highlighted.current = highlightedEventId;
  useEffect(() => {
    if (diagramOnly || activated || !container.current) return;
    if (typeof IntersectionObserver === "undefined") { setActivated(true); return; }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      setActivated(true);
      observer.disconnect();
    }, { rootMargin: "200px" });
    observer.observe(container.current);
    return () => observer.disconnect();
  }, [activated, diagramOnly]);
  useEffect(() => {
    frame.current?.contentWindow?.postMessage({ type: "serendipity-map-highlight", eventId: highlightedEventId }, window.location.origin);
  }, [highlightedEventId]);
  useEffect(() => {
    if (diagramOnly || !activated) return;
    frameTimer.current = setTimeout(() => {
      setError("地图加载超时，文字地点仍可查看。请重试。");
      onReady?.(false);
    }, 20_000);
    return () => { if (frameTimer.current) clearTimeout(frameTimer.current); };
  }, [attempt, diagramOnly, activated, onReady]);
  useEffect(() => {
    if (diagramOnly || !activated) return;
    const send = () => frame.current?.contentWindow?.postMessage({
      type: "serendipity-markers",
      markers: geographicMarkers,
      routes: geographicRoutes,
      focusEventId,
      highlightedEventId: highlighted.current,
    }, window.location.origin);
    const receive = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow || event.data?.type !== "serendipity-map") return;
      if (event.data.state === "initialized") send();
      if (event.data.state === "loading") onReady?.(false);
      if (event.data.state === "ready") {
        if (frameTimer.current) clearTimeout(frameTimer.current);
        setError(null); onReady?.(true);
      }
      if (event.data.state === "error") {
        if (frameTimer.current) clearTimeout(frameTimer.current);
        setError(event.data.error ?? "地图加载失败。"); onReady?.(false);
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
  }, [geographicMarkers, geographicRoutes, focusEventId, onReady, onEventSelect, onEventHover, attempt, diagramOnly, activated]);
  if (diagramOnly) return fill
    ? <div className={`${className} overflow-hidden rounded-xl border border-line bg-surface lg:flex lg:flex-col`}><RouteDiagram markers={markers} routes={routes} focusEventId={focusEventId} highlightedEventId={highlightedEventId} onEventHover={onEventHover} onEventSelect={onEventSelect} /></div>
    : <RouteDiagram markers={markers} routes={routes} focusEventId={focusEventId} highlightedEventId={highlightedEventId} onEventHover={onEventHover} onEventSelect={onEventSelect} />;
  return <div ref={container} className={fill ? `${className} overflow-hidden rounded-xl border border-line bg-surface lg:flex lg:flex-col` : "overflow-hidden rounded-md border border-sand bg-shell"}>
    <div className={fill ? "relative lg:min-h-0 lg:flex-1" : "relative"}>{activated ? <iframe ref={frame} key={attempt} title={title ?? (preview ? "地图配置测试预览" : "行程地点地图")} src={frameUrl}
      className={fill ? "h-(--map-h-sm) w-full sm:h-(--map-h-lg) lg:h-full" : compact ? "h-[260px] w-full" : "h-[400px] w-full sm:h-[470px]"} referrerPolicy="strict-origin-when-cross-origin" />
      : <div role="status" className={`${fill ? "h-(--map-h-sm) sm:h-(--map-h-lg) lg:h-full" : compact ? "h-[260px]" : "h-[400px] sm:h-[470px]"} grid place-items-center px-4 text-sm text-graphite`}>滚动到这里时加载地图，行程地点仍可查看。</div>}
    {error && markers.length > 0 ? <div className="absolute inset-0 grid items-center bg-shell p-3"><RouteDiagram markers={markers} routes={routes} focusEventId={focusEventId} highlightedEventId={highlightedEventId} onEventHover={onEventHover} onEventSelect={onEventSelect} /></div> : null}</div>
    {error ? <div className="flex flex-wrap items-center justify-between gap-2 bg-clay-soft px-3 py-2 text-sm text-clay-ink" role="status">
      <span>{error}</span><button type="button" className="min-h-11 rounded border border-clay px-3" onClick={() => { onReady?.(false); setError(null); setAttempt((value) => value + 1); }}>重试地图</button>
    </div> : null}
    {hasUnlocated ? <div className="border-t border-sand px-3 py-2"><p className="text-sm text-graphite">未定位安排保留在以下顺序图中，未画在底图上。</p><RouteDiagram markers={markers} routes={routes} focusEventId={focusEventId} highlightedEventId={highlightedEventId} onEventHover={onEventHover} onEventSelect={onEventSelect} /></div> : null}
  </div>;
}
