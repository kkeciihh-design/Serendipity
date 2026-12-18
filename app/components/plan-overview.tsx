"use client";
import { businessFetch } from "@/lib/business-fetch";
import type { PlanningProgress } from "@/lib/planning-progress";
import { AUTO_PLANNING_STAGES, createTripWithPlan, findExpectedPlan, generatePlanWithRetry, readPlanningState, type AutoPlanningStage, type PlanningExpectation, type PlanningTrip } from "@/lib/trip-auto-planning";
import { newPlanningTraceId } from "@/lib/planning-trace";
import type { TripRequestClient } from "./trip-request-workspace";
import { formatDayDate } from "@/lib/trip-format";

import {
  ChevronDown,
  LoaderCircle,
  Sparkles,
  X,
} from "lucide-react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PlanCostItem } from "@/lib/budget";
import {
  buildPlanOverviewDays,
  planningEmptySummary,
  planRequiresUpdate,
  planStatusLabel,
} from "@/lib/plan-overview";
import { PlanTimeline } from "./plan-timeline";
import { QuickReplanBar } from "./quick-replan-bar";
import type { MapLinkTarget } from "./plan-map";
import { TripBottomNav } from "./trip-bottom-nav";
import { tripExportFormats } from "./trip-export-nav";
import { useAdvisories } from "./advisory-panel";
import { PlanCompanion } from "./plan-companion";
import type { Place } from "@/lib/places";
import type { RouteLeg } from "@/lib/routes";
import type { Ticket } from "@/lib/tickets";
import type {
  PlanEvent,
  PlanPendingItem,
  PlanValidationResults,
} from "@/lib/plan";
import type { EvidenceFactClient } from "@/lib/evidence";
import type { RequestSnapshot } from "@/lib/trip-request";
import type { PlanVersionSummaryClient } from "@/lib/plan-history";
import type { PlanView } from "@/lib/plan-view-state";
import { usePlanLocation } from "./use-plan-location";
import styles from "./plan-workspace.module.css";

const panelLoading = (label: string) => function PanelLoading() {
  return <div role="status" data-review-loading className={`${styles.panelLoading} grid min-h-96 content-start gap-4 py-6`}>
    <span className="sr-only">正在载入{label}…</span>
    <div aria-hidden="true" className="h-24 rounded-xl bg-sunken" />
    <div aria-hidden="true" className="h-48 rounded-xl bg-sunken" />
    <div aria-hidden="true" className="h-48 rounded-xl bg-sunken" />
  </div>;
};
const PlanBudget = dynamic(() => import("./plan-budget").then(module => module.PlanBudget), { loading: panelLoading("预算") });
const PlanMap = dynamic(() => import("./plan-map").then(module => module.PlanMap), { loading: panelLoading("地图") });
const ChecklistPanel = dynamic(() => import("./checklist-panel").then(module => module.ChecklistPanel), { loading: panelLoading("出发前清单") });
const viewTabs = [
  ["timeline", "每日行程"], ["map", "路线地图"], ["budget", "预算估算"], ["checklist", "行前准备"],
] as const;
const noEvents: PlanEvent[] = [];

export type PlanVersionClient = {
  id: string;
  tripId: string;
  versionNumber: number;
  editRevision?: number;
  mutationStatus?: "changed" | "unchanged";
  requestRevision: number;
  requestSnapshot: RequestSnapshot;
  events: PlanEvent[];
  costs: PlanCostItem[];
  places?: Place[];
  routeLegs?: RouteLeg[];
  tickets?: Ticket[];
  pendingItems: PlanPendingItem[];
  validationResults: PlanValidationResults;
  requirementUpToDate: boolean;
  isCurrent: boolean;
  createdAt: string;
  updatedAt: string;
  evidenceFacts?: EvidenceFactClient[];
};

export type PlanRequestState = {
  requestRevision: number;
  confirmed: boolean;
  hasUnsavedEdits: boolean;
};

type Feedback = {
  tone: "error" | "info" | "success";
  message: string;
  persistent?: boolean;
};

export function PlanOverview({
  tripId,
  plans,
  planHistory,
  selectedVersionNumber,
  requestState,
  onOpenRequirements,
  onViewChange,
  refinementSuppressed = false,
  onPlanGenerated,
  onRequestChange,
  onTripChange,
  requestRegeneration,
  onRequestRegenerationHandled,
  originalRequest,
  planningNotice,
  initialSearch = "",
}: {
  tripId: string;
  plans: PlanVersionClient[];
  planHistory?: PlanVersionSummaryClient[];
  selectedVersionNumber: number | null;
  requestState: PlanRequestState;
  onOpenRequirements?: () => void;
  onViewChange?: (view: PlanView) => void;
  refinementSuppressed?: boolean;
  onPlanGenerated?: () => void;
  onRequestChange?: (request: TripRequestClient) => void;
  onTripChange?: (trip: PlanningTrip) => void;
  requestRegeneration?: { revision: number; traceId: string } | null;
  onRequestRegenerationHandled?: () => void;
  originalRequest: string;
  planningNotice?: string | null;
  initialSearch?: string;
}) {
  const router = useRouter();
  const currentPlan = plans.find((plan) => plan.isCurrent) ?? null;
  const selectedPlan =
    plans.find(
      (plan) =>
        plan.versionNumber ===
        (selectedVersionNumber ?? currentPlan?.versionNumber),
    ) ?? currentPlan;
  const [previewPlan, setPreviewPlan] = useState<PlanVersionClient | null>(
    selectedPlan,
  );
  const [savedVersionHistory, setSavedVersionHistory] = useState<PlanVersionSummaryClient[]>([]);
  const displayPlan = previewPlan ?? selectedPlan;
  const days = useMemo(() => displayPlan ? buildPlanOverviewDays(displayPlan.events, displayPlan.requestSnapshot) : [], [displayPlan]);
  const { view: activeTab, dayNumber: selectedDayNumber, eventId: selectedEventId, setView: setActiveTab, setDay: setSelectedDayNumber, selectEvent, clearEvent } = usePlanLocation(days, displayPlan?.events ?? noEvents, initialSearch);
  useEffect(() => { onViewChange?.(activeTab); }, [activeTab, onViewChange]);
  const history = planHistory ?? plans;
  const currentVersionNumber = Math.max(currentPlan?.versionNumber ?? 0, ...savedVersionHistory.map(plan => plan.versionNumber)) || null;
  const versionHistory = [...new Map(
    [...history, ...savedVersionHistory, ...(displayPlan ? [displayPlan] : [])]
      .map(plan => [plan.versionNumber, plan]),
  ).values()].sort((left, right) => right.versionNumber - left.versionNumber)
    .map(plan => ({ ...plan, isCurrent: plan.versionNumber === currentVersionNumber }));
  const [hoveredEventId, setHoveredEventId] = useState<string | null>(null);
  const [hasOpenedMap, setHasOpenedMap] = useState(false);
  const [hasOpenedBudget, setHasOpenedBudget] = useState(false);
  const [hasOpenedChecklist, setHasOpenedChecklist] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [planningStage, setPlanningStage] = useState<AutoPlanningStage>("planning");
  const [planningProgress, setPlanningProgress] = useState<PlanningProgress | null>(null);
  const [understoodSummary, setUnderstoodSummary] = useState<string | null>(null);
  const stageLabel = AUTO_PLANNING_STAGES.find(stage => stage.id === planningStage)!.label;
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  // The initial redirect notice and subsequent attempts share one feedback slot.
  const [feedback, setFeedback] = useState<Feedback | null>(() =>
    !displayPlan && planningNotice ? { tone: "error", message: planningNotice } : null,
  );
  const [hasPlanningInterrupted, setHasPlanningInterrupted] = useState(Boolean(planningNotice));
  const abortControllerRef = useRef<AbortController | null>(null);
  const checkControllerRef = useRef<AbortController | null>(null);
  const operationRef = useRef(0);
  const generationRef = useRef<(PlanningExpectation & { traceId: string; started: boolean }) | null>(null);
  const generatedCallbackRef = useRef(onPlanGenerated);
  const autoGenerationStartedRef = useRef<number | null>(null);
  const workspaceRef = useRef<HTMLElement>(null);
  const mapFocusAfterSave = useRef<{ planId: string; eventId: string } | null>(null);

  useLayoutEffect(() => {
    const target = mapFocusAfterSave.current;
    if (!target || target.planId !== displayPlan?.id) return;
    mapFocusAfterSave.current = null;
    if (activeTab === "map") {
      workspaceRef.current?.querySelector<HTMLButtonElement>(`[data-location-event-id="${CSS.escape(target.eventId)}"]`)?.focus();
    }
  }, [displayPlan, activeTab]);

  useEffect(() => {
    if (activeTab === "timeline") {
      for (const button of workspaceRef.current!.querySelectorAll<HTMLButtonElement>('[data-review="plan-days"] button[aria-pressed="true"]')) {
        button.scrollIntoView({ inline: "nearest", block: "nearest" });
      }
    }
  }, [activeTab, selectedDayNumber]);

  useEffect(() => {
    const menus = () => workspaceRef.current?.querySelectorAll<HTMLDetailsElement>("details[data-toolbar-menu]") ?? [];
    const click = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;
      for (const menu of menus()) {
        if (!menu.contains(event.target) || event.target.closest("a,button")) menu.open = false;
      }
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      for (const menu of menus()) {
        if (menu.open && menu.contains(document.activeElement)) menu.querySelector("summary")?.focus();
        menu.open = false;
      }
    };
    document.addEventListener("click", click);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("click", click);
      document.removeEventListener("keydown", escape);
    };
  }, []);

  useEffect(() => {
    workspaceRef.current?.querySelectorAll<HTMLDetailsElement>("details[data-toolbar-menu]").forEach((menu) => { menu.open = false; });
  }, [activeTab, selectedVersionNumber]);

  useEffect(() => {
    if (!feedback || feedback.tone === "error" || feedback.persistent || isGenerating) return;
    const timer = window.setTimeout(() => setFeedback(null), 3000);
    return () => window.clearTimeout(timer);
  }, [feedback, isGenerating]);

  useEffect(() => {
    generatedCallbackRef.current = onPlanGenerated;
  }, [onPlanGenerated]);

  useEffect(() => {
    setPreviewPlan((localPlan) => {
      // Ignore an older RSC snapshot whose request started before the save.
      if (selectedVersionNumber === null && localPlan?.tripId === tripId &&
        selectedPlan?.tripId === tripId && (localPlan.versionNumber > selectedPlan.versionNumber || (localPlan.versionNumber === selectedPlan.versionNumber && (localPlan.editRevision ?? 0) > (selectedPlan.editRevision ?? 0)))) {
        return localPlan;
      }
      return selectedPlan;
    });
  }, [selectedPlan, selectedVersionNumber, tripId]);

  useEffect(() => {
    if (activeTab === "map") setHasOpenedMap(true);
    if (activeTab === "budget") setHasOpenedBudget(true);
    if (activeTab === "checklist") setHasOpenedChecklist(true);
  }, [activeTab]);

  useEffect(() => {
    if (!isGenerating) {
      setElapsedSeconds(0);
      return;
    }
    const timer = window.setInterval(() => {
      setElapsedSeconds((seconds) => seconds + 1);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isGenerating]);

  useEffect(() => {
    if (!isGenerating || planningStage !== "planning") return;
    const controller = new AbortController();
    let active = true;
    const poll = async () => {
      try {
        const response = await businessFetch(`/api/trips/${encodeURIComponent(tripId)}/plans/progress`, {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        });
        if (!response.ok) return;
        const payload = await response.json() as { progress?: PlanningProgress | null };
        if (active && !controller.signal.aborted) setPlanningProgress(payload.progress ?? null);
      } catch { /* Progress is advisory and never changes the generation request. */ }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 2000);
    return () => { active = false; window.clearInterval(timer); controller.abort(); };
  }, [isGenerating, planningStage, tripId]);

  const invalidateOperation = useCallback(() => {
    operationRef.current++;
    abortControllerRef.current?.abort();
    checkControllerRef.current?.abort();
  }, []);
  useEffect(() => invalidateOperation, [tripId, invalidateOperation]);

  const advisoryData = useAdvisories(tripId, displayPlan);
  const openAdvisories = () => { setActiveTab("checklist"); document.getElementById("plan-views")?.scrollIntoView({ block: "start" }); };
  const canGenerate =
    !isGenerating && (requestState.confirmed || !displayPlan) && !requestState.hasUnsavedEdits;
  const selectedDay =
    days.find((day) => day.dayNumber === selectedDayNumber) ?? days[0] ?? null;
  const requiresUpdate = displayPlan
    ? planRequiresUpdate({
        requestRevision: displayPlan.requestRevision,
        requirementUpToDate: displayPlan.requirementUpToDate,
        latestRequestRevision: requestState.requestRevision,
      })
    : false;
  const statusLabel = planStatusLabel(
    displayPlan,
    requestState.requestRevision,
  );

  const generatePlan = async (traceId?: string) => {
    if (abortControllerRef.current) return;
    if (!canGenerate) {
      setFeedback({
        tone: "error",
        message: requestState.hasUnsavedEdits
          ? "先保存并确认需求，再生成行程。"
          : "需求确认后才能生成行程。",
      });
      return;
    }

    checkControllerRef.current?.abort();
    checkControllerRef.current = null;
    const operation = ++operationRef.current;
    const controller = new AbortController();
    const isActive = () => operationRef.current === operation && !controller.signal.aborted;
    const operationTraceId = traceId ?? newPlanningTraceId();
    const expectation = { expectedRequestRevision: requestState.requestRevision, expectedPlanVersion: currentVersionNumber, traceId: operationTraceId, started: requestState.confirmed };
    generationRef.current = expectation;
    abortControllerRef.current = controller;
    setIsGenerating(true);
    setElapsedSeconds(0);
    setPlanningProgress(null);
    setUnderstoodSummary(null);
    setFeedback(null);
    setPlanningStage(requestState.confirmed ? "planning" : "saving");
    try {
      if (!requestState.confirmed) {
        await createTripWithPlan({ traceId: operationTraceId, actor: traceId ? "system" : "user", originalRequest, existingTripId: tripId,
          fetcher: businessFetch, signal: controller.signal,
          onStage: stage => {
            if (!isActive()) return;
            setPlanningStage(stage);
            if (stage === "planning") expectation.started = true;
          },
          onRequest: request => {
            if (!isActive()) return;
            expectation.expectedRequestRevision = request.requestRevision;
            const snapshot = request.extractedRequest ?? request.confirmedRequest;
            if (snapshot) {
              const days = snapshot.startDate && snapshot.endDate
                ? Math.max(1, Math.round((Date.parse(`${snapshot.endDate}T00:00:00Z`) - Date.parse(`${snapshot.startDate}T00:00:00Z`)) / 86_400_000) + 1)
                : null;
              setUnderstoodSummary([snapshot.destination, days ? `${days} 天` : null].filter(Boolean).join(" · ") || null);
            }
            onRequestChange?.(request);
          },
          onPlan: plan => { if (isActive()) handlePlanSaved(plan, true); },
        });
        if (!isActive()) return;
        setHasPlanningInterrupted(false);
        generatedCallbackRef.current?.();
        setFeedback({ tone: "success", message: "已生成行程" });
        return;
      }
      const payload = await generatePlanWithRetry({ traceId: operationTraceId, actor: traceId ? "system" : "user", tripId,
        expectedRequestRevision: requestState.requestRevision,
        expectedPlanVersion: currentVersionNumber,
        expectedEditRevision: displayPlan?.isCurrent ? displayPlan.editRevision ?? 0 : currentPlan?.editRevision ?? 0,
        fetcher: businessFetch, signal: controller.signal });
      if (!isActive()) return;
      handlePlanSaved(payload.plan, true);
      setHasPlanningInterrupted(false);
      // Read the latest callback so edits typed during generation remain open.
      generatedCallbackRef.current?.();
      setFeedback({
        tone: payload.plan.validationResults.warnings.length > 0
          ? "info"
          : "success",
        message:
          payload.plan.validationResults.warnings.length > 0
            ? `已生成第 ${payload.plan.versionNumber} 版，有 ${payload.plan.validationResults.warnings.length} 处需要留意。`
            : `已生成第 ${payload.plan.versionNumber} 版`,
      });
    } catch (error) {
      if (!isActive()) return;
      setHasPlanningInterrupted(true);
      setFeedback({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "没能生成行程，原来的版本没有变，稍后再试。",
      });
    } finally {
      if (operationRef.current === operation) {
        abortControllerRef.current = null;
        setIsGenerating(false);
      }
    }
  };

  const startRequestedGeneration = useEffectEvent((traceId?: string) => {
    onRequestRegenerationHandled?.();
    void generatePlan(traceId);
  });
  useEffect(() => {
    const revision = requestRegeneration?.revision;
    if (!canGenerate || revision == null || revision !== requestState.requestRevision || !requestState.confirmed || requestState.hasUnsavedEdits || autoGenerationStartedRef.current === revision) return;
    autoGenerationStartedRef.current = revision;
    startRequestedGeneration(requestRegeneration?.traceId);
  }, [requestRegeneration, requestState.requestRevision, requestState.confirmed, requestState.hasUnsavedEdits, canGenerate]);

  const cancelGeneration = async () => {
    const expectation = generationRef.current;
    if (!abortControllerRef.current || !expectation) return;
    const operation = ++operationRef.current;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsGenerating(false);
    setElapsedSeconds(0);
    setHasPlanningInterrupted(true);
    setFeedback({ tone: "info", message: "已停止等待，正在核对已保存的行程…", persistent: true });
    const controller = new AbortController();
    checkControllerRef.current = controller;
    const isActive = () => operationRef.current === operation && !controller.signal.aborted;
    try {
      const state = await readPlanningState({ tripId, traceId: expectation.traceId, fetcher: businessFetch,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) });
      if (!isActive()) return;
      onTripChange?.(state.trip);
      onRequestChange?.(state.request);
      const saved = expectation.started ? findExpectedPlan(state.plans, expectation) : undefined;
      if (saved) {
        handlePlanSaved(saved, true);
        setHasPlanningInterrupted(false);
        setFeedback(null);
        generatedCallbackRef.current?.();
        return;
      }
      const latest = state.plans.find(plan => plan.isCurrent);
      if (latest) handlePlanSaved(latest);
      setFeedback({ tone: "info", persistent: true, message: latest
        ? `已停止等待。本次新版本尚未保存，当前显示已保存的第 ${latest.versionNumber} 版。你可以手动重试。`
        : "已停止等待。核对时尚未生成新版本，你可以手动重试。" });
    } catch {
      if (!isActive()) return;
      setFeedback({ tone: "error", message: "已停止等待，但暂时无法核对保存结果。请手动重试或刷新查看。" });
    } finally {
      if (operationRef.current === operation) checkControllerRef.current = null;
    }
  };

  const openRequirements = () => {
    onOpenRequirements?.();
    window.requestAnimationFrame(() => {
      document.getElementById("request-workspace")?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const handlePlanSaved = (savedPlan: PlanVersionClient, generated = false) => {
    setPreviewPlan(previous => previous?.tripId === savedPlan.tripId && (previous.versionNumber > savedPlan.versionNumber ||
      previous.versionNumber === savedPlan.versionNumber && (previous.editRevision ?? 0) > (savedPlan.editRevision ?? 0)) ? previous : savedPlan);
    setSavedVersionHistory(previous => previous.some(plan => plan.versionNumber === savedPlan.versionNumber && (plan.editRevision ?? 0) > (savedPlan.editRevision ?? 0)) ? previous : [{
      id: savedPlan.id, versionNumber: savedPlan.versionNumber, editRevision: savedPlan.editRevision ?? 0,
      isCurrent: true, createdAt: savedPlan.createdAt,
    }, ...previous.filter(plan => plan.versionNumber !== savedPlan.versionNumber)
      .map(plan => ({ ...plan, isCurrent: false }))]);
    // The save response already contains the complete current plan. Refreshing
    // this route can race a native-history tab change and reload client drafts.
    // Keep saved version summaries until later server props include them.
    // A URL pinned to the old current version must not select that now-historic
    // version again after a successful save; generation also resets its view.
    if (selectedVersionNumber !== null || generated) {
      const url = new URL(window.location.href);
      url.searchParams.delete("planVersion");
      if (generated) {
        url.searchParams.delete("editRequirements");
        url.searchParams.delete("planningNotice");
        url.searchParams.set("view", "timeline");
        url.searchParams.set("day", "1");
        url.searchParams.delete("event");
      }
      const destination = `${url.pathname}${url.search}${url.hash}`;
      if (destination !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
        router.replace(destination, { scroll: false });
      }
    }
  };

  const handleEventSelect = useCallback((
    eventId: string,
    target: MapLinkTarget,
    dayNumber: number,
  ) => {
    selectEvent(eventId, target, dayNumber);
  }, [selectEvent]);

  const handleCompanionSelect = useCallback((id: string) => {
    const event = displayPlan?.events.find((item) => item.id === id);
    if (event) handleEventSelect(id, "timeline", event.dayNumber);
  }, [displayPlan, handleEventSelect]);

  const handleDayChange = useCallback((dayNumber: number) => {
    setHoveredEventId(null);
    setSelectedDayNumber(dayNumber);
  }, [setSelectedDayNumber]);

  const selectView = (view: PlanView) => {
    setActiveTab(view);
    window.requestAnimationFrame(() => document.getElementById("plan-views")?.scrollIntoView({ block: "start" }));
  };

  return (
    <section
      ref={workspaceRef}
      aria-label="行程总览"
      className={`${styles.workspace} ${styles.editorialWorkspace} editorial-workspace`}
    >
      {displayPlan && requiresUpdate ? (
        <p className="mt-4 flex flex-wrap items-center gap-3 rounded-lg border border-warning-line bg-warning-bg px-4 py-3 text-body text-ink">
          需求改过了，这一版还是按原来的需求排的。
          {requestState.confirmed ? <button type="button" onClick={() => void generatePlan()} disabled={!canGenerate} className="inline-flex h-(--control-h-md) items-center rounded-lg border border-line bg-surface px-4 text-body font-medium text-ink hover:bg-hover">按新需求重新生成</button>
            : <button type="button" onClick={openRequirements} className="inline-flex h-(--control-h-md) items-center rounded-lg border border-line bg-surface px-4 text-body font-medium text-ink hover:bg-hover">去确认需求</button>}
        </p>
      ) : null}

      {feedback && displayPlan ? <div
        role={feedback.tone === "error" ? "alert" : "status"}
        aria-live="polite"
        data-tone={feedback.tone}
        className={styles.feedback}
      >
        {feedback.message}
        {feedback.tone === "error" ? <button type="button" aria-label="关闭提示" onClick={() => setFeedback(null)} className="inline-flex h-(--control-h-sm) items-center rounded-md px-3"><X aria-hidden="true" className="size-4" /></button> : null}
      </div> : null}

      {displayPlan ? (
        <>
          {displayPlan.validationResults.errors.length > 0 ? (
            <div className="mt-4 rounded-lg border border-danger-line bg-danger-bg p-4">
              <h3 className="text-body font-semibold text-danger-fg">
                这一版还有 {displayPlan.validationResults.errors.length} 处要处理
              </h3>
              <ul className="mt-2 space-y-1 text-small leading-6 text-ink">
                {displayPlan.validationResults.errors.map((error) => (
                  <li key={error}>{error}</li>
                ))}
              </ul>
            </div>
          ) : null}

          <div id="plan-views" className={styles.planViews}>
            {activeTab !== "timeline" ? <div className={styles.mobileViewHeading}><h3>{viewTabs.find(([view]) => view === activeTab)?.[1]}</h3></div> : null}
            <div id="plan-tools" className={styles.planTools}>
            <div className={styles.overviewToolbar}>
              <div className={styles.versionTools}>
                <details name="trip-plan-actions" data-toolbar-menu className={styles.versionMenu}>
                  <summary data-testid="plan-version-select">第 {displayPlan.versionNumber} 版<ChevronDown aria-hidden="true" className="size-4" /></summary>
                  <div className={styles.versionOptions}>{versionHistory.map((plan) => <a key={plan.id} href={`/trips/${tripId}?planVersion=${plan.versionNumber}&view=${activeTab}&day=${selectedDayNumber}`} aria-current={plan.versionNumber === displayPlan.versionNumber ? "true" : undefined}>第 {plan.versionNumber} 版<span>{plan.isCurrent ? "当前" : "历史"} · {new Date(plan.createdAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span></a>)}</div>
                </details>
                {(!displayPlan.isCurrent || requiresUpdate) ? <span className="inline-flex h-6 items-center rounded-full bg-warning-bg px-2 text-caption text-warning">{statusLabel}</span> : null}
              </div>
              <div className={styles.toolbar}>
                <button type="button" onClick={() => void generatePlan()} disabled={!canGenerate} className={styles.toolbarButton}><Sparkles aria-hidden="true" className="size-4" />{isGenerating ? "正在生成…" : "重新生成"}</button>
                <details name="trip-plan-actions" data-toolbar-menu className={styles.versionMenu}><summary>导出 <ChevronDown aria-hidden="true" className="size-4" /></summary><div className={styles.versionOptions}>{tripExportFormats.map(([format, label, Icon, description]) => <a key={format} href={`/trips/${tripId}/${format}`}><span className="inline-flex items-center gap-2"><Icon aria-hidden="true" className="size-4 shrink-0" />{label}</span><span>{description}</span></a>)}</div></details>
                {displayPlan.isCurrent && <Link href={`/trips/${tripId}/execute`} className={styles.primaryAction}>开始旅行</Link>}
              </div>
            </div>

            {isGenerating ? <div role="status" data-testid="plan-planning-progress" data-stage={planningStage} className="mt-2 flex items-center gap-3 rounded-lg bg-sunken px-3 py-2 text-small text-ink-secondary">
              <LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" /><span>{planningProgress?.label ?? stageLabel}</span>{understoodSummary ? <span>已理解：{understoodSummary}</span> : planningProgress?.destination ? <span>· {planningProgress.destination}</span> : null}<span>已用时 {Math.floor(elapsedSeconds / 60)}:{String(elapsedSeconds % 60).padStart(2, "0")} · {elapsedSeconds} 秒</span>
              <button type="button" onClick={cancelGeneration} className="ml-auto inline-flex h-(--control-h-sm) items-center rounded-md px-3 text-small font-medium text-ink-secondary hover:bg-hover hover:text-ink">停止等待</button>
            </div> : null}



            </div>


            <div className={styles.workspaceSidebar}>
              <div
                role="tablist"
                aria-label="计划视图"
                aria-orientation="horizontal"
                className={styles.viewTabs}
              >
                {viewTabs.map(([view, label], index) => <button key={view} type="button" role="tab"
                  id={`plan-tab-${view}`} aria-label={label} aria-controls={`plan-panel-${view}`} aria-selected={activeTab === view}
                  tabIndex={activeTab === view ? 0 : -1}
                  onClick={() => setActiveTab(view)} onKeyDown={event => {
                    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                    event.preventDefault();
                    const next = event.key === "Home" ? 0 : event.key === "End" ? viewTabs.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + viewTabs.length) % viewTabs.length;
                    setActiveTab(viewTabs[next][0]); document.getElementById(`plan-tab-${viewTabs[next][0]}`)?.focus();
                  }}>{label}</button>)}
              </div>
            </div>

            <div id="plan-panel-timeline" hidden={activeTab !== "timeline"} role="tabpanel" aria-labelledby="plan-tab-timeline" tabIndex={0}>
              <div data-review="plan-days" role="group" className={styles.chapters} aria-label="选择行程日期">{days.map((day) => <button key={day.dayNumber} type="button" onClick={() => handleDayChange(day.dayNumber)} aria-pressed={day.dayNumber === selectedDay?.dayNumber} className={styles.chapter}>
                <span className={styles.chapterLine}><span className={styles.chapterNumber}>第 {day.dayNumber} 天</span><time dateTime={day.date}>{formatDayDate(day.date)}</time></span><strong title={day.theme}>{day.theme}</strong>
              </button>)}</div>
              {selectedDay ? <div className={styles.companionLayout}>
                <div data-review="plan-day-content" className={styles.timelineColumn}>
                  <div className={styles.dayHeading}><h2>{selectedDay.theme}</h2><time dateTime={selectedDay.date}>{formatDayDate(selectedDay.date)}</time></div>
                  <PlanTimeline tripId={tripId} plan={displayPlan} day={selectedDay} onSaved={handlePlanSaved} selectedEventId={selectedEventId} highlightedEventId={hoveredEventId} onEventHover={setHoveredEventId} onEventSelect={handleEventSelect} onEventClose={clearEvent} isActive={activeTab === "timeline"} advisories={advisoryData.view?.items ?? []} onAdvisories={openAdvisories} />
                </div>
                {activeTab === "timeline" && <PlanCompanion plan={displayPlan} day={selectedDay} selectedEventId={selectedEventId} highlightedEventId={hoveredEventId} onEventHover={setHoveredEventId} advisories={advisoryData} onEventSelect={handleCompanionSelect} onMap={() => setActiveTab("map")} onBudget={() => setActiveTab("budget")} onAdvisories={openAdvisories} />}
              </div> : null}
              {displayPlan.isCurrent ? <div hidden={refinementSuppressed}><QuickReplanBar tripId={tripId} plan={displayPlan} requestState={requestState} onSaved={handlePlanSaved} /></div> : null}
            </div>
            <div id="plan-panel-budget" className="plan-budget-panel" hidden={activeTab !== "budget"} role="tabpanel" aria-labelledby="plan-tab-budget" tabIndex={0}>
              {hasOpenedBudget || activeTab === "budget" ? (
              <PlanBudget
                tripId={tripId}
                plan={displayPlan}
                onSaved={handlePlanSaved}
              />
              ) : null}
            </div>
            <div id="plan-panel-map" hidden={activeTab !== "map"} role="tabpanel" aria-labelledby="plan-tab-map" tabIndex={0}>
              {hasOpenedMap || activeTab === "map" ? (
              <PlanMap key={`${displayPlan.id}/${displayPlan.editRevision ?? 0}`} tripId={tripId} plan={displayPlan} onSaved={(saved, eventId) => {
                if (eventId) mapFocusAfterSave.current = { planId: saved.id, eventId };
                handlePlanSaved(saved);
              }} selectedDayNumber={selectedDayNumber} onDayChange={handleDayChange} selectedEventId={selectedEventId} onEventSelect={handleEventSelect} />
              ) : null}
            </div>
            <div id="plan-panel-checklist" className="plan-checklist-panel" hidden={activeTab !== "checklist"} role="tabpanel" aria-labelledby="plan-tab-checklist" tabIndex={0}>
              {(hasOpenedChecklist || activeTab === "checklist") && <ChecklistPanel key={`${displayPlan.id}/${displayPlan.editRevision ?? 0}`} tripId={tripId} plan={displayPlan} onEvent={handleEventSelect} advisories={advisoryData.view?.items ?? []} onAdvisories={openAdvisories} />}
            </div>
          </div>

        </>
      ) : (
        <div className={styles.emptyPlan} data-testid="planning-recovery-card" aria-busy={isGenerating}>
          <div className={styles.emptyIcon}><Sparkles size={24} aria-hidden="true" /></div>
          <h2>{isGenerating ? "正在显影你的旅程" : feedback?.persistent ? "已停止等待，向往已为你留好" : hasPlanningInterrupted ? "显影暂时中断，向往已为你留好" : "你的旅行想法，已妥善收藏"}</h2>
          <p className={styles.emptySummary}>{planningEmptySummary({ isGenerating, originalRequest, hasPlanningInterrupted })}</p>
          {feedback && !isGenerating ? <p role={feedback.tone === "error" ? "alert" : "status"} className={feedback.tone === "error" ? styles.emptyError : styles.emptyStatus}>{feedback.message}</p> : null}
          <button type="button" onClick={() => void generatePlan()} disabled={!canGenerate} className={styles.recoveryPrimary}>{isGenerating ? <><LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" /><span role="status" data-testid="plan-planning-progress" data-stage={planningStage}>{planningProgress?.label ?? stageLabel}{understoodSummary ? ` · 已理解：${understoodSummary}` : ""} 已用时 {Math.floor(elapsedSeconds / 60)}:{String(elapsedSeconds % 60).padStart(2, "0")} · {elapsedSeconds} 秒</span></> : hasPlanningInterrupted ? "重新显影 →" : "显影旅程"}</button>
          {isGenerating ? <button type="button" onClick={cancelGeneration} className={styles.recoverySecondary}>停止等待</button> : null}
          <button type="button" onClick={openRequirements} className={styles.recoverySecondary}>返回修改向往</button>
        </div>
      )}
      {displayPlan && <TripBottomNav tripId={tripId} active={activeTab} onSelect={selectView} />}
    </section>
  );
}
