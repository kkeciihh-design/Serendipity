import { z } from "zod";
import { normalizeOfficialHost } from "./evidence";
import type { PlanEvent } from "./plan";
import { normalizeEvidenceText } from "./evidence-text-normalization";

export const MAX_EVIDENCE_TEXT_CHARACTERS = 128 * 1024;
export const MAX_EVIDENCE_TRACE_BYTES = 4 * 1024 * 1024;
const nullableDate = z.iso.datetime().nullable();
const offset = z.number().int().nonnegative();
const sourcePageSchema = z.object({
  url: z.string().max(4096), title: z.string().max(180),
  readStatus: z.enum(["read", "failed", "not_read"]),
  status: z.enum(["verified", "unverified", "conflict"]),
  applicability: z.enum(["current", "historical", "future", "partial", "unknown", "unreadable"]),
  sourceDateStatus: z.string().max(80),
  applicableFrom: nullableDate, applicableUntil: nullableDate,
  originalText: z.string().max(MAX_EVIDENCE_TEXT_CHARACTERS),
  normalizedText: z.string().max(MAX_EVIDENCE_TEXT_CHARACTERS * 2),
  mapping: z.array(z.object({ normalizedStart: offset, normalizedEnd: offset, rawStart: offset, rawEnd: offset }).strict()).max(8192),
  quoteSpans: z.array(z.object({ start: offset, end: offset }).strict()).max(128),
  value: z.string().max(1000), reason: z.string().max(1000).nullable(),
}).strict();
export const evidenceTraceSchema = z.object({
  version: z.literal(1),
  previousEvidenceId: z.string().max(200).nullable().optional(),
  selectedDomain: z.object({ host: z.string().max(160), kind: z.literal("user_selected"), tripId: z.string().max(200), objectIdentity: z.string().max(2000), selectedAt: z.iso.datetime() }).strict().nullable(),
  candidates: z.array(sourcePageSchema).max(5),
}).strict();
export type EvidenceTrace = z.infer<typeof evidenceTraceSchema>;
export type EvidencePageTrace = EvidenceTrace["candidates"][number];

export function evidenceObjectIdentity(event: Pick<PlanEvent, "id" | "title" | "locationName" | "placeId">) {
  return JSON.stringify({ eventId: event.id, title: event.title, locationName: event.locationName, placeId: event.placeId ?? null });
}

export function parseEvidenceTrace(raw: string | null | undefined): EvidenceTrace | null {
  if (!raw) return null;
  if (new TextEncoder().encode(raw).length > MAX_EVIDENCE_TRACE_BYTES) throw new Error("来源追踪资料超过大小上限。");
  const result = evidenceTraceSchema.parse(JSON.parse(raw));
  if (result.selectedDomain && normalizeOfficialHost(result.selectedDomain.host) !== result.selectedDomain.host) throw new Error("来源域名格式不正确。");
  for (const page of result.candidates) {
    const normalized = normalizeEvidenceText(page.originalText);
    if (page.normalizedText !== normalized.text || JSON.stringify(page.mapping) !== JSON.stringify(normalized.mapping)) throw new Error("来源原文与规范化位置映射不一致。");
    if (page.quoteSpans.some((span) => span.end <= span.start || span.end > page.originalText.length)) throw new Error("来源引文位置超出原文。");
    if (page.url) {
      const url = new URL(page.url);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("来源链接格式不正确。");
    }
  }
  return result;
}

export function reusableOfficialHost(trace: EvidenceTrace | null | undefined, tripId: string, event: Pick<PlanEvent, "id" | "title" | "locationName" | "placeId">) {
  const choice = trace?.selectedDomain;
  if (!choice || choice.kind !== "user_selected" || choice.tripId !== tripId || choice.objectIdentity !== evidenceObjectIdentity(event)) return null;
  try { return normalizeOfficialHost(choice.host); } catch { return null; }
}
