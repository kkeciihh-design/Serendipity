import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isolatedDatabase } from "./helpers/test-database";
import { requestFixture, planFixture } from "./helpers/plan-fixtures";
import { derivePlanCosts } from "../lib/budget";
import { collectEvidence } from "../lib/evidence-source";
import { parseEvidenceTrace, reusableOfficialHost } from "../lib/evidence-trace";
import { validateTravelBackup } from "../lib/backup-validation";
import { backupHash } from "../scripts/travel-backup-format.mjs";
import { readTravelBackup, previewRestore, restoreTravelBackup } from "../scripts/restore-core.mjs";

let database: ReturnType<typeof isolatedDatabase>, prisma: PrismaClient;
let service: typeof import("../lib/evidence-service"), settings: typeof import("../lib/settings");
const now = "2026-11-06T04:00:00.000Z";
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date(now));
  database = isolatedDatabase("m5-evidence-service");
  prisma = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  service = await import("../lib/evidence-service"); settings = await import("../lib/settings");
  const config = { provider: "duckduckgo" as const, language: "zh-CN" as const };
  await settings.saveSearchConfiguration(config, settings.createSearchTestToken(config));
});
afterAll(async () => { await Promise.all([prisma?.$disconnect(), service?.closeEvidenceStore(), settings?.closeSettingsStore()]); database?.cleanup(); vi.useRealTimers(); });

async function seed() {
  const request = requestFixture(2, { startDate: "2026-11-07", endDate: "2026-11-08" });
  const plan = planFixture(request), event = plan.events.find((item) => item.id === "d1-activity")!;
  Object.assign(event, { title: "合成陶艺馆", locationName: "合成陶艺馆", startTime: "10:00", endTime: "12:00", note: "无需预约。" });
  const trip = await prisma.trip.create({ data: { title: "M5 合成来源保存", originalRequest: "合成来源固定北京时间", status: "planned" } });
  await prisma.tripRequest.create({ data: { tripId: trip.id, originalRequest: trip.originalRequest, requestRevision: 1, extractedRequest: JSON.stringify(request), confirmedRequest: JSON.stringify(request), confirmedRevision: 1, confirmedAt: new Date(now) } });
  const row = await prisma.planVersion.create({ data: { tripId: trip.id, versionNumber: 1, requestRevision: 1,
    requestSnapshot: JSON.stringify(request), events: JSON.stringify(plan.events), costs: JSON.stringify(derivePlanCosts(plan.events)),
    pendingItems: JSON.stringify(plan.pendingItems), validationResults: JSON.stringify({ status: "valid", errors: [], warnings: [] }) } });
  await prisma.trip.update({ where: { id: trip.id }, data: { currentPlanVersionId: row.id } });
  return { trip, row, event, input: { tripId: trip.id, expectedPlanVersion: 1, expectedEditRevision: 0, eventId: event.id, field: "opening_hours", query: "合成陶艺馆开放时间", officialHost: "audit.example.org" } };
}
const syntheticCollector: typeof collectEvidence = (input) => collectEvidence({ ...input,
  lookupImpl: async () => [{ address: "93.184.216.34", family: 4 }],
  fetchImpl: async (url) => new Response(url.startsWith("https://html.duckduckgo.com/")
    ? ["old", "current"].map((name) => `<a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(`https://audit.example.org/${name}`)}">合成陶艺馆</a>`).join("")
    : `<title>合成陶艺馆</title><p>本页信息适用日期：${url.endsWith("/old") ? "2024年11月1日至2024年11月30日" : "2026年11月1日至2026年11月30日"}</p><p>开放时间：每日 上午九点至下午五点</p><p>最晚入场：下午四点</p><p>无需预约。</p>`,
    { headers: { "content-type": "text/html" } }),
});

describe("M5 real source service with synthetic pages and isolated SQLite", () => {
  it("persists full candidate/raw mapping/domain choice, reopens, and leaves previous evidence and plan bytes unchanged", async () => {
    const fixture = await seed();
    const first = await service.verifyEvidenceFact(fixture.input, { collectEvidence: syntheticCollector });
    expect(first).toMatchObject({ status: "verified", evaluationVersion: 2, extractedValue: "09:00–17:00" });
    expect(first.sourceTrace?.candidates.map((candidate) => candidate.applicability)).toEqual(["current", "historical"]);
    expect(first.sourceTrace?.candidates[0].originalText).toContain("上午九点至下午五点");
    const oldRow = await prisma.evidenceFact.findUniqueOrThrow({ where: { id: first.id } });
    expect(reusableOfficialHost(first.sourceTrace, fixture.trip.id, fixture.event)).toBe("audit.example.org");
    expect(reusableOfficialHost(first.sourceTrace, "different-trip", fixture.event)).toBeNull();
    expect(reusableOfficialHost(first.sourceTrace, fixture.trip.id, { ...fixture.event, id: "same-name-new-object" })).toBeNull();
    expect(reusableOfficialHost(first.sourceTrace, fixture.trip.id, { ...fixture.event, placeId: "changed-place" })).toBeNull();
    const second = await service.verifyEvidenceFact(fixture.input, { collectEvidence: syntheticCollector });
    expect(second.status).toBe("verified"); expect(second.id).not.toBe(first.id);
    expect(second.sourceTrace?.previousEvidenceId).toBe(first.id);
    expect(await prisma.evidenceFact.findUniqueOrThrow({ where: { id: first.id } })).toEqual(oldRow);
    await service.closeEvidenceStore();
    expect((await service.listEvidenceFacts(fixture.trip.id, [fixture.row.id]))[0]).toEqual(second);
    expect(await prisma.planVersion.findUniqueOrThrow({ where: { id: fixture.row.id } })).toEqual(fixture.row);
    fs.writeFileSync(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, "m5-evidence-state.json"), JSON.stringify({ source: "synthetic pages; actual service + SQLite; fixed Beijing 2026-11-06 12:00", first, second, previousUnchanged: true, planUnchanged: true }, null, 2));
  });
  it("does not reuse legacy publisher and preserves completed proof during a failed refresh", async () => {
    const fixture = await seed();
    expect(reusableOfficialHost(null, fixture.trip.id, fixture.event)).toBeNull();
    const first = await service.verifyEvidenceFact(fixture.input, { collectEvidence: syntheticCollector });
    const oldRow = await prisma.evidenceFact.findUniqueOrThrow({ where: { id: first.id } });
    const failed = await service.verifyEvidenceFact({ ...fixture.input, officialHost: "other.example.org" }, { collectEvidence: async () => { throw new Error("synthetic timeout"); } });
    expect(failed).toMatchObject({ status: "verified", effectiveStatus: "stale", lastRefreshStatus: "failed", extractedValue: first.extractedValue });
    expect(reusableOfficialHost(failed.sourceTrace, fixture.trip.id, fixture.event)).toBe("other.example.org");
    expect(await prisma.evidenceFact.findUniqueOrThrow({ where: { id: first.id } })).toEqual(oldRow);
  });
  it("compares canonical hours across evaluation versions without rewriting the old row or accepting request-supplied authority", async () => {
    const fixture = await seed();
    const first = await service.verifyEvidenceFact(fixture.input, { collectEvidence: syntheticCollector });
    await prisma.evidenceFact.update({ where: { id: first.id }, data: { extractedValue: "9:00—17:00", evaluationVersion: 1, sourceTrace: null } });
    const legacyRow = await prisma.evidenceFact.findUniqueOrThrow({ where: { id: first.id } });
    expect((await service.listEvidenceFacts(fixture.trip.id))[0].effectiveStatus).toBe("stale");
    const refreshed = await service.verifyEvidenceFact({ ...fixture.input, status: "verified", sourceTrace: { version: 1, selectedDomain: { host: "evil.example.org", kind: "verified" } } }, { collectEvidence: syntheticCollector });
    expect(refreshed).toMatchObject({ status: "verified", evaluationVersion: 2, extractedValue: "09:00–17:00" });
    expect(refreshed.sourceTrace?.selectedDomain).toMatchObject({ host: "audit.example.org", kind: "user_selected" });
    expect(await prisma.evidenceFact.findUniqueOrThrow({ where: { id: first.id } })).toEqual(legacyRow);
  });
  it("round-trips new traces and preserves old format-2 hashes without manufacturing a domain choice", async () => {
    const fixture = await seed();
    await service.verifyEvidenceFact(fixture.input, { collectEvidence: syntheticCollector });
    const filename = path.join(database.directory, "data", "serendipity.db");
    const backup = validateTravelBackup(readTravelBackup(filename));
    const priorDirectory = process.env.SERENDIPITY_DATA_DIR, priorUrl = process.env.DATABASE_URL;
    const other = isolatedDatabase("m5-evidence-restore");
    process.env.SERENDIPITY_DATA_DIR = priorDirectory; process.env.DATABASE_URL = priorUrl;
    const otherFile = path.join(other.directory, "data", "serendipity.db");
    try {
      await restoreTravelBackup(otherFile, backup, previewRestore(otherFile, backup));
      expect(backupHash(readTravelBackup(otherFile))).toBe(backupHash(backup));
      const legacy = structuredClone(backup);
      for (const fact of legacy.tables.EvidenceFact) delete fact.sourceTrace;
      const oldHash = backupHash(legacy);
      expect(backupHash(validateTravelBackup(legacy))).toBe(oldHash);
      await restoreTravelBackup(otherFile, legacy, previewRestore(otherFile, legacy));
      expect(backupHash(readTravelBackup(otherFile))).toBe(oldHash);
      expect(readTravelBackup(otherFile).tables.EvidenceFact.every((fact) => fact.sourceTrace == null)).toBe(true);
      const db = new DatabaseSync(otherFile);
      try {
        db.exec('ALTER TABLE "EvidenceFact" DROP COLUMN "sourceTrace"');
        const before = db.prepare('SELECT * FROM "EvidenceFact" ORDER BY id').all();
        db.exec(fs.readFileSync(path.join(process.cwd(), "prisma/migrations/20261106120000_add_evidence_source_trace/migration.sql"), "utf8"));
        const after = db.prepare('SELECT * FROM "EvidenceFact" ORDER BY id').all().map(({ sourceTrace: _trace, ...fact }) => fact);
        expect(after).toEqual(before);
      } finally { db.close(); }
    } finally { other.cleanup(); }
  });
  it("rejects invented trace schema, quote spans or normalization mappings", async () => {
    const fixture = await seed(), fact = await service.verifyEvidenceFact(fixture.input, { collectEvidence: syntheticCollector });
    const trace = structuredClone(fact.sourceTrace!);
    expect(() => parseEvidenceTrace(JSON.stringify({ ...trace, version: 999 }))).toThrow();
    trace.candidates[0].quoteSpans = [{ start: 0, end: 999999 }];
    expect(() => parseEvidenceTrace(JSON.stringify(trace))).toThrow();
    trace.candidates[0].quoteSpans = [];
    trace.candidates[0].normalizedText = "forged evidence";
    expect(() => parseEvidenceTrace(JSON.stringify(trace))).toThrow();
  });
});
