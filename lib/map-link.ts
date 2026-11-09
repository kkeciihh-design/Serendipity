import { z } from "zod";
import { sortPlanEvents, type PlanEvent } from "./plan";
import type { Place } from "./places";
import type { RouteLeg, RouteMode, RouteStatus } from "./routes";
import { MAX_PLAN_EVENTS } from "./trip-range";

const circledNumbers = [
  "①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩",
  "⑪", "⑫", "⑬", "⑭", "⑮", "⑯", "⑰", "⑱", "⑲", "⑳",
] as const;

export function formatVisitNumber(number: number) {
  return circledNumbers[number - 1] ?? `${number}`;
}

export function numberPlanEvents(events: (PlanEvent & { routeCarryOver?: boolean })[]) {
  let count = 0;
  return sortPlanEvents(events).map((event) => {
    const carried = events.find((item) => item.id === event.id)?.routeCarryOver;
    const visitNumber = carried ? 64 : ++count;
    return { event, visitNumber, visitLabel: carried ? "宿" : formatVisitNumber(visitNumber) };
  });
}

export function planEventVisitNumber(events: PlanEvent[], eventId: string) {
  return numberPlanEvents(events).find((item) => item.event.id === eventId)?.visitNumber ?? null;
}

export const mapMarkerEventSchema = z.object({
  id: z.string().min(1).max(80),
  visitNumber: z.number().int().min(1).max(MAX_PLAN_EVENTS + 1),
  visitLabel: z.literal("宿").optional(),
  title: z.string().min(1).max(240),
  timeRange: z.string().min(1).max(40),
});

export const mapMarkerSchema = z.object({
  placeId: z.string().min(1).max(120),
  name: z.string().min(1).max(240),
  city: z.string().min(1).max(100),
  address: z.string().max(300),
  precision: z.enum(["poi", "area_reference"]),
  coordinateSystem: z.enum(["GCJ-02", "WGS84"]),
  // Unlocated events remain in the ordered diagram but must never be passed to
  // a geographic basemap.  Null coordinates are therefore a first-class value
  // rather than a fabricated anchor point.
  latitude: z.number().finite().min(-90).max(90).nullable(),
  longitude: z.number().finite().min(-180).max(180).nullable(),
  illustrative: z.boolean().optional(),
  geographic: z.boolean().optional(),
  confirmation: z.enum(["source_resolved", "user_confirmed"]).optional(),
  events: z.array(mapMarkerEventSchema).min(1).max(MAX_PLAN_EVENTS),
}).superRefine((marker, context) => {
  const hasLatitude = marker.latitude !== null;
  const hasLongitude = marker.longitude !== null;
  if (hasLatitude !== hasLongitude) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["latitude"], message: "纬度和经度必须同时存在或同时缺失。" });
  }
  if (!hasLatitude && marker.geographic !== false) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["geographic"], message: "没有坐标的地点必须标记为非地理顺序节点。" });
  }
});

export const mapRouteSchema = z.object({
  id: z.string().min(1).max(180),
  fromEventId: z.string().min(1).max(80),
  toEventId: z.string().min(1).max(80),
  mode: z.enum(["walking", "public_transit", "driving"]),
  status: z.enum(["verified", "estimated", "pending_confirmation", "unavailable"]),
  coordinateSystem: z.enum(["WGS84", "GCJ-02"]),
  illustrative: z.boolean().optional(),
  polyline: z.array(z.object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
  })).max(2_000),
});

export type MapRoute = z.infer<typeof mapRouteSchema>;

export type MapMarkerEvent = z.infer<typeof mapMarkerEventSchema>;
export type MapMarker = z.infer<typeof mapMarkerSchema>;
export type GeographicMapMarker = MapMarker & { latitude: number; longitude: number };

export function isGeographicMapMarker(marker: MapMarker): marker is GeographicMapMarker {
  return marker.geographic !== false && typeof marker.latitude === "number" && Number.isFinite(marker.latitude) &&
    typeof marker.longitude === "number" && Number.isFinite(marker.longitude);
}

export function buildMapMarkers(events: (PlanEvent & { routeCarryOver?: boolean })[], places: Place[]): MapMarker[] {
  const numbered = numberPlanEvents(events);
  const grouped = new Map<string, { place: Place; events: MapMarkerEvent[] }>();
  for (const item of numbered) {
    const place = places.find((candidate) => candidate.id === item.event.placeId);
    if (!place) continue;
    const identity = `${place.provider}:${place.poiId}`;
    const marker = grouped.get(identity) ?? {
      place,
      events: [],
    };
    marker.events.push({
      id: item.event.id,
      visitNumber: item.visitNumber,
      ...(item.visitLabel === "宿" ? { visitLabel: "宿" as const } : {}),
      title: item.event.title,
      timeRange: `${item.event.startTime}–${item.event.endTime}`,
    });
    grouped.set(identity, marker);
  }
  return [...grouped.values()].map((marker) => ({
    placeId: marker.place.id,
    name: marker.place.name,
    city: marker.place.city,
    address: marker.place.address,
    precision: marker.place.precision,
    coordinateSystem: marker.place.coordinateSystem,
    latitude: marker.place.latitude,
    longitude: marker.place.longitude,
    confirmation: marker.place.confirmation,
    events: marker.events,
  }));
}

export function buildMapRoutes(routes: RouteLeg[], visibleMarkers?: MapMarker[]): MapRoute[] {
  const visibleEvents = visibleMarkers ? new Set(visibleMarkers.flatMap((marker) => marker.events.map((event) => event.id))) : null;
  return routes
    .filter((route) => !visibleEvents || (visibleEvents.has(route.fromEventId) && visibleEvents.has(route.toEventId)))
    .filter((route) => (route.status === "verified" || route.status === "estimated") && !route.manualReference && route.polyline.length > 1)
    .map((route) => ({
      id: route.id,
      fromEventId: route.fromEventId,
      toEventId: route.toEventId,
      mode: route.mode satisfies RouteMode,
      status: route.status satisfies RouteStatus,
      coordinateSystem: route.coordinateSystem,
      polyline: route.polyline,
    }));
}

/** CSS rotation for the right-pointing arrow glyph used by both map providers. */
export function routeArrowRotation(points: { latitude: number; longitude: number }[]) {
  if (points.length < 2) return 0;
  const index = Math.max(0, Math.floor(points.length / 2) - 1);
  const from = points[index];
  const to = points[index + 1];
  const y = Math.sin((to.longitude - from.longitude) * Math.PI / 180) * Math.cos(to.latitude * Math.PI / 180);
  const x = Math.cos(from.latitude * Math.PI / 180) * Math.sin(to.latitude * Math.PI / 180) -
    Math.sin(from.latitude * Math.PI / 180) * Math.cos(to.latitude * Math.PI / 180) * Math.cos((to.longitude - from.longitude) * Math.PI / 180);
  // Bearings start at north; the glyph starts at east, 90 degrees clockwise.
  return (Math.atan2(y, x) * 180 / Math.PI + 270) % 360;
}

export function markerLabel(marker: Pick<MapMarker, "events">) {
  return marker.events.map((event) => event.visitLabel ?? formatVisitNumber(event.visitNumber)).join("");
}

export function sortMarkerEvents(marker: MapMarker) {
  return [...marker.events].sort(
    (left, right) => left.visitNumber - right.visitNumber,
  );
}
