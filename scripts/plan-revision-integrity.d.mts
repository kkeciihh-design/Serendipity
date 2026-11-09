export function canonicalRevisionJson(value: unknown): string;
export function revisionSnapshotFingerprint(value: unknown): string;
export function parseRevisionSnapshot(value: unknown): {
  schemaVersion: 1; contentVersionId: string; requestRevision: number;
  events: ({ id: string; note?: string | null; locked?: boolean } & Record<string, unknown>)[];
  costs: unknown[]; places: unknown[]; routeLegs: unknown[]; tickets: unknown[]; pendingItems: unknown[];
  validationResults: Record<string, unknown>;
};
export type RevisionIntegrityRow = { planVersionId: string; revision: number; schemaVersion: number; beforeSnapshot: string; snapshot: string; beforeFingerprint: string; afterFingerprint: string };
export function validateRevisionChain<T extends RevisionIntegrityRow>(base: { id: string; requestRevision: number; events: string; costs: string; places: string; routeLegs: string; tickets: string; pendingItems: string; validationResults: string }, revisions: T[]): T[];
