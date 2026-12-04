import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { isolatedDatabase } from "./helpers/test-database";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";
import { ticketFixture } from "./helpers/ticket-fixtures";
import { validatePlan, type PlanContent } from "../lib/plan";
import { dateAtDay } from "../lib/trip-range";
import { calculateBudgetSummary, formatMoneyRange } from "../lib/budget";
import type { ExportFormat } from "../lib/export-snapshot";
import type { StayInput } from "../lib/accommodations";
import type { PlaceCandidate } from "../lib/places";
import * as textRenderer from "../lib/text-export";
import * as pdfRenderer from "../lib/pdf-renderer";
import * as imageRenderer from "../lib/long-image-renderer";

// Synthetic inputs and provider response; real confirmation, save, edit,
// capture, render, registration and SQLite reread services throughout.
const NOW = "2026-11-06T04:00:00.000Z";
let database: ReturnType<typeof isolatedDatabase>, db: PrismaClient;
let trips: typeof import("../lib/trips"), requests: typeof import("../lib/trip-request-service"), plans: typeof import("../lib/plan-service"), exports: typeof import("../lib/export-service"), stays: typeof import("../lib/accommodation-service"), maps: typeof import("../lib/map-service"), mapSettings: typeof import("../lib/map-settings");
const artifacts = () => process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!;
const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const readable = (value: string) => value.replace(/\\([\\`*_{}[\]<>()#+.!|~&-])/g, "$1");
function evidence(name: string, value: unknown) {
  fs.writeFileSync(path.join(artifacts(), `${name}.json`), JSON.stringify(value, null, 2));
}

beforeAll(async () => {
  database = isolatedDatabase("m6-export-services");
  db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  trips = await import("../lib/trips"); requests = await import("../lib/trip-request-service"); plans = await import("../lib/plan-service");
  exports = await import("../lib/export-service"); stays = await import("../lib/accommodation-service"); maps = await import("../lib/map-service"); mapSettings = await import("../lib/map-settings");
});
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
afterAll(async () => {
  const settings = await import("../lib/settings"), evidenceStore = await import("../lib/evidence-service");
  await Promise.all([trips?.closeTripStore(), requests?.closeTripRequestStore(), plans?.closePlanStore(), exports?.closeExportStore(), mapSettings?.closeMapSettingsStore(), settings.closeSettingsStore(), evidenceStore.closeEvidenceStore(), db?.$disconnect()]);
  database?.cleanup();
});

async function savePlan(name: string, days: number, edit?: (content: PlanContent) => void, destination = "大同") {
  const request = requestFixture(days, { destination, startDate: "2026-11-20", endDate: dateAtDay("2026-11-20", days), travelerCount: 3, budgetAmountCents: 2000000 });
  const trip = await trips.createTrip({ originalRequest: `合成 M6 ${name}：三人${destination} ${days} 天，${request.startDate} 至 ${request.endDate}` });
  const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1, request });
  const confirmed = await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
  const capture = await plans.getPlanGenerationContext(trip.id, confirmed.requestRevision);
  const content = planFixture(capture.requestSnapshot);
  for (const event of content.events) {
    if (event.type === "accommodation") event.title = event.locationName = "大同合成住宿区域";
    if (event.type === "activity") event.title = event.locationName = `大同合成博物馆第${event.dayNumber}日`;
  }
  edit?.(content);
  const validation = validatePlan(content, capture.requestSnapshot);
  expect(validation.errors, `${name}: legal normal service input`).toEqual([]);
  const saved = await plans.savePlanVersion({ capture, plan: content, validationResults: validation });
  await plans.closePlanStore();
  const reread = await plans.getPlanVersion(saved.tripId, saved.versionNumber);
  expect(reread.events).toEqual(saved.events);
  evidence(`${name}-saved`, { source: "synthetic fixed Beijing 2026-11-06 12:00; real request confirm/save/reopen", request: confirmed, saved: reread });
  return reread;
}
type Plan = Awaited<ReturnType<typeof savePlan>>;

async function saveExport(name: string, plan: Plan, format: ExportFormat, dates: string[] | null) {
  const summary = await exports.createExport(plan.tripId, { expectedPlanVersion: plan.versionNumber, expectedEditRevision: plan.editRevision, format,
    options: { dates, includeMap: false }, pdfContent: { mode: "simplified", includePhotos: false }, imageContent: { includeMap: false, includePhotos: false } });
  const row = await exports.getExportFile(plan.tripId, summary.id);
  await exports.closeExportStore();
  expect(await exports.getExportFile(plan.tripId, summary.id)).toEqual(row);
  const stored = await db.exportFile.findUniqueOrThrow({ where: { id: summary.id } });
  const snapshot = JSON.parse(stored.snapshot);
  expect(snapshot.plan.events).toEqual(plan.events);
  expect(snapshot.plan.costs).toEqual(plan.costs);
  expect(summary.editRevision).toBe(plan.editRevision);
  if (format === "pdf") {
    const bytes = exports.getExportPdfBytes(row);
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    expect(sha(bytes)).toBe(summary.sha256);
    fs.writeFileSync(path.join(artifacts(), `${name}.pdf`), bytes);
  } else if (format === "long-image") {
    expect(summary.parts?.length).toBeGreaterThan(0);
    for (let index = 0; index < summary.parts!.length; index++) {
      const part = exports.getExportImagePart(row, index + 1);
      expect(sha(part.bytes)).toBe(part.sha256);
      fs.writeFileSync(path.join(artifacts(), `${name}-${index + 1}.png`), part.bytes);
    }
    expect(sha(row.html)).toBe(summary.sha256);
  } else {
    expect(sha(row.html)).toBe(summary.sha256);
    fs.writeFileSync(path.join(artifacts(), `${name}.${format === "mobile-html" ? "html" : format === "markdown" ? "md" : "txt"}`), row.html);
  }
  evidence(`${name}-record`, { summary, snapshot, storedContentSha256: sha(row.html) });
  return { summary, row, snapshot };
}

describe("M6 normal saved-plan export chains", () => {
  it("edits ordinary overnight lodging, rereads and registers whole-trip plus checkout HTML/TXT/MD files", async () => {
    const base = await savePlan("ordinary-stay", 2, (content) => {
      Object.assign(content.events.find((event) => event.id === "d2-preparation")!, { startTime: "08:00", endTime: "08:15" });
      Object.assign(content.events.find((event) => event.id === "d2-breakfast")!, { startTime: "08:30", endTime: "09:00" });
    });
    const edited = await plans.savePlanEventEdit({ tripId: base.tripId, expectedPlanVersion: base.versionNumber, expectedEditRevision: base.editRevision,
      edit: { eventId: "d1-hotel", timeEdit: "start_end", startTime: "20:00", endTime: "08:00", endDate: base.requestSnapshot.endDate!,
        note: "11:00 退房；行李可寄存到 17:30，保留合成行李牌。", status: "suggested", locked: false, remove: false } });
    expect(edited.events.find((event) => event.id === "d1-hotel")?.endDate).toBe(base.requestSnapshot.endDate);
    expect(edited.events.find((event) => event.id === "d1-hotel")?.suggestedDurationSeconds).toBe(720 * 60);
    await plans.closePlanStore();
    const reread = await plans.getPlanVersion(base.tripId, edited.versionNumber, edited.editRevision);
    expect(reread.events).toEqual(edited.events);
    const budget = calculateBudgetSummary(reread.costs, reread.requestSnapshot), money = formatMoneyRange(budget.totalMinCents, budget.totalMaxCents);
    const files = [];
    for (const format of ["mobile-html", "plain-text", "markdown"] as const) for (const scope of ["whole", "checkout"] as const) {
      const file = await saveExport(`ordinary-${scope}-${format}`, reread, format, scope === "checkout" ? [reread.requestSnapshot.endDate!] : null);
      const text = readable(file.row.html);
      for (const detail of ["大同合成住宿区域", "11:00", "17:30", "合成行李牌", money]) expect(text).toContain(detail);
      if (scope === "checkout") { expect(text).toContain("不是所选日期小计"); expect(text).not.toContain("大同合成博物馆第1日"); }
      files.push(file.summary);
    }
    expect(await db.exportFile.count({ where: { tripId: base.tripId } })).toBe(6);
    expect((await plans.getPlanVersion(base.tripId, base.versionNumber)).events).toEqual(base.events);
    evidence("ordinary-six-files", { files, budget, edited: reread });
  });

  it("saves 65 events over ten days with a legal overnight train and exports arrival/final/nonconsecutive days", async () => {
    const plan = await savePlan("ten-day-night-train", 10, (content) => {
      for (let day = 1; day <= 4; day++) content.events.push({ ...content.events.find((event) => event.id === `d${day}-rest`)!, id: `extra-${day}`, title: `合成额外活动${day}`, startTime: "15:00", endTime: "15:15", suggestedDurationSeconds: 900 });
      for (const event of content.events) {
        const city = event.dayNumber <= 4 ? "西安" : event.dayNumber <= 7 ? "敦煌" : "张掖";
        if (event.type === "activity") event.title = event.locationName = `${city}合成博物馆第${event.dayNumber}日`;
        if (event.type === "accommodation") event.title = event.locationName = `${city}合成住宿区域`;
      }
      Object.assign(content.events.find((event) => event.id === "d1-hotel")!, { type: "local_transport", title: "合成夜间卧铺列车", locationName: "合成夜车始发站至到达站", endTime: "06:00", endDate: "2026-11-21", suggestedDurationSeconds: 36000, note: "抵达后取行李，合成到站信息待核验。" });
      Object.assign(content.events.find((event) => event.id === "d4-hotel")!, { type: "local_transport", title: "合成西安至敦煌夜车中转", locationName: "合成西安站至敦煌站", endTime: "06:00", endDate: "2026-11-24", suggestedDurationSeconds: 36000, note: "合成中转时刻，不代表真实班次。" });
    }, "西安→敦煌→张掖");
    expect(plan.events).toHaveLength(65); expect(plan.costs.filter((cost) => cost.category === "accommodation")).toHaveLength(7);
    const whole = await saveExport("ten-day-whole", plan, "mobile-html", null);
    expect(new Set([...whole.row.html.matchAll(/data-event="([^"]+)"/g)].map((match) => match[1])).size).toBe(65);
    for (const format of ["mobile-html", "plain-text", "markdown"] as const) {
      const file = await saveExport(`ten-day-arrival-final-${format}`, plan, format, ["2026-11-21", "2026-11-29"]);
      const text = readable(file.row.html);
      for (const detail of ["合成夜间卧铺列车", "06:00", "抵达后取行李", "张掖合成博物馆第10日", "第 10 天"]) expect(text).toContain(detail);
      expect(text).not.toContain("西安合成博物馆第3日"); expect(text).not.toContain("张掖合成博物馆第9日");
      expect(file.snapshot.plan.costs).toEqual(plan.costs);
    }
    await saveExport("ten-day-final-only", plan, "plain-text", ["2026-11-29"]);
    const fiveDates = [2, 4, 6, 8, 10].map((day) => dateAtDay("2026-11-20", day));
    const expectedIds = new Set(plan.events.filter((event) => fiveDates.includes(event.date) || event.id === "d1-hotel").map((event) => event.id));
    const files = [];
    for (const format of ["mobile-html", "plain-text", "markdown"] as const) {
      const file = await saveExport(`ten-day-five-nonconsecutive-${format}`, plan, format, fiveDates);
      const text = readable(file.row.html);
      for (const day of [2, 4, 6, 8, 10]) expect(text).toContain(`第 ${day} 天`);
      // Whole-trip preparation warnings may mention other days. Only the
      // selected itinerary chapters belong in this document.
      const dayHeadings = format === "mobile-html"
        ? [...text.matchAll(/<h2>第 (\d+) 天/g)].map(match => Number(match[1]))
        : [...text.matchAll(/^(?:【|## )第 (\d+) 天 ·/gm)].map(match => Number(match[1]));
      expect(dayHeadings).toEqual([2, 4, 6, 8, 10]);
      for (const day of [1, 3, 5, 7, 9]) expect(text).not.toContain(`合成博物馆第${day}日`);
      if (format === "mobile-html") expect(new Set([...file.row.html.matchAll(/data-event="([^"]+)"/g)].map((match) => match[1]))).toEqual(expectedIds);
      expect(text).toContain("合成夜间卧铺列车"); expect(text).toContain("合成西安至敦煌夜车中转");
      files.push(file.summary);
    }
    evidence("ten-day-five-nonconsecutive", { source: "synthetic valid 65-event multi-city plan saved via normal services; timetable/geographic quality not verified", dates: fiveDates, expectedEventIds: [...expectedIds], files });
  });

  it("preserves the normally confirmed overnight ticket and arrival details on its arrival-day export", async () => {
    const base = await savePlan("overnight-ticket", 2, (content) => {
      content.events = content.events.filter((event) => event.dayNumber !== 1 || event.id === "d1-preparation" || event.id === "departure");
      Object.assign(content.events.find((event) => event.id === "departure")!, { endDate: "2026-11-21", endTime: "06:00", suggestedDurationSeconds: 84600, title: "合成跨夜去程列车" });
      Object.assign(content.events.find((event) => event.id === "d1-preparation")!, { startTime: "05:00", endTime: "05:15" });
      Object.assign(content.events.find((event) => event.id === "d2-preparation")!, { startTime: "06:15", endTime: "06:30" });
    });
    const ticketed = await plans.savePlanTicketEdit({ tripId: base.tripId, expectedPlanVersion: base.versionNumber, expectedEditRevision: base.editRevision,
      action: { action: "activate", acknowledged: true, ticket: ticketFixture("2026-11-20", { serviceNumber: "K9001", departureTime: "06:30", arrivalDate: "2026-11-21", arrivalTime: "06:00", fromName: "合成始发站", toName: "合成抵达站", chainOriginName: "合成公共出发点", chainDestinationName: "大同公共广场", accessMode: "walking", accessDurationMinutes: 1, accessFareCents: 0, egressMode: "public_transit", egressDurationMinutes: 1, egressFareCents: null, baggageNote: "合成卧铺行李到站自取", passengerCount: 3, seat: "08车06A" }) } });
    expect(ticketed.tickets).toHaveLength(1); expect(ticketed.tickets[0]).toMatchObject({ status: "active", serviceNumber: "K9001", arrivalDate: "2026-11-21" });
    const originalTicket = structuredClone(ticketed.tickets[0]);
    for (const format of ["mobile-html", "plain-text", "markdown"] as const) {
      const file = await saveExport(`overnight-ticket-arrival-${format}`, ticketed, format, ["2026-11-21"]);
      const text = readable(file.row.html);
      for (const detail of ["K9001", "合成抵达站", "2026-11-21", "06:00", "合成卧铺行李到站自取", "公交/地铁接驳仅为人工耗时参考", "门到门接驳尚未获班次保证"]) expect(text).toContain(detail);
      expect(text).not.toContain("08车06A"); expect(file.snapshot.plan.tickets[0]).toEqual(originalTicket);
    }
    expect((await plans.getPlanVersion(base.tripId, ticketed.versionNumber)).tickets[0]).toEqual(originalTicket);
  });

  it("saves a source-selected two-night hotel and registers all five formats for checkout without repeated lodging costs", async () => {
    const base = await savePlan("structured-stay", 3);
    const fetch = vi.fn(async () => new Response(JSON.stringify([{ osm_type: "node", osm_id: 9611, name: "合成大同东门酒店", display_name: "山西省大同市平城区合成街1号", address: { city: "大同市", city_district: "平城区", country_code: "cn" }, class: "tourism", type: "hotel", lon: "113.3", lat: "40.08" }])));
    vi.stubGlobal("fetch", fetch);
    const candidates = await maps.searchPlanPlaces(base.tripId, base.versionNumber, { eventId: "d1-hotel", city: "大同", keywords: "合成大同东门酒店", expectedEditRevision: base.editRevision });
    expect(candidates).toHaveLength(1);
    const values: StayInput = { areaId: "today", kind: "hotel", hotelToken: candidates[0].selectionToken, routeMode: "public_transit", checkIn: "2026-11-20", checkOut: "2026-11-22", roomCount: 2, minCents: 20000, maxCents: 25000, morningDepartureTime: "07:00", checkInFrom: "14:00", checkOutBy: "11:00", luggageStorage: "available", conditionNote: "合成酒店寄存到17:30，取件须保留行李牌。", acknowledged: true };
    const preview = await stays.previewAccommodation(base.tripId, base.versionNumber, "d1-hotel", values, undefined, base.editRevision);
    expect(preview.canApply, preview.conflicts.join()).toBe(true);
    const applied = await stays.applyAccommodation(base.tripId, base.versionNumber, "d1-hotel", preview.previewToken);
    await plans.closePlanStore();
    const reread = await plans.getPlanVersion(base.tripId, applied.versionNumber);
    const costs = reread.costs.filter((cost) => cost.category === "accommodation"), total = calculateBudgetSummary(costs, reread.requestSnapshot);
    expect(costs).toHaveLength(2); expect(total.totalMinCents).toBe(80000); expect(total.totalMaxCents).toBe(100000);
    const files = [];
    for (const format of ["mobile-html", "plain-text", "markdown", "pdf", "long-image"] as const) {
      const file = await saveExport(`structured-checkout-${format}`, reread, format, ["2026-11-22"]);
      if (["mobile-html", "plain-text", "markdown"].includes(format)) {
        for (const detail of ["合成大同东门酒店", "11:00", "17:30", "行李牌"]) expect(readable(file.row.html)).toContain(detail);
        if (format === "mobile-html") expect(file.row.html.match(/data-event="d2-hotel"/g)).toHaveLength(1);
      } else if (format === "pdf") expect(file.summary.pdf?.eventIds).toContain("d2-hotel");
      else expect(file.summary.parts?.flatMap((part) => part.eventIds)).toContain("d2-hotel");
      expect(file.snapshot.plan.places[0].provider).toBe("osm");
      files.push(file.summary);
    }
    expect(await db.exportFile.count({ where: { tripId: base.tripId } })).toBe(5);
    expect((await plans.getPlanVersion(base.tripId, reread.versionNumber)).costs).toEqual(reread.costs);
    evidence("structured-five-files", { source: "synthetic OSM response; actual local Chromium PDF/PNG", files, saved: reread, lodgingTotal: total });
  }, 90_000);

  it("keeps all old file bytes when rendering fails, registration is cancelled, or an old edit revision is retried", async () => {
    const plan = await savePlan("failure-retry", 2);
    const original = await saveExport("failure-old-success", plan, "plain-text", null);
    const count = await db.exportFile.count({ where: { tripId: plan.tripId } });
    const renderer = textRenderer.renderTextExport;
    const failing = vi.spyOn(textRenderer, "renderTextExport").mockImplementationOnce(() => { throw new Error("M6 synthetic renderer failure"); });
    await expect(exports.createExport(plan.tripId, { expectedPlanVersion: plan.versionNumber, expectedEditRevision: plan.editRevision, format: "plain-text", options: {} })).rejects.toThrow("synthetic renderer failure");
    failing.mockRestore();
    const controller = new AbortController();
    const cancelled = vi.spyOn(textRenderer, "renderTextExport").mockImplementationOnce((...args) => { const text = renderer(...args); controller.abort(); return text; });
    await expect(exports.createExport(plan.tripId, { expectedPlanVersion: plan.versionNumber, expectedEditRevision: plan.editRevision, format: "plain-text", options: {} }, controller.signal)).rejects.toThrow("取消");
    cancelled.mockRestore();
    expect(await db.exportFile.count({ where: { tripId: plan.tripId } })).toBe(count);
    const edited = await plans.savePlanEventEdit({ tripId: plan.tripId, expectedPlanVersion: plan.versionNumber, expectedEditRevision: plan.editRevision,
      edit: { eventId: "d2-activity", timeEdit: "preserve", note: "合成新编辑：应在新文件出现。", status: "suggested", locked: false, remove: false } });
    await expect(exports.createExport(plan.tripId, { expectedPlanVersion: plan.versionNumber, expectedEditRevision: plan.editRevision, format: "plain-text", options: {} })).rejects.toMatchObject({ status: 409 });
    const retry = await saveExport("failure-retry-success", edited, "plain-text", null);
    expect(readable(retry.row.html)).toContain("合成新编辑");
    const old = await exports.getExportFile(plan.tripId, original.summary.id);
    expect(old).toEqual(original.row); expect(sha(old.html)).toBe(original.summary.sha256); expect(readable(old.html)).not.toContain("合成新编辑");
    expect(await db.exportFile.count({ where: { tripId: plan.tripId } })).toBe(count + 1);
    evidence("failure-retry-invariance", { before: original.summary, after: { ...original.summary, sha256: sha(old.html) }, retry: retry.summary, failedAndCancelledRecords: 0 });
  });

  it("preflights saved public Amap places only on selected public days and persists the capability without rewriting providers", async () => {
    let plan = await savePlan("saved-provider-matrix", 2);
    const candidate = (provider: PlaceCandidate["provider"], poiId: string, name: string, address = "大同市平城区合成公共街1号"): PlaceCandidate => ({
      provider, poiId, name, city: "大同市", district: "平城区", address, adcode: "140213", category: "tourism:museum",
      longitude: 113.3, latitude: 40.08, coordinateSystem: provider === "amap" ? "GCJ-02" : "WGS84", retrievedAt: NOW,
    });
    const privateName = "合成星河小区3栋1201室";
    for (const [eventId, place] of [
      ["d1-activity", candidate("amap", "B0M60001", "合成高德公开博物馆")],
      ["d2-activity", candidate("osm", "node:96002", "合成开放数据博物馆")],
      ["d2-preparation", candidate("amap", "B0M60003", privateName, `大同市平城区${privateName}`)],
    ] as const) plan = await plans.savePlanPlaceEdit({ tripId: plan.tripId, expectedPlanVersion: plan.versionNumber, expectedEditRevision: plan.editRevision, eventId, candidate: place, precision: "poi" });
    await plans.closePlanStore();
    plan = await plans.getPlanVersion(plan.tripId, plan.versionNumber);
    const originalProviders = plan.places.map((place) => ({ id: place.id, provider: place.provider, coordinateSystem: place.coordinateSystem }));
    expect(originalProviders.filter((place) => place.provider === "amap")).toHaveLength(2);
    const results = [];
    for (const scenario of [
      { name: "selected-public-amap", date: "2026-11-20", includeMap: undefined, reason: "unconfirmed_provider" },
      { name: "explicit-no-map", date: "2026-11-20", includeMap: false, reason: "disabled" },
      { name: "unselected-and-private-amap", date: "2026-11-21", includeMap: undefined, reason: "available" },
    ] as const) {
      const summary = await exports.createExport(plan.tripId, { expectedPlanVersion: plan.versionNumber, expectedEditRevision: plan.editRevision, format: "mobile-html",
        options: { dates: [scenario.date], ...(scenario.includeMap === undefined ? {} : { includeMap: scenario.includeMap }) } });
      const row = await exports.getExportFile(plan.tripId, summary.id);
      const stored = await db.exportFile.findUniqueOrThrow({ where: { id: summary.id } });
      const snapshot = JSON.parse(stored.snapshot);
      expect(summary.options.includeMap).toBe(scenario.includeMap ?? true);
      expect(summary.mapCapability?.days).toHaveLength(1);
      expect(summary.mapCapability?.days[0]).toMatchObject({ date: scenario.date, reason: scenario.reason, available: scenario.reason === "available" });
      expect(snapshot.mapCapability).toEqual(summary.mapCapability);
      expect(snapshot.plan.places.map((place: PlaceCandidate & { id: string }) => ({ id: place.id, provider: place.provider, coordinateSystem: place.coordinateSystem }))).toEqual(originalProviders);
      for (const event of plan.events.filter((event) => event.date === scenario.date)) expect(row.html).toContain(`data-event="${event.id}"`);
      expect(row.html).not.toContain(privateName);
      if (scenario.reason === "available") { expect(row.html).toContain("<svg"); expect(summary.mapCapability?.days[0].affectedPlaces).toEqual([]); }
      else expect(row.html).not.toContain("<svg");
      if (scenario.reason === "unconfirmed_provider") {
        expect(row.html).toContain("离线许可尚未确认");
        expect(summary.mapCapability?.days[0].affectedPlaces).toEqual([expect.objectContaining({ eventId: "d1-activity", provider: "amap" })]);
      }
      const panel = await exports.getExportPanel(plan.tripId);
      expect(panel.files.find((file) => file.id === summary.id)?.mapCapability).toEqual(summary.mapCapability);
      fs.writeFileSync(path.join(artifacts(), `${scenario.name}.html`), row.html);
      results.push({ scenario, summary, snapshotCapability: snapshot.mapCapability, sha256: sha(row.html) });
    }
    const rendered: { format: string; hasSvg: boolean; hasEvents: boolean }[] = [];
    const pdfSpy = vi.spyOn(pdfRenderer, "printPdf").mockImplementation(async (html) => {
      rendered.push({ format: "pdf", hasSvg: html.includes("<svg"), hasEvents: html.includes('data-event="d1-activity"') });
      return { schemaVersion: 1, pages: 1, bytes: 0, eventIds: ["d1-activity"], base64: "" };
    });
    const imageSpy = vi.spyOn(imageRenderer, "screenshotLongImage").mockImplementation(async (html) => {
      rendered.push({ format: "long-image", hasSvg: html.includes("<svg"), hasEvents: html.includes('data-event="d1-activity"') });
      return { schemaVersion: 1, parts: [] };
    });
    try {
      for (const format of ["pdf", "long-image"] as const) {
        const summary = await exports.createExport(plan.tripId, { expectedPlanVersion: plan.versionNumber, expectedEditRevision: plan.editRevision, format,
          options: { dates: ["2026-11-20"], includeMap: false }, pdfContent: { mode: "complete", includePhotos: false }, imageContent: { includeMap: true, includePhotos: false } });
        const snapshot = JSON.parse((await db.exportFile.findUniqueOrThrow({ where: { id: summary.id } })).snapshot);
        expect(summary.mapCapability).toMatchObject({ requested: false, days: [{ date: "2026-11-20", available: false, reason: "disabled", affectedPlaces: [] }] });
        expect(snapshot.mapCapability).toEqual(summary.mapCapability);
        expect(snapshot.plan.places.map((place: PlaceCandidate & { id: string }) => ({ id: place.id, provider: place.provider, coordinateSystem: place.coordinateSystem }))).toEqual(originalProviders);
        results.push({ scenario: { name: `disabled-overrides-${format}` }, summary, snapshotCapability: snapshot.mapCapability, renderer: "synthetic manifest; real HTML" });
      }
    } finally { pdfSpy.mockRestore(); imageSpy.mockRestore(); }
    expect(rendered).toEqual([{ format: "pdf", hasSvg: false, hasEvents: true }, { format: "long-image", hasSvg: false, hasEvents: true }]);
    expect((await plans.getPlanVersion(plan.tripId, plan.versionNumber)).places).toEqual(plan.places);
    evidence("saved-provider-capability-matrix", { source: "synthetic saved POIs; real normal save/capture/register; PDF and PNG renderer manifests mocked only in override cases", originalProviders, results, rendered });
  });

  it("lists projected checkout/end dates in every export panel while preserving normal plan validation", async () => {
    const plan = await savePlan("panel-end-dates", 2, (content) => {
      Object.assign(content.events.find((event) => event.id === "d1-hotel")!, { endDate: "2026-11-21", endTime: "05:45", suggestedDurationSeconds: 35100 });
    });
    const panels = [];
    for (const format of ["mobile-html", "text", "pdf", "long-image"] as const) {
      const panel = await exports.getExportPanel(plan.tripId, format);
      expect(panel.plan?.dates).toEqual(["2026-11-20", "2026-11-21"]);
      panels.push({ format, plan: panel.plan });
    }
    // A normal full plan requires a substantive start-date event each day and
    // return transport on the last day. Do not seed an invalid DB row merely to
    // claim a normal-service proof of a day containing only prior-day events.
    const pureEndDay = { events: plan.events.filter((event) => event.date !== "2026-11-21"), pendingItems: plan.pendingItems };
    const rejected = validatePlan(pureEndDay, plan.requestSnapshot);
    expect(rejected.errors.join("；")).toMatch(/第 2 天没有安排|返程/);
    evidence("panel-projected-date-scope", { panels, pureEndDayServiceLimit: "Pure end-only/checkout-only day is rejected by current normal full-plan validation; shared pure projection tests cover that branch without inserting invalid rows.", rejection: rejected });
  });
});
