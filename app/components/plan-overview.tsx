"use client";
import { businessFetch } from "@/lib/business-fetch";
import { createTripWithPlan, generatePlanWithRetry } from "@/lib/trip-auto-planning";
import { formatDayDate } from "@/lib/trip-format";

import {
  ChevronDown,
  ChevronRight,
  Download,
  PencilLine,
  SlidersHorizontal,
  Sparkles,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  calculateBudgetSummary,
  overspendStatusLabels,
  formatMoneyRange,
  type PlanCostItem,
} from "@/lib/budget";
import {
  buildPlanOverviewDays,
  formatBudgetTarget,
  formatPlanPace,
  formatRequestDateRange,
  formatTravelerCount,
  planRequiresUpdate,
  planStatusLabel,
} from "@/lib/plan-overview";
import { PlanTimeline } from "./plan-timeline";
import type { MapLinkTarget } from "./plan-map";
import { RedlinePanel } from "./redline-panel";
import { TripBottomNav } from "./trip-bottom-nav";
import { AdvisoryPanel, useAdvisories } from "./advisory-panel";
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
import type { ReplanGoal } from "@/lib/replan-goal";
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
const TransportOverview = dynamic(() => import("./transport-overview").then(module => module.TransportOverview), { loading: panelLoading("门到门交通") });
const AccommodationPanel = dynamic(() => import("./accommodation-panel").then(module => module.AccommodationPanel), { loading: panelLoading("住宿推荐") });
const ChecklistPanel = dynamic(() => import("./checklist-panel").then(module => module.ChecklistPanel), { loading: panelLoading("出发前清单") });
const ReplanPanel = dynamic(() => import("./replan-panel").then(module => module.ReplanPanel), { loading: panelLoading("AI 重新规划") });
const viewTabs = [
  ["timeline", "每日行程"], ["budget", "预算"], ["transport", "门到门交通"], ["accommodation", "住宿推荐"],
  ["map", "地图"], ["checklist", "出发前清单"], ["advisories", "行程提醒"], ["replan", "AI 重新规划"],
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
};

export function PlanOverview({
  tripId,
  tripTitle,
  plans,
  planHistory,
  selectedVersionNumber,
  requestState,
  onOpenRequirements,
  onPlanGenerated,
  originalRequest,
  planningNotice,
  initialSearch = "",
}: {
  tripId: string;
  tripTitle: string;
  plans: PlanVersionClient[];
  planHistory?: PlanVersionSummaryClient[];
  selectedVersionNumber: number | null;
  requestState: PlanRequestState;
  onOpenRequirements?: () => void;
  onPlanGenerated?: () => void;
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
  const history = planHistory ?? plans;
  const currentVersionNumber = Math.max(currentPlan?.versionNumber ?? 0, ...savedVersionHistory.map(plan => plan.versionNumber)) || null;
  const versionHistory = [...new Map(
    [...history, ...savedVersionHistory, ...(displayPlan ? [displayPlan] : [])]
      .map(plan => [plan.versionNumber, plan]),
  ).values()].sort((left, right) => right.versionNumber - left.versionNumber)
    .map(plan => ({ ...plan, isCurrent: plan.versionNumber === currentVersionNumber }));
  const [snapshotOpen, setSnapshotOpen] = useState(false);
  const [hoveredEventId, setHoveredEventId] = useState<string | null>(null);
  const [hasOpenedMap, setHasOpenedMap] = useState(false);
  const [hasOpenedBudget, setHasOpenedBudget] = useState(false);
  const [hasOpenedChecklist, setHasOpenedChecklist] = useState(false);
  const [hasOpenedTransport, setHasOpenedTransport] = useState(false);
  const [hasOpenedAccommodation, setHasOpenedAccommodation] = useState(false);
  const [hasOpenedReplan, setHasOpenedReplan] = useState(false);
  const [reminderGoal, setReminderGoal] = useState<{ planId: string; editRevision: number; goal: ReplanGoal } | null>(null);
  const [checklistFocusId, setChecklistFocusId] = useState<string | null>(null);
  const [fallbackTransportDirection, setFallbackTransportDirection] = useState<"departure" | "return">("departure");
  const selectedTransportEvent = displayPlan?.events.find(event => event.id === selectedEventId);
  const transportDirection = selectedTransportEvent?.type === "return_transport" ? "return" : selectedTransportEvent?.type === "departure_transport" ? "departure" : fallbackTransportDirection;
  const [isGenerating, setIsGenerating] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const generatedCallbackRef = useRef(onPlanGenerated);
  const workspaceRef = useRef<HTMLElement>(null);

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
    if (!feedback || feedback.tone === "error" || isGenerating) return;
    const timer = window.setTimeout(() => setFeedback(null), 4500);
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
    if (activeTab === "transport") setHasOpenedTransport(true);
    if (activeTab === "accommodation") setHasOpenedAccommodation(true);
    if (activeTab === "replan") setHasOpenedReplan(true);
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
    const controller = abortControllerRef;
    return () => {
      controller.current?.abort();
    };
  }, []);

  const advisoryData = useAdvisories(tripId, displayPlan);
  const openAdvisories = () => { setActiveTab("advisories"); document.getElementById("plan-views")?.scrollIntoView({ block: "start" }); };
  const canGenerate =
    !isGenerating && (requestState.confirmed || !displayPlan) && !requestState.hasUnsavedEdits;
  const budgetSummary = useMemo(
    () =>
      displayPlan
        ? calculateBudgetSummary(
            displayPlan.costs,
            displayPlan.requestSnapshot,
          )
        : null,
    [displayPlan],
  );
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

  const generatePlan = async () => {
    if (!canGenerate) {
      setFeedback({
        tone: "error",
        message: requestState.hasUnsavedEdits
          ? "请先保存并确认最新需求，再生成基础行程。"
          : "只有当前已确认的需求修订才能生成计划。",
      });
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setIsGenerating(true);
    setFeedback({
      tone: "info",
      message: "正在生成基础行程...页面会保留当前计划，失败不会覆盖。",
    });
    try {
      if (!requestState.confirmed) {
        await createTripWithPlan({ originalRequest, existingTripId: tripId,
          fetcher: businessFetch, signal: controller.signal });
        generatedCallbackRef.current?.();
        router.replace(`/trips/${tripId}`, { scroll: false });
        router.refresh();
        setFeedback({ tone: "success", message: "行程已生成，旅程准备就绪。" });
        return;
      }
      const payload = await generatePlanWithRetry({ tripId,
        expectedRequestRevision: requestState.requestRevision,
        expectedPlanVersion: currentVersionNumber,
        expectedEditRevision: displayPlan?.isCurrent ? displayPlan.editRevision ?? 0 : currentPlan?.editRevision ?? 0,
        fetcher: businessFetch, signal: controller.signal });
      handlePlanSaved(payload.plan, true);
      // Read the latest callback so edits typed during generation remain open.
      generatedCallbackRef.current?.();
      setFeedback({
        tone: payload.plan.validationResults.warnings.length > 0
          ? "info"
          : "success",
        message:
          payload.plan.validationResults.warnings.length > 0
            ? `计划版本 ${payload.plan.versionNumber} 已保存，但存在 ${payload.plan.validationResults.warnings.length} 条需要注意的提醒。`
            : `计划版本 ${payload.plan.versionNumber} 已保存。`,
      });
    } catch (error) {
      if (controller.signal.aborted) {
        setFeedback({
          tone: "info",
          message: "已取消等待生成结果。未收到响应不能确认是否已保存，请重新读取当前计划核对。",
        });
        return;
      }
      setFeedback({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "基础行程生成失败，已有计划没有被覆盖。",
      });
    } finally {
      abortControllerRef.current = null;
      setIsGenerating(false);
    }
  };

  const cancelGeneration = () => {
    abortControllerRef.current?.abort();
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

  const handleTransportDirection = (direction: "departure" | "return") => {
    setFallbackTransportDirection(direction);
    const event = displayPlan?.events.find(item => item.type === `${direction}_transport`);
    if (event) selectEvent(event.id, "transport", event.dayNumber);
  };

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
    window.requestAnimationFrame(() => document.getElementById(view === "more" ? "plan-tools" : "plan-views")?.scrollIntoView({ block: "start" }));
  };

  return (
    <section
      ref={workspaceRef}
      aria-label="行程总览"
      className={styles.workspace}
    >
      {displayPlan && requiresUpdate ? (
        <p className="mt-4 rounded-md bg-clay-soft px-4 py-3 text-base leading-7 text-clay-ink">
          最新需求已经变化；本页仍完整展示这个计划自己的确认快照。请回到需求确认区核对、确认新修订，再生成新计划版本。
        </p>
      ) : null}

      {feedback && displayPlan ? <div
        role="status"
        aria-live="polite"
        className={`${styles.feedback} ${
          feedback?.tone === "error"
            ? "bg-clay-soft text-clay-ink"
            : feedback?.tone === "success"
              ? "bg-sage-soft text-sage"
              : "bg-shell text-graphite"
        }`}
      >
        {feedback.message}
      </div> : null}

      {displayPlan ? (
        <>
          <RedlinePanel key={`${displayPlan.id}/${displayPlan.editRevision ?? 0}`} tripId={tripId} plan={displayPlan} onSaved={handlePlanSaved} onlyRisks={activeTab !== "transport"} />
          {displayPlan.validationResults.errors.length > 0 ? (
            <div className="mt-4 rounded-md border border-clay bg-clay-soft p-4">
              <h3 className="text-base font-semibold text-clay-ink">
                当前存在硬冲突或待补数据
              </h3>
              <ul className="mt-2 space-y-1 text-sm leading-6 text-charcoal">
                {displayPlan.validationResults.errors.map((error) => (
                  <li key={error}>{error}</li>
                ))}
              </ul>
            </div>
          ) : null}

          <div id="plan-views" className={styles.planViews}>
            {activeTab !== "timeline" && activeTab !== "more" ? <div className={styles.mobileViewHeading}><h3>{viewTabs.find(([view]) => view === activeTab)?.[1]}</h3></div> : null}
            <div id="plan-tools" className={styles.planTools} data-mobile-open={activeTab === "more"} role={activeTab === "more" ? "region" : undefined} aria-labelledby={activeTab === "more" ? "plan-tools-title" : undefined}>
            <h3 id="plan-tools-title" className={styles.mobileToolsTitle} aria-label="更多">旅行工具</h3>
            <div className={styles.overviewToolbar}>
              <div className={styles.versionTools}>
                <details name="trip-plan-actions" data-toolbar-menu className={styles.versionMenu}>
                  <summary data-testid="plan-version-select" aria-label={`版本 V${displayPlan.versionNumber}`}>版本 V{displayPlan.versionNumber} · 编辑 {displayPlan.editRevision ?? 0}<ChevronDown size={14} aria-hidden="true" /></summary>
                  <div className={styles.versionOptions}>{versionHistory.map((plan) => <a key={plan.id} href={`/trips/${tripId}?planVersion=${plan.versionNumber}&view=${activeTab}&day=${selectedDayNumber}`} aria-current={plan.versionNumber === displayPlan.versionNumber ? "true" : undefined}>V{plan.versionNumber}<span>{plan.isCurrent ? "当前版本" : "历史版本"}</span></a>)}</div>
                </details>
                {(!displayPlan.isCurrent || requiresUpdate) ? <span className={styles.statusNote}>{statusLabel}</span> : null}
                {requestState.hasUnsavedEdits ? <span className={styles.statusNote}>需求修改未保存</span> : null}
              </div>
              <button type="button" className={styles.snapshotToggle} aria-expanded={snapshotOpen} aria-controls="plan-request-snapshot" onClick={() => setSnapshotOpen(!snapshotOpen)}>
                查看生成此计划时的需求<ChevronDown aria-hidden="true" className="size-4" />
              </button>
              <div className={styles.toolbar}>
                {displayPlan.isCurrent && <Link href={`/trips/${tripId}/execute`} className={styles.primaryAction}>进入旅行执行模式</Link>}
                <details name="trip-plan-actions" data-toolbar-menu className={styles.actionMenu}>
                  <summary><SlidersHorizontal aria-hidden="true" className="size-4" />调整 / 重排行程<ChevronDown aria-hidden="true" className="size-4" /></summary>
                  <div className={styles.actionMenuPanel}>
                    <button type="button" onClick={() => { setActiveTab("replan"); document.getElementById("plan-views")?.scrollIntoView({ behavior: "smooth", block: "start" }); }} className={styles.menuItem}>AI 重新规划</button>
                    <button type="button" onClick={generatePlan} disabled={!canGenerate} className={styles.menuItem}><Sparkles aria-hidden="true" className="size-5" />{isGenerating ? `正在生成... ${elapsedSeconds} 秒` : `生成新计划版本 V${(currentVersionNumber ?? 0) + 1}`}</button>
                    <a href="#request-workspace" onClick={(event) => { event.preventDefault(); openRequirements(); }} className={styles.menuItem}><PencilLine aria-hidden="true" className="size-5" />修改需求</a>
                  </div>
                </details>
                {displayPlan.isCurrent ? <details name="trip-plan-actions" data-toolbar-menu className={styles.actionMenu}>
                  <summary><Download aria-hidden="true" className="size-4" />导出随身资料<ChevronDown aria-hidden="true" className="size-4" /></summary>
                  <div className={styles.actionMenuPanel}>
                    <Link href={`/trips/${tripId}/mobile`} className={styles.menuItem}>手机一页版 · 离线保存</Link>
                    <Link href={`/trips/${tripId}/text`} className={styles.menuItem}>文字导出 · 复制与下载</Link>
                    <Link href={`/trips/${tripId}/pdf`} className={styles.menuItem}>PDF旅行手册 · 保存与打印</Link>
                    <Link href={`/trips/${tripId}/image`} className={styles.menuItem}>旅行长图 · 保存图片</Link>
                  </div>
                </details> : null}
                {isGenerating ? (
                  <button type="button" onClick={cancelGeneration} className="inline-flex min-h-12 items-center justify-center gap-2 rounded-md border border-clay px-5 py-3 text-base font-semibold text-clay-ink transition-colors hover:bg-clay-soft"><XCircle aria-hidden="true" className="size-5" />取消生成</button>
                ) : null}
              </div>

            </div>

            <div id="plan-request-snapshot" className={styles.snapshotPanel} hidden={!snapshotOpen}>
                <dl className="grid gap-x-5 gap-y-4 rounded-2xl border border-[#18221D]/10 bg-white p-5 shadow-sm sm:grid-cols-2 lg:grid-cols-3">
                  <div>
                    <dt className="text-sm text-graphite">旅行标题</dt>
                    <dd className="mt-1 break-words text-base font-semibold text-charcoal">{tripTitle}</dd>
                  </div>
                  <div>
                    <dt className="text-sm text-graphite">目的地</dt>
                    <dd className="mt-1 break-words text-base font-semibold text-charcoal">{displayPlan.requestSnapshot.destination ?? "未确认"}</dd>
                  </div>
                  <div>
                    <dt className="text-sm text-graphite">日期</dt>
                    <dd className="mt-1 text-base font-semibold text-charcoal">{formatRequestDateRange(displayPlan.requestSnapshot)}</dd>
                  </div>
                  <div>
                    <dt className="text-sm text-graphite">人数</dt>
                    <dd className="mt-1 text-base font-semibold text-charcoal">{formatTravelerCount(displayPlan.requestSnapshot)}</dd>
                  </div>
                  <div>
                    <dt className="text-sm text-graphite">节奏</dt>
                    <dd className="mt-1 text-base font-semibold text-charcoal">{formatPlanPace(displayPlan.requestSnapshot)}</dd>
                  </div>
                  <div>
                    <dt className="text-sm text-graphite">费用</dt>
                    <dd className="mt-1 text-base font-semibold text-charcoal">{budgetSummary ? `${formatBudgetTarget(displayPlan.requestSnapshot)}｜预计 ${formatMoneyRange(budgetSummary.totalMinCents, budgetSummary.totalMaxCents)}｜${overspendStatusLabels[budgetSummary.overspendStatus]}` : "费用待核算"}</dd>
                  </div>
                </dl>

            </div>

            {activeTab === "more" && <div className="grid gap-2 py-4">{(["transport", "advisories", "accommodation", "replan"] as const).map(view => <button key={view} type="button" className="flex min-h-(--control-h-lg) items-center justify-between rounded-lg border border-line bg-surface px-4 text-body font-medium text-ink hover:border-line-strong hover:bg-hover active:bg-pressed focus-visible:outline-2 focus-visible:outline-(--focus-color)" onClick={() => selectView(view)}>{viewTabs.find(([key]) => key === view)![1]}<ChevronRight aria-hidden="true" className="size-(--icon-sm)" /></button>)}</div>}
            </div>

            <div className={styles.workspaceSidebar}>
              <div
                role="tablist"
                aria-label="计划视图"
                aria-orientation="horizontal"
                className={styles.viewTabs}
              >
                {viewTabs.map(([view, label], index) => <button key={view} type="button" role="tab"
                  id={`plan-tab-${view}`} aria-controls={`plan-panel-${view}`} aria-selected={activeTab === view}
                  tabIndex={activeTab === view || activeTab === "more" && index === 0 ? 0 : -1}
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
            <div id="plan-panel-transport" hidden={activeTab !== "transport"} role="tabpanel" aria-labelledby="plan-tab-transport" tabIndex={0}>
              {(hasOpenedTransport || activeTab === "transport") && <TransportOverview
                tripId={tripId}
                plan={displayPlan}
                onSaved={handlePlanSaved}
                direction={transportDirection}
                onDirectionChange={handleTransportDirection}
              />}
            </div>
            <div id="plan-panel-accommodation" className="plan-accommodation-panel" hidden={activeTab !== "accommodation"} role="tabpanel" aria-labelledby="plan-tab-accommodation" tabIndex={0}>{(hasOpenedAccommodation || activeTab === "accommodation") && <AccommodationPanel key={`${displayPlan.id}/${displayPlan.editRevision ?? 0}`} tripId={tripId} plan={displayPlan} onSaved={handlePlanSaved} selectedEventId={selectedEventId} selectedDayNumber={selectedDayNumber} onEventChange={(id, day) => selectEvent(id, "accommodation", day)} />}</div>
            <div id="plan-panel-map" hidden={activeTab !== "map"} role="tabpanel" aria-labelledby="plan-tab-map" tabIndex={0}>
              {hasOpenedMap || activeTab === "map" ? (
              <PlanMap key={`${displayPlan.id}/${displayPlan.editRevision ?? 0}`} tripId={tripId} plan={displayPlan} onSaved={handlePlanSaved} selectedDayNumber={selectedDayNumber} onDayChange={handleDayChange} selectedEventId={selectedEventId} onEventSelect={handleEventSelect} />
              ) : null}
            </div>
            <div id="plan-panel-checklist" className="plan-checklist-panel" hidden={activeTab !== "checklist"} role="tabpanel" aria-labelledby="plan-tab-checklist" tabIndex={0}>
              {(hasOpenedChecklist || activeTab === "checklist") && <ChecklistPanel key={`${displayPlan.id}/${displayPlan.editRevision ?? 0}`} tripId={tripId} plan={displayPlan} onEvent={handleEventSelect} advisories={advisoryData.view?.items ?? []} onAdvisories={openAdvisories} focusId={checklistFocusId} />}
            </div>
            <div id="plan-panel-advisories" hidden={activeTab !== "advisories"} role="tabpanel" aria-labelledby="plan-tab-advisories" tabIndex={0}>{activeTab === "advisories" && <AdvisoryPanel data={advisoryData} plan={displayPlan} onEvent={handleEventSelect} onChecklist={(id) => { setChecklistFocusId(id); setActiveTab("checklist"); }} onReplan={goal => { setReminderGoal({ planId: displayPlan.id, editRevision: displayPlan.editRevision ?? 0, goal }); setActiveTab("replan"); }} />}</div>
            <div id="plan-panel-replan" className="plan-replan-panel" hidden={activeTab !== "replan"} role="tabpanel" aria-labelledby="plan-tab-replan" tabIndex={0}>{(hasOpenedReplan || activeTab === "replan") && <ReplanPanel key={`${displayPlan.id}/${displayPlan.editRevision ?? 0}`} tripId={tripId} plan={displayPlan} requestState={requestState} onSaved={handlePlanSaved} onOpenRequirements={openRequirements} initialGoal={reminderGoal?.planId === displayPlan.id && reminderGoal.editRevision === (displayPlan.editRevision ?? 0) ? reminderGoal.goal : null} />}</div>
          </div>

        </>
      ) : (
        <div className={styles.emptyPlan}>
          <div className={styles.emptyIcon}><Sparkles size={30} strokeWidth={1.3} aria-hidden="true" /></div>
          <p className={styles.eyebrow}>A JOURNEY IN THE MAKING</p>
          <h3>你的旅行想法，已妥善收藏</h3>
          <p>{planningNotice || "行程还在等待成形。轻点下方按钮，我们会接着为你安排一路的风景与停留。"}</p>
          <button type="button" onClick={generatePlan} disabled={!canGenerate} className={styles.primaryAction}><Sparkles size={17} aria-hidden="true" />{isGenerating ? `正在生成... ${elapsedSeconds} 秒` : "一键重试生成行程"}</button>
          {isGenerating ? <button type="button" onClick={cancelGeneration} className={styles.textAction}>取消生成</button> : null}
          {feedback ? <p role={feedback.tone === "error" ? "alert" : "status"} className={feedback.tone === "error" ? styles.emptyError : styles.emptyStatus}>{feedback.message}</p> : null}
          <span className={styles.emptyFootnote}>需要调整想法时，可使用右上角的「修改需求 / 重新生成」。</span>
        </div>
      )}
      {displayPlan && <TripBottomNav tripId={tripId} active={activeTab} onSelect={selectView} />}
    </section>
  );
}
