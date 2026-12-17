import { splitDailyFocus } from "./daily-focus";
import { buildMapMarkers, buildMapRoutes, numberPlanEvents, type MapMarker, type MapRoute } from "./map-link";
import type { PlanEvent } from "./plan";
import { toWgs84, type Coordinate, type Place } from "./places";
import type { RouteLeg } from "./routes";
import { routeWaypointEvents } from "./route-day";

type ReferencePoint = Coordinate & { name: string; city: string; radius: number };

// Geographic reference points, not searched POIs or navigation/booking facts.
// Smaller radii keep schematic nodes within scenic areas rather than spreading
// them across the nearest prefecture. AI and confirmed coordinates take priority.
const referencePoints: ReferencePoint[] = [
  { name: "无锡", city: "无锡", latitude: 31.4912, longitude: 120.3119, radius: .025 },
  { name: "扬州", city: "扬州", latitude: 32.3942, longitude: 119.4129, radius: .025 },
  { name: "宁波", city: "宁波", latitude: 29.8683, longitude: 121.5440, radius: .025 },
  { name: "绍兴", city: "绍兴", latitude: 30.0303, longitude: 120.5800, radius: .025 },
  { name: "嘉兴", city: "嘉兴", latitude: 30.7467, longitude: 120.7555, radius: .025 },
  { name: "湖州", city: "湖州", latitude: 30.8944, longitude: 120.0868, radius: .025 },
  { name: "常州", city: "常州", latitude: 31.8107, longitude: 119.9741, radius: .025 },
  { name: "珠海", city: "珠海", latitude: 22.2710, longitude: 113.5767, radius: .025 },
  { name: "黄龙九寨站", city: "松潘", latitude: 32.952, longitude: 103.599, radius: .008 },
  { name: "九寨沟沟口|彭丰村|漳扎镇", city: "九寨沟", latitude: 33.277, longitude: 103.919, radius: .012 },
  { name: "五花海", city: "九寨沟", latitude: 33.220, longitude: 103.906, radius: .004 },
  { name: "珍珠滩", city: "九寨沟", latitude: 33.231, longitude: 103.909, radius: .004 },
  { name: "诺日朗", city: "九寨沟", latitude: 33.239, longitude: 103.917, radius: .005 },
  { name: "长海", city: "九寨沟", latitude: 33.043, longitude: 103.939, radius: .004 },
  { name: "九寨沟|九寨", city: "九寨沟", latitude: 33.246, longitude: 103.915, radius: .025 },
  { name: "黄龙景区|黄龙风景", city: "松潘", latitude: 32.745, longitude: 103.824, radius: .008 },
  { name: "霞浦|东壁村|三沙镇", city: "霞浦", latitude: 26.882, longitude: 120.005, radius: .024 },
  { name: "成都东站", city: "成都", latitude: 30.629, longitude: 104.140, radius: .004 },
  { name: "春熙路|太古里", city: "成都", latitude: 30.656, longitude: 104.079, radius: .008 },
  { name: "宽窄巷子", city: "成都", latitude: 30.670, longitude: 104.052, radius: .004 },
  { name: "大熊猫繁育研究基地|熊猫基地", city: "成都", latitude: 30.733, longitude: 104.144, radius: .008 },
  { name: "成都", city: "成都", latitude: 30.660, longitude: 104.065, radius: .035 },
  { name: "西湖|湖滨|断桥", city: "杭州", latitude: 30.246, longitude: 120.143, radius: .015 },
  { name: "灵隐寺|飞来峰", city: "杭州", latitude: 30.241, longitude: 120.095, radius: .005 },
  { name: "杭州", city: "杭州", latitude: 30.274, longitude: 120.155, radius: .025 },
  { name: "青岛|栈桥|八大关", city: "青岛", latitude: 36.064, longitude: 120.353, radius: .024 },
  { name: "深圳", city: "深圳", latitude: 22.543, longitude: 114.058, radius: .028 },
  { name: "广州", city: "广州", latitude: 23.129, longitude: 113.264, radius: .025 },
  { name: "长沙", city: "长沙", latitude: 28.194, longitude: 112.977, radius: .022 },
  { name: "北京", city: "北京", latitude: 39.904, longitude: 116.407, radius: .030 },
  { name: "上海", city: "上海", latitude: 31.230, longitude: 121.474, radius: .028 },
  { name: "重庆", city: "重庆", latitude: 29.563, longitude: 106.551, radius: .027 },
  { name: "南京", city: "南京", latitude: 32.060, longitude: 118.797, radius: .025 },
  { name: "苏州", city: "苏州", latitude: 31.299, longitude: 120.585, radius: .020 },
  { name: "西安", city: "西安", latitude: 34.265, longitude: 108.954, radius: .025 },
  { name: "武汉", city: "武汉", latitude: 30.593, longitude: 114.305, radius: .030 },
  { name: "厦门", city: "厦门", latitude: 24.479, longitude: 118.089, radius: .022 },
  { name: "福州", city: "福州", latitude: 26.074, longitude: 119.296, radius: .024 },
  { name: "泉州站", city: "泉州", latitude: 24.975, longitude: 118.540, radius: .004 },
  { name: "清源山", city: "泉州", latitude: 24.950, longitude: 118.605, radius: .006 },
  { name: "开元寺|西街|钟楼|中山路", city: "泉州", latitude: 24.918, longitude: 118.584, radius: .005 },
  { name: "海外交通史博物馆|海交馆|非遗馆", city: "泉州", latitude: 24.909, longitude: 118.618, radius: .004 },
  { name: "蟳埔|蚵壳厝", city: "泉州", latitude: 24.865, longitude: 118.672, radius: .005 },
  { name: "洛阳桥", city: "泉州", latitude: 24.955, longitude: 118.682, radius: .005 },
  { name: "洛伽寺|黄金海岸|石狮", city: "泉州", latitude: 24.716, longitude: 118.765, radius: .006 },
  { name: "梧林|五店市|晋江", city: "泉州", latitude: 24.782, longitude: 118.575, radius: .006 },
  { name: "泉州", city: "泉州", latitude: 24.908, longitude: 118.587, radius: .020 },
  { name: "桂林", city: "桂林", latitude: 25.274, longitude: 110.299, radius: .023 },
  { name: "阳朔", city: "阳朔", latitude: 24.779, longitude: 110.496, radius: .023 },
  { name: "丽江", city: "丽江", latitude: 26.872, longitude: 100.230, radius: .020 },
  { name: "大理", city: "大理", latitude: 25.695, longitude: 100.164, radius: .024 },
  { name: "昆明", city: "昆明", latitude: 25.038, longitude: 102.718, radius: .028 },
  { name: "三亚", city: "三亚", latitude: 18.252, longitude: 109.512, radius: .027 },
  { name: "海口", city: "海口", latitude: 20.045, longitude: 110.199, radius: .027 },
  { name: "张家界", city: "张家界", latitude: 29.327, longitude: 110.435, radius: .025 },
  { name: "黄山", city: "黄山", latitude: 30.134, longitude: 118.165, radius: .012 },
  { name: "庐山", city: "庐山", latitude: 29.551, longitude: 115.980, radius: .012 },
  { name: "峨眉山", city: "峨眉山", latitude: 29.525, longitude: 103.336, radius: .018 },
  { name: "乐山", city: "乐山", latitude: 29.545, longitude: 103.774, radius: .017 },
  { name: "济南", city: "济南", latitude: 36.651, longitude: 117.120, radius: .025 },
  { name: "大连", city: "大连", latitude: 38.914, longitude: 121.614, radius: .025 },
  { name: "哈尔滨", city: "哈尔滨", latitude: 45.758, longitude: 126.642, radius: .025 },
  { name: "天津", city: "天津", latitude: 39.084, longitude: 117.200, radius: .025 },
  { name: "郑州", city: "郑州", latitude: 34.747, longitude: 113.625, radius: .025 },
  { name: "洛阳", city: "洛阳", latitude: 34.619, longitude: 112.454, radius: .025 },
  { name: "拉萨", city: "拉萨", latitude: 29.653, longitude: 91.117, radius: .023 },
  { name: "西宁", city: "西宁", latitude: 36.617, longitude: 101.778, radius: .025 },
  { name: "兰州", city: "兰州", latitude: 36.061, longitude: 103.834, radius: .025 },
  { name: "乌鲁木齐", city: "乌鲁木齐", latitude: 43.825, longitude: 87.617, radius: .025 },
];

export function destinationReferenceCoordinate(text: string | null | undefined): ReferencePoint | null {
  if (!text) return null;
  return referencePoints.find((point) => point.name.split("|").some((name) => text.includes(name))) ?? null;
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function haversineKm(left: Coordinate, right: Coordinate) {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const latitudeDelta = radians(right.latitude - left.latitude);
  const longitudeDelta = radians(right.longitude - left.longitude);
  const value = Math.sin(latitudeDelta / 2) ** 2 + Math.cos(radians(left.latitude)) * Math.cos(radians(right.latitude)) * Math.sin(longitudeDelta / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

function explicitlyNamedRemotePlace(event: PlanEvent) {
  const text = `${event.locationName ?? ""} ${event.title}`;
  return /昆山|常熟|太湖东山|东山镇|西山镇|周庄|同里|甪直|南浔|乌镇|西塘|千岛湖|桐庐|淳安|莫干山|天目山|普陀山|机场|航站楼|九寨沟|黄龙景区|三清山|武夷山|峨眉山|庐山|黄山/.test(text);
}

function eventCoordinate(event: PlanEvent): Coordinate | null {
  const candidate = event as PlanEvent & { latitude?: number | null; longitude?: number | null; coordinateSystem?: "WGS84" | "GCJ-02" };
  if (typeof candidate.latitude !== "number" || !Number.isFinite(candidate.latitude) || Math.abs(candidate.latitude) > 90 ||
    typeof candidate.longitude !== "number" || !Number.isFinite(candidate.longitude) || Math.abs(candidate.longitude) > 180 ||
    (candidate.latitude === 0 && candidate.longitude === 0)) return null;
  return toWgs84({ latitude: candidate.latitude, longitude: candidate.longitude }, candidate.coordinateSystem ?? "WGS84");
}

export function buildDailyRouteMarkers(events: (PlanEvent & { routeCarryOver?: boolean })[], places: Place[], destination?: string | null): MapMarker[] {
  const confirmed = buildMapMarkers(events, places);
  const confirmedIds = new Set(confirmed.flatMap((marker) => marker.events.map((event) => event.id)));
  const confirmedCoordinates = confirmed.flatMap(marker => {
    if (marker.latitude === null || marker.longitude === null) return [];
    return [toWgs84({ latitude: marker.latitude, longitude: marker.longitude }, marker.coordinateSystem)];
  });
  const center = confirmedCoordinates.length
    ? { latitude: median(confirmedCoordinates.map(point => point.latitude)), longitude: median(confirmedCoordinates.map(point => point.longitude)) }
    : destinationReferenceCoordinate(destination);
  const numbered = numberPlanEvents(events);
  const markers: MapMarker[] = [...confirmed];
  for (const item of numbered) {
    if (confirmedIds.has(item.event.id)) continue;
    const candidatePoint = eventCoordinate(item.event);
    const crossCityTransport = item.event.type === "departure_transport" || item.event.type === "return_transport";
    const dropOutlier = Boolean(candidatePoint && center && !crossCityTransport && !explicitlyNamedRemotePlace(item.event) && haversineKm(candidatePoint, center) > 25);
    const eventPoint = dropOutlier ? null : candidatePoint;
    const reference = destinationReferenceCoordinate(item.event.locationName) ?? destinationReferenceCoordinate(item.event.title);
    markers.push({
      placeId: `illustration-${item.event.id}`,
      name: item.event.locationName || item.event.title,
      city: reference?.city ?? destination ?? "行程示意",
      address: dropOutlier ? "待核对具体位置 · 暂不在地图标点" : eventPoint ? "AI 建议位置 · 每日动线参考" : "尚无自身地理依据 · 仅按行程顺序显示",
      precision: "area_reference",
      coordinateSystem: "WGS84",
      illustrative: true,
      geographic: Boolean(eventPoint),
      latitude: eventPoint?.latitude ?? null,
      longitude: eventPoint?.longitude ?? null,
      events: [{ id: item.event.id, visitNumber: item.visitNumber, ...(item.visitLabel === "宿" ? { visitLabel: "宿" as const } : {}), title: item.event.title, timeRange: `${item.event.startTime}–${item.event.endTime}` }],
    });
  }
  return markers.sort((a, b) => {
    const position = (marker: MapMarker) => Math.min(...marker.events.map((event) => numbered.findIndex((item) => item.event.id === event.id)));
    return position(a) - position(b);
  });
}

/** Direct ordered links are presentation data, never saved as verified routes. */
export function buildDailyRouteLinks(events: (PlanEvent & { routeCarryOver?: boolean })[], markers: MapMarker[], routes: RouteLeg[] = []): MapRoute[] {
  const numbered = numberPlanEvents(events);
  const actual = buildMapRoutes(routes, markers);
  // M3 routes join real waypoints and may span a transfer event that shares an
  // endpoint (or has no separate place). Preserve that whole queried geometry
  // instead of replacing it with straight links to the intermediate event.
  const waypoints = routeWaypointEvents(events);
  const navigationRanges = waypoints.slice(1).flatMap((to, index) => {
    const from = waypoints[index];
    const route = actual.find((item) => item.fromEventId === from.id && item.toEventId === to.id);
    const start = numbered.findIndex((item) => item.event.id === from.id);
    const end = numbered.findIndex((item) => item.event.id === to.id);
    return route && start >= 0 && end > start ? [{ route, start, end }] : [];
  });
  const { remote } = splitDailyFocus(markers.filter((marker) => marker.latitude != null && marker.longitude != null));
  const remotePlaceIds = new Set(remote.map((marker) => marker.placeId));
  const markerByEvent = new Map(markers.flatMap((marker) => marker.events.map((event) => [event.id, marker] as const)));
  const links: MapRoute[] = [];
  for (let index = 1; index < numbered.length; index++) {
    const navigation = navigationRanges.find(({ start, end }) => start < index && index <= end);
    if (navigation) {
      if (index === navigation.start + 1) links.push(navigation.route);
      continue;
    }
    const fromId = numbered[index - 1].event.id;
    const toId = numbered[index].event.id;
    const from = markerByEvent.get(fromId); const to = markerByEvent.get(toId);
    if (!from || !to) continue;
    if (remotePlaceIds.has(from.placeId) || remotePlaceIds.has(to.placeId)) continue;
    links.push({
      id: `illustration-${fromId}-${toId}`.slice(0, 180), fromEventId: fromId, toEventId: toId,
      mode: "walking", status: "estimated", coordinateSystem: "WGS84", illustrative: true,
      // A line is only a geometric output when both endpoints have coordinates.
      // The ordered diagram still draws the visit relationship by event ID.
      polyline: from.latitude != null && from.longitude != null && to.latitude != null && to.longitude != null
        ? [toWgs84({ latitude: from.latitude, longitude: from.longitude }, from.coordinateSystem), toWgs84({ latitude: to.latitude, longitude: to.longitude }, to.coordinateSystem)]
        : [],
    });
  }
  return links;
}
