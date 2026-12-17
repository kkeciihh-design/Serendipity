import { createAIRequestScope } from "./ai-transport";

export const PLAN_DAY_CONCURRENCY = 3;

class SiblingPlanningAbort extends Error {
  readonly code = "sibling_failure";
  constructor() { super("其他日期生成失败，联动取消此日任务。"); this.name = "AbortError"; }
}

/** A worker retains its slot through recovery. A fatal failure cancels siblings and stops dispatch. */
export async function runPlanningQueue<T, R>(items: readonly T[], action: (item: T, signal: AbortSignal) => Promise<R>,
  options: { signal?: AbortSignal; deadlineAt: number; onItemComplete?: (item: T, result: R) => void }): Promise<R[]> {
  const stop = new AbortController();
  const parent = options.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal;
  const scope = createAIRequestScope(Math.max(0, options.deadlineAt - Date.now()), parent, undefined, "route_total");
  const results: R[] = new Array(items.length);
  let cursor = 0;
  let failure: unknown;
  async function worker() {
    while (cursor < items.length) {
      scope.signal.throwIfAborted();
      if (Date.now() >= options.deadlineAt) throw new DOMException("规划总预算已耗尽。", "TimeoutError");
      const index = cursor++;
      try {
        const result = await scope.run(() => action(items[index], scope.signal));
        results[index] = result;
        options.onItemComplete?.(items[index], result);
      }
      catch (error) { if (!stop.signal.aborted) { failure = error; stop.abort(new SiblingPlanningAbort()); } throw error; }
    }
  }
  try {
    const workers = await Promise.allSettled(Array.from({ length: Math.min(PLAN_DAY_CONCURRENCY, items.length) }, worker));
    const rejected = workers.find(item => item.status === "rejected");
    if (rejected?.status === "rejected") throw failure ?? rejected.reason;
    scope.signal.throwIfAborted();
    if (Date.now() >= options.deadlineAt) throw new DOMException("规划总预算已耗尽。", "TimeoutError");
    return results;
  } finally { scope.dispose(); }
}
