import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { isolatedDatabase } from "../helpers/test-database";
import { planFixture, requestFixture } from "../helpers/plan-fixtures";
import { validatePlan } from "../../lib/plan";
import { dateAtDay } from "../../lib/trip-range";
import type { PlanVersionRecord } from "../../lib/plan-service";
import { LONG_IMAGE_LIMITS } from "../../lib/long-image";
import { PDF_LIMITS } from "../../lib/pdf";

// Synthetic itinerary and labels only. No renderer mocks, direct business-row
// inserts, validation bypasses, external providers or application servers.
let db: PrismaClient, plan: PlanVersionRecord;
let trips: typeof import("../../lib/trips"), requests: typeof import("../../lib/trip-request-service"), plans: typeof import("../../lib/plan-service"), exports: typeof import("../../lib/export-service");
const artifact = (name: string) => path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, name);
const sha = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const fiveDates = [2, 4, 6, 8, 10].map(day => dateAtDay("2026-11-20", day));
const marker = (id: string) => `AUDIT_${id.replaceAll("-", "_").toUpperCase()}_END`;
const write = (name: string, value: unknown) => fs.writeFileSync(artifact(name), JSON.stringify(value, null, 2));

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime("2026-11-06T04:00:00Z");
  const database = isolatedDatabase("post-review-m6-large-files");
  db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  trips = await import("../../lib/trips"); requests = await import("../../lib/trip-request-service");
  plans = await import("../../lib/plan-service"); exports = await import("../../lib/export-service");
  const request = requestFixture(10, { destination: "西安→敦煌→张掖", startDate: "2026-11-20", endDate: "2026-11-29", travelerCount: 3, budgetAmountCents: 2000000 });
  const trip = await trips.createTrip({ originalRequest: "独立审查合成输入：三人西安、敦煌、张掖十日，2026年11月20日至29日；两段中转夜车为合成时刻，不代表真实班次。" });
  const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1, request });
  const confirmed = await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
  const capture = await plans.getPlanGenerationContext(trip.id, confirmed.requestRevision);
  const content = planFixture(capture.requestSnapshot);
  for (let day = 1; day <= 4; day++) content.events.push({ ...content.events.find(event => event.id === `d${day}-rest`)!, id: `extra-${day}`, title: `合成额外活动${day}`, startTime: "15:00", endTime: "15:15", suggestedDurationSeconds: 900 });
  for (const event of content.events) {
    const city = event.dayNumber <= 4 ? "西安" : event.dayNumber <= 7 ? "敦煌" : "张掖";
    if (event.type === "activity") event.title = event.locationName = `${city}合成博物馆第${event.dayNumber}日`;
    if (event.type === "accommodation") event.title = event.locationName = `${city}合成住宿区域`;
  }
  Object.assign(content.events.find(event => event.id === "d1-hotel")!, { type: "local_transport", title: "合成夜间卧铺列车", locationName: "合成夜车始发站至到达站", endTime: "06:00", endDate: "2026-11-21", suggestedDurationSeconds: 36000, note: "抵达后取行李，合成到站信息待核验。" });
  Object.assign(content.events.find(event => event.id === "d4-hotel")!, { type: "local_transport", title: "合成西安至敦煌夜车中转", locationName: "合成西安站至敦煌站", endTime: "06:00", endDate: "2026-11-24", suggestedDurationSeconds: 36000, note: "合成中转时刻，不代表真实班次。" });
  for (const event of content.events) event.note = `${event.note ?? "合成日程内容。"} ${marker(event.id)}`;
  const validation = validatePlan(content, capture.requestSnapshot);
  write("large-plan-validation.json", { source: "synthetic; normal request draft/confirm/generation-context/validatePlan chain", database: database.databaseUrl, confirmed, content, validation });
  expect(validation.errors, "正常保存输入须通过真实validatePlan").toEqual([]);
  const saved = await plans.savePlanVersion({ capture, plan: content, validationResults: validation });
  await plans.closePlanStore();
  plan = await plans.getPlanVersion(saved.tripId, saved.versionNumber);
  expect(plan.events).toEqual(saved.events);
  expect(plan.events).toHaveLength(65);
  expect(plan.costs.filter(cost => cost.category === "accommodation")).toHaveLength(7);
  write("large-plan-saved.json", { source: "normal save and close/reopen; all inputs synthetic", plan, eventMarkers: plan.events.map(event => ({ id: event.id, date: event.date, endDate: event.endDate ?? event.date, marker: marker(event.id) })) });
}, 30_000);

afterAll(async () => {
  const settings = await import("../../lib/settings"), evidence = await import("../../lib/evidence-service");
  await Promise.all([db?.$disconnect(), trips?.closeTripStore(), requests?.closeTripRequestStore(), plans?.closePlanStore(), exports?.closeExportStore(), settings.closeSettingsStore(), evidence.closeEvidenceStore()]);
  vi.useRealTimers();
  // Retain the golden database and files for independent audit reread.
});

it.each([
  ["whole", "pdf"], ["five-nonconsecutive", "pdf"],
  ["whole", "long-image"], ["five-nonconsecutive", "long-image"],
] as const)("renders actual %s %s from the normally saved 65-event itinerary", async (scope, format) => {
  const dates = scope === "whole" ? null : fiveDates;
  // Independent calendar interval oracle: include a previous-day overnight
  // event on arrival day even though its start date is not selected.
  const selected = plan.events.filter(event => dates === null || dates.some(date => event.date <= date && (event.endDate ?? event.date) >= date));
  const expectedIds = selected.map(event => event.id).sort();
  expect(expectedIds).toHaveLength(scope === "whole" ? 65 : 33);
  expect(expectedIds).toContain("d1-hotel"); expect(expectedIds).toContain("d4-hotel");
  const start = performance.now();
  const summary = await exports.createExport(plan.tripId, { expectedPlanVersion: plan.versionNumber, expectedEditRevision: plan.editRevision, format,
    options: { dates, includeMap: false }, pdfContent: { mode: "complete", includePhotos: false }, imageContent: { includeMap: false, includePhotos: false } });
  const row = await exports.getExportFile(plan.tripId, summary.id);
  await exports.closeExportStore();
  expect(await exports.getExportFile(plan.tripId, summary.id)).toEqual(row);
  const stored = await db.exportFile.findUniqueOrThrow({ where: { id: summary.id } });
  const snapshot = JSON.parse(stored.snapshot);
  expect(snapshot.plan.events).toEqual(plan.events); expect(snapshot.plan.costs).toEqual(plan.costs);
  expect(summary.editRevision).toBe(plan.editRevision); expect(summary.requirementUpToDate).toBe(true);
  const name = `large-${scope}-${format}`, files: unknown[] = [];
  if (format === "pdf") {
    const bytes = exports.getExportPdfBytes(row), file = artifact(`${name}.pdf`);
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    expect(sha(bytes)).toBe(summary.sha256); expect(bytes.length).toBe(summary.pdf?.bytes);
    expect(summary.pdf?.pages).toBeGreaterThan(0); expect(summary.pdf?.pages).toBeLessThanOrEqual(PDF_LIMITS.pages);
    expect([...new Set(summary.pdf!.eventIds)].sort()).toEqual(expectedIds);
    fs.writeFileSync(file, bytes); files.push({ file, bytes: bytes.length, sha256: sha(bytes), pages: summary.pdf!.pages, eventIds: summary.pdf!.eventIds });
  } else {
    expect(sha(row.html)).toBe(summary.sha256);
    expect(summary.parts?.length).toBeGreaterThan(0); expect(summary.parts!.length).toBeLessThanOrEqual(LONG_IMAGE_LIMITS.parts);
    expect([...new Set(summary.parts!.flatMap(part => part.eventIds))].sort()).toEqual(expectedIds);
    const actualDates = [...new Set(summary.parts!.flatMap(part => part.dates))].sort();
    expect(actualDates).toEqual(dates ?? Array.from({ length: 10 }, (_, index) => dateAtDay("2026-11-20", index + 1)));
    for (const metadata of summary.parts!) {
      const part = exports.getExportImagePart(row, metadata.index), file = artifact(`${name}-${String(metadata.index).padStart(2, "0")}.png`);
      const decoded = await sharp(part.bytes).metadata();
      expect(sha(part.bytes)).toBe(metadata.sha256); expect(part.bytes.length).toBe(metadata.bytes);
      expect(decoded.format).toBe("png"); expect(decoded.width).toBe(metadata.width); expect(decoded.height).toBe(metadata.height);
      expect(decoded.width).toBe(LONG_IMAGE_LIMITS.width * LONG_IMAGE_LIMITS.scale);
      expect(decoded.height).toBeGreaterThan(0); expect(decoded.height).toBeLessThanOrEqual(LONG_IMAGE_LIMITS.height * LONG_IMAGE_LIMITS.scale);
      fs.writeFileSync(file, part.bytes); files.push({ ...metadata, file, decoded: { width: decoded.width, height: decoded.height, format: decoded.format } });
    }
  }
  expect((await plans.getPlanVersion(plan.tripId, plan.versionNumber)).events).toEqual(plan.events);
  write(`${name}-record.json`, { source: "actual Chromium PDF/PNG; synthetic normally confirmed, validated and saved itinerary", elapsedMs: performance.now() - start, scope, format, selectedDates: dates, expectedEventIds: expectedIds,
    expectedMarkers: selected.map(event => marker(event.id)), excludedMarkers: plan.events.filter(event => !expectedIds.includes(event.id)).map(event => marker(event.id)), summary, snapshot, files });
}, 180_000);
