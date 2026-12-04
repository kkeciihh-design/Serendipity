"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { readPlanLocation, writePlanLocation, type PlanLocation, type PlanView } from "@/lib/plan-view-state";

export function usePlanLocation(days: readonly { dayNumber: number }[], events: readonly { id: string; dayNumber: number }[], initialSearch = "") {
  const [location, setLocation] = useState<PlanLocation>(() => readPlanLocation(new URLSearchParams(initialSearch), days.map(day => day.dayNumber), events));
  const current = useRef(location);
  const available = useRef({ days, events });
  available.current = { days, events };

  useEffect(() => {
    const read = () => {
      const { days, events } = available.current;
      const next = readPlanLocation(new URLSearchParams(window.location.search), days.map(day => day.dayNumber), events);
      current.current = next;
      setLocation(next);
      const normalizedHref = writePlanLocation(new URL(window.location.href), next);
      if (normalizedHref !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
        window.history.replaceState(null, "", normalizedHref);
      }
    };
    read();
    window.addEventListener("popstate", read);
    return () => window.removeEventListener("popstate", read);
  }, [days, events]);

  const update = useCallback((patch: Partial<PlanLocation>, replace = false) => {
    const next = { ...current.current, ...patch };
    current.current = next;
    setLocation(next);
    const href = writePlanLocation(new URL(window.location.href), next);
    if (href !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      // Native history preserves client drafts while Next keeps its URL in sync.
      if (replace) window.history.replaceState(null, "", href);
      else window.history.pushState(null, "", href);
    }
  }, []);
  const setView = useCallback((view: PlanView) => update({ view }), [update]);
  const setDay = useCallback((dayNumber: number) => {
    const selected = available.current.events.find(event => event.id === current.current.eventId);
    update({ dayNumber, eventId: selected?.dayNumber === dayNumber ? selected.id : null }, true);
  }, [update]);
  const selectEvent = useCallback((eventId: string, view: PlanView | "transport", dayNumber: number) => update({ eventId, view: view === "transport" ? "timeline" : view, dayNumber }), [update]);
  const clearEvent = useCallback(() => update({ eventId: null }, true), [update]);
  return { ...location, setView, setDay, selectEvent, clearEvent };
}
