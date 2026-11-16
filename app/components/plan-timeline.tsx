"use client";
import { businessFetch } from "@/lib/business-fetch";

import {
  ArrowDown,
  BedDouble,
  BriefcaseBusiness,
  CircleAlert,
  ChevronDown,
  ChevronRight,
  BookOpenCheck,
  Leaf,
  Lock,
  MapPin,
  PencilLine,
  Save,
  RefreshCw,
  Sofa,
  TrainFront,
  Trash2,
  Utensils,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  formatPlanEventTimeRange,
  type PlanOverviewDay,
} from "@/lib/plan-overview";
import { eventCostSummary } from "@/lib/budget";
import {
  planEventEnd,
  planEventStart,
  planEventDurationSeconds,
  sortPlanEvents,
  type PlanEvent,
  type PlanEventStatus,
} from "@/lib/plan";
import type { PlanVersionClient } from "./plan-overview";
import type { EvidenceFactClient, EvidenceField } from "@/lib/evidence";
import { effectiveEvidenceStatus, evidenceFieldLabels, evidenceStatusLabels } from "@/lib/evidence";
import { numberPlanEvents } from "@/lib/map-link";
import { RouteSummary, routeModeLabels } from "./route-summary";
import { EvidenceDrawer } from "./evidence-drawer";
import type { AdvisoryItem } from "@/lib/advisories";
import { AttractionTimelineCard } from "./attraction-card";
import { RestaurantTimelineCard } from "./restaurant-card";
import type { MapLinkTarget } from "./plan-map";
import { useVersionedDraft } from "./use-versioned-draft";
import { predepartureBriefingIds, timelinePresentation } from "@/lib/timeline-presentation";
import { sanitizeTravelerText } from "@/lib/content-sanitizer";
import { projectActivityExposure, exposureLabels, activitySourceLabels, type ActivityExposure } from "@/lib/activity-conditions";
import styles from "./plan-timeline.module.css";

const eventStatusLabels: Record<PlanEventStatus, string> = {
  suggested: "AI 建议",
  confirmed: "已确认",
};

type Draft = {
  startTime: string;
  durationMinutes: number;
  note: string;
  locked: boolean;
  status: PlanEventStatus;
  exposure: ActivityExposure;
  effortSteps: string;
  effortWalkingMeters: string;
  effortWalkingMinutes: string;
  effortAscentMeters: string;
  effortCableCar: "unknown" | "yes" | "no";
  conditionsQuote: string;
  confirmConditions: boolean;
};

type Feedback = {
  tone: "error" | "info" | "success";
  message: string;
};

function createDraft(event: PlanEvent): Draft {
  return {
    startTime: event.startTime,
    durationMinutes: Math.max(
      1,
      Math.round(planEventDurationSeconds(event) / 60),
    ),
    note: event.note ?? "",
    locked: event.locked ?? false,
    status: event.status ?? "suggested",
    exposure: event.exposure ?? "unknown",
    effortSteps: event.effort?.steps == null ? "" : String(event.effort.steps),
    effortWalkingMeters: event.effort?.walkingDistanceMeters == null ? "" : String(event.effort.walkingDistanceMeters),
    effortWalkingMinutes: event.effort?.walkingDurationMinutes == null ? "" : String(event.effort.walkingDurationMinutes),
    effortAscentMeters: event.effort?.ascentMeters == null ? "" : String(event.effort.ascentMeters),
    effortCableCar: event.effort?.requiresCableCar == null ? "unknown" : event.effort.requiresCableCar ? "yes" : "no",
    conditionsQuote: event.exposureSource?.quote ?? event.effort?.source.quote ?? "",
    confirmConditions: false,
  };
}

const draftFieldLabels: Record<keyof Draft, string> = {
  startTime: "开始时间", durationMinutes: "时长", note: "备注", locked: "锁定", status: "确认情况",
  exposure: "室内还是户外", effortSteps: "台阶数", effortWalkingMeters: "步行距离", effortAscentMeters: "爬升", conditionsQuote: "环境与体力说明", confirmConditions: "确认勾选",
  effortWalkingMinutes: "步行时长", effortCableCar: "要不要坐索道",
};
const equalDraftField = (field: keyof Draft, left: Draft[keyof Draft], right: Draft[keyof Draft]) =>
  field === "note" ? String(left).trim() === String(right).trim() : Object.is(left, right);
const incomingDraftValue = (field: keyof Draft, value: Draft[keyof Draft]) => {
  if (field === "status") return eventStatusLabels[value as PlanEventStatus];
  if (field === "locked") return value ? "已锁定" : "未锁定";
  return String(value) || "（没填）";
};

function formatGap(minutes: number) {
  if (minutes < 60) return `${minutes} 分钟`;
  const wholeHours = Math.floor(minutes / 60), restMinutes = minutes % 60;
  return restMinutes ? `${wholeHours} 小时 ${restMinutes} 分钟` : `${wholeHours} 小时`;
}

function formatCardCost(minCents: number | null, maxCents: number | null) {
  if (minCents === null) return "费用待确认";
  if (minCents === 0 && (maxCents ?? 0) === 0) return "免费";
  const min = minCents / 100;
  const max = maxCents === null || maxCents === minCents ? null : maxCents / 100;
  const amount = (value: number) => Number.isInteger(value) ? `${value}` : value.toFixed(2);
  return max === null ? `¥${amount(min)}` : `¥${amount(min)}–${amount(max)}`;
}

function connectionLabel(current: PlanEvent, next: PlanEvent) {
  if (current.ticketTimingPending || next.ticketTimingPending) {
    return "车票时间待补或有冲突，前后衔接要重新算";
  }
  const gapMinutes = Math.round(
    (planEventStart(next).getTime() - planEventEnd(current).getTime()) /
      60_000,
  );
  if (gapMinutes < 0) {
    return "和下一项时间冲突，改一下时间";
  }
  if (next.dayNumber !== current.dayNumber) return `第二天 ${next.startTime} 继续`;
  return gapMinutes === 0 ? null : `预留 ${formatGap(gapMinutes)}`;
}

async function readApiError(response: Response) {
  console.error(response.status);
  const payload = (await response.json().catch(() => null)) as {
    error?: string;
  } | null;
  return (
    payload?.error ??
    "没能保存这次修改，行程没有变化。请稍后再试。"
  );
}

function notePresentation(note: string | null | undefined) {
  const text = sanitizeTravelerText(note);
  const expandable = text.length > 140 || text.split("\n").length > 4;
  if (!expandable) return { text, expandable, preview: text, keyDetails: [] as string[] };

  const sentences = text.split(/(?<=[。！？!?；;])|\n+/).map((sentence) => sentence.trim()).filter(Boolean);
  const firstSentence = sentences[0] ?? text;
  const important = (sentence: string) => /硬时间|不可推迟|必须|不得|最晚|截止|不晚于|不迟于|检票|登机|已购|已出票/.test(sentence);
  const preview = important(firstSentence) || firstSentence.length <= 110
    ? firstSentence
    : `${firstSentence.slice(0, 110)}…`;
  const keyDetails = sentences.slice(1).filter(important).slice(0, 1);

  return { text, expandable, preview, keyDetails };
}

function EventNote({ note, compact = false }: { note: string | null | undefined; compact?: boolean }) {
  const { text, preview, keyDetails } = notePresentation(note);
  if (!text) return null;
  return <span data-testid={compact ? undefined : "timeline-event-note"} className={compact ? styles.briefingNote : styles.notePreview}>
    <span>{preview}</span>
    {keyDetails.length ? <span className={styles.noteKeyDetails} data-testid="timeline-note-key-details">{keyDetails.map((sentence, index) => <span key={index}>{sentence}</span>)}</span> : null}
  </span>;
}

function EventNoteDetails({ note, eventTitle, compact }: { note: string | null | undefined; eventTitle: string; compact: boolean }) {
  const { text, expandable } = notePresentation(note);
  if (!expandable) return null;
  return <details className={`${styles.noteDetails} ${compact ? styles.briefingNoteDetails : ""}`}>
    <summary aria-label={`完整备注：${eventTitle}`}><ChevronDown aria-hidden="true" className="size-4" />查看完整备注</summary>
    <p className={styles.noteFullText} data-testid="timeline-note-full-text">{text}</p>
  </details>;
}

export function PlanTimeline({
  tripId,
  plan,
  day,
  onSaved,
  selectedEventId,
  highlightedEventId,
  onEventHover,
  onEventSelect,
  onEventClose,
  isActive = true,
  advisories = [],
  onAdvisories,
}: {
  tripId: string;
  plan: PlanVersionClient;
  day: PlanOverviewDay;
  onSaved: (plan: PlanVersionClient) => void;
  selectedEventId: string | null;
  highlightedEventId?: string | null;
  onEventHover?: (eventId: string | null) => void;
  onEventSelect: (eventId: string, target: MapLinkTarget, dayNumber: number) => void;
  onEventClose?: () => void;
  isActive?: boolean;
  advisories?: AdvisoryItem[];
  onAdvisories?: () => void;
}) {
  const selectedEvent = plan.events.find((event) => event.id === selectedEventId);
  const sourceDraft = useMemo(() => selectedEvent ? createDraft(selectedEvent) : null, [selectedEvent]);
  const { draft, setDraft, resetDraft, acknowledgeSaved, conflicts } = useVersionedDraft({
    scope: tripId, version: `${plan.id}/${plan.editRevision ?? 0}`, itemId: selectedEventId, source: sourceDraft, equal: equalDraftField,
  });
  const [isSaving, setIsSaving] = useState(false);
  const [removeRequested, setRemoveRequested] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  useEffect(() => { if (feedback?.tone !== "success") return; const timer = window.setTimeout(() => setFeedback(null), 3000); return () => window.clearTimeout(timer); }, [feedback]);
  const [evidenceFacts, setEvidenceFacts] = useState<EvidenceFactClient[]>(
    plan.evidenceFacts ?? [],
  );
  const [drawerField, setDrawerField] = useState<EvidenceField | null>(null);
  const [closedEditorEventId, setClosedEditorEventId] = useState<string | null>(null);
  const editorRef = useRef<HTMLElement>(null);
  const conditionsRef = useRef<HTMLDetailsElement>(null);
  const visibleEditorEventId = selectedEvent && draft && selectedEvent.dayNumber === day.dayNumber && selectedEvent.id !== closedEditorEventId
    ? selectedEvent.id : null;
  const scope = `${tripId}/${plan.id}/${plan.editRevision ?? 0}`;
  const activeScope = useRef<string | null>(scope);
  useEffect(() => {
    activeScope.current = scope;
    return () => { activeScope.current = null; };
  }, [scope]);
  const currentFacts = evidenceFacts.filter((fact) => fact.planVersionId === plan.id)
    .map((fact) => ({ ...fact, effectiveStatus: effectiveEvidenceStatus(fact) }));
  const numberedEvents = useMemo(() => numberPlanEvents(day.events), [day.events]);
  const briefingIds = useMemo(() => predepartureBriefingIds(day.events), [day.events]);

  const nextDayFirstEvent = useMemo(() => {
    const nextDayEvents = plan.events.filter(
      (event) => event.dayNumber === day.dayNumber + 1,
    );
    return sortPlanEvents(nextDayEvents)[0];
  }, [plan.events, day.dayNumber]);

  useEffect(() => {
    setRemoveRequested(false);
  }, [plan.id, selectedEventId]);

  useEffect(() => {
    setClosedEditorEventId(null);
  }, [selectedEventId]);

  useEffect(() => {
    if (!isActive || !visibleEditorEventId) return;
    const frame = window.requestAnimationFrame(() => {
      const editor = editorRef.current;
      if (!editor) return;
      // Keep arrow-key navigation on the tablist when it reveals this panel.
      if (document.activeElement?.getAttribute("role") === "tab" && document.activeElement.getAttribute("aria-selected") === "true") return;
      editor.focus({ preventScroll: true });
      editor.scrollIntoView({ block: "start" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isActive, visibleEditorEventId]);

  const closeEditor = () => {
    if (!selectedEventId) return;
    const triggerId = `timeline-event-trigger-${selectedEventId}`;
    setClosedEditorEventId(selectedEventId);
    setDrawerField(null);
    onEventClose?.();
    window.requestAnimationFrame(() => document.getElementById(triggerId)?.focus());
  };

  useEffect(() => {
    setEvidenceFacts(plan.evidenceFacts ?? []);
  }, [plan.id, plan.editRevision, plan.evidenceFacts]);

  const canEdit = plan.isCurrent;
  const originalLocked = selectedEvent?.locked ?? false;
  const ticketManaged = Boolean(selectedEvent?.ticketManaged);
  const fixedEvent =
    selectedEvent?.type === "departure_transport" ||
    selectedEvent?.type === "return_transport";
  const fieldsDisabled = !canEdit || isSaving || (originalLocked && draft?.locked !== false) || ticketManaged;
  const selectedFact = (field: EvidenceField) =>
    currentFacts.find(
      (fact) => fact.targetId === selectedEvent?.id && fact.field === field,
    ) ?? null;

  const saveEdit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canEdit || !selectedEvent || !draft || ticketManaged) {
      return;
    }

    setIsSaving(true);
    setFeedback({ tone: "info", message: "正在保存修改…" });
    const submitted = draft;
    const editableChanged = sourceDraft && (draft.startTime !== sourceDraft.startTime || draft.durationMinutes !== sourceDraft.durationMinutes ||
      draft.note !== sourceDraft.note || draft.status !== sourceDraft.status || draft.confirmConditions || removeRequested);
    const releaseProtection = !draft.locked && Boolean(editableChanged) &&
      (originalLocked || selectedEvent.status === "confirmed" && draft.status === "suggested");
    try {
      const conditionFields = ["exposure", "effortSteps", "effortWalkingMeters", "effortWalkingMinutes", "effortAscentMeters", "effortCableCar", "conditionsQuote"] as const;
      if (!removeRequested && sourceDraft && conditionFields.some(key => draft[key] !== sourceDraft[key]) && !draft.confirmConditions) {
        if (conditionsRef.current) conditionsRef.current.open = true;
        throw new Error("环境或体力改过了，勾选下面的确认后再保存。");
      }
      const numericCondition = (value: string) => value.trim() === "" ? null : Number(value);
      const response = await businessFetch(
        `/api/trips/${tripId}/plans/${plan.versionNumber}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "event",
            expectedEditRevision: plan.editRevision ?? 0,
            releaseProtection,
            eventId: selectedEvent.id,
            startTime: submitted.startTime,
            durationMinutes: submitted.durationMinutes,
            timeEdit: submitted.startTime !== sourceDraft?.startTime || submitted.durationMinutes !== sourceDraft?.durationMinutes ? "start_duration" : "preserve",
            note: submitted.note.trim() ? submitted.note : null,
            locked: submitted.locked,
            status: submitted.status,
            remove: removeRequested,
            activityConditions: submitted.confirmConditions && !removeRequested ? {
              exposure: submitted.exposure,
              effort: { version: 1, level: selectedEvent.effort?.level ?? "unknown", walkingDurationMinutes: numericCondition(submitted.effortWalkingMinutes),
                requiresCableCar: submitted.effortCableCar === "unknown" ? null : submitted.effortCableCar === "yes", steps: numericCondition(submitted.effortSteps),
                walkingDistanceMeters: numericCondition(submitted.effortWalkingMeters), ascentMeters: numericCondition(submitted.effortAscentMeters) },
              quote: submitted.conditionsQuote,
            } : undefined,
          }),
        },
      );
      if (!response.ok) {
        throw new Error(await readApiError(response));
      }

      const payload = (await response.json()) as { plan: PlanVersionClient };
      const savedEvent = payload.plan.events.find((item) => item.id === selectedEvent.id);
      if (savedEvent) acknowledgeSaved(savedEvent.id, createDraft(savedEvent), `${payload.plan.id}/${payload.plan.editRevision ?? 0}`);
      onSaved(payload.plan);
      setFeedback({
        tone: "success",
        message: payload.plan.mutationStatus === "unchanged" ? "内容没有变化"
          : `已保存为第 ${payload.plan.versionNumber} 版`,
      });
    } catch (error) {
      setFeedback({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "没能保存这次修改，行程没有变化。请稍后再试。",
      });
    } finally {
      setIsSaving(false);
    }
  };

  const exposure = selectedEvent && projectActivityExposure(selectedEvent);
  const evidenceSection = selectedEvent ? (
          <section
            aria-labelledby="event-evidence-title"
            className="sm:col-span-2"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3
                id="event-evidence-title"
                className="flex min-w-0 items-center gap-2 text-base font-semibold text-charcoal"
              >
                <BookOpenCheck aria-hidden="true" className="size-5 shrink-0 text-sage" />
                来源与可靠性
              </h3>
              <p className="text-sm text-graphite">
                安排：
                {selectedEvent.status === "confirmed" ? "用户已确认" : "AI建议"}
                ｜费用：
                {plan.costs.find((cost) => cost.linkedEventId === selectedEvent.id)
                  ?.certainty === "user_confirmed"
                  ? "用户已确认"
                  : plan.costs.find((cost) => cost.linkedEventId === selectedEvent.id)
                      ?.certainty === "estimated"
                    ? "AI估算"
                    : "待确认"}
              </p>
            </div>
            <ul className="mt-3 grid gap-2 sm:grid-cols-2">
              {(Object.keys(evidenceFieldLabels) as EvidenceField[]).map((field) => {
                const fact = currentFacts.find(
                  (item) => item.targetId === selectedEvent.id && item.field === field,
                );
                return (
                  <li key={field}>
                    <button
                      type="button"
                      onClick={() => setDrawerField(field)}
                      data-review="open-evidence"
                      className="flex min-h-12 w-full items-center justify-between gap-3 rounded-md border border-sand bg-white px-4 py-3 text-left text-sm text-charcoal transition-colors hover:border-sage"
                    >
                      <span className="font-medium">{evidenceFieldLabels[field]}</span>
                      <span
                        data-testid="evidence-field-status"
                        data-status={fact?.effectiveStatus ?? "pending"}
                        className={`inline-flex min-h-9 items-center rounded-md px-2 text-sm font-medium ${
                          fact?.effectiveStatus === "verified"
                            ? "bg-sage-soft text-sage"
                            : fact?.effectiveStatus === "conflict" ||
                                fact?.effectiveStatus === "stale"
                              ? "bg-clay-soft text-clay-ink"
                              : "bg-shell text-graphite"
                        }`}
                      >
                        {fact
                          ? evidenceStatusLabels[fact.effectiveStatus]
                          : "建议确认"}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
  ) : null;
  const feedbackTone = { error: "bg-danger-bg text-danger", success: "bg-success-bg text-success", info: "text-ink-secondary" };
  const eventEditor = selectedEvent && draft && exposure ? (
    <section
      id={`plan-event-editor-${selectedEvent.id}`}
      ref={editorRef}
      tabIndex={-1}
      data-testid="timeline-event-editor"
      aria-labelledby="plan-event-edit-title"
      className={styles.inlineEditor}
    >
      <div className="flex items-start gap-3">
        <h3 id="plan-event-edit-title" className="flex min-w-0 flex-1 items-center gap-2 text-title text-ink">
          <PencilLine aria-hidden="true" className="size-5 shrink-0 text-sage" />
          编辑：{selectedEvent.title}
        </h3>
        <div className="flex shrink-0 items-center gap-2">
          {originalLocked ? <span className="inline-flex h-(--chip-h) items-center gap-1 rounded-full bg-sunken px-3 text-label text-ink-secondary"><Lock aria-hidden="true" className="size-4" />已锁定</span> : null}
          <button type="button" onClick={closeEditor} className={styles.closeEditor} disabled={isSaving} aria-label="收起编辑"><X aria-hidden="true" className="size-4" />收起编辑</button>
        </div>
      </div>
      {ticketManaged ? <div className="mt-3 rounded-lg border border-info-line bg-info-bg p-3 text-small text-ink-secondary">
        <p>这段交通已有车票，时间不能在这里改。退票或改签后，到「门到门交通」里记一下。</p>
        <button type="button" onClick={() => onEventSelect(selectedEvent.id, "transport", selectedEvent.dayNumber)} className="mt-2 inline-flex h-(--control-h-sm) items-center rounded-md border border-line bg-surface px-3 text-small font-medium text-ink transition-colors duration-(--dur-fast) hover:border-line-strong hover:bg-hover active:bg-pressed">管理车票</button>
      </div> : null}
      {conflicts.length > 0 ? <div role="alert" className="rounded-lg border border-warning-line bg-warning-bg p-3 text-small text-ink-secondary">
        <p className="font-medium text-warning">{conflicts.map((field) => draftFieldLabels[field]).join("、")}在别处也改过。你刚填的还在，核对后再保存；点「取消修改」就用新的内容。</p>
        <ul className="mt-2">{conflicts.map((field) => <li key={field}>新的{draftFieldLabels[field]}：{sourceDraft ? incomingDraftValue(field, sourceDraft[field]) : "（没有记录）"}</li>)}</ul>
      </div> : null}
      {ticketManaged ? evidenceSection : <form onSubmit={saveEdit} className="mt-5 grid gap-5 sm:grid-cols-2">
        <label className="grid gap-2">
          <span className="text-label text-ink-secondary">开始时间</span>
          <input type="time" value={draft.startTime} disabled={fieldsDisabled} onChange={(event) => setDraft({ ...draft, startTime: event.target.value })} />
        </label>
        <label className="grid gap-2">
          <span className="text-label text-ink-secondary">时长（分钟）</span>
          <input type="number" min={1} max={1440} step={1} required value={draft.durationMinutes || ""} disabled={fieldsDisabled} onChange={(event) => setDraft({ ...draft, durationMinutes: Number(event.target.value) })} />
        </label>
        <label className="grid gap-2 sm:col-span-2">
          <span className="text-label text-ink-secondary">备注</span>
          <textarea value={draft.note} disabled={fieldsDisabled} maxLength={6000} rows={4} onChange={(event) => setDraft({ ...draft, note: event.target.value })} />
        </label>
        <fieldset disabled={fieldsDisabled} className="min-w-0 self-end">
          <legend className="mb-2 text-label text-ink-secondary">确认情况</legend>
          <div className="flex gap-4">
            {(["suggested", "confirmed"] as const).map((status) => <label key={status} className="inline-flex min-h-(--touch-min) items-center gap-2">
              <input type="radio" name="event-status" value={status} checked={draft.status === status} onChange={() => setDraft({ ...draft, status })} />
              {eventStatusLabels[status]}{status === "suggested" && selectedEvent.status === "confirmed" ? "（取消确认）" : ""}
            </label>)}
          </div>
        </fieldset>
        <label className="inline-flex min-h-(--touch-min) items-center gap-2 self-end">
          <input type="checkbox" checked={draft.locked} disabled={!canEdit || isSaving || ticketManaged} onChange={(event) => setDraft({ ...draft, locked: event.target.checked })} />
          {originalLocked ? "保持锁定（取消勾选才能修改）" : "锁定这项安排"}
        </label>
        <details ref={conditionsRef} open={exposure.status === "conflict" || undefined} className={`${styles.editorFold} sm:col-span-2`}>
          <summary><ChevronRight aria-hidden="true" className="size-4" />环境与体力<span className="ml-auto text-small font-normal text-ink-tertiary">{exposure.value === "unknown" ? "还没填" : exposureLabels[exposure.value]}</span></summary>
          <fieldset data-review="activity-conditions" disabled={fieldsDisabled} className="mt-2 grid min-w-0 gap-5 sm:grid-cols-3">
            <legend className="sr-only">环境与体力</legend>
            {exposure.status === "conflict" ? <p className="text-small text-warning sm:col-span-3">{exposure.reason}</p> : exposure.source.kind !== "unknown" ? <p className="text-small text-ink-tertiary sm:col-span-3">来源：{activitySourceLabels[exposure.source.kind]}</p> : null}
            <label className="grid gap-2"><span className="text-label text-ink-secondary">室内还是户外</span><select value={draft.exposure} onChange={event => setDraft({ ...draft, exposure: event.target.value as ActivityExposure })}>{Object.entries(exposureLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
            {([["effortSteps", "台阶数"], ["effortWalkingMeters", "步行距离（米）"], ["effortWalkingMinutes", "步行时长（分钟）"], ["effortAscentMeters", "爬升（米）"]] as const).map(([key, label]) => <label key={key} className="grid gap-2"><span className="text-label text-ink-secondary">{label}</span><input type="number" min={0} value={draft[key]} onChange={event => setDraft({ ...draft, [key]: event.target.value })} /></label>)}
            <label className="grid gap-2"><span className="text-label text-ink-secondary">要不要坐索道</span><select value={draft.effortCableCar} onChange={event => setDraft({ ...draft, effortCableCar: event.target.value as Draft["effortCableCar"] })}><option value="unknown">不清楚</option><option value="yes">要坐</option><option value="no">不用坐</option></select></label>
            <label className="grid gap-2 sm:col-span-3"><span className="text-label text-ink-secondary">说明</span><input maxLength={1200} value={draft.conditionsQuote} onChange={event => setDraft({ ...draft, conditionsQuote: event.target.value })} placeholder="比如哪段要爬坡、哪里有台阶" /></label>
            <label className="flex items-center gap-2 text-small sm:col-span-3"><input type="checkbox" checked={draft.confirmConditions} onChange={event => setDraft({ ...draft, confirmConditions: event.target.checked })} />确认保存这些标注，不清楚的留空</label>
          </fieldset>
        </details>
        {evidenceSection}
        {removeRequested && <p role="status" className="rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger sm:col-span-2">要移除这项安排吗？点「确认移除安排」后才生效。</p>}
        <div className="mt-3 flex flex-col gap-2 sm:col-span-2 sm:flex-row sm:items-center">
          <button type="submit" disabled={!canEdit || isSaving || ticketManaged} aria-busy={isSaving} className={`inline-flex h-(--control-h-lg) items-center justify-center gap-2 rounded-lg px-6 text-body-lg font-medium transition-colors duration-(--dur-fast) disabled:cursor-not-allowed disabled:bg-sunken disabled:text-ink-disabled ${removeRequested ? "bg-danger-solid text-ink-inverse hover:bg-danger-solid-hover active:bg-(--danger-solid-active)" : "bg-accent text-accent-fg hover:bg-accent-hover active:bg-accent-active"}`}>
            {isSaving ? <RefreshCw aria-hidden="true" className="size-4 animate-spin" /> : <Save aria-hidden="true" className="size-4" />}
            {isSaving ? "正在保存…" : removeRequested ? "确认移除安排" : "保存修改"}
          </button>
          <button type="button" onClick={() => { resetDraft(); setRemoveRequested(false); setFeedback(null); }} disabled={isSaving} className="inline-flex h-(--control-h-md) items-center justify-center gap-2 rounded-lg border border-line bg-surface px-4 text-body font-medium text-ink transition-colors duration-(--dur-fast) hover:border-line-strong hover:bg-hover active:bg-pressed disabled:cursor-not-allowed disabled:border-transparent disabled:bg-sunken disabled:text-ink-disabled"><X aria-hidden="true" className="size-5" />取消修改</button>
          {!fixedEvent ? <button type="button" onClick={() => setRemoveRequested((pending) => !pending)} disabled={!canEdit || isSaving || draft.locked || ticketManaged || selectedEvent.status === "confirmed" && draft.status !== "suggested"} className="inline-flex h-(--control-h-md) items-center justify-center gap-2 rounded-lg px-4 text-body font-medium text-danger transition-colors duration-(--dur-fast) hover:bg-danger-bg active:bg-pressed disabled:cursor-not-allowed disabled:text-ink-disabled sm:ml-auto"><Trash2 aria-hidden="true" className="size-5" />{removeRequested ? "撤销移除" : "移除安排"}</button> : null}
        </div>
      </form>}
      <p aria-live="polite" className={feedback ? `mt-3 rounded-lg px-3 py-2 text-small ${feedbackTone[feedback.tone]}` : undefined}>{feedback?.message}</p>
      {!feedback && !ticketManaged ? <p className="mt-3 text-small text-ink-tertiary">{canEdit ? "每次保存都会另存一版，可以随时回看。" : "这是旧版本，只能查看。"}</p> : null}
    </section>
  ) : null;

  return (
    <>
      {!canEdit ? (
        <p className="mb-3 flex items-center gap-2 text-small text-ink-secondary">
          <CircleAlert aria-hidden="true" className="size-4" />
          这是旧版本，只能查看
        </p>
      ) : null}
      <ol className={styles.timeline} aria-label="当天的行程">
        {numberedEvents.map(({ event, visitLabel, visitNumber }, index) => {
          const next =
            numberedEvents[index + 1]?.event ??
            (index === numberedEvents.length - 1 ? nextDayFirstEvent : undefined);
          const locked = event.locked ?? false;
          const presentation = timelinePresentation(event);
          // Keep the domain helper's historical "preparation" value for
          // callers/tests while exposing the compact six-category vocabulary
          // used by the visual timeline.
          const category = presentation.category === "preparation" ? "prep" : presentation.category;
          // Never fold a day's transport or sightseeing into a transition row.
          const compact = briefingIds.has(event.id);
          const CategoryIcon = category === "sight" ? Leaf
            : category === "food" ? Utensils
            : category === "stay" ? BedDouble
            : category === "transit" ? TrainFront
            : category === "rest" ? Sofa : BriefcaseBusiness;
          const eventAdvisories = advisories.filter((item) => item.eventIds.includes(event.id) && (!item.acknowledged || item.severity === "action"));
          const eventCost = eventCostSummary(event.id, plan.costs, plan.requestSnapshot);
          const route = next
            ? plan.routeLegs?.find((item) => item.fromEventId === event.id && item.toEventId === next.id)
            : undefined;
          const routeReference = route?.manualReference;
          const routeSeconds = routeReference
            ? routeReference.durationMinutes == null ? null : routeReference.durationMinutes * 60
            : route?.durationSeconds;
          const routeUnavailable = route?.status === "unavailable" || routeReference?.availability === "no_service";
          const connection = next ? connectionLabel(event, next) : null;
          return (
            <li key={event.id} id={`timeline-event-${event.id}`} data-timeline-level={compact ? "briefing" : "experience"}>
              <div data-testid="timeline-event-card" className={`${styles.eventCard} ${compact ? styles.briefingCard : ""}`} data-weight={compact ? "briefing" : ["rest", "prep"].includes(category) || (category === "transit" && !["departure_transport", "return_transport"].includes(event.type)) ? "transition" : "experience"} data-category={category} data-event-type={event.type} data-selected={selectedEventId === event.id} data-highlighted={highlightedEventId === event.id}
                onMouseEnter={() => onEventHover?.(event.id)} onMouseLeave={() => onEventHover?.(null)}
                onFocus={() => onEventHover?.(event.id)} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) onEventHover?.(null); }}>
                {/* Keep the card first in the row and its trigger as its first
                    element: map linkage and layout checks rely on that structure. */}
                <button
                  type="button"
                  data-review={event.type === "activity" ? "open-activity-conditions" : undefined}
                  id={`timeline-event-trigger-${event.id}`}
                  onClick={() => { if (visibleEditorEventId === event.id) closeEditor(); else { setClosedEditorEventId(null); onEventSelect(event.id, "timeline", day.dayNumber); } }}
                  aria-expanded={visibleEditorEventId === event.id}
                  aria-controls={visibleEditorEventId === event.id ? `plan-event-editor-${event.id}` : undefined}
                  aria-label={`${visitLabel === "宿" ? "住宿" : `第 ${visitNumber} 项`}：${event.title}`}
                  className={styles.eventMain}
                >
                  {compact ? <>
                    <span className={styles.visitBadge} data-category={category} data-testid="timeline-visit-number">{visitLabel === "宿" ? "宿" : visitNumber}</span>
                    <span className={styles.briefingBody}><span className={styles.briefingLabel}>出发前 {event.startTime}</span><strong>{event.title}</strong><EventNote note={event.note} compact /></span>
                  </> : <>
                    <span className={styles.timeRail}>
                      <span className={styles.visitBadge} data-category={category} data-testid="timeline-visit-number">{visitLabel === "宿" ? "宿" : visitNumber}</span>
                      <span className={styles.timeRange}>{event.ticketTimingPending ? "车票时间待补" : formatPlanEventTimeRange(event)}</span>
                      <span className={styles.categoryBadge} data-category={category}><CategoryIcon aria-hidden="true" className="size-3.5" />{presentation.label}</span>
                    </span>
                    <span className={styles.eventBody}>
                      <span className={styles.eventTitle}>{event.title}</span>
                      {event.locationName && event.locationName !== event.title ? <span className={styles.eventLocation}>{event.locationName}</span> : null}
                      <EventNote note={event.note} />
                    </span>
                  </>}
                </button>
                <EventNoteDetails note={event.note} eventTitle={event.title} compact={compact} />
                {!compact ? <div className={styles.cardMetaRow}>
                  <span className={styles.factFooter}>
                    <span data-testid="timeline-event-cost" className={styles.factCost}>{eventCost ? <strong>{formatCardCost(eventCost.minCents, eventCost.maxCents)}</strong> : "费用待确认"}</span>
                    {locked ? <span className={styles.factLocked}><Lock aria-hidden="true" className="size-4" />已锁定</span> : null}
                  </span>
                  <span className={styles.cardMetaRight}>
                    {event.type === "activity" ? <AttractionTimelineCard key={`${scope}/${event.id}`} tripId={tripId} plan={plan} event={event} visitLabel={visitLabel} actionsOnly onMap={() => onEventSelect(event.id, "map", day.dayNumber)} onSaved={(savedPlan) => { if (activeScope.current === scope && plan.isCurrent) onSaved(savedPlan); }} /> : null}
                    {event.type === "meal" ? <RestaurantTimelineCard key={`${scope}/${event.id}`} tripId={tripId} plan={plan} event={event} visitLabel={visitLabel} actionsOnly onMap={() => onEventSelect(event.id, "map", day.dayNumber)} onSaved={(savedPlan) => { if (activeScope.current === scope && plan.isCurrent) onSaved(savedPlan); }} /> : null}
                    {event.type !== "activity" && event.type !== "meal" ? <>
                      {event.type === "departure_transport" || event.type === "return_transport" ? <button type="button" onClick={() => onEventSelect(event.id, "transport", event.dayNumber)} className={styles.mapLink}><TrainFront aria-hidden="true" className="size-3.5" />查看交通票面</button> : null}
                      <button type="button" onClick={() => onEventSelect(event.id, "map", day.dayNumber)} aria-label={`在地图上看：${visitLabel}${event.title}`} className={styles.mapLink}><MapPin aria-hidden="true" className="size-4" />在地图上看</button>
                    </> : null}
                  </span>
                  {eventAdvisories.length ? <span className={styles.advisoryCorner}>
                    {eventAdvisories.map((item) => <button key={item.id} type="button" onClick={onAdvisories} className={styles.advisory} aria-label={`行程提醒：${item.title}`}><CircleAlert aria-hidden="true" className="size-4 shrink-0" /><span>{item.title}{item.acknowledged ? "（已看过）" : ""}</span></button>)}
                  </span> : null}
                </div> : null}
              </div>
              {visibleEditorEventId === event.id ? eventEditor : null}
              {route ? <details className={styles.routeConnection}>
                <summary><ArrowDown aria-hidden="true" className="size-3 shrink-0" />{routeModeLabels[route.mode]}{routeUnavailable ? " · 暂时查不到路线" : routeSeconds ? ` · 约 ${formatGap(Math.max(1, Math.round(routeSeconds / 60)))}` : ""}{routeReference?.requiresReconfirmation ? " · 这条路线要再查一次" : ""}{route.conflict ? " · 时间接不上，需要调整" : ""}<span>查看路线</span></summary>
                <RouteSummary route={route} compact />
              </details> : connection ? <p className={styles.connection} data-conflict={Boolean(event.ticketTimingPending || next?.ticketTimingPending || connection.includes("冲突"))}><ArrowDown aria-hidden="true" className="size-3 shrink-0" />{connection}</p> : null}
            </li>
          );
        })}
      </ol>

      {drawerField && selectedEvent ? (
        <EvidenceDrawer
          key={`${scope}/${selectedEvent.id}/${drawerField}`}
          tripId={tripId}
          plan={plan}
          event={selectedEvent}
          field={drawerField}
          fact={selectedFact(drawerField)}
          relatedFacts={currentFacts}
          onClose={() => setDrawerField(null)}
          onRefreshState={(status) => {
            if (activeScope.current !== scope || !plan.isCurrent) return;
            setEvidenceFacts((facts) => {
              const existing = facts.find((fact) => fact.planVersionId === plan.id && fact.targetId === selectedEvent.id && fact.field === drawerField);
              const pending: EvidenceFactClient = existing ?? {
                id: `pending-${selectedEvent.id}-${drawerField}`, planVersionId: plan.id,
                targetType: "event", targetId: selectedEvent.id, field: drawerField,
                status: "unverified", effectiveStatus: "stale", sourceTitle: "", sourceUrl: "",
                sourcePublisher: "", sourcePublishedAt: null, sourceDateStatus: "not_read",
                extractedValue: "", searchProvider: "", searchQuery: "", retrievedAt: new Date().toISOString(),
                applicableFrom: null, applicableUntil: null, lastRefreshAt: null, lastRefreshStatus: null,
                lastRefreshError: null, contentQuote: "", conflictReason: null,
              };
              return [...facts.filter((fact) => fact !== existing), { ...pending, lastRefreshStatus: status }];
            });
          }}
          onSaved={(fact) => {
            window.dispatchEvent(new Event("serendipity:advisories-changed"));
            if (activeScope.current !== scope || fact.planVersionId !== plan.id ||
              fact.targetId !== selectedEvent.id || fact.field !== drawerField || !plan.isCurrent) return;
            setEvidenceFacts((facts) => [
              ...facts.filter(
                (item) =>
                  !(
                    item.targetId === fact.targetId &&
                    item.field === fact.field
                  ),
              ),
              fact,
            ]);
          }}
        />
      ) : null}
    </>
  );
}
