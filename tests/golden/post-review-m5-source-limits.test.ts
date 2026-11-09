import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { beforeAll, afterAll, expect, it, vi } from "vitest";
import { isolatedDatabase } from "../helpers/test-database";
import { planFixture, requestFixture } from "../helpers/plan-fixtures";
import { derivePlanCosts } from "../../lib/budget";
import { collectEvidence } from "../../lib/evidence-source";

let db: PrismaClient;
let evidence: typeof import("../../lib/evidence-service"), settings: typeof import("../../lib/settings");
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime("2026-11-06T04:00:00Z");
  const database = isolatedDatabase("post-review-m5-closure"); db = new PrismaClient({ datasources: { db: { url: database.databaseUrl } } });
  [evidence, settings] = await Promise.all([import("../../lib/evidence-service"), import("../../lib/settings")]);
  const config = { provider: "duckduckgo" as const, language: "zh-CN" as const };
  await settings.saveSearchConfiguration(config, settings.createSearchTestToken(config));
});
afterAll(async () => { await Promise.all([db?.$disconnect(), evidence?.closeEvidenceStore(), settings?.closeSettingsStore()]); vi.useRealTimers(); });

it.each(["每周一休馆", "每周一不接待观众"])("does not certify Monday opening when full source says %s", async limitation => {
  const request = requestFixture(2, { startDate: "2026-11-09", endDate: "2026-11-10" }), content = planFixture(request);
  const event = content.events.find(item => item.id === "d1-activity")!;
  event.title = event.locationName = "合成审查馆";
  const trip = await db.trip.create({ data: { title: "独立审查合成闭馆来源", originalRequest: "合成输入", status: "planned" } });
  const plan = await db.planVersion.create({ data: { tripId: trip.id, versionNumber: 1, requestRevision: 1, requestSnapshot: JSON.stringify(request),
    events: JSON.stringify(content.events), costs: JSON.stringify(derivePlanCosts(content.events)), pendingItems: JSON.stringify(content.pendingItems),
    validationResults: JSON.stringify({ status: "valid", errors: [], warnings: [] }) } });
  await db.trip.update({ where: { id: trip.id }, data: { currentPlanVersionId: plan.id } });
  const result = await evidence.verifyEvidenceFact({ tripId: trip.id, expectedPlanVersion: 1, expectedEditRevision: 0,
    eventId: event.id, field: "opening_hours", query: "合成审查馆开放时间", officialHost: "review.example.org" }, {
    collectEvidence: input => collectEvidence({ ...input, lookupImpl: async () => [{ address: "93.184.216.34", family: 4 }],
      fetchImpl: async url => new Response(url.startsWith("https://html.duckduckgo.com/")
        ? '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Freview.example.org%2Fvisit">合成审查馆</a>'
        : `<title>合成审查馆</title><p>适用日期：2026年11月1日至2026年11月30日</p><p>开放时间：每日09:00–17:00</p><p>${limitation}</p>`,
        { headers: { "content-type": "text/html" } }) }) });
  await evidence.closeEvidenceStore();
  const reopened = (await evidence.listEvidenceFacts(trip.id))[0];
  fs.writeFileSync(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, `post-review-m5-closure-${trip.id}.json`),
    JSON.stringify({ source: "synthetic HTML; actual collector, evaluator, service, SQLite and reopen", limitation,
      event, result, reopened, stored: await db.evidenceFact.findUniqueOrThrow({ where: { id: result.id } }) }, null, 2));
  expect(reopened.sourceTrace?.candidates[0]?.readStatus).toBe("read");
  expect(reopened.sourceTrace?.candidates[0]?.originalText).toContain(limitation);
  expect(reopened.effectiveStatus, "星期一明确不接待的来源不能被自动核验为当日开放；不能解释的限制至少降级待核对").not.toBe("verified");
});
