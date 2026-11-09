import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseTravelBackup, backupHash, fileHash } from "../scripts/travel-backup-format.mjs";
import { canonicalRevisionJson, revisionSnapshotFingerprint } from "../scripts/plan-revision-integrity.mjs";
import { requestFixture, planFixture } from "./helpers/plan-fixtures";
import { derivePlanCosts } from "../lib/budget";
import { validatePlan } from "../lib/plan";
import { validateTravelBackup } from "../lib/backup-validation";
import { isolatedDatabase } from "./helpers/test-database";
import { previewRestore, readInstanceState, readTravelBackup, restoreTravelBackup, resumeInterruptedRestore } from "../scripts/restore-core.mjs";

const NOW = "2026-11-06T04:00:00.000Z";
const legacyTables = ["Trip", "TripRequest", "PlanVersion", "EvidenceFact", "ChecklistState", "ExecutionState", "AdvisoryState"];
const emptyBackup = (version: 1 | 2) => ({
  format: "serendipity-travel", version, createdAt: NOW,
  tables: Object.fromEntries([...legacyTables, ...(version === 2 ? ["PlanEditRevision"] : [])].map((name) => [name, []])),
});

function richBackup() {
  const request = requestFixture(2, { startDate: "2026-11-20", endDate: "2026-11-21", travelerCount: 3 });
  const plan = planFixture(request), costs = derivePlanCosts(plan.events);
  costs[0] = { ...costs[0], certainty: "user_confirmed", paymentStatus: "paid", source: "user_confirmed" };
  const base = { schemaVersion: 1 as const, contentVersionId: "content-1", requestRevision: 1,
    ...plan, costs, places: [], routeLegs: [], tickets: [], validationResults: validatePlan(plan, request, costs) };
  const first = structuredClone(base);
  first.events.find((event) => event.id === "d2-activity")!.note = "合成备注：须预约";
  const second = structuredClone(first);
  second.events.find((event) => event.id === "d2-activity")!.locked = true;
  const row = (revision: number, before: typeof base, after: typeof base) => ({
    id: `revision-${revision}`, planVersionId: base.contentVersionId, revision, schemaVersion: 1 as const,
    operation: revision === 1 ? "note" : "lock", requestIdentity: `synthetic-${revision}`,
    beforeSnapshot: canonicalRevisionJson(before), snapshot: canonicalRevisionJson(after),
    beforeFingerprint: revisionSnapshotFingerprint(before), afterFingerprint: revisionSnapshotFingerprint(after), createdAt: Date.parse(NOW),
  });
  return { format: "serendipity-travel", version: 2, createdAt: NOW, tables: {
    Trip: [{ id: "trip-1", title: "M4合成备份", originalRequest: "三人长沙两天", status: "planned", currentPlanVersionId: "content-1", createdAt: Date.parse(NOW), updatedAt: Date.parse(NOW) }],
    TripRequest: [{ id: "request-1", tripId: "trip-1", originalRequest: "三人长沙两天", requestRevision: 1, extractedRequest: JSON.stringify(request), confirmedRequest: JSON.stringify(request), fieldSources: null, defaultAssumptions: null, pendingQuestions: null, confirmedRevision: 1, confirmedAt: Date.parse(NOW), createdAt: Date.parse(NOW), updatedAt: Date.parse(NOW) }],
    PlanVersion: [{ id: "content-1", tripId: "trip-1", versionNumber: 1, requestRevision: 1, requestSnapshot: JSON.stringify(request),
      events: JSON.stringify(base.events), costs: JSON.stringify(base.costs), places: "[]", routeLegs: "[]", tickets: "[]", pendingItems: JSON.stringify(base.pendingItems), validationResults: JSON.stringify(base.validationResults), requirementUpToDate: 1, createdAt: Date.parse(NOW), updatedAt: Date.parse(NOW) }],
    PlanEditRevision: [row(1, base, first), row(2, first, second)],
    EvidenceFact: [], ChecklistState: [], ExecutionState: [], AdvisoryState: [],
  } };
}

function evidenceHistoryBackup() {
  const backup = richBackup();
  const fact = { id: "fact-1", tripId: "trip-1", planVersionId: "content-1", targetType: "event", targetId: "d2-activity", targetSignature: JSON.stringify({ id: "d2-activity", requirement: "required" }), editRevision: 0, evidenceRevision: 0,
    field: "reservation", status: "verified", evaluationVersion: 1, sourceTitle: "合成预约说明", sourceUrl: "https://example.invalid/reservation", sourcePublisher: "合成机构",
    sourcePublishedAt: null, sourceDateStatus: "date_unknown", extractedValue: "required", searchProvider: "synthetic", searchQuery: "预约", retrievedAt: Date.parse(NOW),
    applicableFrom: null, applicableUntil: null, lastRefreshAt: null, lastRefreshStatus: null, lastRefreshError: null, contentQuote: "合成资料必须预约", conflictReason: null,
    createdAt: Date.parse(NOW), updatedAt: Date.parse(NOW) };
  return { ...backup, tables: { ...backup.tables, EvidenceFact: [fact, { ...fact, id: "fact-2", editRevision: 1, evidenceRevision: 1, sourceTitle: "合成刷新来源", contentQuote: "刷新后仍须预约" }] } };
}

afterEach(() => vi.useRealTimers());

describe("M4 revision backup format and compatibility", () => {
  it("accepts explicit format 2 with all eight tables", () => {
    const parsed = parseTravelBackup(emptyBackup(2));
    expect(parsed.version).toBe(2);
    expect(parsed.tables).toHaveProperty("PlanEditRevision", []);
  });

  it("preserves legacy seven-table bytes and hashes without inventing operations", () => {
    const original = emptyBackup(1);
    const parsed = parseTravelBackup(original);
    expect(parsed).toEqual(original);
    expect(parsed.tables).not.toHaveProperty("PlanEditRevision");
    expect(backupHash(parsed)).toBe(createHash("sha256").update(JSON.stringify(original.tables)).digest("hex"));
  });

  it("does not silently drop a missing format 2 revision table or accept logs under format 1", () => {
    expect(() => parseTravelBackup({ ...emptyBackup(1), version: 2 })).toThrow();
    expect(() => parseTravelBackup({ ...emptyBackup(2), version: 1 })).toThrow();
  });

  it("preserves current revision snapshots, historical anchors and all financial fields", () => {
    const original = richBackup();
    const parsed = validateTravelBackup(JSON.stringify(original));
    expect(parsed.tables.PlanEditRevision).toEqual(original.tables.PlanEditRevision);
    expect(parsed.tables.PlanVersion).toEqual(original.tables.PlanVersion);
    const last = JSON.parse(parsed.tables.PlanEditRevision![1].snapshot);
    expect(last.events.find((event: { id: string }) => event.id === "d2-activity")).toMatchObject({ locked: true, note: "合成备注：须预约" });
    expect(JSON.parse(parsed.tables.PlanVersion[0].events).find((event: { id: string }) => event.id === "d2-activity")).toMatchObject({ locked: false, note: null });
    expect(last.costs).toEqual(JSON.parse(original.tables.PlanVersion[0].costs));
    expect(backupHash(parsed)).toBe(backupHash(parseTravelBackup(JSON.stringify(parsed))));
  });

  it.each(["missing-parent", "gap", "duplicate", "wrong-hash", "broken-link", "wrong-anchor", "mutable-cost", "unknown-schema"])("rejects %s revisions before restore", (kind) => {
    const backup = richBackup();
    const row = backup.tables.PlanEditRevision[1];
    if (kind === "missing-parent") row.planVersionId = "missing";
    if (kind === "gap") row.revision = 3;
    if (kind === "duplicate") row.revision = 1;
    if (kind === "wrong-hash") row.afterFingerprint = "0".repeat(64);
    if (kind === "unknown-schema") Object.assign(row, { schemaVersion: 2 });
    if (kind === "broken-link") {
      const before = JSON.parse(row.beforeSnapshot); before.events[0].note = "未承接前一操作";
      row.beforeSnapshot = canonicalRevisionJson(before); row.beforeFingerprint = revisionSnapshotFingerprint(before);
    }
    if (kind === "wrong-anchor" || kind === "mutable-cost") {
      const after = JSON.parse(row.snapshot);
      if (kind === "wrong-anchor") after.contentVersionId = "another-content";
      else after.costs[0].unitAmountCents += 1;
      row.snapshot = canonicalRevisionJson(after); row.afterFingerprint = revisionSnapshotFingerprint(after);
    }
    expect(() => validateTravelBackup(backup)).toThrow();
  });

  it("rejects malformed business snapshots even if their hashes are recomputed", () => {
    const backup = richBackup();
    const row = backup.tables.PlanEditRevision[1];
    for (const field of ["snapshot", "beforeSnapshot"] as const) {
      const content = JSON.parse(row[field]); content.events[0].startTime = "25:99";
      row[field] = canonicalRevisionJson(content);
      row[field === "snapshot" ? "afterFingerprint" : "beforeFingerprint"] = revisionSnapshotFingerprint(content);
    }
    expect(() => validateTravelBackup(backup)).toThrow();
  });

  it("rejects a forged chain origin even if both entries and every hash agree", () => {
    const backup = richBackup();
    for (const row of backup.tables.PlanEditRevision) for (const field of ["snapshot", "beforeSnapshot"] as const) {
      const content = JSON.parse(row[field]); content.costs[0].unitAmountCents += 100;
      row[field] = canonicalRevisionJson(content);
      row[field === "snapshot" ? "afterFingerprint" : "beforeFingerprint"] = revisionSnapshotFingerprint(content);
    }
    expect(() => validateTravelBackup(backup)).toThrow(/起点/);
  });

  it("restores the complete revision chain to isolated SQLite and changes the instance generation", async () => {
    const target = isolatedDatabase("m4-revision-restore");
    const filename = path.join(target.directory, "data", "serendipity.db");
    const original = validateTravelBackup(richBackup()), generation = readInstanceState(filename).dataGeneration;
    const db = new DatabaseSync(filename);
    try {
      await restoreTravelBackup(filename, original, previewRestore(filename, original));
      const restored = validateTravelBackup(readTravelBackup(filename));
      expect(restored.version).toBe(2);
      expect(restored.tables.PlanEditRevision).toEqual(original.tables.PlanEditRevision);
      expect(backupHash(restored)).toBe(backupHash(original));
      expect(readInstanceState(filename).dataGeneration).not.toBe(generation);
      expect(db.prepare('SELECT COUNT(*) AS count FROM "PlanVersion"').get()?.count).toBe(1);
      expect(db.prepare('SELECT COUNT(*) AS count FROM "PlanEditRevision"').get()?.count).toBe(2);
      expect(db.prepare('SELECT currentPlanVersionId FROM "Trip"').get()?.currentPlanVersionId).toBe("content-1");
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      fs.writeFileSync(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, "m4-revision-restore.json"), JSON.stringify({
        source: "synthetic fixed Beijing 2026-11-06 12:00", beforeGeneration: generation, afterGeneration: readInstanceState(filename).dataGeneration,
        sourceHash: backupHash(original), restoredHash: backupHash(restored), tables: restored.tables,
      }, null, 2));
    } finally { db.close(); target.cleanup(); }
  });

  it("imports legacy seven-table data as revision zero and keeps old technical backups readable", async () => {
    const target = isolatedDatabase("m4-legacy-restore");
    const filename = path.join(target.directory, "data", "serendipity.db");
    const original = richBackup();
    const { PlanEditRevision: _revisions, ...tables } = original.tables;
    const legacy = validateTravelBackup({ ...original, version: 1, tables });
    try {
      await restoreTravelBackup(filename, validateTravelBackup(original), previewRestore(filename, original));
      await restoreTravelBackup(filename, legacy, previewRestore(filename, legacy));
      const restored = validateTravelBackup(readTravelBackup(filename));
      expect(restored.tables.PlanEditRevision).toEqual([]);
      expect(restored.tables.PlanVersion).toEqual(legacy.tables.PlanVersion);
      const db = new DatabaseSync(filename);
      try { db.exec('DROP TABLE "PlanEditRevision"; DROP INDEX "EvidenceFact_planVersionId_targetType_targetId_field_evidenceRevision_key"; ALTER TABLE "EvidenceFact" DROP COLUMN "targetSignature"; ALTER TABLE "EvidenceFact" DROP COLUMN "editRevision"; ALTER TABLE "EvidenceFact" DROP COLUMN "evidenceRevision"; CREATE UNIQUE INDEX "EvidenceFact_planVersionId_targetType_targetId_field_key" ON "EvidenceFact"("planVersionId", "targetType", "targetId", "field");'); } finally { db.close(); }
      const technical = validateTravelBackup(readTravelBackup(filename));
      expect(technical.version).toBe(1);
      expect(technical.tables).not.toHaveProperty("PlanEditRevision");
      expect(backupHash(technical)).toBe(backupHash(legacy));
    } finally { target.cleanup(); }
  });

  it("rolls back a failed replacement without losing the current revisions", async () => {
    const target = isolatedDatabase("m4-revision-rollback");
    const filename = path.join(target.directory, "data", "serendipity.db");
    const original = validateTravelBackup(richBackup());
    try {
      await restoreTravelBackup(filename, original, previewRestore(filename, original));
      const before = readInstanceState(filename).dataGeneration;
      const replacement = structuredClone(original); replacement.tables.Trip[0].title = "不同恢复标题";
      await expect(restoreTravelBackup(filename, replacement, previewRestore(filename, replacement), {
        afterReplace() { throw new Error("synthetic failure after replace"); },
      })).rejects.toThrow(/保护|回退/);
      const after = readTravelBackup(filename);
      expect(backupHash(after)).toBe(backupHash(original));
      expect(after.tables.PlanEditRevision).toEqual(original.tables.PlanEditRevision);
      expect(readInstanceState(filename)).toMatchObject({ activeRestoreId: null });
      expect(readInstanceState(filename).dataGeneration).not.toBe(before);
    } finally { target.cleanup(); }
  });

  it("resumes a pre-migration format 1 safety copy with its original seven-table hash", async () => {
    const target = isolatedDatabase("m4-legacy-safety-resume");
    const filename = path.join(target.directory, "data", "serendipity.db");
    const source = richBackup();
    const { PlanEditRevision: _revisions, ...tables } = source.tables;
    const legacy = validateTravelBackup({ ...source, version: 1, tables });
    const db = new DatabaseSync(filename);
    try {
      await restoreTravelBackup(filename, legacy, previewRestore(filename, legacy));
      const generation = readInstanceState(filename).dataGeneration;
      await expect(restoreTravelBackup(filename, legacy, previewRestore(filename, legacy), {
        afterSafety() { throw new Error("synthetic interruption"); },
        beforeProtection() { throw new Error("synthetic deferred protection"); },
      })).rejects.toThrow(/继续暂停/);
      const operationId = readInstanceState(filename).activeRestoreId;
      const op = db.prepare('SELECT safetyPath FROM "RestoreOperation" WHERE id = ?').get(operationId!);
      const text = JSON.stringify(legacy);
      fs.writeFileSync(String(op!.safetyPath), text);
      db.prepare('UPDATE "RestoreOperation" SET baselineHash = ?, safetyHash = ? WHERE id = ?').run(backupHash(legacy), fileHash(text), operationId!);
      db.prepare('UPDATE "Trip" SET title = ? WHERE id = ?').run("合成损坏值", "trip-1");
      resumeInterruptedRestore(filename);
      const restored = readTravelBackup(filename);
      expect(restored.tables.Trip).toEqual(legacy.tables.Trip);
      expect(restored.tables.PlanEditRevision).toEqual([]);
      expect(readInstanceState(filename).activeRestoreId).toBeNull();
      expect(readInstanceState(filename).dataGeneration).not.toBe(generation);
    } finally { db.close(); target.cleanup(); }
  });

  it.each(["missing-edit-anchor", "evidence-gap", "duplicate-evidence-revision", "backwards-edit-anchor"])("rejects %s in evidence history before restore", (kind) => {
    const backup = evidenceHistoryBackup();
    const [first, second] = backup.tables.EvidenceFact;
    if (kind === "missing-edit-anchor") second.editRevision = 3;
    if (kind === "evidence-gap") second.evidenceRevision = 2;
    if (kind === "duplicate-evidence-revision") second.evidenceRevision = 0;
    if (kind === "backwards-edit-anchor") { first.editRevision = 2; second.editRevision = 1; }
    expect(() => validateTravelBackup(backup)).toThrow();
  });

  it("hashes and restores the full evidence history while defaulting legacy anchors to zero", async () => {
    const target = isolatedDatabase("m4-evidence-signature-backup");
    const filename = path.join(target.directory, "data", "serendipity.db");
    const backup = evidenceHistoryBackup();
    const [fact] = backup.tables.EvidenceFact;
    const current = validateTravelBackup(backup);
    try {
      await restoreTravelBackup(filename, current, previewRestore(filename, current));
      expect(readTravelBackup(filename).tables.EvidenceFact).toEqual(current.tables.EvidenceFact);
      expect(backupHash(readTravelBackup(filename))).toBe(backupHash(current));
      fs.writeFileSync(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, "m4-evidence-history-restore.json"), JSON.stringify({
        source: "synthetic evidence E0 then E1", sourceHash: backupHash(current), restoredHash: backupHash(readTravelBackup(filename)),
        evidenceHistory: readTravelBackup(filename).tables.EvidenceFact,
      }, null, 2));
      const altered = structuredClone(current); altered.tables.EvidenceFact[0].targetSignature = "another";
      expect(backupHash(altered)).not.toBe(backupHash(current));
      for (const field of ["editRevision", "evidenceRevision"] as const) {
        const changed = structuredClone(current); changed.tables.EvidenceFact[1][field] = 2;
        expect(backupHash(changed)).not.toBe(backupHash(current));
      }
      const { targetSignature: _signature, editRevision: _edit, evidenceRevision: _evidence, ...legacyFact } = fact;
      const { PlanEditRevision: _revisions, ...legacyTables } = backup.tables;
      const legacy = validateTravelBackup({ ...backup, version: 1, tables: { ...legacyTables, EvidenceFact: [legacyFact] } });
      expect(legacy.tables.EvidenceFact[0]).not.toHaveProperty("targetSignature");
      await restoreTravelBackup(filename, legacy, previewRestore(filename, legacy));
      expect(readTravelBackup(filename).tables.EvidenceFact[0]).toMatchObject({ targetSignature: null, editRevision: 0, evidenceRevision: 0 });
    } finally { target.cleanup(); }
  });

  it("migrates a populated legacy evidence table without changing any old trace fields", async () => {
    const target = isolatedDatabase("m4-evidence-existing-migration");
    const filename = path.join(target.directory, "data", "serendipity.db");
    const backup = evidenceHistoryBackup();
    const { targetSignature: _signature, editRevision: _edit, evidenceRevision: _evidence, ...legacyFact } = backup.tables.EvidenceFact[0];
    const { PlanEditRevision: _revisions, ...tables } = backup.tables;
    const legacy = validateTravelBackup({ ...backup, version: 1, tables: { ...tables, EvidenceFact: [legacyFact] } });
    try {
      await restoreTravelBackup(filename, legacy, previewRestore(filename, legacy));
      const db = new DatabaseSync(filename);
      try {
        db.exec('DROP TABLE "PlanEditRevision"; DROP INDEX "EvidenceFact_planVersionId_targetType_targetId_field_evidenceRevision_key"; ALTER TABLE "EvidenceFact" DROP COLUMN "targetSignature"; ALTER TABLE "EvidenceFact" DROP COLUMN "editRevision"; ALTER TABLE "EvidenceFact" DROP COLUMN "evidenceRevision"; CREATE UNIQUE INDEX "EvidenceFact_planVersionId_targetType_targetId_field_key" ON "EvidenceFact"("planVersionId", "targetType", "targetId", "field");');
        expect(backupHash(readTravelBackup(filename))).toBe(backupHash(legacy));
        db.exec(fs.readFileSync(path.join(process.cwd(), "prisma", "migrations", "20261106090000_add_plan_edit_revision", "migration.sql"), "utf8"));
        const migrated = readTravelBackup(filename);
        expect(migrated.tables.PlanVersion).toEqual(legacy.tables.PlanVersion);
        expect(migrated.tables.PlanEditRevision).toEqual([]);
        expect(migrated.tables.EvidenceFact).toEqual([{ ...legacyFact, targetSignature: null, editRevision: 0, evidenceRevision: 0 }]);
        expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      } finally { db.close(); }
    } finally { target.cleanup(); }
  });
});
