"use client";
import Image from "next/image";
import { businessFetch } from "@/lib/business-fetch";

import {
  CalendarDays,
  ChevronDown,
  Clock3,
  MapPin,
  PencilLine,
  Save,
  SlidersHorizontal,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { formatTripDateTime } from "@/lib/trip-format";
import { tripSummaryBudget, tripSummaryDates, tripSummaryDays, tripSummaryTravelers } from "@/lib/trip-summary";
import { tripDisplayTitle } from "@/lib/trip-title";
import { getTripHardTimeConstraints } from "@/lib/trip-hard-constraints";
import type { GalleryPhoto } from "@/lib/destination-gallery";
import type { PlanVersionSummaryClient } from "@/lib/plan-history";
import { readPlanLocation, type PlanView } from "@/lib/plan-view-state";
import styles from "./trip-editor.module.css";
import { TopoMapCanvas } from "./topo-map-canvas";
import {
  PlanOverview,
  type PlanRequestState,
  type PlanVersionClient,
} from "./plan-overview";
import {
  TripRequestWorkspace,
  type TripRequestClient,
} from "./trip-request-workspace";

type TripEditorTrip = {
  id: string;
  title: string;
  status: string;
  createdAt: string;
  updatedAt: string;
};

type SaveFeedback = {
  tone: "error" | "info" | "success";
  message: string;
};

const MAX_TITLE_LENGTH = 80;
const countCharacters = (text: string) => Array.from(text).length;

async function readApiError(response: Response) {
  const payload = (await response.json().catch(() => null)) as {
    error?: string;
  } | null;
  return (
    payload?.error ??
    "没能保存标题，你写的内容还在。稍后再试一次。"
  );
}

export function TripEditor({
  trip,
  request,
  plans,
  planHistory,
  selectedVersionNumber,
  planningNotice = null,
  initialSearch = "",
  navigation,
  coverPhoto,
}: {
  trip: TripEditorTrip;
  request: TripRequestClient;
  plans: PlanVersionClient[];
  planHistory?: PlanVersionSummaryClient[];
  selectedVersionNumber: number | null;
  planningNotice?: string | null;
  initialSearch?: string;
  navigation?: ReactNode;
  coverPhoto?: GalleryPhoto;
}) {
  const router = useRouter();
  // Entry URLs and incomplete AI runs must never open the detailed editor.
  const [requirementsOpen, setRequirementsOpen] = useState(false);
  const [activeView, setActiveView] = useState<PlanView>(() => readPlanLocation(new URLSearchParams(initialSearch), [], []).view);
  const [quoteExpanded, setQuoteExpanded] = useState(false);
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const requirementsToggleRef = useRef<HTMLButtonElement>(null);
  const [planningNoticeDismissed, setPlanningNoticeDismissed] = useState(false);
  const [currentRequest, setCurrentRequest] = useState(request);
  const [savedTrip, setSavedTrip] = useState(trip);
  const [title, setTitle] = useState(trip.title);
  const [titleBase, setTitleBase] = useState(trip.title);
  const savedTitleRef = useRef(trip.title);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const titleButtonRef = useRef<HTMLButtonElement>(null);
  const requirementsPanelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (isEditingTitle) titleInputRef.current?.focus();
  }, [isEditingTitle]);
  const [feedback, setFeedback] = useState<SaveFeedback | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [requestState, setRequestState] = useState<PlanRequestState>({
    requestRevision: request.requestRevision,
    confirmed:
      request.confirmedRevision === request.requestRevision &&
      request.confirmedRequest !== null,
    hasUnsavedEdits: false,
  });
  const [requestRegeneration, setRequestRegeneration] = useState<{ revision: number; traceId: string } | null>(null);
  const handleRequestStateChange = useCallback(
    (state: PlanRequestState) => setRequestState(previous => state.requestRevision < previous.requestRevision ? previous : state),
    [],
  );
  const handleRequestChange = useCallback((next: TripRequestClient) => {
    setCurrentRequest(previous => next.requestRevision < previous.requestRevision ||
      next.requestRevision === previous.requestRevision && next.updatedAt < previous.updatedAt ? previous : next);
    setRequestState(previous => next.requestRevision < previous.requestRevision ? previous : {
      ...previous, requestRevision: next.requestRevision,
      confirmed: next.confirmedRevision === next.requestRevision && next.confirmedRequest !== null,
    });
  }, []);
  const handleTripChange = useCallback((next: TripEditorTrip) => {
    setSavedTrip(previous => next.updatedAt < previous.updatedAt ? previous : next);
  }, []);
  useEffect(() => { handleRequestChange(request); }, [request, handleRequestChange]);
  useEffect(() => { handleTripChange(trip); }, [trip, handleTripChange]);
  useEffect(() => {
    if (savedTitleRef.current === savedTrip.title) return;
    savedTitleRef.current = savedTrip.title;
    setTitle(current => current === titleBase ? savedTrip.title : current);
    setTitleBase(savedTrip.title);
  }, [savedTrip.title, titleBase]);
  const handleRequestRegenerate = useCallback((revision: number, confirmedRequest: TripRequestClient, traceId: string) => {
    setCurrentRequest(confirmedRequest);
    setRequestState({ requestRevision: revision, confirmed: true, hasUnsavedEdits: false });
    setRequestRegeneration({ revision, traceId });
    setRequirementsOpen(false);
  }, []);
  const handleRequestRegenerationHandled = useCallback(
    () => setRequestRegeneration(null),
    [],
  );

  useEffect(() => {
    if (feedback && feedback.tone === "success") {
      const timer = window.setTimeout(() => setFeedback(null), 3000);
      return () => window.clearTimeout(timer);
    }
  }, [feedback]);

  const isDirty = title !== titleBase;
  const isTitleTooLong = countCharacters(title.trim()) > MAX_TITLE_LENGTH;
  const currentPlan = plans.find((plan) => plan.isCurrent) ?? plans[0];
  const confirmedSnapshot = currentRequest.confirmedRevision === currentRequest.requestRevision
    ? currentRequest.confirmedRequest : null;
  const summarySnapshot = confirmedSnapshot ?? currentRequest.extractedRequest ?? currentPlan?.requestSnapshot;
  const summaryDays = tripSummaryDays(summarySnapshot);
  const summaryTravelers = tripSummaryTravelers(summarySnapshot, confirmedSnapshot || !currentPlan ? currentRequest.originalRequest : undefined);
  const summaryBudget = tripSummaryBudget(summarySnapshot);
  const displayTitle = tripDisplayTitle({ title: savedTrip.title, originalRequest: currentRequest.originalRequest, snapshot: summarySnapshot });
  const originalQuote = currentRequest.originalRequest.replace(/\s+/g, " ").trim();
  const openRequirements = () => {
    setRequirementsOpen(true);
    requestAnimationFrame(() => {
      requirementsPanelRef.current?.scrollIntoView({ block: "start" });
      requirementsPanelRef.current?.querySelector<HTMLElement>("textarea, input, select")?.focus({ preventScroll: true });
    });
  };
  const openTitle = () => {
    if (!isDirty) { setTitle(displayTitle); setTitleBase(displayTitle); }
    setFeedback(null);
    setIsEditingTitle(true);
  };

  const saveTitle = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSaving) {
      setFeedback({
        tone: "error",
        message: "还在保存，稍等一下。",
      });
      return;
    }
    if (title.trim().length === 0) {
      setFeedback({ tone: "error", message: "先写个标题再保存。" });
      return;
    }
    if (isTitleTooLong) {
      setFeedback({
        tone: "error",
        message: `标题最多 ${MAX_TITLE_LENGTH} 个字，删减一些再保存。`,
      });
      return;
    }

    const submittedTitle = title;
    setIsSaving(true);
    setFeedback({ tone: "info", message: "正在保存…" });
    try {
      const response = await businessFetch(`/api/trips/${trip.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: submittedTitle.trim() }),
      });
      if (!response.ok) {
        throw new Error(await readApiError(response));
      }

      const payload = (await response.json()) as { trip: TripEditorTrip };
      setSavedTrip(payload.trip);
      setTitleBase(payload.trip.title);
      setTitle((current) => current === submittedTitle ? payload.trip.title : current);
      setFeedback({
        tone: "success",
        message: "已保存",
      });
      router.refresh();
    } catch (error) {
      setFeedback({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "没能保存标题，你写的内容还在。稍后再试一次。",
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <>
      <header className={`${styles.compactHeader} ${styles.editorialHeader}`} data-testid="compact-trip-header" data-surface="stage" data-compact={activeView !== "timeline"}>
        {coverPhoto ? (
          <div className={styles.compactCoverMedia} aria-hidden="true">
            <Image fill preload sizes="100vw" src={coverPhoto.src} alt="" className="object-cover" style={{ objectPosition: coverPhoto.position }} />
          </div>
        ) : null}
        <div className={styles.compactCoverShade} aria-hidden="true" />

        <div className={`trip-cover-inner ${styles.compactCoverInner}`}>
        <div className={styles.breadcrumbBar}>{navigation}</div>
        <div className={styles.compactBody}>
          <div className={styles.compactCopy}>
            <h1 className={styles.compactTitle}>
              <button type="button" className="group inline-flex min-w-0 w-fit max-w-full items-center gap-2 text-left" ref={titleButtonRef} onClick={openTitle} aria-label={`修改旅行标题：${displayTitle}`}>
                {displayTitle}<PencilLine aria-hidden="true" className="size-4 shrink-0 text-stage-fg-tertiary group-hover:text-stage-fg" />
              </button>
            </h1>
            {originalQuote && originalQuote !== displayTitle ? <div className={styles.quoteArea}>
              <blockquote id="trip-original-quote" className={styles.compactQuote} data-expanded={quoteExpanded} title={originalQuote} aria-label="出发灵感" data-testid="trip-original-quote">“{originalQuote}”</blockquote>
              {originalQuote.length > 64 ? <button type="button" className={styles.quoteToggle} aria-expanded={quoteExpanded} aria-controls="trip-original-quote" onClick={() => setQuoteExpanded(value => !value)}>{quoteExpanded ? "收起原话" : "展开原话"}</button> : null}
            </div> : null}

            <span aria-label="行程概要" className={styles.compactTags}>
              <span><MapPin aria-hidden="true" size={14} className="shrink-0" />{summarySnapshot?.destination ?? "目的地待补充"}</span>
              <span><CalendarDays aria-hidden="true" size={14} className="shrink-0" />{tripSummaryDates(summarySnapshot)}{summaryDays ? `，共 ${summaryDays} 天` : ""}</span>
              {summaryTravelers ? <span><Users aria-hidden="true" size={14} className="shrink-0" />{summaryTravelers}</span> : null}
              {summaryBudget ? <span><Wallet aria-hidden="true" size={14} className="shrink-0" />{summaryBudget}</span> : null}
              {getTripHardTimeConstraints(summarySnapshot).map((constraint) => <span className={styles.compactHardTime} key={`${constraint.kind}-${constraint.date}-${constraint.time}`}><Clock3 aria-hidden="true" size={14} className="shrink-0" />{constraint.label}</span>)}
            </span>
            {coverPhoto?.identity ? <p className={styles.coverCredit}>照片：<a href={coverPhoto.source} target="_blank" rel="noreferrer" className="underline">{coverPhoto.author}</a>，<a href={coverPhoto.licenseUrl} target="_blank" rel="noreferrer" className="underline">{coverPhoto.license}</a>，已裁切</p> : null}
          </div>

          <div className={styles.compactActionPanel}>
            <button ref={requirementsToggleRef} type="button" onClick={() => requirementsOpen ? setRequirementsOpen(false) : openRequirements()} aria-expanded={requirementsOpen} aria-controls="trip-requirements-panel" className={styles.compactAction}>
              <SlidersHorizontal aria-hidden="true" size={14} />修改需求
              <ChevronDown aria-hidden="true" size={14} className={`transition-transform duration-(--dur-fast) ${requirementsOpen ? "rotate-180" : ""}`} />
            </button>
          </div>
        </div>
        {isDirty || requestState.hasUnsavedEdits ? <p className={styles.unsavedNote} role="status">{isDirty ? "标题有修改未保存" : "需求有修改未保存"}{isDirty && requestState.hasUnsavedEdits ? "，需求也有修改未保存" : ""}</p> : null}
        </div>
      </header>

      <div className={`${styles.editorShell} ${styles.editorialShell}`}><TopoMapCanvas compact />
      <form
        onSubmit={saveTitle}
        hidden={!isEditingTitle}
        className={styles.titleForm}
      >
        <div className="flex items-center justify-between gap-3">
        <label htmlFor="trip-title" className="text-title text-ink">
          旅行标题
        </label>
        <button type="button" onClick={() => { setIsEditingTitle(false); titleButtonRef.current?.focus(); }} className={styles.closeButton} aria-label="收起标题编辑"><X aria-hidden="true" size={18} /></button>
        </div>
        <input
          ref={titleInputRef}
          id="trip-title"
          name="trip-title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          maxLength={MAX_TITLE_LENGTH * 2}
          aria-invalid={isTitleTooLong || feedback?.tone === "error"}
          aria-describedby={feedback ? "trip-editor-feedback" : undefined}
          className="mt-3 h-(--input-h) w-full rounded-lg border border-line bg-surface px-4 text-body text-ink focus-visible:border-accent focus-visible:shadow-ring-focus focus-visible:outline-none aria-invalid:border-danger-line"
        />
      {feedback ? <div
        id="trip-editor-feedback"
        aria-live="polite"
        className={`mt-2 rounded-md border px-3 py-2 text-small ${
          feedback.tone === "error"
            ? "border-danger-line bg-danger-bg text-danger"
            : feedback.tone === "success"
              ? "border-success-line bg-success-bg text-success"
              : "sr-only"
        }`}
      >
        {feedback.message}
      </div> : null}
        <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <button
            type="submit"
            disabled={isSaving || !isDirty}
            aria-busy={isSaving}
            className="app-primary-cta inline-flex h-(--control-h-lg) items-center justify-center gap-2 px-5 text-label"
          >
            <Save aria-hidden="true" className="size-4" />
            {isSaving ? "正在保存…" : "保存标题"}
          </button>
          <span className="text-caption text-ink-tertiary">上次保存于 {formatTripDateTime(new Date(savedTrip.updatedAt))}</span>
        </div>

      </form>

      <div ref={requirementsPanelRef} id="trip-requirements-panel" hidden={!requirementsOpen} className={styles.requirementsPanel}>
      <div className="flex justify-end"><button type="button" onClick={() => { setRequirementsOpen(false); requirementsToggleRef.current?.focus(); }} className={styles.closeButton} aria-label="收起需求编辑"><X aria-hidden="true" size={18} /></button></div>
      <TripRequestWorkspace
        initialRequest={currentRequest}
        onStateChange={handleRequestStateChange}
        onRecordChange={handleRequestChange}
        onRegenerate={handleRequestRegenerate}
      />
      </div>

      <PlanOverview
        tripId={trip.id}
        originalRequest={currentRequest.originalRequest}
        initialSearch={initialSearch}
        planningNotice={planningNoticeDismissed ? null : planningNotice}
        plans={plans}
        planHistory={planHistory}
        selectedVersionNumber={selectedVersionNumber}
        requestState={requestState}
        onViewChange={setActiveView}
        refinementSuppressed={requirementsOpen || isEditingTitle}
        onRequestChange={handleRequestChange}
        onTripChange={handleTripChange}
        onOpenRequirements={openRequirements}
        requestRegeneration={requestRegeneration}
        onRequestRegenerationHandled={handleRequestRegenerationHandled}
        onPlanGenerated={() => {
          setPlanningNoticeDismissed(true);
          if (!requestState.hasUnsavedEdits) setRequirementsOpen(false);
          if (!isDirty) setIsEditingTitle(false);
        }}
      />




      </div>
    </>
  );
}
