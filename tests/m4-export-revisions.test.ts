import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { isolatedDatabase } from "./helpers/test-database";
import { requestFixture, planFixture } from "./helpers/plan-fixtures";
import { validatePlan } from "../lib/plan";
import * as pdfRenderer from "../lib/pdf-renderer";
import * as imageRenderer from "../lib/long-image-renderer";
import { backupHash } from "../scripts/travel-backup-format.mjs";
import { readTravelBackup, previewRestore, restoreTravelBackup, readInstanceState } from "../scripts/restore-core.mjs";
import { withBudgetTarget } from "../lib/budget-policy";

const NOW = "2026-11-06T04:00:00.000Z";
let database: ReturnType<typeof isolatedDatabase>, db: PrismaClient;
let plans: typeof import("../lib/plan-service"), requests: typeof import("../lib/trip-request-service"), trips: typeof import("../lib/trips"), exports: typeof import("../lib/export-service"), adoption: typeof import("../lib/budget-adoption-service");

beforeAll(async () => {
  database = isolatedDatabase("m4-export-revisions");
  db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  plans = await import("../lib/plan-service"); requests = await import("../lib/trip-request-service");
  trips = await import("../lib/trips"); exports = await import("../lib/export-service");
  adoption = await import("../lib/budget-adoption-service");
});
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
afterAll(async () => {
  await Promise.all([plans?.closePlanStore(), requests?.closeTripRequestStore(), trips?.closeTripStore(), exports?.closeExportStore(), adoption?.closeBudgetAdoptionStore(), db?.$disconnect()]);
  database?.cleanup();
});

async function fixture() {
  const trip = await trips.createTrip({ originalRequest: "M4合成三人长沙两天预算3000元" });
  const request = requestFixture(2, { startDate: "2026-11-20", endDate: "2026-11-21", travelerCount: 3, budgetAmountCents: 300000 });
  const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1, request });
  await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
  const capture = await plans.getPlanGenerationContext(trip.id, draft.requestRevision), plan = planFixture(request);
  return plans.savePlanVersion({ capture, plan, validationResults: validatePlan(plan, request) });
}
async function note(plan: Awaited<ReturnType<typeof fixture>>, value: string) {
  return plans.savePlanEventEdit({ tripId: plan.tripId, expectedPlanVersion: plan.versionNumber, expectedEditRevision: plan.editRevision,
    edit: { eventId: "d2-activity", timeEdit: "preserve", note: value, status: "suggested", locked: false, remove: false } });
}

describe("M4 immutable exports capture content and edit revision", () => {
  it("rejects missing/stale E after a lightweight edit and preserves existing files byte for byte", async () => {
    const first = await fixture();
    const oldFile = await exports.createExport(first.tripId, { expectedPlanVersion: first.versionNumber, expectedEditRevision: 0, format: "plain-text", options: {} });
    const oldBytes = await exports.getExportFile(first.tripId, oldFile.id);
    const edited = await note(first, "M4合成新备注须预约");
    expect(edited.versionNumber).toBe(first.versionNumber); expect(edited.editRevision).toBe(1);
    for (const stale of [{}, { expectedEditRevision: 0 }]) {
      await expect(exports.createExport(first.tripId, { expectedPlanVersion: first.versionNumber, ...stale, format: "plain-text", options: {} })).rejects.toMatchObject({ status: 409 });
    }
    const nextFile = await exports.createExport(first.tripId, { expectedPlanVersion: edited.versionNumber, expectedEditRevision: edited.editRevision, format: "plain-text", options: {} });
    expect(nextFile.editRevision).toBe(1); expect(oldFile.editRevision).toBe(0);
    expect((await exports.getExportFile(first.tripId, nextFile.id)).html).toContain("M4合成新备注须预约");
    expect(await exports.getExportFile(first.tripId, oldFile.id)).toEqual(oldBytes);
    expect(oldBytes.html).not.toContain("M4合成新备注须预约");
    const panel = await exports.getExportPanel(first.tripId, "text");
    expect(panel.plan?.editRevision).toBe(1);
    expect(panel.files.find((file) => file.id === oldFile.id)?.editRevision).toBe(0);
  });

  it.each(["pdf", "long-image"] as const)("keeps the captured E during %s rendering while the same V changes", async (format) => {
    const base = await fixture(), first = await note(base, "渲染前备注");
    const renderer = async () => {
      const edited = await note(first, "渲染期间新备注");
      expect(edited.versionNumber).toBe(first.versionNumber); expect(edited.editRevision).toBe(2);
    };
    if (format === "pdf") vi.spyOn(pdfRenderer, "printPdf").mockImplementation(async (html) => {
      expect(html).toContain("渲染前备注"); await renderer();
      return { schemaVersion: 1, pages: 1, bytes: 0, eventIds: [], base64: "" };
    });
    else vi.spyOn(imageRenderer, "screenshotLongImage").mockImplementation(async (html) => {
      expect(html).toContain("渲染前备注"); await renderer(); return { schemaVersion: 1, parts: [] };
    });
    const file = await exports.createExport(first.tripId, { expectedPlanVersion: first.versionNumber, expectedEditRevision: first.editRevision, format, options: {}, pdfContent: { mode: "simplified", includePhotos: false }, imageContent: { includeMap: false, includePhotos: false } });
    const stored = await db.exportFile.findUniqueOrThrow({ where: { id: file.id } }), snapshot = JSON.parse(stored.snapshot);
    expect(file.editRevision).toBe(1); expect(snapshot.plan.editRevision).toBe(1);
    expect(snapshot.plan.events.find((event: { id: string }) => event.id === "d2-activity").note).toBe("渲染前备注");
    expect((await exports.getExportPanel(first.tripId, format)).plan?.editRevision).toBe(2);
    await exports.closeExportStore();
    expect(await db.exportFile.findUniqueOrThrow({ where: { id: file.id } })).toEqual(stored);
  });

  it("restores identical V/E under a new generation and keeps the restored raw history anchored", async () => {
    const base = await fixture(), edited = await note(base, "恢复前轻量备注");
    const filename = path.join(database.directory, "data", "serendipity.db");
    const backup = readTravelBackup(filename), generation = readInstanceState(filename).dataGeneration;
    const before = await plans.getPlanVersion(base.tripId, base.versionNumber, 0);
    const capture = await plans.getPlanGenerationContext(base.tripId, base.requestRevision);
    const file = await exports.createExport(base.tripId, { expectedPlanVersion: edited.versionNumber, expectedEditRevision: edited.editRevision, format: "plain-text", options: {} });
    const bytes = await exports.getExportFile(base.tripId, file.id);
    await restoreTravelBackup(filename, backup, previewRestore(filename, backup));
    const current = await plans.getPlanVersion(base.tripId, base.versionNumber);
    expect(current.editRevision).toBe(edited.editRevision); expect(current.events).toEqual(edited.events);
    expect((await plans.getPlanVersion(base.tripId, base.versionNumber, 0)).events).toEqual(before.events);
    expect(readInstanceState(filename).dataGeneration).not.toBe(generation);
    expect(backupHash(readTravelBackup(filename))).toBe(backupHash(backup));
    await expect(plans.savePlanVersion({ capture, plan: planFixture(capture.requestSnapshot), validationResults: validatePlan(planFixture(capture.requestSnapshot), capture.requestSnapshot) })).rejects.toMatchObject({ code: "DATA_CHANGED" });
    fs.writeFileSync(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, "m4-export-revision-restore-trace.json"), JSON.stringify({
      source: "synthetic fixed Beijing 2026-11-06 12:00", base: { id: base.id, version: base.versionNumber, editRevision: base.editRevision },
      edited: { id: edited.id, version: edited.versionNumber, editRevision: edited.editRevision },
      export: { id: file.id, editRevision: file.editRevision, sha256: createHash("sha256").update(bytes.html).digest("hex") },
      restored: { id: current.id, version: current.versionNumber, editRevision: current.editRevision },
      generationChanged: readInstanceState(filename).dataGeneration !== generation, backupHash: backupHash(backup), historyUnchanged: true,
    }, null, 2));
  });

  it("traces old content → lightweight edit → budget adoption → immutable export → complete restore", async () => {
    const base = await fixture();
    const cost = base.costs.find((item) => item.category === "meal")!;
    const paid = await plans.savePlanCostEdit({ tripId: base.tripId, expectedPlanVersion: base.versionNumber, expectedEditRevision: base.editRevision,
      edit: { costId: cost.id, unit: "per_person", unitAmountCents: 3000, unitAmountMaxCents: null, quantity: null, paymentStatus: "paid" } });
    const oldRow = await db.planVersion.findUniqueOrThrow({ where: { id: paid.id } });
    const oldExport = await exports.createExport(base.tripId, { expectedPlanVersion: paid.versionNumber, expectedEditRevision: paid.editRevision, format: "plain-text", options: {} });
    const oldBytes = await exports.getExportFile(base.tripId, oldExport.id);
    const edited = await note(paid, "M4合成预算采纳前备注");
    const updatedRequest = withBudgetTarget(edited.requestSnapshot, 400000, "total");
    const draft = await requests.saveRequestDraft(base.tripId, { expectedRequestRevision: edited.requestRevision, request: updatedRequest });
    await requests.confirmRequest(base.tripId, { expectedRequestRevision: draft.requestRevision });
    const preview = await adoption.previewBudgetAdoption(base.tripId, edited.versionNumber, edited.editRevision);
    expect(preview.canApply).toBe(true);
    const adopted = await adoption.adoptBudget(base.tripId, preview.capture);
    expect(adopted.versionNumber).toBe(edited.versionNumber + 1); expect(adopted.editRevision).toBe(0);
    expect(adopted.events).toEqual(edited.events); expect(adopted.costs).toEqual(edited.costs);
    expect(adopted.tickets).toEqual(edited.tickets); expect(adopted.routeLegs).toEqual(edited.routeLegs);
    expect(adopted.requestSnapshot.budgetPolicy?.target?.amountCents).toBe(400000);
    expect((await plans.getPlanVersion(base.tripId, paid.versionNumber)).requestSnapshot.budgetAmountCents).toBe(300000);
    expect((await plans.getPlanVersion(base.tripId, paid.versionNumber)).events).toEqual(paid.events);
    expect((await plans.getPlanVersion(base.tripId, paid.versionNumber, edited.editRevision)).events).toEqual(edited.events);
    expect(await exports.getExportFile(base.tripId, oldExport.id)).toEqual(oldBytes);
    const newExport = await exports.createExport(base.tripId, { expectedPlanVersion: adopted.versionNumber, expectedEditRevision: 0, format: "plain-text", options: {} });
    const newBytes = await exports.getExportFile(base.tripId, newExport.id);
    const filename = path.join(database.directory, "data", "serendipity.db"), backup = readTravelBackup(filename);
    await restoreTravelBackup(filename, backup, previewRestore(filename, backup));
    const restored = await plans.getPlanVersion(base.tripId, adopted.versionNumber);
    expect(restored.events).toEqual(adopted.events); expect(restored.costs).toEqual(adopted.costs);
    expect((await plans.getPlanVersion(base.tripId, paid.versionNumber, edited.editRevision)).events).toEqual(edited.events);
    const restoredOldRow = await db.planVersion.findUniqueOrThrow({ where: { id: paid.id } });
    for (const field of ["events", "costs", "tickets", "requestSnapshot"] as const) expect(restoredOldRow[field]).toBe(oldRow[field]);
    fs.writeFileSync(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, "m4-complete-state-trace.json"), JSON.stringify({
      source: "synthetic fixed Beijing 2026-11-06 12:00; no model/network", base: { id: paid.id, version: paid.versionNumber, editRevision: paid.editRevision, target: paid.requestSnapshot.budgetAmountCents },
      edited: { id: edited.id, version: edited.versionNumber, editRevision: edited.editRevision },
      adopted: { id: adopted.id, version: adopted.versionNumber, editRevision: adopted.editRevision, requestRevision: adopted.requestRevision, policy: adopted.requestSnapshot.budgetPolicy },
      exports: [{ ...oldExport, sha256: oldBytes.sha256 }, { ...newExport, sha256: newBytes.sha256 }],
      backupHash: backupHash(backup), restoredHash: backupHash(readTravelBackup(filename)), restored: { id: restored.id, version: restored.versionNumber, editRevision: restored.editRevision },
      preservedPaidCost: restored.costs.find((item) => item.id === cost.id), historicalRawFieldsUnchanged: true,
    }, null, 2));
  });
});
