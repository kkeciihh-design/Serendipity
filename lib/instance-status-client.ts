"use client";

import type { InstanceState, RestoreHistory } from "../scripts/restore-core.mjs";

export type InstanceStatus = InstanceState & { history: RestoreHistory[] };
export type InstanceStatusSnapshot = { state: InstanceStatus | null; error: string | null; refreshing: boolean };
const initialSnapshot: InstanceStatusSnapshot = { state: null, error: null, refreshing: false };
// A bounded idle interval still discovers restores started in another browser
// or by the desktop process before the user keeps editing stale travel data.
const NORMAL_POLL_MS = 5_000;
const RESTORE_POLL_MS = 2_000;
const RETRY_POLL_MS = 30_000;
const MAX_RETRY_MS = 120_000;
const REQUEST_TIMEOUT_MS = 10_000;

export function isTopLevelDocument() {
  return typeof window !== "undefined" && window.top === window;
}

export function instanceStatusNotice(state: Pick<InstanceState, "dataGeneration" | "activeRestoreId">, generation: string) {
  if (state.activeRestoreId) return "正在恢复旅行数据，写入已暂停。请等待处理完成。";
  if (state.dataGeneration !== generation) return "旅行数据已恢复，当前页面及候选已过期。请重新载入并核对最新数据。";
  return "";
}

// One store per top-level document lets the banner and backup panel share the
// same request, deadline, backoff and visibility lifecycle.
export function createInstanceStatusStore() {
  let snapshot = initialSnapshot;
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: AbortController | null = null;
  let inFlight: Promise<InstanceStatus | null> | null = null;
  let failures = 0;
  let pendingRestores = 0;
  let lifecycle = 0;
  let started = false;

  const notify = (next: InstanceStatusSnapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const clearTimer = () => { clearTimeout(timer); timer = undefined; };
  const visible = () => document.visibilityState !== "hidden";
  const schedule = () => {
    clearTimer();
    if (!started || !visible()) return;
    const delay = failures
      ? Math.min(MAX_RETRY_MS, RETRY_POLL_MS * 2 ** (failures - 1))
      : snapshot.state?.activeRestoreId || pendingRestores > 0 ? RESTORE_POLL_MS : NORMAL_POLL_MS;
    timer = setTimeout(() => { void refresh(false); }, delay);
  };
  function refresh(force = true): Promise<InstanceStatus | null> {
    if (!isTopLevelDocument() || !started || (!force && !visible())) return Promise.resolve(null);
    if (inFlight) return inFlight;
    clearTimer();
    const currentLifecycle = lifecycle;
    const controller = new AbortController();
    active = controller;
    let timedOut = false;
    const deadline = setTimeout(() => { timedOut = true; controller.abort(); }, REQUEST_TIMEOUT_MS);
    const request = Promise.resolve().then(async () => {
      try {
        const response = await fetch("/api/data-management/status", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("恢复状态暂时无法读取，请稍后重试。");
        const state = await response.json() as InstanceStatus;
        if (!state || typeof state.dataGeneration !== "string" || !(state.activeRestoreId === null || typeof state.activeRestoreId === "string") || !Array.isArray(state.history)) {
          throw new Error("恢复状态无法识别，请重新载入页面后重试。");
        }
        if (currentLifecycle !== lifecycle || controller.signal.aborted) return null;
        failures = 0;
        notify({ state, error: null, refreshing: false });
        return state;
      } catch (error) {
        if (currentLifecycle !== lifecycle) return null;
        failures++;
        notify({ ...snapshot, refreshing: false, error: timedOut ? "恢复状态检查超时，请检查连接后重试。" : error instanceof Error ? error.message : "恢复状态暂时无法读取，请稍后重试。" });
        return null;
      } finally {
        clearTimeout(deadline);
        if (currentLifecycle === lifecycle) { active = null; inFlight = null; schedule(); }
      }
    });
    // Subscribers may synchronously request a refresh while handling this
    // notification. Publish the shared promise first so those calls join it.
    inFlight = request;
    notify({ ...snapshot, refreshing: true });
    return request;
  }
  const checkWhenVisible = () => {
    if (!visible()) { clearTimer(); return; }
    void refresh(false);
  };
  const start = () => {
    if (!isTopLevelDocument()) return;
    started = true; lifecycle++;
    document.addEventListener("visibilitychange", checkWhenVisible);
    window.addEventListener("focus", checkWhenVisible);
    window.addEventListener("online", checkWhenVisible);
    void refresh(false);
  };
  const stop = () => {
    if (!started) return;
    started = false; lifecycle++;
    clearTimer(); active?.abort(); active = null; inFlight = null;
    document.removeEventListener("visibilitychange", checkWhenVisible);
    window.removeEventListener("focus", checkWhenVisible);
    window.removeEventListener("online", checkWhenVisible);
    snapshot = { ...snapshot, refreshing: false };
  };
  return {
    getSnapshot: () => snapshot,
    getServerSnapshot: () => initialSnapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) start();
      return () => { listeners.delete(listener); if (listeners.size === 0) stop(); };
    },
    refresh: () => refresh(),
    trackRestore() {
      pendingRestores++;
      void refresh(false);
      let tracking = true;
      return () => {
        if (!tracking) return;
        tracking = false; pendingRestores--;
        schedule();
      };
    },
  };
}
