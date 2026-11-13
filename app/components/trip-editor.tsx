"use client";
import Image from "next/image";
import { TripDeleteButton } from "../trips/trip-delete-button";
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
import styles from "./trip-editor.module.css";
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
    `保存失败（HTTP ${response.status}）。你正在编辑的内容没有丢，请稍后重试。`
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
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const requirementsToggleRef = useRef<HTMLButtonElement>(null);
  const [planningNoticeDismissed, setPlanningNoticeDismissed] = useState(false);
  const [currentRequest, setCurrentRequest] = useState(request);
  const [savedTrip, setSavedTrip] = useState(trip);
  const [title, setTitle] = useState(trip.title);
  const [titleBase, setTitleBase] = useState(trip.title);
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
  const handleRequestStateChange = useCallback(
    (state: PlanRequestState) => setRequestState(state),
    [],
  );

  const isDirty = title !== titleBase;
  const isTitleTooLong = countCharacters(title.trim()) > MAX_TITLE_LENGTH;
  const currentPlan = plans.find((plan) => plan.isCurrent) ?? plans[0];
  const confirmedSnapshot = currentRequest.confirmedRevision === currentRequest.requestRevision
    ? currentRequest.confirmedRequest : null;
  const summarySnapshot = confirmedSnapshot ?? currentPlan?.requestSnapshot ?? currentRequest.extractedRequest;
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
        message: "正在保存标题，请稍候，不要重复点击。",
      });
      return;
    }
    if (title.trim().length === 0) {
      setFeedback({ tone: "error", message: "旅行标题不能为空。" });
      return;
    }
    if (isTitleTooLong) {
      setFeedback({
        tone: "error",
        message: `标题过长：最多 ${MAX_TITLE_LENGTH} 字。`,
      });
      return;
    }

    const submittedTitle = title;
    setIsSaving(true);
    setFeedback({ tone: "info", message: "正在保存标题..." });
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
        message: "标题已保存。",
      });
      router.refresh();
    } catch (error) {
      setFeedback({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "保存失败。你正在编辑的内容没有丢，请稍后重试。",
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <>
      <header className={styles.compactHeader} data-testid="compact-trip-header" data-surface="stage">
        {coverPhoto ? (
          <div className={styles.compactCoverMedia} aria-hidden="true">
            <Image fill preload sizes="100vw" src={coverPhoto.src} alt="" className="h-full w-full object-cover" style={{ objectPosition: coverPhoto.position }} />
          </div>
        ) : null}
        <div className={styles.compactCoverShade} aria-hidden="true" />

        <div className={`trip-cover-inner ${styles.compactCoverInner}`}>
        <div className={styles.breadcrumbBar}>{navigation}</div>
        <div className={styles.compactBody}>
          <div className={styles.compactCopy}>
            <h1 className={styles.compactTitle} aria-label={displayTitle}>
              <button type="button" className="inline-flex min-w-0 w-full items-center gap-2 text-left" ref={titleButtonRef} onClick={openTitle} aria-label={`修改旅行标题：${displayTitle}`}>
                {displayTitle}<PencilLine aria-hidden="true" className="size-4 shrink-0 text-white/70" />
              </button>
            </h1>
            {originalQuote && originalQuote !== displayTitle ? <blockquote className={styles.compactQuote} title={originalQuote} aria-label="出发灵感" data-testid="trip-original-quote">“{originalQuote}”</blockquote> : null}
            {coverPhoto?.identity ? <p className="text-xs text-white/75">照片：<a href={coverPhoto.source} target="_blank" rel="noreferrer" className="underline">{coverPhoto.author}</a> · <a href={coverPhoto.licenseUrl} target="_blank" rel="noreferrer" className="underline">{coverPhoto.license}</a> · {coverPhoto.modification}</p> : coverPhoto?.src.endsWith("/neutral-cover.svg") ? <p className="text-xs text-white/75">中性旅行意象 · 非目的地实景</p> : null}
            <span aria-label="当前生效的旅行要素" className={styles.compactTags}>
              <span><MapPin aria-hidden="true" size={14} className="shrink-0" />{summarySnapshot?.destination ?? "目的地待补充"}</span>
              <span><CalendarDays aria-hidden="true" size={14} className="shrink-0" />{tripSummaryDates(summarySnapshot)}{summaryDays ? ` · ${summaryDays} 天` : ""}</span>
              {summaryTravelers ? <span><Users aria-hidden="true" size={14} className="shrink-0" />{summaryTravelers}</span> : null}
              {summaryBudget ? <span><Wallet aria-hidden="true" size={14} className="shrink-0" />{summaryBudget}</span> : null}
              {getTripHardTimeConstraints(summarySnapshot).map((constraint) => <span className={styles.compactHardTime} key={`${constraint.kind}-${constraint.date}-${constraint.time}`}><Clock3 aria-hidden="true" size={14} className="shrink-0" />{constraint.label}</span>)}
            </span>
          </div>

          <div className={styles.compactActionPanel}>
            <button ref={requirementsToggleRef} type="button" onClick={() => requirementsOpen ? setRequirementsOpen(false) : openRequirements()} aria-expanded={requirementsOpen} aria-controls="trip-requirements-panel" className={`${styles.compactAction} backdrop-blur-md`}>
              <SlidersHorizontal aria-hidden="true" size={14} />修改需求 / 重新生成
              <ChevronDown aria-hidden="true" size={14} className={requirementsOpen ? "rotate-180" : undefined} />
            </button>
          </div>
        </div>
        {isDirty || requestState.hasUnsavedEdits ? <p className={styles.unsavedNote} role="status">{isDirty ? "标题未保存" : "需求有未保存修改"}{isDirty && requestState.hasUnsavedEdits ? " · 需求有未保存修改" : ""}</p> : null}
        </div>
      </header>

      <div className={styles.editorShell}>
      <div hidden={!isEditingTitle}>
      <form
        onSubmit={saveTitle}
        className={styles.titleForm}
      >
        <div className="flex items-center justify-between gap-3">
        <label htmlFor="trip-title" className="text-lg font-semibold text-charcoal">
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
          className="mt-3 min-h-12 w-full rounded-md border border-sand bg-white px-4 py-3 text-base leading-7 text-charcoal focus:border-sage focus:outline-none"
        />
        <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <button
            type="submit"
            disabled={isSaving || !isDirty}
            className="inline-flex min-h-12 items-center justify-center gap-2 rounded-md bg-sage px-5 py-3 text-base font-semibold text-white transition-colors hover:bg-focus disabled:cursor-not-allowed disabled:bg-graphite/70"
          >
            <Save aria-hidden="true" className="size-5" />
            {isSaving ? "正在保存..." : "保存标题"}
          </button>
          <span className="text-xs text-graphite">已保存 · {formatTripDateTime(new Date(savedTrip.updatedAt))}</span>
          <TripDeleteButton tripId={trip.id} tripTitle={displayTitle} label="删除旅行" testId="trip-editor-delete" className="inline-flex min-h-12 items-center justify-center gap-2 rounded-md border border-clay px-5 py-3 text-base font-semibold text-clay-ink hover:bg-clay-soft" />
        </div>
      {feedback ? <div
        id="trip-editor-feedback"
        aria-live="polite"
        className={`min-h-11 rounded-md px-4 py-3 text-base leading-7 ${
          feedback?.tone === "error"
            ? "bg-clay-soft text-clay-ink"
            : feedback?.tone === "success"
              ? "bg-sage-soft text-sage"
              : "bg-shell text-graphite"
        }`}
      >
        {feedback.message}
      </div> : null}
      </form>
      </div>

      <div ref={requirementsPanelRef} id="trip-requirements-panel" hidden={!requirementsOpen} className={styles.requirementsPanel}>
      <div className={styles.panelHeading}><p>按你的心意，微调这趟旅程。</p><button type="button" onClick={() => { setRequirementsOpen(false); requirementsToggleRef.current?.focus(); }} className={styles.closeButton} aria-label="收起需求编辑"><X aria-hidden="true" size={18} /></button></div>
      <TripRequestWorkspace
        initialRequest={request}
        onStateChange={handleRequestStateChange}
        onRecordChange={setCurrentRequest}
      />
      </div>

      <PlanOverview
        tripId={trip.id}
        tripTitle={displayTitle}
        originalRequest={currentRequest.originalRequest}
        initialSearch={initialSearch}
        planningNotice={planningNoticeDismissed ? null : planningNotice}
        plans={plans}
        planHistory={planHistory}
        selectedVersionNumber={selectedVersionNumber}
        requestState={requestState}
        onOpenRequirements={openRequirements}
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
