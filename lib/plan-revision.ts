import type { PlanEditRevision, PlanVersion } from "@prisma/client";
import { parseRevisionSnapshot, revisionSnapshotFingerprint, canonicalRevisionJson, validateRevisionChain } from "../scripts/plan-revision-integrity.mjs";

export { revisionSnapshotFingerprint, canonicalRevisionJson };
export const planEditInclude = { editRevisions: { orderBy: { revision: "desc" as const } } };
export const revisionFields = ["events", "costs", "places", "routeLegs", "tickets", "pendingItems", "validationResults"] as const;
export type RevisionPlanRow = PlanVersion & { editRevisions?: PlanEditRevision[] };
export function baseRevisionSnapshot(row: PlanVersion) {
  return parseRevisionSnapshot({ schemaVersion: 1, contentVersionId: row.id, requestRevision: row.requestRevision,
    ...Object.fromEntries(revisionFields.map(key => [key, JSON.parse(row[key])])) });
}
export function currentRevisionSnapshot(row: RevisionPlanRow) {
  const revision = row.editRevisions?.[0];
  if (!revision) return baseRevisionSnapshot(row);
  validateRevisionChain(row, row.editRevisions!);
  const snapshot = parseRevisionSnapshot(revision.snapshot);
  if (revision.schemaVersion !== 1 || snapshot.contentVersionId !== row.id || snapshot.requestRevision !== row.requestRevision ||
    revisionSnapshotFingerprint(snapshot) !== revision.afterFingerprint) throw new Error("编辑修订完整性校验失败。");
  return snapshot;
}
export function projectRevisionRow<T extends RevisionPlanRow>(row: T, useRevision: boolean): T {
  if (!useRevision || !row.editRevisions?.length) return row;
  const snapshot = currentRevisionSnapshot(row);
  return { ...row, ...Object.fromEntries(revisionFields.map(key => [key, JSON.stringify(snapshot[key])])), updatedAt: row.editRevisions[0].createdAt };
}

// No fields are ignored here: units, quantity, status, source, dates, notes and
// verification references are all business data. Object key order alone is not.
export const businessEqual = (a: unknown, b: unknown) => canonicalRevisionJson(a) === canonicalRevisionJson(b);
