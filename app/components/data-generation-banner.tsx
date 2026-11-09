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
  return message ? <aside role="alert" className="sticky top-0 z-[1000] flex flex-wrap items-center justify-center gap-3 border-b border-[#E4DDD0] bg-[#FBF4E8] px-5 py-3 text-sm text-charcoal">
    <span>{message}</span><button className="min-h-11 rounded-lg bg-charcoal px-4 text-white" onClick={() => window.location.reload()}>重新载入页面</button>
  </aside> : null;
}
