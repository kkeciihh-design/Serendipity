"use client";

import { useCallback, useRef, useState } from "react";

/** One request at a time; stale or unmounted requests cannot replace feedback. */
export function useExportRequest() {
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const cancel = useCallback(() => {
    const controller = active.current;
    active.current = null;
    controller?.abort();
  }, []);
  const run = useCallback(async (kind: "read" | "generate" | "file", timeoutMs: number, action: (controller: AbortController) => Promise<void>) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller; setBusy(true); setError("");
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try { await action(controller); }
    catch (cause) {
      if (active.current === controller) {
        const timeout = kind === "generate" ? "生成超时。请重新读取记录确认是否已保存，再决定重试。" : "读取超时，请重试。";
        setError(controller.signal.aborted ? timeout : cause instanceof Error ? cause.message : "操作失败，请重新读取记录。");
      }
    } finally {
      clearTimeout(timer);
      if (active.current === controller) { active.current = null; setBusy(false); }
    }
  }, []);
  return { busy, error, run, cancel };
}
