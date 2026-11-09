"use client";

import { useSyncExternalStore } from "react";
import { createInstanceStatusStore } from "@/lib/instance-status-client";

const store = createInstanceStatusStore();

export function useInstanceStatus() {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getServerSnapshot);
  return { ...snapshot, refresh: store.refresh, trackRestore: store.trackRestore };
}
