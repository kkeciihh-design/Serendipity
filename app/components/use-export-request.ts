"use client";

import { useCallback, useRef, useState } from "react";

type ExportRequestKind = "read" | "generate" | "file";

export async function readJson<T>(response: Response, fallback: string): Promise<T> {
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) throw new Error(typeof body?.error === "string" && body.error ? body.error : fallback);
  return body as T;
}

/** One request at a time; stale or unmounted requests cannot replace feedback. */
export function useExportRequest() {
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState<ExportRequestKind | null>(null);
  const [error, setError] = useState<{ kind: ExportRequestKind; message: string } | null>(null);
  const cancel = useCallback(() => {
    const controller = active.current;
    active.current = null;
    controller?.abort();
    setPending(null);
  }, []);
  const run = useCallback(async (kind: ExportRequestKind, timeoutMs: number, action: (controller: AbortController) => Promise<void>) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller; setPending(kind); setError(null);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try { await action(controller); }
    catch (cause) {
      if (active.current === controller) {
        const timeout = kind === "generate" ? "等了太久还没生成好，已停止等待。点「刷新」看看是否已经生成，没有再重试。" : "加载太久，已停止。请点「刷新」再试一次。";
        const fallback = "出了点问题，没能完成。请点「刷新」后再试。";
        const message = controller.signal.aborted ? timeout : cause instanceof TypeError ? "没能连上 Serendipity，确认应用还开着，再试一次。" : cause instanceof Error ? cause.message || fallback : fallback;
        setError({ kind, message });
      }
    } finally {
      clearTimeout(timer);
      if (active.current === controller) { active.current = null; setPending(null); }
    }
  }, []);
  return { pending, busy: pending !== null, error, run, cancel };
}
