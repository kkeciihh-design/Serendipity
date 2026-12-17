export type PlanningProgressPhase = "skeleton" | "days" | "validate" | "completed" | "failed";

export type PlanningProgress = {
  phase: PlanningProgressPhase;
  label: string;
  completedDays: number;
  totalDays: number;
  destination?: string;
  updatedAt: string;
  expiresAt: string;
};

export type PlanningProgressUpdate = Pick<PlanningProgress, "phase" | "label" | "completedDays" | "totalDays"> &
  Partial<Pick<PlanningProgress, "destination">>;

const TTL_MS = 5 * 60 * 1000;
type ProgressGlobal = typeof globalThis & {
  serendipityPlanningProgress?: Map<string, PlanningProgress>;
  serendipityPlanningProgressTimer?: ReturnType<typeof setTimeout>;
};
const globalState = globalThis as ProgressGlobal;
const progressMap = globalState.serendipityPlanningProgress ?? new Map<string, PlanningProgress>();
globalState.serendipityPlanningProgress = progressMap;

function cleanup(now: number) {
  for (const [key, value] of progressMap) {
    if (Date.parse(value.expiresAt) <= now) progressMap.delete(key);
  }
}

function scheduleCleanup() {
  if (globalState.serendipityPlanningProgressTimer) clearTimeout(globalState.serendipityPlanningProgressTimer);
  const earliest = Math.min(...[...progressMap.values()].map(value => Date.parse(value.expiresAt)));
  if (!Number.isFinite(earliest)) {
    globalState.serendipityPlanningProgressTimer = undefined;
    return;
  }
  const timer = setTimeout(() => {
    globalState.serendipityPlanningProgressTimer = undefined;
    cleanup(Date.now());
    scheduleCleanup();
  }, Math.max(1, earliest - Date.now()));
  timer.unref?.();
  globalState.serendipityPlanningProgressTimer = timer;
}

export function writePlanningProgress(tripId: string, update: PlanningProgressUpdate, now = Date.now()) {
  cleanup(now);
  const updatedAt = new Date(now).toISOString();
  progressMap.set(tripId, {
    ...update,
    ...(update.destination ? { destination: update.destination } : {}),
    updatedAt,
    expiresAt: new Date(now + TTL_MS).toISOString(),
  });
  scheduleCleanup();
}

export function readPlanningProgress(tripId: string, now = Date.now()): PlanningProgress | null {
  cleanup(now);
  scheduleCleanup();
  return progressMap.get(tripId) ?? null;
}

export function clearPlanningProgress(tripId: string) {
  progressMap.delete(tripId);
  scheduleCleanup();
}

