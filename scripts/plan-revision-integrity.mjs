import { createHash } from "node:crypto";
import { z } from "zod";

function sortedJson(value) {
  if (Array.isArray(value)) return value.map(sortedJson);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortedJson(value[key])]));
  return value;
}
export const canonicalRevisionJson = (value) => JSON.stringify(sortedJson(value));
export const revisionSnapshotFingerprint = (value) => createHash("sha256").update(canonicalRevisionJson(value)).digest("hex");

const snapshotSchema = z.object({
  schemaVersion: z.literal(1), contentVersionId: z.string().min(1), requestRevision: z.number().int().positive(),
  events: z.array(z.object({ id: z.string().min(1), note: z.string().nullable().optional(), locked: z.boolean().optional() }).passthrough()),
  costs: z.array(z.unknown()), places: z.array(z.unknown()), routeLegs: z.array(z.unknown()), tickets: z.array(z.unknown()),
  pendingItems: z.array(z.unknown()), validationResults: z.record(z.string(), z.unknown()),
}).strict();

export function parseRevisionSnapshot(value) {
  const result = snapshotSchema.safeParse(typeof value === "string" ? JSON.parse(value) : value);
  if (!result.success) throw new Error("编辑修订快照格式不完整。");
  return result.data;
}

function nonEditableSnapshot(snapshot) {
  const { validationResults: _validation, events, ...fixed } = snapshot;
  return { ...fixed, events: events.map(({ note: _note, locked: _locked, ...event }) => event) };
}

// Each entry is a complete immutable snapshot. The first beforeSnapshot records
// the raw persisted content-version anchor;
// later entries must reproduce the previous afterSnapshot exactly.
export function validateRevisionChain(base, revisions) {
  let previous = null;
  const ordered = [...revisions].sort((a, b) => a.revision - b.revision);
  for (let index = 0; index < ordered.length; index++) {
    const row = ordered[index];
    if (row.revision !== index + 1 || row.schemaVersion !== 1 || row.planVersionId !== base.id) throw new Error("编辑修订序号不连续、版本不支持或计划引用不一致。");
    const before = parseRevisionSnapshot(row.beforeSnapshot), after = parseRevisionSnapshot(row.snapshot);
    for (const snapshot of [before, after]) {
      if (snapshot.contentVersionId !== base.id || snapshot.requestRevision !== base.requestRevision) throw new Error("编辑修订快照锚点不一致。");
    }
    if (index === 0) {
      const anchor = { schemaVersion: 1, contentVersionId: base.id, requestRevision: base.requestRevision,
        ...Object.fromEntries(["events", "costs", "places", "routeLegs", "tickets", "pendingItems", "validationResults"].map((key) => [key, JSON.parse(base[key])])) };
      if (canonicalRevisionJson(anchor) !== canonicalRevisionJson(before)) throw new Error("编辑修订起点与内容版本快照不一致。");
    }
    if (revisionSnapshotFingerprint(before) !== row.beforeFingerprint || revisionSnapshotFingerprint(after) !== row.afterFingerprint) throw new Error("编辑修订快照指纹不一致。");
    if (previous && canonicalRevisionJson(previous) !== canonicalRevisionJson(before)) throw new Error("编辑修订前后链断裂。");
    if (canonicalRevisionJson(nonEditableSnapshot(before)) !== canonicalRevisionJson(nonEditableSnapshot(after))) throw new Error("轻量编辑修订包含不允许的行程或事实修改。");
    if (row.beforeFingerprint === row.afterFingerprint) throw new Error("编辑修订没有有效变化。");
    const beforeIds = before.events.map((event) => event.id);
    if (new Set(beforeIds).size !== beforeIds.length) throw new Error("编辑修订事件身份重复。");
    previous = after;
  }
  return ordered;
}
