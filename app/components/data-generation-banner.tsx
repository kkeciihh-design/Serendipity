"use client";
import { useEffect, useState } from "react";
import { documentGeneration } from "@/lib/business-fetch";
import { instanceStatusNotice, isTopLevelDocument } from "@/lib/instance-status-client";
import { useInstanceStatus } from "./use-instance-status";

export function DataGenerationBanner() {
  const [eventMessage, setEventMessage] = useState("");
  const { state } = useInstanceStatus();
  useEffect(() => {
    if (!isTopLevelDocument()) return;
    const changed = (event: Event) => setEventMessage((event as CustomEvent<string>).detail);
    window.addEventListener("serendipity-data-changed", changed);
    return () => window.removeEventListener("serendipity-data-changed", changed);
  }, []);
  // Polling notices follow the latest state; a server rejection that explicitly
  // requested a reload stays visible independently until the page is reloaded.
  const pollingMessage = state ? instanceStatusNotice(state, documentGeneration()) : "";
  const message = pollingMessage || eventMessage;
  const restoring = Boolean(state?.activeRestoreId);
  return message ? <aside role={restoring ? "status" : "alert"} className="fixed inset-x-4 top-4 z-(--z-toast) mx-auto flex max-w-narrow flex-wrap items-center justify-center gap-3 rounded-xl border border-warning-line bg-warning-bg px-5 py-3 text-small text-warning shadow-elev-3">
    <span>{message}</span>{!restoring && <button type="button" className="app-primary-cta min-h-11 rounded-full px-4 text-label" onClick={() => window.location.reload()}>重新载入页面</button>}
  </aside> : null;
}
