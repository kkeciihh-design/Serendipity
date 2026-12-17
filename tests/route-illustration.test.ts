import { describe, expect, it } from "vitest";
import { buildDailyRouteLinks, buildDailyRouteMarkers } from "../lib/route-illustration";
import { mapMarkerSchema, mapRouteSchema } from "../lib/map-link";
import { toGcj02, type Place } from "../lib/places";
import type { PlanEvent } from "../lib/plan";
import type { RouteLeg } from "../lib/routes";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";

function events(destination = "九寨沟") {
  return planFixture(requestFixture(2, { destination })).events.filter((event) => event.dayNumber === 1);
}

describe("generated daily route illustrations", () => {
  it("keeps repeated suggested visits separate until a stable Place identity exists", () => {
    const source = events().slice(0, 2).map((event) => ({ ...event, locationName: "湖滨酒店", latitude: 30.2555, longitude: 120.1616, coordinateSystem: "WGS84" as const }));
    const markers = buildDailyRouteMarkers(source, [], "杭州");
    expect(markers).toHaveLength(2);
    expect(markers.flatMap((marker) => marker.events).map((event) => event.visitNumber)).toEqual([1, 2]);
    expect(new Set(markers.flatMap((marker) => marker.events).map((event) => event.id))).toEqual(new Set(source.map((event) => event.id)));
  });
  it.each(["九寨沟", "霞浦", "杭州", "成都", "青岛"])("draws every %s event without requiring a confirmed Place", (destination) => {
    const source = events(destination);
    const markers = buildDailyRouteMarkers(source, [], destination);
    const links = buildDailyRouteLinks(source, markers);
    expect(markers.flatMap((marker) => marker.events)).toHaveLength(source.length);
    expect(links).toHaveLength(source.length - 1);
    expect(markers.every((marker) => marker.illustrative)).toBe(true);
    expect(markers.some((marker) => marker.geographic === false)).toBe(true);
    expect(new Set(markers.map((marker) => marker.placeId)).size).toBe(source.length);
    expect(markers.every((marker) => mapMarkerSchema.safeParse(marker).success)).toBe(true);
    expect(links.every((link) => mapRouteSchema.safeParse(link).success && link.illustrative && link.status === "estimated")).toBe(true);
    expect(source.every((event) => !event.placeId)).toBe(true);
  });

  it("uses AI coordinates, converts GCJ-02 and lets a confirmed place override them", () => {
    const source = events().slice(0, 2);
    const wgs = { latitude: 33.220, longitude: 103.906 };
    const gcj = toGcj02(wgs, "WGS84");
    Object.assign(source[0], gcj, { coordinateSystem: "GCJ-02" });
    Object.assign(source[1], { ...wgs, placeId: "selected" });
    const place: Place = {
      id: "selected", provider: "osm", poiId: "node:123", name: "诺日朗服务中心", city: "九寨沟", district: "漳扎镇", address: "九寨沟景区", adcode: "", category: "amenity", coordinateSystem: "WGS84",
      latitude: 33.239, longitude: 103.917, precision: "poi", confirmation: "user_confirmed", confirmedAt: new Date().toISOString(), retrievedAt: new Date().toISOString(), source: "OpenStreetMap / Nominatim",
    };
    const markers = buildDailyRouteMarkers(source, [place], "九寨沟");
    const ai = markers.find((marker) => marker.events[0].id === source[0].id)!;
    expect(ai.latitude).toBeCloseTo(wgs.latitude, 5);
    expect(ai.longitude).toBeCloseTo(wgs.longitude, 5);
    expect(ai.illustrative).toBe(true);
    const selected = markers.find((marker) => marker.placeId === "selected")!;
    expect(selected.latitude).toBe(place.latitude);
    expect(selected.illustrative).toBeUndefined();
  });

  it("drops AI coordinates more than 25 km from Suzhou while keeping plausible city points", () => {
    const source = events("苏州").slice(0, 2);
    Object.assign(source[0], { title: "平江路漫步", locationName: "平江路", latitude: 31.31, longitude: 120.59, coordinateSystem: "WGS84" as const });
    Object.assign(source[1], { title: "午餐", locationName: "合成餐厅", latitude: 31.39, longitude: 120.98, coordinateSystem: "WGS84" as const });
    const markers = buildDailyRouteMarkers(source, [], "苏州");
    expect(markers.find(marker => marker.events[0].id === source[0].id)).toMatchObject({ latitude: 31.31, longitude: 120.59, geographic: true, illustrative: true });
    expect(markers.find(marker => marker.events[0].id === source[1].id)).toMatchObject({
      latitude: null, longitude: null, geographic: false, illustrative: true,
      address: "待核对具体位置 · 暂不在地图标点",
    });
  });

  it("keeps a far coordinate from a real selected map source", () => {
    const source = { ...events("苏州")[0], placeId: "confirmed-far" };
    const place: Place = {
      id: "confirmed-far", provider: "osm", poiId: "node:confirmed-far", name: "昆山来源地点", city: "昆山市", district: "", address: "来源地址", adcode: "", category: "amenity",
      coordinateSystem: "WGS84", latitude: 31.39, longitude: 120.98, precision: "poi", confirmation: "source_resolved", confirmedAt: null,
      retrievedAt: new Date().toISOString(), source: "OpenStreetMap / Nominatim",
    };
    const marker = buildDailyRouteMarkers([source], [place], "苏州")[0];
    expect(marker).toMatchObject({ placeId: place.id, latitude: place.latitude, longitude: place.longitude });
    expect(marker.illustrative).toBeUndefined();
  });

  it("preserves searched navigation geometry and fills missing adjacent links as illustrations", () => {
    const source = events().slice(0, 3).sort((a, b) => a.startTime.localeCompare(b.startTime));
    const markers = buildDailyRouteMarkers(source, [], "九寨沟");
    const route = {
      id: "navigation", fromEventId: source[0].id, toEventId: source[1].id,
      mode: "driving", status: "verified", coordinateSystem: "WGS84",
      polyline: [{ latitude: 33.22, longitude: 103.90 }, { latitude: 33.23, longitude: 103.91 }],
    } as RouteLeg;
    const links = buildDailyRouteLinks(source, markers, [route]);
    expect(links[0].id).toBe("navigation");
    expect(links[0].polyline).toEqual(route.polyline);
    expect(links[1].illustrative).toBe(true);
    expect(links[1].fromEventId).toBe(source[1].id);
    expect(links[1].toEventId).toBe(source[2].id);
  });

  it.each([null, "b"])("preserves an M3 waypoint route across a transfer whose place is %s", (transferPlaceId) => {
    const base = events()[0];
    const source = [
      { ...base, id: "A", startTime: "09:00", endTime: "09:15", type: "activity" as const, placeId: "a" },
      { ...base, id: "T", startTime: "09:15", endTime: "09:45", type: "local_transport" as const, placeId: transferPlaceId },
      { ...base, id: "B", startTime: "10:00", endTime: "10:30", type: "activity" as const, placeId: "b" },
      { ...base, id: "C", startTime: "11:00", endTime: "11:30", type: "activity" as const, placeId: null },
    ];
    const places: Place[] = ["a", "b"].map((id, index) => ({
      id, provider: "osm", poiId: `node:${id}`, name: id, city: "合成市", district: "", address: "公开地点", adcode: "", category: "amenity", coordinateSystem: "WGS84",
      latitude: 30, longitude: 120 + index / 100, precision: "poi", confirmation: "user_confirmed", confirmedAt: "2026-11-06T04:00:00.000Z", retrievedAt: "2026-11-06T04:00:00.000Z", source: "OpenStreetMap / Nominatim",
    }));
    const route = {
      id: "m3-road", fromEventId: "A", toEventId: "B", mode: "walking", status: "verified", coordinateSystem: "WGS84",
      polyline: [{ latitude: 30, longitude: 120 }, { latitude: 30.004, longitude: 120.005 }, { latitude: 30, longitude: 120.01 }],
    } as RouteLeg;
    const markers = buildDailyRouteMarkers(source, places), links = buildDailyRouteLinks(source, markers, [route]);
    expect(markers.flatMap((marker) => marker.events).map((event) => event.id).sort()).toEqual(["A", "B", "C", "T"]);
    expect(links).toHaveLength(2);
    expect(links[0]).toMatchObject({ id: route.id, fromEventId: "A", toEventId: "B", polyline: route.polyline });
    expect(links[0].illustrative).toBeUndefined();
    expect(links[1]).toMatchObject({ fromEventId: "B", toEventId: "C", illustrative: true, polyline: [] });

    // An unresolved activity is a real waypoint. A direct route must not hide it.
    source[1] = { ...source[1], type: "activity", placeId: null };
    const activityLinks = buildDailyRouteLinks(source, buildDailyRouteMarkers(source, places), [route]);
    expect(activityLinks.some((link) => link.id === route.id)).toBe(false);
    expect(activityLinks.map((link) => [link.fromEventId, link.toEventId])).toEqual([["A", "T"], ["T", "B"], ["B", "C"]]);
  });

  it("marks a wholly unknown destination as diagram-only rather than placing it on a real map", () => {
    const source = events("某个未知目的地").map((event) => ({ ...event, latitude: null, longitude: null } as PlanEvent));
    const markers = buildDailyRouteMarkers(source, [], "某个未知目的地");
    expect(markers).toHaveLength(source.length);
    expect(markers.every((marker) => marker.geographic === false)).toBe(true);
    expect(buildDailyRouteLinks(source, markers)).toHaveLength(source.length - 1);
  });

  it("keeps detailed meal titles accepted by the plan schema in map messages", () => {
    const source = [{ ...events()[0], title: "午餐 · ".concat("藏式牦牛肉汤锅与青稞饼，人均约 70 元；".repeat(8)), locationName: null }];
    expect(source[0].title.length).toBeGreaterThan(120);
    expect(source[0].title.length).toBeLessThanOrEqual(240);
    const markers = buildDailyRouteMarkers(source, [], "九寨沟");
    expect(mapMarkerSchema.safeParse(markers[0]).success).toBe(true);
  });

  it("handles repeated confirmed visits, city filtering and overnight carry-over without losing sequence", () => {
    const source = events().slice(0, 3).sort((a, b) => a.startTime.localeCompare(b.startTime));
    const carry = { ...source[0], routeCarryOver: true };
    const all = [carry, ...source.slice(1)];
    const markers = buildDailyRouteMarkers(all, [], "九寨沟");
    expect(markers[0].events[0].visitLabel).toBe("宿");
    expect(markers[1].events[0].visitNumber).toBe(1);
    expect(buildDailyRouteLinks(all, markers.slice(1))).toHaveLength(1);
  });
});
