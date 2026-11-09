import { exportPrivacy } from "./export-privacy";
import { type ExportSnapshot, type MobileExportOptions } from "./export-snapshot";
import { toWgs84, type Coordinate } from "./places";
import { projectExportDays } from "./export-projection";
import { markerSpreadOffsets } from "./daily-focus";
import { exportMapDayCapability } from "./export-capability";

const escape = (value: string) => value
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");

type ExportPoint = {
  eventId: string;
  eventIndex: number;
  label: string;
  name: string;
  placeId: string | null;
  provider: string;
  latitude: number | null;
  longitude: number | null;
  area: boolean;
  confirmation?: "source_resolved" | "user_confirmed";
  identity: string;
};

function coordinatesFor(snapshot: ExportSnapshot, event: ExportSnapshot["plan"]["events"][number]) {
  const place = snapshot.plan.places.find((candidate) => candidate.id === event.placeId);
  const latitude = place?.latitude ?? event.latitude ?? null;
  const longitude = place?.longitude ?? event.longitude ?? null;
  if (latitude == null || longitude == null || !Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || latitude === 0 && longitude === 0) {
    return { latitude: null, longitude: null };
  }
  return toWgs84({ latitude, longitude }, place?.coordinateSystem ?? event.coordinateSystem ?? "WGS84");
}

/** Public saved/suggested points for a day. Unlocated events are deliberately omitted. */
export function exportMapPoints(snapshot: ExportSnapshot, options: MobileExportOptions, date: string) {
  if (!exportMapDayCapability(snapshot, options, date).available) return [];
  const { privateIds, clean } = exportPrivacy(snapshot, options);
  return projectExportDays(snapshot.plan, [date]).days[0].visits.flatMap(({ event, label }) => {
    if (privateIds.has(event.id)) return [];
    const coordinate = coordinatesFor(snapshot, event);
    if (coordinate.latitude == null || coordinate.longitude == null) return [];
    const place = snapshot.plan.places.find((item) => item.id === event.placeId);
    return [{ ...coordinate, eventId: event.id, name: clean(place?.name ?? event.locationName ?? event.title),
      label, city: place?.city ?? snapshot.plan.requestSnapshot.destination ?? "目的地",
      suggested: !place, area: place?.precision === "area_reference", provider: place?.provider ?? "ai" }];
  });
}

/**
 * Renders a truthful offline route illustration. Coordinates determine the
 * geographic points; an event without its own coordinate remains in a separate
 * ordered list and never receives an anchor, angle or borrowed POI position.
 */
export function renderGeographicMap(snapshot: ExportSnapshot, options: MobileExportOptions, date: string, city?: string, readableClusters = true) {
  void readableClusters;
  const { text: t, privateIds } = exportPrivacy(snapshot, options);
  const projection = projectExportDays(snapshot.plan, [date]);
  const projectedDay = projection.days[0];
  const capability = exportMapDayCapability(snapshot, options, date);
  const dayEvents = (projectedDay?.visits ?? []).map((visit) => visit.event).filter((event) => !privateIds.has(event.id));
  const points: ExportPoint[] = dayEvents.flatMap((event, eventIndex) => {
    const visit = projectedDay?.visits.find((item) => item.event.id === event.id);
    const place = snapshot.plan.places.find((item) => item.id === event.placeId);
    if (city && place && place.city !== city) return [];
    const coordinate = coordinatesFor(snapshot, event);
    return [{ eventId: event.id, eventIndex, label: visit?.label ?? `${event.dayNumber}.${eventIndex + 1}`,
      name: t(place?.name ?? event.locationName ?? event.title), placeId: place?.id ?? null,
      provider: place?.provider ?? "ai", latitude: coordinate.latitude, longitude: coordinate.longitude,
      area: place?.precision === "area_reference", confirmation: place?.confirmation,
      identity: place ? `${place.provider}:${place.poiId}` : `event:${event.id}` }];
  });
  if (!points.length) return `<aside class="map map-unavailable"><h3>当日动线顺序</h3><p>这一天没有可用于离线地图的公开坐标；以下保留全部可见安排，请按顺序阅读。</p><ol class="route-visits">${dayEvents.map((event, index) => `<li><strong>${event.dayNumber}.${index + 1}</strong> ${t(event.locationName ?? event.title)}</li>`).join("")}</ol></aside>`;

  const visitsHtml = `<ol class="route-visits">${points.map((point) => `<li data-visit="${escape(point.label)}"><strong>${escape(point.label)}</strong> ${point.name} · ${point.latitude == null || point.longitude == null ? "尚无自身地理依据" : point.provider === "ai" ? "AI 建议坐标，待核对" : point.area ? "区域参考" : point.confirmation === "source_resolved" ? "来源已解析，入口待核对" : "用户已确认地点"}</li>`).join("")}</ol>`;
  if (!capability.available) return `<aside class="map map-unavailable"><h3>当日访问顺序（无地图）</h3><p>${t(capability.message)}</p>${visitsHtml}</aside>`;
  const located = points.filter((point) => point.latitude != null && point.longitude != null);
  if (!located.length) return `<aside class="map map-unavailable"><h3>当日访问顺序（无定位）</h3><p>没有可用公开坐标，以下只表达访问顺序，不表示方位、道路或耗时。</p>${visitsHtml}</aside>`;
  const latitudes = located.map((point) => point.latitude!);
  const longitudes = located.map((point) => point.longitude!);
  const west = Math.min(...longitudes), east = Math.max(...longitudes), south = Math.min(...latitudes), north = Math.max(...latitudes);
  const longitudeFactor = Math.max(.01, Math.cos((north + south) / 2 * Math.PI / 180));
  const width = (east - west) * longitudeFactor, height = north - south;
  const scale = Math.min(488 / Math.max(width, .0001), 170 / Math.max(height, .0001));
  const project = (coordinate: Coordinate) => ({ x: 320 + (coordinate.longitude - (west + east) / 2) * longitudeFactor * scale,
    y: 135 - (coordinate.latitude - (south + north) / 2) * scale });
  const projected = points.map((point) => point.latitude == null || point.longitude == null ? null : project({ latitude: point.latitude, longitude: point.longitude }));
  const edges = points.map((point, index) => {
    const next = points[index + 1]; const from = projected[index]; const to = projected[index + 1];
    if (!next || !from || !to) return "";
    return `<path class="route-line" d="M${from.x.toFixed(2)} ${from.y.toFixed(2)} L${to.x.toFixed(2)} ${to.y.toFixed(2)}" fill="none" stroke="#7f9b80" stroke-width="3.5" stroke-linecap="round" stroke-dasharray="8 6"/>`;
  }).join("");
  const groups = new Map<string, { point: ExportPoint; position: { x: number; y: number }; labels: string[] }>();
  points.forEach((point, index) => {
    const position = projected[index];
    if (!position) return;
    const group = groups.get(point.identity);
    if (group) group.labels.push(point.label);
    else groups.set(point.identity, { point, position, labels: [point.label] });
  });
  const grouped = [...groups.values()];
  const offsets = markerSpreadOffsets(grouped.map((group) => group.position), 40);
  const markers = grouped.map(({ point, position, labels }, index) => {
    const x = Math.max(28, Math.min(612, position.x + offsets[index].x));
    const y = Math.max(28, Math.min(246, position.y + offsets[index].y));
    const fill = point.area || point.provider !== "osm" || point.confirmation !== "user_confirmed" ? "#a9703f" : "#355b42";
    const leader = x !== position.x || y !== position.y ? `<path d="M${position.x.toFixed(2)} ${position.y.toFixed(2)} L${x.toFixed(2)} ${y.toFixed(2)}" stroke="#687963" stroke-width="1"/><circle cx="${position.x.toFixed(2)}" cy="${position.y.toFixed(2)}" r="2" fill="#355b42"/>` : "";
    const label = labels.length > 1 ? `${labels[0]}+` : labels[0];
    return `<g class="route-point"><title>${point.name} · ${labels.join("、")}</title>${leader}<circle class="route-stop" cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="20" fill="${fill}"/><text x="${x.toFixed(2)}" y="${(y + 4).toFixed(2)}" text-anchor="middle" fill="#fffaf0" font-size="11" font-weight="700">${escape(label)}</text></g>`;
  }).join("");
  const unlocated = points.filter((point) => point.latitude == null || point.longitude == null);
  const attribution = located.some((point) => point.provider === "osm")
    ? '<p class="credit">地点数据 © OpenStreetMap contributors · ODbL 1.0（https://www.openstreetmap.org/copyright）；未嵌入在线底图。</p>' : "";
  return `<aside class="map"><h3>当日地点与访问顺序</h3><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 280" role="img" aria-label="公开坐标投影与访问顺序"><rect width="640" height="280" rx="16" fill="#f4f6ec"/>${edges}${markers}</svg><p class="muted map-legend">${unlocated.length ? "未定位安排仅在下方访问表中显示；" : ""}棕色：建议坐标、来源解析或区域参考；绿色：用户已确认地点。虚线只连接有坐标的相邻访问，不是道路或耗时；加号表示同地点多次访问，细引线连接重叠编号与实际位置。编号与时间轴一致。</p>${attribution}${visitsHtml}</aside>`;
}
