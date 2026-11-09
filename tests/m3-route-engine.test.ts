import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { isRoutePair, routeAdjacentPairs, routeTransportCoverage, routeWaypointEvents } from "../lib/route-day";
import type { PlanEvent } from "../lib/plan";
import { classifyRouteImpact, prepareRouteImpact, routeCoverageMatches, routeInputFingerprint, type RoutePlanInput } from "../lib/route-impact";
import { clearRouteCache, manualReferenceRoute } from "../lib/routes";
import type { Place } from "../lib/places";
import { queryPlanRoute, fetchRouteJson } from "../lib/route-service";
import { closePlanStore } from "../lib/plan-service";
import { getSettingsRecord } from "../lib/settings";
import { getMapConfiguration } from "../lib/map-settings";
import { assertTestDataPath } from "../scripts/test-data-safety.mjs";

vi.mock("../lib/settings", () => ({ getSettingsRecord: vi.fn(async () => ({ mapProvider: "osm" })) }));
vi.mock("../lib/map-settings", () => ({ getMapConfiguration: vi.fn() }));

export function stop(id: string, startTime: string, endTime: string, type: PlanEvent["type"] = "activity", placeId: string | null = id): PlanEvent {
  return { id, date: "2026-11-07", dayNumber: 1, startTime, endTime, type, title: id, locationName: id,
    placeId, suggestedDurationSeconds: 1800, costDraftCents: null, costStatus: "pending_confirmation", note: null };
}
export const stops = () => [stop("A", "09:00", "09:30"), stop("T1", "09:30", "10:00", "local_transport", null),
  stop("B", "10:00", "10:30", "activity", null), stop("T2", "10:30", "11:00", "local_transport", null), stop("C", "11:00", "11:30")];

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-06T04:00:00Z")); clearRouteCache(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
afterAll(async () => { await closePlanStore(); });
describe("M3 complete itinerary adjacency", () => {
  it("M3-01 never skips an unlocated stop between located A and C", () => {
    expect(isRoutePair(stops(), "A", "C")).toBe(false);
    expect(routeWaypointEvents(stops()).map((event) => event.id)).toEqual(["A", "B", "C"]);
  });
  it("M3-02 includes A-B and B-C once B resolves, and M3-03 permits deleted-B direct adjacency", () => {
    const resolved = stops().map((event) => event.id === "B" ? { ...event, placeId: "B" } : event);
    expect(isRoutePair(resolved, "A", "B")).toBe(true);
    expect(isRoutePair(resolved, "B", "C")).toBe(true);
    expect(isRoutePair(resolved, "A", "C")).toBe(false);
    expect(isRoutePair(resolved.filter((event) => event.id !== "B"), "A", "C")).toBe(true);
  });
  it("records only each real edge's stable transport IDs and logical leg IDs", () => {
    const events = stops().map((event) => ({ ...event, transportLegId: event.type === "local_transport" ? `leg-${event.id}` : undefined }));
    expect(routeTransportCoverage(events, "A", "C")).toBeNull();
    expect(routeTransportCoverage(events, "A", "B")).toMatchObject({ visitEventIds: ["A", "B"], transportEventIds: ["T1"], transportLegIds: ["leg-T1"] });
    expect(routeTransportCoverage(events, "B", "C")).toMatchObject({ transportEventIds: ["T2"] });
    expect(routeTransportCoverage(events.filter((event) => event.id !== "B"), "A", "C")).toMatchObject({ transportEventIds: ["T1", "T2"] });
  });
  it("preserves overnight accommodation identity and same-endpoint transfer folding", () => {
    const stay: PlanEvent = { ...stop("hotel", "21:00", "23:00", "accommodation"), accommodationSelection: {
      stayId: "stay", areaId: "area", areaName: "合成区域", kind: "hotel", checkIn: "2026-11-07", checkOut: "2026-11-08", roomCount: 1, nightCount: 1,
      morningDepartureTime: "08:30", checkInFrom: null, checkOutBy: null, luggageStorage: "unknown", conditionNote: "合成条件", selectedAt: "2026-11-06T04:00:00Z" } };
    const transfer = { ...stop("transfer", "08:30", "09:00", "local_transport", "visit"), date: "2026-11-08", dayNumber: 2 };
    const visit = { ...stop("visit", "09:00", "10:00"), date: "2026-11-08", dayNumber: 2 };
    const events = [stay, transfer, visit];
    expect(routeAdjacentPairs(events)).toMatchObject([{ from: { id: "hotel", date: "2026-11-08", endTime: "08:30" }, to: { id: "visit" } }]);
    expect(routeTransportCoverage(events, "hotel", "visit", "2026-11-08")).toMatchObject({ transportEventIds: ["transfer"] });
    expect(stay.date).toBe("2026-11-07");
  });
});

function place(id: string, longitude: number, confirmation: Place["confirmation"] = "source_resolved"): Place {
  return { id, provider: "osm", poiId: id, name: id, city: "合成城市", district: "合成区", address: "合成来源地址", adcode: "",
    category: "tourism:attraction", longitude, latitude: 30, coordinateSystem: "WGS84", retrievedAt: "2026-11-06T04:00:00Z",
    precision: "poi", confirmation, confirmedAt: confirmation === "user_confirmed" ? "2026-11-06T04:00:00Z" : null, source: "OpenStreetMap / Nominatim" };
}
function plan(): RoutePlanInput { return { tripId: "synthetic-trip", events: [stop("A", "09:00", "09:30"), stop("B", "10:00", "10:30"), stop("C", "11:00", "11:30")],
  places: [place("A", 112), place("B", 112.01), place("C", 112.02)], routeLegs: [] }; }
function artifact(name: string, value: unknown) {
  if (process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR) fs.writeFileSync(assertTestDataPath(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR, name)), JSON.stringify({
    source: "synthetic provider fixture; not real geography or timetable validation", clock: "2026-11-06T04:00:00Z", value }, null, 2));
}
const response = () => Response.json({ code: "Ok", routes: [{ distance: 1200, duration: 600, geometry: "_p~iF~ps|U_ulLnnqC_mqNvxq`@",
  legs: [{ steps: [{ name: "合成道路", distance: 1200, duration: 600, maneuver: { type: "depart" } }] }] }] });
async function queriedPlan() {
  const current = plan();
  current.routeLegs = await Promise.all([["A", "B"], ["B", "C"]].map(([fromEventId, toEventId]) => queryPlanRoute(current, { fromEventId, toEventId, mode: "driving" })));
  return current;
}

describe("M3 route input and network preparation contracts (synthetic provider)", () => {
  it("M3-02/07 creates two missing edges when the middle precise source place resolves", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => response());
    const proposed = plan();
    const before = { ...proposed, events: proposed.events.map((event) => event.id === "B" ? { ...event, placeId: null } : event) };
    const result = await prepareRouteImpact(before, proposed);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.routeLegs.map((route) => [route.fromEventId, route.toEventId])).toEqual([["A", "B"], ["B", "C"]]);
    expect(result.routeLegs.every((route) => route.sourceStatus === "valid_reference" && route.applicability === "applicable")).toBe(true);
    expect(result.routeLegs.every((route) => route.status === "estimated")).toBe(true);
    expect(result.routeLegs.every((route) => routeCoverageMatches(route, proposed.events))).toBe(true);
  });
  it("M3-05 refreshes only the changed departure edge and retains the other reference", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => response());
    const before = await queriedPlan(); fetchMock.mockClear();
    const proposed = { ...before, events: before.events.map((event) => event.id === "A" ? { ...event, endTime: "09:35" } : event) };
    const result = await prepareRouteImpact(before, proposed);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.changedRoutes[0]).toMatchObject({ fromEventId: "A", departureTime: "09:35", durationSeconds: 600, arrivalTime: "09:45" });
    expect(result.routeLegs.find((route) => route.fromEventId === "B")).toEqual(before.routeLegs[1]);
    artifact("m3-route-refresh-success.json", { before, proposed, result });
  });
  it("M3-06 clears stale geometry/duration/cost after provider failure; M3-11 metadata never starts requests", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => response());
    const before = await queriedPlan(); fetchMock.mockClear();
    const metadata = { ...before, events: before.events.map((event) => ({ ...event, note: "新的备注", locked: true })) };
    expect((await prepareRouteImpact(before, metadata)).routeLegs).toEqual(before.routeLegs);
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await prepareRouteImpact({ ...before, routeLegs: [] }, { ...metadata, routeLegs: [] })).routeLegs).toEqual([]);
    fetchMock.mockRejectedValue(new Error("synthetic provider timeout"));
    const proposed = { ...before, events: before.events.map((event) => event.id === "A" ? { ...event, endTime: "09:35" } : event) };
    const result = await prepareRouteImpact(before, proposed);
    expect(result.changedRoutes[0]).toMatchObject({ durationSeconds: null, arrivalTime: null, polyline: [], sourceStatus: "unknown", cost: { minCents: null } });
    expect(result.routeLegs.find((route) => route.fromEventId === "B")).toEqual(before.routeLegs[1]);
    artifact("m3-route-refresh-failure.json", { before, proposed, result });
  });
  it("M3-07 changed coordinates invalidate 2 existing edges; unknown/area endpoints never query", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => response());
    const before = await queriedPlan(); fetchMock.mockClear();
    const proposed = { ...before, places: before.places.map((value) => value.id === "B" ? { ...value, longitude: 113 } : value) };
    expect((await prepareRouteImpact(before, proposed)).changedRoutes).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.every(([url]) => String(url).includes("113"))).toBe(true);
    fetchMock.mockClear();
    const area = { ...before, places: before.places.map((value) => value.id === "B" ? { ...value, precision: "area_reference" as const } : value) };
    const pending = await prepareRouteImpact(before, area);
    expect(pending.changedRoutes.every((route) => route.durationSeconds === null && route.sourceStatus === "unknown")).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(queryPlanRoute(area, { fromEventId: "A", toEventId: "B", mode: "walking" })).rejects.toThrow("区域");
  });
  it("M3-14 keeps old manual raw evidence but marks it inapplicable after the departure changes", async () => {
    const before = plan();
    before.routeLegs = [manualReferenceRoute({ tripId: before.tripId, date: "2026-11-07", edit: { fromEventId: "A", toEventId: "B", departureTime: "09:30",
      manualReference: { availability: "available", instructions: "合成人工参考", durationMinutes: 20, fareCents: 600,
        sourceName: "合成来源", sourceUrl: null, checkedAt: "2026-11-06T04:00:00Z", acknowledged: true } } })];
    const proposed = { ...before, events: before.events.map((event) => event.id === "A" ? { ...event, endTime: "09:35" } : event) };
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const result = await prepareRouteImpact(before, proposed);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.changedRoutes[0]).toMatchObject({ durationSeconds: null, applicability: "reconfirmation_required", manualReference: { durationMinutes: 20, fareCents: 600, requiresReconfirmation: true, departureTime: "09:30" } });
  });
  it("M3-10 shares the same provider request while cancellation remains per caller", async () => {
    let release!: (response: Response) => void;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    const firstAbort = new AbortController();
    const url = new URL("https://routing.openstreetmap.de/routed-foot/route/v1/driving/112,30;112.01,30");
    const first = fetchRouteJson(url, firstAbort.signal);
    const cancelled = expect(first).rejects.toThrow("取消");
    const second = fetchRouteJson(url);
    firstAbort.abort(); release(response());
    await cancelled;
    expect(await second).toMatchObject({ code: "Ok" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("fingerprints include arriving start time and logical transport timing, without notes", () => {
    const current = plan();
    const input = { fromEventId: "A", toEventId: "B", departureTime: "09:30", mode: "driving" as const };
    const original = routeInputFingerprint(current, input);
    const changed = { ...current, events: current.events.map((event) => event.id === "B" ? { ...event, startTime: "10:05" } : event) };
    expect(routeInputFingerprint(changed, input)).not.toBe(original);
    expect(classifyRouteImpact(current, { ...current, events: current.events.map((event) => ({ ...event, note: "changed" })) }).changes).toEqual([]);
  });
  it("replan refreshes stale timed references and delayed departures, while mode override touches only edited edges", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => response());
    const before = await queriedPlan(); fetchMock.mockClear();
    const stale = await prepareRouteImpact(before, before, { now: "2026-11-07T01:31:01Z" });
    expect(stale.changedRoutes).toHaveLength(2);
    expect(stale.changedRoutes.find((route) => route.fromEventId === "A")?.departureTime).toBe("09:32");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fetchMock.mockClear();
    const proposed = { ...before, events: before.events.map((event) => event.id === "A" ? { ...event, endTime: "09:35" } : event) };
    const overridden = await prepareRouteImpact(before, proposed, { mode: "walking" });
    expect(overridden.changedRoutes).toHaveLength(1);
    expect(overridden.changedRoutes[0].mode).toBe("walking");
    expect(overridden.routeLegs.find((route) => route.fromEventId === "B")?.mode).toBe("driving");
  });
  it("bounds a multi-edge refresh to three provider requests in flight", async () => {
    let active = 0, maximum = 0;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      active += 1; maximum = Math.max(maximum, active);
      await new Promise((resolve) => setTimeout(resolve, 2)); active -= 1;
      return response();
    });
    const events = Array.from({ length: 8 }, (_, index) => stop(`S${index}`, `${String(index + 8).padStart(2, "0")}:00`, `${String(index + 8).padStart(2, "0")}:30`));
    const proposed: RoutePlanInput = { tripId: "synthetic-many", events, places: events.map((event, index) => place(event.id, 112 + index * 0.01)), routeLegs: [] };
    const before = { ...proposed, events: events.map((event) => ({ ...event, placeId: null })) };
    const result = await prepareRouteImpact(before, proposed);
    expect(result.changedRoutes).toHaveLength(7);
    expect(fetchMock).toHaveBeenCalledTimes(7);
    expect(maximum).toBe(3);
  });
  it("M3-16 separates provider capability or missing routes from explicit manual no service", async () => {
    const current = plan();
    const route = await queryPlanRoute(current, { fromEventId: "A", toEventId: "B", mode: "public_transit" });
    expect(route).toMatchObject({ sourceStatus: "unknown", durationSeconds: null, cost: { minCents: null }, futureQueryCapability: false });
    expect(route.scheduleBasis).toContain("没有公共交通路线服务");
    const manual = manualReferenceRoute({ tripId: current.tripId, date: "2026-11-07", edit: { fromEventId: "A", toEventId: "B", departureTime: "09:30",
      manualReference: { availability: "no_service", instructions: "合成来源明确显示该时刻停运", durationMinutes: null, fareCents: null,
        sourceName: "合成来源", sourceUrl: null, checkedAt: "2026-11-06T04:00:00Z", acknowledged: true } } });
    expect(manual).toMatchObject({ sourceStatus: "no_service", status: "unavailable", durationSeconds: null });
  });
  it.each(["permission", "empty"])("M3-16 Amap %s response degrades to an editable unknown reference", async (kind) => {
    vi.mocked(getSettingsRecord).mockResolvedValueOnce({ mapProvider: "amap" } as Awaited<ReturnType<typeof getSettingsRecord>>);
    vi.mocked(getMapConfiguration).mockResolvedValueOnce({ webServiceKey: "synthetic-not-a-real-key", browserKey: "synthetic", securityCode: "synthetic" });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json(kind === "permission" ? { status: "0", info: "INSUFFICIENT_PRIVILEGES" } : { status: "1", route: { transits: [] } }));
    const proposed = { ...plan(), events: plan().events.slice(0, 2) };
    const before = { ...proposed, events: proposed.events.map((event) => event.id === "B" ? { ...event, placeId: null } : event) };
    const result = await prepareRouteImpact(before, proposed, { mode: "public_transit" });
    expect(result.changedRoutes).toHaveLength(1);
    expect(result.changedRoutes[0]).toMatchObject({ durationSeconds: null, sourceStatus: "unknown", futureQueryCapability: false, cost: { minCents: null } });
    expect(result.warnings.length).toBeGreaterThan(0);
  });
});
