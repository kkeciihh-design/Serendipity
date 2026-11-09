import { z } from "zod";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { validateRevisionChain } from "./plan-revision-integrity.mjs";

export const MAX_BACKUP_BYTES = 64 * 1024 * 1024;
const text = z.string().max(2_000_000);
const id = z.string().min(1).max(100).regex(/^[A-Za-z0-9_-]+$/);
const integer = z.number().int().nonnegative().max(2_147_483_647);
// Prisma SQLite stores DateTime as epoch milliseconds (older tools may use ISO).
const date = z.union([z.number().int().min(0).max(8_640_000_000_000_000), z.iso.datetime()]);
const dates = { createdAt: date, updatedAt: date };
const json = text.superRefine((value, ctx) => {
  try { inspectJson(JSON.parse(value)); } catch { ctx.addIssue({ code: "custom", message: "JSON内容无效或包含禁止字段。" }); }
});
const nullableJson = json.nullable();
const traceOffset = z.number().int().nonnegative();
const traceDate = z.iso.datetime().nullable();
const trace = z.object({ version: z.literal(1), previousEvidenceId: z.string().max(200).nullable().optional(),
  selectedDomain: z.object({ host: z.string().max(160).regex(/^[a-z0-9.-]+\.[a-z]{2,}$/), kind: z.literal("user_selected"), tripId: z.string().max(200), objectIdentity: z.string().max(2000), selectedAt: z.iso.datetime() }).strict().nullable(),
  candidates: z.array(z.object({ url: z.string().max(4096), title: z.string().max(180), readStatus: z.enum(["read", "failed", "not_read"]), status: z.enum(["verified", "unverified", "conflict"]),
    applicability: z.enum(["current", "historical", "future", "partial", "unknown", "unreadable"]), sourceDateStatus: z.string().max(80), applicableFrom: traceDate, applicableUntil: traceDate,
    originalText: z.string().max(128 * 1024), normalizedText: z.string().max(256 * 1024),
    mapping: z.array(z.object({ normalizedStart: traceOffset, normalizedEnd: traceOffset, rawStart: traceOffset, rawEnd: traceOffset }).strict()).max(8192),
    quoteSpans: z.array(z.object({ start: traceOffset, end: traceOffset }).strict()).max(128), value: z.string().max(1000), reason: z.string().max(1000).nullable(),
  }).strict()).max(5),
}).strict();
function validateStoredTrace(raw, tripId) {
  if (raw == null) return;
  if (Buffer.byteLength(raw) > 4 * 1024 * 1024) throw new Error("来源追踪过大。");
  const parsed = trace.parse(JSON.parse(raw));
  if (parsed.selectedDomain && parsed.selectedDomain.tripId !== tripId) throw new Error("来源域名归属不同。");
  for (const page of parsed.candidates) {
    if (page.url && !/^https?:\/\//.test(page.url)) throw new Error("来源链接协议无效。");
    if (page.quoteSpans.some((span) => span.end <= span.start || span.end > page.originalText.length)) throw new Error("来源引文越界。");
    if (page.mapping.some((span) => span.rawEnd <= span.rawStart || span.rawEnd > page.originalText.length || span.normalizedEnd <= span.normalizedStart || span.normalizedEnd > page.normalizedText.length)) throw new Error("来源位置映射越界。");
  }
}
const boolean = z.union([z.literal(0), z.literal(1)]);
const rows = {
  Trip: z.object({ id, title: z.string().min(1).max(160), originalRequest: z.string().min(1).max(12000), status: z.enum(["draft", "requirement_pending", "requirement_confirmed", "planned", "plan_needs_review", "plan_needs_update"]), currentPlanVersionId: id.nullable(), ...dates }).strict(),
  TripRequest: z.object({ id, tripId: id, originalRequest: text, requestRevision: integer.min(1), extractedRequest: nullableJson, fieldSources: nullableJson, defaultAssumptions: nullableJson, pendingQuestions: nullableJson, confirmedRequest: nullableJson, confirmedRevision: integer.min(1).nullable(), confirmedAt: date.nullable(), ...dates }).strict(),
  PlanVersion: z.object({ id, tripId: id, versionNumber: integer.min(1), requestRevision: integer.min(1), requestSnapshot: json, events: json, costs: json, places: json, routeLegs: json, tickets: json, pendingItems: json, validationResults: json, requirementUpToDate: boolean, ...dates }).strict(),
  PlanEditRevision: z.object({ id, planVersionId: id, revision: integer.min(1), schemaVersion: z.literal(1), operation: z.string().min(1).max(100), requestIdentity: z.string().min(1).max(200), beforeFingerprint: z.string().regex(/^[a-f0-9]{64}$/), afterFingerprint: z.string().regex(/^[a-f0-9]{64}$/), beforeSnapshot: json, snapshot: json, createdAt: date }).strict(),
  EvidenceFact: z.object({ id, tripId: id, planVersionId: id, targetType: text, targetId: z.string().min(1).max(200), targetSignature: text.nullable(), editRevision: integer, evidenceRevision: integer, sourceTrace: z.string().max(4 * 1024 * 1024).nullable().optional(), field: text, status: text, evaluationVersion: integer, sourceTitle: text, sourceUrl: text, sourcePublisher: text, sourcePublishedAt: date.nullable(), sourceDateStatus: text.nullable(), extractedValue: text, searchProvider: text, searchQuery: text, retrievedAt: date, applicableFrom: date.nullable(), applicableUntil: date.nullable(), lastRefreshAt: date.nullable(), lastRefreshStatus: text.nullable(), lastRefreshError: text.nullable(), contentQuote: text, conflictReason: text.nullable(), ...dates }).strict(),
  ChecklistState: z.object({ tripId: id, revision: integer.min(1), planVersion: integer.min(1), items: json, updatedAt: date }).strict(),
  ExecutionState: z.object({ tripId: id, revision: integer.min(1), planVersion: integer.min(1), payload: json, updatedAt: date }).strict(),
  AdvisoryState: z.object({ tripId: id, revision: integer, planVersion: integer.min(1), items: json, weather: json, updatedAt: date }).strict(),
};
export const TRAVEL_TABLES = Object.keys(rows);
export const LEGACY_TRAVEL_TABLES = TRAVEL_TABLES.filter((name) => name !== "PlanEditRevision");
export const tableColumns = Object.fromEntries(Object.entries(rows).map(([table, schema]) => [table, Object.keys(schema.shape)]));
const legacyRows = { ...rows, EvidenceFact: rows.EvidenceFact.omit({ targetSignature: true, editRevision: true, evidenceRevision: true, sourceTrace: true }) };
export const legacyTableColumns = Object.fromEntries(LEGACY_TRAVEL_TABLES.map((table) => [table, Object.keys(legacyRows[table].shape)]));
const backupSchema = (version, tables) => z.object({ format: z.literal("serendipity-travel"), version: z.literal(version), createdAt: z.iso.datetime(),
  tables: z.object(Object.fromEntries(tables.map((name) => [name, z.array((version === 1 ? legacyRows : rows)[name]).max(100000)]))).strict(),
}).strict();
const schema = z.discriminatedUnion("version", [backupSchema(1, LEGACY_TRAVEL_TABLES), backupSchema(2, TRAVEL_TABLES)]);

function inspectJson(value, depth = 0) {
  if (depth > 40) throw new Error("嵌套太深");
  if (typeof value === "string" && /(?:javascript:|data:image\/|<\s*(?:script|iframe|object|embed)\b)/i.test(value)) throw new Error("不安全内容");
  if (value && typeof value === "object") for (const [key, child] of Object.entries(value)) {
    if (/^(?:__proto__|prototype|constructor|dataGeneration|activeRestoreId|apiKey|apiKeyCiphertext|passwordHash|passwordSalt|sessionToken|imageBase64|rawImage)$/i.test(key)) throw new Error("禁止字段");
    inspectJson(child, depth + 1);
  }
}
export function parseTravelBackup(raw) {
  if (typeof raw === "string" && Buffer.byteLength(raw) > MAX_BACKUP_BYTES) throw new Error("备份超过64 MiB上限。");
  let input;
  try { input = typeof raw === "string" ? JSON.parse(raw) : raw; inspectJson(input); } catch { throw new Error("备份不是有效的安全JSON文件。"); }
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new Error(`备份格式、版本或字段不支持（${parsed.error.issues[0]?.path.join(".") || "文件"}）。请使用本应用格式1或格式2的旅行备份；格式2必须包含编辑修订。`);
  const backup = parsed.data, t = backup.tables;
  const includedTables = backup.version === 1 ? LEGACY_TRAVEL_TABLES : TRAVEL_TABLES;
  for (const name of includedTables) t[name].sort((a, b) => {
    const left = a.id ?? a.tripId, right = b.id ?? b.tripId;
    return left < right ? -1 : left > right ? 1 : 0;
  });
  for (const name of includedTables) {
    const keys = t[name].map((row) => row.id ?? row.tripId);
    if (new Set(keys).size !== keys.length) throw new Error(`备份${name}存在重复身份。`);
  }
  const trips = new Map(t.Trip.map((r) => [r.id, r]));
  const plans = new Map(t.PlanVersion.map((r) => [r.id, r]));
  const factKeys = t.EvidenceFact.map((r) => JSON.stringify([r.planVersionId, r.targetType, r.targetId, r.field, r.evidenceRevision ?? 0]));
  if (new Set(factKeys).size !== factKeys.length) throw new Error("同一计划字段的来源记录重复。");
  const versions = new Set();
  const latestPlans = new Map();
  for (const plan of t.PlanVersion) {
    const key = `${plan.tripId}:${plan.versionNumber}`;
    if (versions.has(key)) throw new Error("计划版本重复。");
    versions.add(key);
    if (!latestPlans.has(plan.tripId) || latestPlans.get(plan.tripId).versionNumber < plan.versionNumber) latestPlans.set(plan.tripId, plan);
  }
  for (const name of includedTables.filter((n) => n !== "Trip" && n !== "PlanEditRevision")) for (const row of t[name]) {
    if (!trips.has(row.tripId)) throw new Error("备份含不属于任何旅行的记录。");
    if (name === "EvidenceFact" && plans.get(row.planVersionId)?.tripId !== row.tripId) throw new Error("来源与计划归属不一致。");
    if (["ChecklistState", "ExecutionState", "AdvisoryState"].includes(name) && !versions.has(`${row.tripId}:${row.planVersion}`)) throw new Error("状态引用的计划不存在。");
  }
  const revisions = t.PlanEditRevision ?? [];
  for (const row of revisions) if (!plans.has(row.planVersionId)) throw new Error("编辑修订引用的内容版本不存在。");
  for (const plan of t.PlanVersion) validateRevisionChain(plan, revisions.filter((row) => row.planVersionId === plan.id));
  for (const fact of t.EvidenceFact) {
    validateStoredTrace(fact.sourceTrace, fact.tripId);
    if ((fact.editRevision ?? 0) > 0 && !revisions.some((row) => row.planVersionId === fact.planVersionId && row.revision === fact.editRevision)) throw new Error("来源事实引用的编辑修订不存在。");
  }
  const evidenceGroups = new Map();
  for (const fact of t.EvidenceFact) {
    const key = JSON.stringify([fact.planVersionId, fact.targetType, fact.targetId, fact.field]);
    const group = evidenceGroups.get(key) ?? []; group.push(fact); evidenceGroups.set(key, group);
  }
  for (const group of evidenceGroups.values()) {
    group.sort((a, b) => (a.evidenceRevision ?? 0) - (b.evidenceRevision ?? 0));
    if (group.some((fact, index) => (fact.evidenceRevision ?? 0) !== index || (index > 0 && (fact.editRevision ?? 0) < (group[index - 1].editRevision ?? 0)))) throw new Error("来源事实修订链不连续或编辑锚点倒退。");
  }
  for (const trip of t.Trip) {
    if (trip.currentPlanVersionId && plans.get(trip.currentPlanVersionId)?.tripId !== trip.id) throw new Error("当前计划指针不属于该旅行。");
    // New edits allocate current + 1; a historical or missing current pointer
    // would make an otherwise valid restore impossible to edit afterwards.
    if (trip.currentPlanVersionId !== (latestPlans.get(trip.id)?.id ?? null)) throw new Error("当前计划必须指向该旅行的最新版本；有历史计划时不能缺少当前计划。");
    const requests = t.TripRequest.filter((r) => r.tripId === trip.id);
    if (requests.length !== 1) throw new Error("每趟旅行必须有且只有一份需求。");
    const request = requests[0];
    if (request.confirmedRevision !== null && (request.confirmedRevision !== request.requestRevision || !request.confirmedRequest)) throw new Error("需求确认修订不一致。");
    if (request.originalRequest !== trip.originalRequest) throw new Error("旅行原话与需求不一致。");
    if (t.PlanVersion.some((p) => p.tripId === trip.id && p.requestRevision > request.requestRevision)) throw new Error("计划依据超出需求修订。");
  }
  return backup;
}
export const backupHash = (backup) => createHash("sha256").update(JSON.stringify(backup.tables)).digest("hex");
export const fileHash = (text) => createHash("sha256").update(text).digest("hex");
export function backupSummary(backup) {
  return { trips: backup.tables.Trip.length, plans: backup.tables.PlanVersion.length,
    events: backup.tables.PlanVersion.reduce((n, p) => n + JSON.parse(p.events).length, 0),
    titles: backup.tables.Trip.slice(0, 20).map((t) => t.title), createdAt: backup.createdAt };
}
