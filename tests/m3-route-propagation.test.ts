import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { calculateBudgetSummary, derivePlanCosts } from "../lib/budget";
import { buildPlanRedlines } from "../lib/redline-service";
import { checklistBasis, syncPlanChecklist } from "../lib/checklist-store";
import { parseChecklistItems } from "../lib/checklist";
import { activateTicket, applyTicketsToEvents } from "../lib/tickets";
import { ticketFixture } from "./helpers/ticket-fixtures";
import { validatePlan, type PlanEvent } from "../lib/plan";
import { placeSchema } from "../lib/places";
import { arrivalForRoute, clearRouteCache, parseOsmRoute, type RouteLeg } from "../lib/routes";
import { bindRouteInputs } from "../lib/route-impact";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";
import { isolatedDatabase } from "./helpers/test-database";

// All coordinates and provider responses are synthetic. Business writes and
// reopen reads use the real services and the golden runner's temporary SQLite.
const now = new Date("2026-11-06T04:00:00Z");
let database: ReturnType<typeof isolatedDatabase>, db: PrismaClient;
let trips: typeof import("../lib/trips"), requests: typeof import("../lib/trip-request-service"), plans: typeof import("../lib/plan-service");
beforeAll(async () => {
  database = isolatedDatabase("m3-route-propagation");
  db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  trips = await import("../lib/trips"); requests = await import("../lib/trip-request-service"); plans = await import("../lib/plan-service");
});
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now); clearRouteCache(); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });
afterAll(async () => {
  const settings = await import("../lib/settings"), map = await import("../lib/map-settings");
  await Promise.all([db?.$disconnect(), trips?.closeTripStore(), requests?.closeTripRequestStore(), plans?.closePlanStore(), settings.closeSettingsStore(), map.closeMapSettingsStore()]);
  database?.cleanup();
});
const ids = ["d2-activity", "d2-lunch", "d2-rest"];
const response = (seconds = 900) => new Response(JSON.stringify({ code: "Ok", routes: [{ duration: seconds, distance: 1200, geometry: "_p~iF~ps|U_ulLnnqC_mqNvxq`@", legs: [{ steps: [{ name: "合成道路", duration: 600, distance: 1000, maneuver: { type: "depart" } }] }] }] }));
function syntheticRoute(input: { id: string; fromEventId: string; toEventId: string; date: string; departureTime: string; mode: RouteLeg["mode"]; cacheKey: string }): RouteLeg {
  const parsed = parseOsmRoute({ code: "Ok", routes: [{ duration: 600, distance: 1000, geometry: "_p~iF~ps|U_ulLnnqC_mqNvxq`@", legs: [{ steps: [{ name: "合成道路", duration: 600, distance: 1000, maneuver: { type: "depart" } }] }] }] });
  const arrival = arrivalForRoute(input.date, input.departureTime, parsed.durationSeconds);
  return { ...input, ...parsed, arrivalDate: arrival.date, arrivalTime: arrival.time, status: "estimated", coordinateSystem: "WGS84", steps: [], includedTimes: ["driving"],
    futureQueryCapability: false, validFromTime: input.departureTime, validUntilTime: input.departureTime,
    candidateRecheck: { attempts: 1, status: "not_applicable", requestedDepartureTime: input.departureTime, finalDepartureTime: input.departureTime, reason: "synthetic fixture" },
    scheduleBasis: "合成路线", cost: { minCents: input.mode === "walking" ? 0 : null, maxCents: input.mode === "walking" ? 0 : null, basis: "合成响应", source: "合成OSRM" }, source: "合成OSRM", retrievedAt: now.toISOString(), conflict: null };
}
function place(index: number) { return placeSchema.parse({ id: `osm:node:m3${index}:poi`, provider: "osm", poiId: `node:m3${index}`, name: `合成地点${index}`, city: "大同市", district: "平城区", address: "合成测试", adcode: "", category: "tourism:museum", latitude: 40.1 + index / 100, longitude: 113.3 + index / 100, coordinateSystem: "WGS84", precision: "poi", confirmation: "source_resolved", confirmedAt: null, retrievedAt: now.toISOString(), source: "OpenStreetMap / Nominatim" }); }
async function seed(withRoutes = true, middleLocated = true, transfers = false) {
  const trip = await trips.createTrip({ originalRequest: "M3合成路线：大同两天" });
  const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1, request: requestFixture(2, { destination: "大同", startDate: "2026-11-20", endDate: "2026-11-21" }) });
  await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
  const capture = await plans.getPlanGenerationContext(trip.id, draft.requestRevision), content = planFixture(capture.requestSnapshot);
  const saved = await plans.savePlanVersion({ capture, plan: content, validationResults: validatePlan(content, capture.requestSnapshot) });
  const places = ids.flatMap((_, index) => index === 1 && !middleLocated ? [] : [place(index)]);
  const events = saved.events.map((event) => { const index = ids.indexOf(event.id); return index < 0 || index === 1 && !middleLocated ? event : { ...event, placeId: place(index).id, locationName: place(index).name }; });
  if (transfers) {
    for (const [index, startTime, endTime] of [[1, "12:00", "12:30"], [2, "13:30", "14:00"]] as const) events.push({ ...events.find(event => event.id === ids[0])!, id: `T${index}`, type: "local_transport", startTime, endTime, suggestedDurationSeconds: 1800, placeId: null, title: `合成接驳${index}`, locationName: null, costDraftCents: 5000, transportLegId: `segment-${index}` });
  }
  const proposed = { ...saved, events, places };
  const routeLegs = withRoutes ? [0, 1].map(index => bindRouteInputs(syntheticRoute({
    id: `m3-leg-${index}`, fromEventId: ids[index], toEventId: ids[index + 1], date: "2026-11-21", departureTime: events.find(event => event.id === ids[index])!.endTime, mode: "driving", cacheKey: `synthetic-${index}`.padEnd(32, "0"),
  }), proposed)) : [];
  let costs = derivePlanCosts(events);
  for (const route of routeLegs) costs = plans.applyRouteCost(route, events, costs);
  await db.planVersion.update({ where: { id: saved.id }, data: { events: JSON.stringify(events), places: JSON.stringify(places), routeLegs: JSON.stringify(routeLegs), costs: JSON.stringify(costs) } });
  return plans.getPlanVersion(saved.tripId, saved.versionNumber);
}
function timeEdit(plan: Awaited<ReturnType<typeof seed>>, signal?: AbortSignal) { return plans.savePlanEventEdit({ tripId: plan.tripId, expectedPlanVersion: plan.versionNumber, abortSignal: signal, edit: { eventId: ids[0], timeEdit: "start_end", startTime: "10:00", endTime: "12:05", endDate: null, locked: false, status: "suggested", note: null, remove: false } }); }
async function reread(plan: Awaited<ReturnType<typeof seed>>) { await plans.closePlanStore(); return plans.getPlanVersion(plan.tripId, plan.versionNumber); }
function artifact(name: string, value: unknown) { fs.writeFileSync(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, `m3-${name}.json`), JSON.stringify({ source: "synthetic provider; real services and SQLite", value }, null, 2)); }

it("M3-05 refreshes only the changed edge and commits costs/checklist with one new immutable snapshot", async () => {
  const before = await seed(), oldRow = await db.planVersion.findUniqueOrThrow({ where: { id: before.id } });
  const oldChecklist = await db.checklistState.findUnique({ where: { tripId: before.tripId } });
  const fetch = vi.fn(async () => response()); vi.stubGlobal("fetch", fetch);
  const after = await reread(await timeEdit(before));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(after.routeLegs.find(route => route.fromEventId === ids[0])).toMatchObject({ durationSeconds: 900, departureTime: "12:05", sourceStatus: "valid_reference", applicability: "applicable" });
  expect(after.routeLegs.find(route => route.fromEventId === ids[1])).toEqual(before.routeLegs.find(route => route.fromEventId === ids[1]));
  expect(after.versionNumber).toBe(before.versionNumber + 1); expect(after.tickets).toEqual(before.tickets);
  expect(await db.planVersion.findUnique({ where: { id: before.id } })).toEqual(oldRow);
  const checklist = await db.checklistState.findUnique({ where: { tripId: before.tripId } });
  expect(checklist?.planVersion).toBe(after.versionNumber);
  artifact("successful-propagation", { before, after, oldChecklist, checklist,
    beforeBudget: calculateBudgetSummary(before.costs, before.requestSnapshot), afterBudget: calculateBudgetSummary(after.costs, after.requestSnapshot),
    beforeChecklistBasis: checklistBasis(parseChecklistItems(oldChecklist!.items)), afterChecklistBasis: checklistBasis(parseChecklistItems(checklist!.items)),
    beforeInputFingerprint: plans.planMutationFingerprint(before), afterInputFingerprint: plans.planMutationFingerprint(after),
    executionRevision: 0, editingRevision: "M4 pending; immutable plan version plus full input fingerprint" });
});

it.each([true, false])("M3-05/06 rereads the route, budget, redline and checklist from one commit (provider success=%s)", async (success) => {
  const saved = await seed(false), visitIds = [ids[1], ids[2], "return"];
  const places = visitIds.map((_, index) => place(index));
  let events: PlanEvent[] = saved.events.map(event => { const index = visitIds.indexOf(event.id); return index < 0 ? { ...event, placeId: null }
    : { ...event, placeId: places[index].id, locationName: places[index].name }; });
  const ticket = activateTicket(ticketFixture("2026-11-21", { eventId: "return", direction: "return", departureTime: "17:00", arrivalTime: "18:30",
    fromName: places[2].name, chainOriginName: places[1].name, accessMode: "walking", accessDurationMinutes: null, accessFareCents: null,
    accessOriginBinding: { version: 1, kind: "place", placeId: places[1].id, date: "2026-11-21" } }), now);
  events = applyTicketsToEvents(events, [ticket]);
  const routeLegs = [0, 1].map(index => bindRouteInputs(syntheticRoute({ id: `chain-${index}`, fromEventId: visitIds[index], toEventId: visitIds[index + 1],
    date: "2026-11-21", departureTime: events.find(event => event.id === visitIds[index])!.endTime, mode: index === 1 ? "walking" : "driving", cacheKey: `chain-${index}`.padEnd(32, "0") }), { events, places }));
  let costs = derivePlanCosts(events);
  for (const route of routeLegs) costs = plans.applyRouteCost(route, events, costs, [ticket], places);
  await db.planVersion.update({ where: { id: saved.id }, data: { events: JSON.stringify(events), places: JSON.stringify(places), routeLegs: JSON.stringify(routeLegs), costs: JSON.stringify(costs), tickets: JSON.stringify([ticket]) } });
  const before = await reread(saved);
  await db.$transaction(tx => syncPlanChecklist(tx, before));
  const oldRow = await db.planVersion.findUniqueOrThrow({ where: { id: before.id } });
  const oldChecklist = await db.checklistState.findUniqueOrThrow({ where: { tripId: before.tripId } });
  const beforeRedline = (await buildPlanRedlines(before, now.toISOString(), { cache: false }))[0];
  expect(beforeRedline.input.route.durationSeconds).toBe(600);
  expect(beforeRedline.suggestedAt).not.toBeNull();
  const fetch = vi.fn(async () => { if (!success) throw new Error("synthetic timeout"); return response(900); }); vi.stubGlobal("fetch", fetch);
  const after = await reread(await plans.savePlanEventEdit({ tripId: before.tripId, expectedPlanVersion: before.versionNumber, edit: {
    eventId: ids[2], timeEdit: "start_end", startTime: "14:00", endTime: "14:35", endDate: null, locked: false, status: "suggested", note: null, remove: false,
  } }));
  const afterRedline = (await buildPlanRedlines(after, now.toISOString(), { cache: false }))[0];
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(after.routeLegs.find(route => route.fromEventId === visitIds[0])).toEqual(before.routeLegs[0]);
  expect(afterRedline.input.route.durationSeconds).toBe(success ? 900 : null);
  if (success) expect(Date.parse(afterRedline.suggestedAt!)).toBe(Date.parse(beforeRedline.suggestedAt!) - 300_000);
  else expect(afterRedline.suggestedAt).toBeNull();
  const budget = calculateBudgetSummary(after.costs, after.requestSnapshot), beforeBudget = calculateBudgetSummary(before.costs, before.requestSnapshot);
  expect(budget.unknownItemCount).toBe(beforeBudget.unknownItemCount + (success ? 0 : 1));
  const checklist = await db.checklistState.findUniqueOrThrow({ where: { tripId: before.tripId } });
  expect(checklist.planVersion).toBe(after.versionNumber); expect(checklist.revision).toBe(oldChecklist.revision + 1);
  expect(after.versionNumber).toBe(before.versionNumber + 1); expect(after.tickets).toEqual(before.tickets);
  expect(await db.planVersion.findUniqueOrThrow({ where: { id: before.id } })).toEqual(oldRow);
  artifact(`consistent-${success ? "success" : "failure"}`, { before, after, beforeRedline, afterRedline, beforeBudget, budget,
    oldChecklist, checklist, beforeChecklistBasis: checklistBasis(parseChecklistItems(oldChecklist.items)), afterChecklistBasis: checklistBasis(parseChecklistItems(checklist.items)),
    captureBefore: { planVersion: before.versionNumber, executionRevision: 0, inputFingerprint: plans.planMutationFingerprint(before) },
    captureAfter: { planVersion: after.versionNumber, executionRevision: 0, inputFingerprint: plans.planMutationFingerprint(after) }, editingRevision: "M4 pending; immutable snapshots" });
});

it("M3-06 clears stale duration and geometry while failed walking remains an unknown cost", async () => {
  const before = await seed(); vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("synthetic provider timeout"); }));
  const after = await reread(await timeEdit(before)), route = after.routeLegs.find(route => route.fromEventId === ids[0])!;
  expect(route).toMatchObject({ durationSeconds: null, arrivalTime: null, polyline: [], sourceStatus: "unknown", applicability: "reconfirmation_required" });
  expect(after.costs.filter(cost => cost.id.startsWith("route-") && cost.linkedEventId === ids[1])).toMatchObject([{ unitAmountCents: null }]);
  expect(after.routeLegs.find(route => route.fromEventId === ids[1])).toEqual(before.routeLegs.find(route => route.fromEventId === ids[1]));
  artifact("failed-propagation", { before, after });
});

it("M3-01/04 rejects direct A-C past unresolved B and preserves paid and unconfirmed transfers", async () => {
  const before = await seed(false, false, true), events = before.events;
  const costs = before.costs.map(cost => cost.linkedEventId === "T1" ? { ...cost, source: "user_confirmed" as const, certainty: "user_confirmed" as const, paymentStatus: "paid" as const } : cost);
  await db.planVersion.update({ where: { id: before.id }, data: { costs: JSON.stringify(costs) } });
  const direct = syntheticRoute({ id: "invalid-direct", fromEventId: ids[0], toEventId: ids[2], date: "2026-11-21", departureTime: "12:00", mode: "walking", cacheKey: "a".repeat(32) });
  expect(plans.applyRouteCost(direct, events, costs)).toEqual(costs);
  await expect(plans.savePlanRouteEdit({ tripId: before.tripId, expectedPlanVersion: before.versionNumber, route: direct })).rejects.toThrow("相邻");
  const after = await reread(before); expect(after.costs).toEqual(costs); expect(after.routeLegs).toEqual([]);
});

it("M3-02 resolving B creates its two genuine edges with separate transfer coverage", async () => {
  const before = await seed(false, false, true); const fetch = vi.fn(async () => response(500)); vi.stubGlobal("fetch", fetch);
  const after = await reread(await plans.savePlanPlaceEdit({ tripId: before.tripId, expectedPlanVersion: before.versionNumber, eventId: ids[1], candidate: place(1), precision: "poi", resolution: "source_resolved" }));
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(after.routeLegs.map(route => [route.fromEventId, route.toEventId, route.coverage?.transportEventIds])).toEqual([[ids[0], ids[1], ["T1"]], [ids[1], ids[2], ["T2"]]]);
  expect(after.costs.some(cost => ["T1", "T2"].includes(cost.linkedEventId))).toBe(false);
});

it("M3-03 deleting B permits a direct edge and replaces only its legitimate uncovered estimates", async () => {
  const before = await seed(false, false, true); vi.stubGlobal("fetch", vi.fn(async () => response(500)));
  const after = await reread(await plans.savePlanEventEdit({ tripId: before.tripId, expectedPlanVersion: before.versionNumber, edit: { eventId: ids[1], timeEdit: "preserve", locked: false, status: "suggested", note: null, remove: true } }));
  expect(after.routeLegs.find(route => route.fromEventId === ids[0] && route.toEventId === ids[2])?.coverage?.transportEventIds).toEqual(["T1", "T2"]);
  expect(after.costs.some(cost => ["T1", "T2"].includes(cost.linkedEventId))).toBe(false);
});

it("M3-11 notes and locking do not query providers or alter route costs", async () => {
  const before = await seed(); const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
  const after = await reread(await plans.savePlanEventEdit({ tripId: before.tripId, expectedPlanVersion: before.versionNumber, edit: { eventId: ids[0], timeEdit: "preserve", locked: true, status: "suggested", note: "合成备注", remove: false } }));
  expect(fetch).not.toHaveBeenCalled(); expect(after.routeLegs).toEqual(before.routeLegs); expect(after.costs).toEqual(before.costs);
});

it.each(["edit", "execution", "cancel", "generation"] as const)("M3-10 rejects a late route after %s changes without partial writes", async (kind) => {
  const before = await seed(), controller = new AbortController();
  let release!: () => void, entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; }), started = new Promise<void>(resolve => { entered = resolve; });
  vi.stubGlobal("fetch", vi.fn(async () => { entered(); await gate; return response(); }));
  const pending = timeEdit(before, controller.signal); const failure = pending.then(() => null, error => error);
  await started;
  if (kind === "cancel") controller.abort();
  if (kind === "edit") await plans.savePlanEventEdit({ tripId: before.tripId, expectedPlanVersion: before.versionNumber, edit: { eventId: ids[1], timeEdit: "preserve", locked: true, status: "suggested", note: null, remove: false } });
  if (kind === "execution") await db.executionState.create({ data: { tripId: before.tripId, planVersion: before.versionNumber, revision: 1, payload: "{}" } });
  let originalGeneration: string | undefined;
  if (kind === "generation") { const rows = await db.$queryRawUnsafe<{ dataGeneration: string }[]>('SELECT dataGeneration FROM InstanceState WHERE id = \'singleton\''); originalGeneration = rows[0].dataGeneration; await db.$executeRawUnsafe('UPDATE InstanceState SET dataGeneration = ? WHERE id = \'singleton\'', "m3-recovery-generation"); }
  release(); const error = await failure;
  if (originalGeneration) await db.$executeRawUnsafe('UPDATE InstanceState SET dataGeneration = ? WHERE id = \'singleton\'', originalGeneration);
  expect(error).toBeInstanceOf(Error);
  const latest = (await plans.listPlanVersions(before.tripId))[0];
  expect(latest.versionNumber).toBe(before.versionNumber);
  expect(latest.editRevision).toBe(before.editRevision + (kind === "edit" ? 1 : 0));
  expect(await db.planVersion.count({ where: { tripId: before.tripId } })).toBe(before.versionNumber);
  if (kind === "edit") expect(latest.events.find(event => event.id === ids[1])?.locked).toBe(true);
  expect(latest.events.find(event => event.id === ids[0])?.endTime).toBe("12:00");
  expect(latest.routeLegs).toEqual(before.routeLegs); expect(latest.costs).toEqual(before.costs);
});
