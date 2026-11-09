import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { isolatedDatabase } from "./helpers/test-database";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";
import { validatePlan } from "../lib/plan";

let database: ReturnType<typeof isolatedDatabase>, db: PrismaClient;
let trips: typeof import("../lib/trips"), requests: typeof import("../lib/trip-request-service"), plans: typeof import("../lib/plan-service"), exports: typeof import("../lib/export-service");
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime("2026-11-06T04:00:00Z");
  database = isolatedDatabase("m5-history"); db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  trips = await import("../lib/trips"); requests = await import("../lib/trip-request-service"); plans = await import("../lib/plan-service"); exports = await import("../lib/export-service");
});
afterAll(async () => {
  await Promise.all([trips?.closeTripStore(), requests?.closeTripRequestStore(), plans?.closePlanStore(), exports?.closeExportStore(),
    import("../lib/evidence-service").then(m => m.closeEvidenceStore()), db?.$disconnect()]);
  vi.useRealTimers(); // Preserve the external SQLite and exported files for the handoff.
});
describe("M5-17 legacy export is immutable when activity conditions are introduced", () => {
  it("keeps old plan/exports unchanged after actual edit, store close and reopen", async () => {
    const trip = await trips.createTrip({ originalRequest: "M5 合成历史兼容场景" });
    const request = requestFixture(2, { startDate: "2026-11-07", endDate: "2026-11-08" });
    const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1, request });
    await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
    const capture = await plans.getPlanGenerationContext(trip.id, draft.requestRevision), content = planFixture(capture.requestSnapshot);
    const base = await plans.savePlanVersion({ capture, plan: content, validationResults: validatePlan(content, capture.requestSnapshot) });
    const oldPlan = await db.planVersion.findUniqueOrThrow({ where: { id: base.id } });
    const file = await exports.createExport(trip.id, { expectedPlanVersion: base.versionNumber, expectedEditRevision: base.editRevision, format: "plain-text", options: {} });
    const oldFile = await db.exportFile.findUniqueOrThrow({ where: { id: file.id } }), oldBytes = await exports.getExportFile(trip.id, file.id);
    const edited = await plans.savePlanEventEdit({ tripId: trip.id, expectedPlanVersion: base.versionNumber, expectedEditRevision: base.editRevision,
      edit: { eventId: "d2-activity", timeEdit: "preserve", note: "合成具体活动已人工核对环境", locked: false, status: "suggested", remove: false,
        activityConditions: { exposure: "mixed", effort: { version: 1, steps: 12, requiresCableCar: null }, quote: "合成资料：活动有室内参观与露天路段，共12级台阶，索道需求未知。" } } });
    expect(edited.versionNumber).toBe(base.versionNumber + 1);
    await plans.closePlanStore(); await exports.closeExportStore();
    const reread = await plans.getPlanVersion(trip.id, edited.versionNumber);
    expect(reread.events.find(event => event.id === "d2-activity")).toMatchObject({ exposure: "mixed", effort: { steps: 12, requiresCableCar: null } });
    expect((await plans.getPlanVersion(trip.id, base.versionNumber)).events.find(event => event.id === "d2-activity")?.exposure).toBeUndefined();
    expect(await db.planVersion.findUniqueOrThrow({ where: { id: base.id } })).toEqual(oldPlan);
    expect(await db.exportFile.findUniqueOrThrow({ where: { id: file.id } })).toEqual(oldFile);
    expect(await exports.getExportFile(trip.id, file.id)).toEqual(oldBytes);
    const next = await exports.createExport(trip.id, { expectedPlanVersion: edited.versionNumber, expectedEditRevision: edited.editRevision, format: "plain-text", options: {} });
    const nextRaw = await db.exportFile.findUniqueOrThrow({ where: { id: next.id } });
    expect(JSON.parse(nextRaw.snapshot).plan.events.find((event: { id: string }) => event.id === "d2-activity")).toMatchObject({ exposure: "mixed", effort: { steps: 12 } });
    await fs.writeFile(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, "m5-history-export.json"), JSON.stringify({
      source: "synthetic input; real services/SQLite/text exporter; no product UI or external network", database: database.directory,
      oldPlanId: base.id, newPlanId: reread.id, oldExportId: file.id, oldExportSha256: oldBytes.sha256,
      newExportId: next.id, oldPlanRowUnchanged: true, oldExportRowAndBytesUnchanged: true, newSnapshotPreservesConditions: true,
    }, null, 2));
  });
});
