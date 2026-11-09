import type { Trip, TripRequest, PlanVersion, PlanEditRevision, EvidenceFact, ChecklistState, ExecutionState, AdvisoryState } from "@prisma/client";
type Stored<T> = { [P in keyof T]: T[P] extends Date ? number | string : T[P] extends Date | null ? number | string | null : T[P] extends boolean ? 0 | 1 : T[P] };
type TravelTables = {
  Trip: Stored<Trip>[]; TripRequest: Stored<TripRequest>[]; PlanVersion: Stored<PlanVersion>[]; EvidenceFact: (Omit<Stored<EvidenceFact>, "targetSignature" | "editRevision" | "evidenceRevision" | "sourceTrace"> & { targetSignature?: string | null; editRevision?: number; evidenceRevision?: number; sourceTrace?: string | null })[];
  ChecklistState: Stored<ChecklistState>[]; ExecutionState: Stored<ExecutionState>[]; AdvisoryState: Stored<AdvisoryState>[];
  PlanEditRevision?: Stored<PlanEditRevision>[];
};
export type TravelBackup = { format: "serendipity-travel"; createdAt: string } & (
  { version: 1; tables: TravelTables & { PlanEditRevision?: never } } |
  { version: 2; tables: TravelTables & { PlanEditRevision: Stored<PlanEditRevision>[] } }
);
export const MAX_BACKUP_BYTES: number;
export const TRAVEL_TABLES: (keyof TravelBackup["tables"])[];
export const LEGACY_TRAVEL_TABLES: (keyof TravelBackup["tables"])[];
export const tableColumns: Record<string, string[]>;
export const legacyTableColumns: Record<string, string[]>;
export function parseTravelBackup(raw: unknown): TravelBackup;
export function backupHash(backup: TravelBackup): string;
export function fileHash(value: string | Uint8Array): string;
export function backupSummary(backup: TravelBackup): { trips: number; plans: number; events: number; titles: string[]; createdAt: string };
