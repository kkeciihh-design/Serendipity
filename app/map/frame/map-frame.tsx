"use client";

import { useEffect, useRef, useState } from "react";
import "leaflet/dist/leaflet.css";
import "./map-frame.css";
import { TrainFront } from "lucide-react";
import { mapMarkerSchema, mapRouteSchema, routeArrowRotation, isGeographicMapMarker, type GeographicMapMarker, type MapMarker, type MapRoute } from "@/lib/map-link";
import { FOCUSED_MAX_ZOOM, focusedMaxZoom, markerSpreadOffsets, remoteOriginLabel, splitDailyFocus } from "@/lib/daily-focus";
import { toGcj02, toWgs84 } from "@/lib/places";
import { MAX_PLAN_EVENTS } from "@/lib/trip-range";
import { z } from "zod";

type AMapInstance = {
  on: (name: string, handler: () => void) => void;
  add: (markers: unknown[]) => void; remove: (markers: unknown[]) => void;
  setFitView: (markers: unknown[], immediately: boolean, padding: number[], maxZoom: number) => void;
  addControl: (control: unknown) => void;
  destroy: () => void;
};
type AMapApi = {
  Map: new (element: HTMLElement, options: object) => AMapInstance;
  Marker: new (options: object) => unknown;
  Polyline: new (options: object) => unknown;
  InfoWindow: new (options: object) => { open: (map: AMapInstance, position: number[]) => void };
  ToolBar: new (options: object) => unknown;
};
declare global { interface Window { AMap?: AMapApi; _AMapSecurityConfig?: { serviceHost: string } } }

export function mapMarkerPresentation(marker: MapMarker) {
  const status = marker.illustrative ? "ai-suggested" : marker.confirmation === "user_confirmed" ? "user-confirmed" : marker.confirmation === "source_resolved" ? "source-resolved" : "unconfirmed";
  const statusLabel = status === "ai-suggested" ? "AI 估算参考位置"
    : status === "user-confirmed" ? "已确认"
    : status === "source-resolved" ? "找到了地址，入口还要确认" : "还没确认";
  return {
    title: `${marker.name} · ${statusLabel}${marker.precision === "area_reference" ? " · 大致区域" : ""}`,
    className: `serendipity-map-pin serendipity-map-pin-${status}${marker.precision === "area_reference" ? " serendipity-map-pin-area" : ""}`,
    status,
    statusLabel,
  };
}

function createPopup(marker: MapMarker, selectEvent: (eventId: string) => void, hoverEvent: (eventId: string | null) => void) {
  const popup = document.createElement("div");
  popup.className = "serendipity-map-popup";
  const title = document.createElement("strong");
  title.textContent = marker.name;
  popup.append(title);
  const presentation = mapMarkerPresentation(marker);
  const status = document.createElement("span");
  status.className = `serendipity-map-popup-status serendipity-map-popup-status-${presentation.status}`;
  status.textContent = presentation.statusLabel;
  popup.append(status);
  for (const event of marker.events) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "serendipity-map-popup-event";
    const number = document.createElement("span");
    number.className = "serendipity-map-popup-number";
    number.textContent = String(event.visitNumber);
    const text = document.createElement("span");
    const time = document.createElement("time");
    time.textContent = event.timeRange;
    text.append(time, document.createTextNode(event.title));
    button.append(number, text);
    button.addEventListener("click", () => selectEvent(event.id));
    button.addEventListener("mouseenter", () => hoverEvent(event.id));
    button.addEventListener("mouseleave", () => hoverEvent(null));
    button.addEventListener("focus", () => hoverEvent(event.id));
    button.addEventListener("blur", () => hoverEvent(null));
    popup.append(button);
  }
  return popup;
}

function pinText(marker: MapMarker) {
  return marker.events.map((event) => event.visitLabel === "宿" ? "宿" : String(event.visitNumber)).join("·");
}

const routeKind = (route: MapRoute) => route.illustrative ? "sketch" : route.mode;

function routeColor(route: MapRoute, tokens: CSSStyleDeclaration) {
  if (route.illustrative) return tokens.getPropertyValue("--route-sketch").trim();
  if (route.mode === "walking") return tokens.getPropertyValue("--route-walk").trim();
  if (route.mode === "public_transit") return tokens.getPropertyValue("--route-transit").trim();
  return tokens.getPropertyValue("--route-drive").trim();
}

export function MapFrame() {
  const container = useRef<HTMLDivElement>(null);
  const [message, setMessage] = useState("正在加载地图…");
  const [arrivalNote, setArrivalNote] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let disposeMap: (() => void) | undefined;
    let updateMarkers: ((markers: GeographicMapMarker[], routes: MapRoute[], focusEventId: string | null) => void) | undefined;
    let pending: { markers: GeographicMapMarker[]; routes: MapRoute[]; focusEventId: string | null } = { markers: [], routes: [], focusEventId: null };
    let highlightedEventId: string | null = null;
    let updateHighlight: (() => void) | undefined;
    let script: HTMLScriptElement | undefined;
    const parameters = new URLSearchParams(window.location.search);
    const preview = parameters.get("preview") === "1";
    const compact = parameters.get("compact") === "1";
    const send = (state: "ready" | "error" | "loading", error?: string) => {
      if (controller.signal.aborted) return;
      setMessage(state === "error" ? "" : error ?? "");
      window.parent.postMessage({ type: "serendipity-map", state, preview, error }, window.location.origin);
    };
    const selectEvent = (eventId: string) => {
      if (controller.signal.aborted) return;
      window.parent.postMessage({ type: "serendipity-map", state: "event-selected", preview, eventId }, window.location.origin);
    };
    const hoverEvent = (eventId: string | null) => {
      if (controller.signal.aborted) return;
      window.parent.postMessage({ type: "serendipity-map", state: "event-hovered", preview, eventId }, window.location.origin);
    };
    let slowMessage = "地图加载较慢，地点安排不受影响。";
    let timer = window.setTimeout(() => send("error", slowMessage), 18000);
    const ready = () => { window.clearTimeout(timer); send("ready"); };
    const receive = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== window.parent) return;
      if (event.data?.type === "serendipity-map-highlight") {
        const result = z.string().max(80).nullable().safeParse(event.data.eventId);
        if (result.success) { highlightedEventId = result.data; updateHighlight?.(); }
        return;
      }
      if (event.data?.type !== "serendipity-markers") return;
      const result = z.object({
        markers: z.array(mapMarkerSchema).max(MAX_PLAN_EVENTS),
        routes: z.array(mapRouteSchema).max(MAX_PLAN_EVENTS),
        focusEventId: z.string().nullable(),
        highlightedEventId: z.string().max(80).nullable().optional(),
      }).safeParse(event.data);
      if (!result.success) return;
      const markers = result.data.markers.filter(isGeographicMapMarker);
      const eventIds = new Set(markers.flatMap((marker) => marker.events.map((event) => event.id)));
      pending = { markers, routes: result.data.routes.filter((route) => eventIds.has(route.fromEventId) && eventIds.has(route.toEventId)), focusEventId: result.data.focusEventId };
      highlightedEventId = result.data.highlightedEventId ?? null;
      // The excluded origin is still worth naming above the focused city view.
      const { remote } = splitDailyFocus(result.data.markers);
      setArrivalNote(remote.length ? remoteOriginLabel(remote) : null);
      updateMarkers?.(pending.markers, pending.routes, pending.focusEventId);
    };
    window.addEventListener("message", receive);
    const start = async () => {
      const response = await fetch(`/api/map/config${preview ? "?preview=1" : ""}`, { signal: controller.signal });
      const config = await response.json();
      if (!response.ok) throw new Error(config.error ?? "没能读取地图设置，地点安排不受影响。");
      if (controller.signal.aborted || !container.current) return;
      if (config.provider === "osm") {
        slowMessage = "当前免费国际底图加载较慢或不可用，行程示意图仍可查看。建议在偏好设置配置免费高德地图 Key。";
        window.clearTimeout(timer);
        timer = window.setTimeout(() => send("error", slowMessage), 6000);
        const L = await import("leaflet");
        if (controller.signal.aborted || !container.current) return;
        const map = L.map(container.current, { zoomControl: true, scrollWheelZoom: false }).setView([35, 105], 4);
        disposeMap = () => map.remove();
        let loaded = 0;
        let failed = 0;
        let failedBatch = false;
        const pendingTiles = new Set<HTMLElement>();
        const failTiles = () => {
          if (failedBatch) return;
          failedBatch = true;
          window.clearTimeout(timer);
          send("error", "当前免费国际底图加载较慢或不可用，行程示意图仍可查看。建议在偏好设置配置免费高德地图 Key 获得国内高清底图与真实路线。");
        };
        const checkFailedTiles = () => {
          // Camera updates can abort one batch and start another synchronously.
          // Wait for that update to finish, then fail as soon as every tile failed.
          queueMicrotask(() => {
            if (!pendingTiles.size && loaded === 0 && failed > 0) failTiles();
          });
        };
        const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: 19, keepBuffer: 1, updateWhenIdle: true, crossOrigin: true,
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>',
        });
        tiles.on("loading", () => {
          loaded = 0; failed = 0; failedBatch = false; pendingTiles.clear();
          send("loading", "正在加载地图…");
          window.clearTimeout(timer);
          timer = window.setTimeout(() => send("error", slowMessage), 6000);
        });
        tiles.on("tileloadstart", (event: L.TileEvent) => { pendingTiles.add(event.tile); });
        tiles.on("tileload", (event: L.TileEvent) => { pendingTiles.delete(event.tile); loaded++; });
        tiles.on("tileerror", (event: L.TileErrorEvent) => {
          pendingTiles.delete(event.tile); failed++; checkFailedTiles();
        });
        const removePendingTile = (event: L.TileEvent) => {
          pendingTiles.delete(event.tile); checkFailedTiles();
        };
        tiles.on("tileabort", removePendingTile);
        tiles.on("tileunload", removePendingTile);
        tiles.on("load", () => {
          // A failed peripheral tile must not replace a usable basemap with a
          // diagram. Evaluate the completed batch, including successful tiles.
          if (loaded > 0) {
            ready();
            if (failed > 0) setMessage("有几块底图没加载出来，拖动一下地图试试。");
          } else if (failed > 0) {
            failTiles();
          }
        });
        tiles.addTo(map);
        const markerLayer = L.layerGroup().addTo(map);
        const routeLayer = L.layerGroup().addTo(map);
        let userMoved = false;
        let lastFocusEventId: string | null = null;
        let cameraMarkers: L.Marker[] = [];
        let cameraMapMarkers: GeographicMapMarker[] = [];
        let cameraPoints: [number, number][] = [];
        let cameraFocusEventId: string | null = null;
        const fitCamera = () => {
          if (userMoved || !cameraPoints.length) return;
          let focusPoints: L.Marker[];
          if (cameraFocusEventId && !compact) {
            const focusIndex = cameraMapMarkers.findIndex((item) => item.events.some((event) => event.id === cameraFocusEventId));
            const focus = cameraMarkers[focusIndex];
            focusPoints = focus ? [focus] : [];
            if (focus) map.setView(cameraPoints[focusIndex], Math.max(map.getZoom(), 15), { animate: false });
          } else {
            const { focus } = splitDailyFocus(cameraMapMarkers);
            focusPoints = focus.map((marker) => cameraMarkers[cameraMapMarkers.indexOf(marker)]);
            const bounds = L.latLngBounds(focusPoints.map((marker) => marker.getLatLng()));
            if (focusPoints.length === 1) {
              map.setView(bounds.getCenter(), 15, { animate: false });
            } else {
              map.fitBounds(bounds, { padding: [35, 35], maxZoom: focusedMaxZoom(bounds), animate: false });
            }
          }
          const offsets = markerSpreadOffsets(focusPoints.map((marker) => map.project(marker.getLatLng(), map.getZoom())));
          focusPoints.forEach((marker, index) => {
            const pin = marker.getElement();
            if (pin) pin.style.translate = offsets[index].x || offsets[index].y ? `${offsets[index].x}px ${offsets[index].y}px` : "";
          });
        };
        updateMarkers = (mapMarkers, mapRoutes, focusEventId) => {
          if (focusEventId !== lastFocusEventId) userMoved = false;
          lastFocusEventId = focusEventId;
          markerLayer.clearLayers();
          routeLayer.clearLayers();
          for (const route of mapRoutes) {
            const points = route.polyline
              .map((point) => toWgs84(point, route.coordinateSystem))
              .map((point) => [point.latitude, point.longitude] as [number, number]);
            if (points.length < 2) continue;
            L.polyline(points, {
              className: `serendipity-map-route serendipity-map-route-${routeKind(route)}`,
              weight: 4,
              opacity: 1,
              dashArray: route.status === "verified" ? undefined : "6 6",
            }).addTo(routeLayer);
            L.marker(points[Math.floor(points.length / 2)], {
              interactive: false,
              keyboard: false,
              zIndexOffset: -1000,
              icon: L.divIcon({
                className: `serendipity-map-route-arrow serendipity-map-route-arrow-${routeKind(route)}`,
                html: `<svg viewBox="0 0 16 16" aria-hidden="true" style="--arrow-rotate:${routeArrowRotation(route.polyline)}deg"><path d="M5 3l6 5-6 5"/></svg>`,
                iconSize: [16, 16],
                iconAnchor: [8, 8],
              }),
            }).addTo(routeLayer);
          }
          const coordinates: [number, number][] = [];
          const createdMarkers: L.Marker[] = [];
          for (const markerData of mapMarkers) {
            if (markerData.latitude == null || markerData.longitude == null) continue;
            const position = toWgs84(markerData, markerData.coordinateSystem);
            const point: [number, number] = [position.latitude, position.longitude];
            coordinates.push(point);
            const presentation = mapMarkerPresentation(markerData);
            const marker = L.marker(point, {
              title: markerData.name,
              alt: markerData.name,
              keyboard: true,
              icon: L.divIcon({
                className: presentation.className,
                html: pinText(markerData),
                iconSize: markerData.events.length > 1 ? [42, 30] : [30, 30],
                iconAnchor: [markerData.events.length > 1 ? 21 : 15, 15],
              }),
            }).bindPopup(createPopup(markerData, selectEvent, hoverEvent)).addTo(markerLayer);
            marker.on("mouseover", () => hoverEvent(markerData.events[0].id));
            marker.on("mouseout", () => hoverEvent(null));
            marker.getElement()?.addEventListener("focus", () => hoverEvent(markerData.events[0].id));
            marker.getElement()?.addEventListener("blur", () => hoverEvent(null));
            if (compact && markerData.events.length === 1) {
              marker.on("click", () => selectEvent(markerData.events[0].id));
            }
            createdMarkers.push(marker);
          }
          // Hover changes styling only. Recreating pins or fitting bounds here
          // would interrupt pointer events, popup state and the user's viewport.
          updateHighlight = () => createdMarkers.forEach((marker, index) => {
            const pin = marker.getElement();
            if (!pin) return;
            const events = mapMarkers[index].events;
            const selected = events.some((event) => event.id === focusEventId);
            const highlighted = events.some((event) => event.id === highlightedEventId);
            pin.dataset.selected = String(selected);
            pin.dataset.highlighted = String(highlighted);
            marker.setZIndexOffset(selected || highlighted ? 1000 : 0);
          });
          updateHighlight();
          cameraMarkers = createdMarkers;
          cameraMapMarkers = mapMarkers;
          cameraPoints = coordinates;
          cameraFocusEventId = focusEventId;
          fitCamera();
          if (focusEventId) {
            const focusIndex = mapMarkers.findIndex((item) => item.events.some((event) => event.id === focusEventId));
            const focus = createdMarkers[focusIndex];
            if (focus) focus.openPopup();
          }
        };
        updateMarkers(pending.markers, pending.routes, pending.focusEventId);
        map.on("dragstart", () => { userMoved = true; });
        map.on("resize", fitCamera);
        map.on("popupclose", () => { if (compact) fitCamera(); });
        // Tiles may already be loaded before the parent receives the frame event.
        window.parent.postMessage({ type: "serendipity-map", state: "initialized", preview }, window.location.origin);
      } else {
        window._AMapSecurityConfig = { serviceHost: `${window.location.origin}${config.serviceHost}` };
        script = document.createElement("script");
        script.src = `https://webapi.amap.com/maps?v=2.0&key=${encodeURIComponent(config.browserKey)}&plugin=AMap.ToolBar`;
        const sdkScript = script;
        await new Promise<void>((resolve, reject) => { sdkScript.onload = () => resolve(); sdkScript.onerror = () => reject(new Error("没能加载高德地图，可能是网络断了。")); document.head.appendChild(sdkScript); });
        if (controller.signal.aborted || !container.current) return;
        if (!window.AMap) throw new Error("高德地图暂时用不了，到设置里检查一下地图服务。");
        const sdk = window.AMap;
        const tokens = getComputedStyle(document.documentElement);
        const map = new sdk.Map(container.current, { zoom: 4, center: [105, 35], viewMode: "2D", scrollWheel: false, mapStyle: "amap://styles/whitesmoke" });
        disposeMap = () => map.destroy();
        map.addControl(new sdk.ToolBar({ position: "LT" }));
        map.on("complete", ready);
        let markers: unknown[] = [];
        updateMarkers = (mapMarkers, mapRoutes, focusEventId) => {
          map.remove(markers);
          markers = [];
          for (const route of mapRoutes) {
            const points = route.polyline
              .map((point) => toGcj02(point, route.coordinateSystem))
              .map((point) => [point.longitude, point.latitude]);
            if (points.length < 2) continue;
            markers.push(new sdk.Polyline({
              path: points,
              strokeColor: routeColor(route, tokens),
              strokeWeight: 4,
              strokeOpacity: 1,
              strokeStyle: route.status === "verified" ? "solid" : "dashed",
            }));
            const arrow = toGcj02(route.polyline[Math.floor(route.polyline.length / 2)], route.coordinateSystem);
            const pin = document.createElement("div");
            pin.className = `serendipity-map-route-arrow serendipity-map-route-arrow-${routeKind(route)}`;
            pin.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true" style="--arrow-rotate:${routeArrowRotation(route.polyline)}deg"><path d="M5 3l6 5-6 5"/></svg>`;
            markers.push(new sdk.Marker({ position: [arrow.longitude, arrow.latitude], content: pin, zIndex: 10 }));
          }
          const pins: { element: HTMLElement; marker: GeographicMapMarker; instance: unknown }[] = [];
          const markerInstances = mapMarkers.map((markerData) => {
            if (markerData.latitude == null || markerData.longitude == null) return null;
            const coordinate = toGcj02(markerData, markerData.coordinateSystem);
            const presentation = mapMarkerPresentation(markerData);
            const pin = document.createElement("div");
            pin.className = `${presentation.className} serendipity-map-pin-amap`;
            pin.textContent = pinText(markerData);
            pin.title = markerData.name;
            pin.setAttribute("aria-label", `${pinText(markerData)} ${markerData.name}`);
            pin.tabIndex = 0;
            pin.setAttribute("role", "button");
            pin.addEventListener("mouseenter", () => hoverEvent(markerData.events[0].id));
            pin.addEventListener("mouseleave", () => hoverEvent(null));
            pin.addEventListener("focus", () => hoverEvent(markerData.events[0].id));
            pin.addEventListener("blur", () => hoverEvent(null));
            const content = document.createElement("div");
            content.className = "map-frame-infowindow";
            content.append(createPopup(markerData, selectEvent, hoverEvent));
            const infoWindow = new sdk.InfoWindow({ isCustom: true, content, offset: [0, -20] });
            const openInfoWindow = () => {
              if (compact && markerData.events.length === 1) selectEvent(markerData.events[0].id);
              else infoWindow.open(map, [coordinate.longitude, coordinate.latitude]);
            };
            pin.addEventListener("click", openInfoWindow);
            pin.addEventListener("keydown", (event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault(); openInfoWindow();
              }
            });
            const instance = new sdk.Marker({ position: [coordinate.longitude, coordinate.latitude], title: markerData.name, content: pin, zIndex: 20 });
            pins.push({ element: pin, marker: markerData, instance });
            return instance;
          });
          markers = [...markers, ...markerInstances.filter((value): value is NonNullable<typeof value> => value !== null)];
          map.add(markers);
          updateHighlight = () => pins.forEach(({ element, marker }) => {
            element.dataset.selected = String(marker.events.some((event) => event.id === focusEventId));
            element.dataset.highlighted = String(marker.events.some((event) => event.id === highlightedEventId));
          });
          updateHighlight();
          const selectedPin = pins.find((pin) => pin.marker.events.some((event) => event.id === focusEventId));
          if (selectedPin && !compact) {
            map.setFitView([selectedPin.instance], false, [50, 50, 50, 50], 16);
          } else if (markers.length) {
            // Same camera rule as the OSM branch: the far origin is drawn but
            // never lengthens the fitted bounds.
            const { focus: focusMarkers } = splitDailyFocus(mapMarkers);
            const focusPins = pins.filter((pin) => focusMarkers.includes(pin.marker));
            const camera = focusPins.map((pin) => pin.instance);
            const lats = focusMarkers.map((marker) => marker.latitude);
            const lons = focusMarkers.map((marker) => marker.longitude);
            const span = focusMarkers.length > 1
              ? Math.max(Math.max(...lats) - Math.min(...lats), Math.max(...lons) - Math.min(...lons))
              : 0;
            const maxZoom = span > 0 && span < 0.12 ? FOCUSED_MAX_ZOOM : 15;
            map.setFitView(camera.length ? camera : markers, true, [35, 35, 35, 35], maxZoom);
          }
        };
        updateMarkers(pending.markers, pending.routes, pending.focusEventId);
        window.parent.postMessage({ type: "serendipity-map", state: "initialized", preview }, window.location.origin);
      }
    };
    start().catch((error) => { window.clearTimeout(timer); if (!controller.signal.aborted) send("error", error instanceof Error ? error.message : "没能加载地图，地点安排不受影响。"); });
    return () => { controller.abort(); window.clearTimeout(timer); window.removeEventListener("message", receive); disposeMap?.(); script?.remove(); };
  }, []);
  return <main className="map-frame-root">
    <div ref={container} className="map-frame-canvas" />
    <div className="map-frame-overlays">{arrivalNote && <p className="map-frame-arrival" data-testid="map-arrival-note"><TrainFront aria-hidden className="size-(--icon-sm)" />{arrivalNote}</p>}{message && <p className="map-frame-message" role="status">{message}</p>}</div>
  </main>;
}
