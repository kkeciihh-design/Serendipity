"use client";
import { businessFetch } from "@/lib/business-fetch";

import {
  ArrowDown,
  BedDouble,
  BriefcaseBusiness,
  CircleAlert,
  BookOpenCheck,
  Leaf,
  Lock,
  LockOpen,
  MapPin,
  PencilLine,
  Save,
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
  suggested: "AI建议",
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
  startTime: "开始时间", durationMinutes: "时长", note: "备注", locked: "锁定状态", status: "确认状态",
  exposure: "活动环境", effortSteps: "台阶数", effortWalkingMeters: "步行米数", effortAscentMeters: "爬升米数", conditionsQuote: "环境与体力依据", confirmConditions: "标注确认",
  effortWalkingMinutes: "步行分钟", effortCableCar: "是否必须索道",
};
const equalDraftField = (field: keyof Draft, left: Draft[keyof Draft], right: Draft[keyof Draft]) =>
  field === "note" ? String(left).trim() === String(right).trim() : Object.is(left, right);
const incomingDraftValue = (field: keyof Draft, value: Draft[keyof Draft]) => {
  if (field === "status") return eventStatusLabels[value as PlanEventStatus];
  if (field === "locked") return value ? "已锁定" : "未锁定";
  return String(value) || "（空）";
};

function formatGap(minutes: number) {
  if (minutes < 60) {
    return `约 ${minutes} 分钟`;
  }
  const hours = minutes / 60;
  const compactHours = Number.isInteger(hours)
    ? `${hours}`
    : `${hours.toFixed(2)}`.replace(/0+$/, "").replace(/\.$/, "");
  return `约 ${compactHours} 小时`;
}

function formatCardCost(minCents: number | null, maxCents: number | null) {
  if (minCents === null) return "待确认";
  if (minCents === 0 && (maxCents ?? 0) === 0) return "免费";
  const min = minCents / 100;
  const max = maxCents === null || maxCents === minCents ? null : maxCents / 100;
  const amount = (value: number) => Number.isInteger(value) ? `${value}` : value.toFixed(2);
  return max === null ? `¥${amount(min)}` : `¥${amount(min)}–${amount(max)}`;
}

function connectionLabel(current: PlanEvent, next: PlanEvent) {
  if (current.ticketTimingPending || next.ticketTimingPending) {
    return "票面时刻待补 / 冲突，衔接待重算";
  }
  const gapMinutes = Math.round(
    (planEventStart(next).getTime() - planEventEnd(current).getTime()) /
      60_000,
  );
  if (gapMinutes < 0) {
    return "时段冲突，请修改";
  }
  return gapMinutes === 0 ? null : `预留 ${formatGap(gapMinutes)}`;
}

async function readApiError(response: Response) {
  const payload = (await response.json().catch(() => null)) as {
    error?: string;
  } | null;
  return (
    payload?.error ??
    `保存失败（HTTP ${response.status}）。当前计划保持不变，请稍后重试。`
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
    <summary aria-label={`完整备注：${eventTitle}`}>查看完整备注</summary>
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
  const [evidenceFacts, setEvidenceFacts] = useState<EvidenceFactClient[]>(
    plan.evidenceFacts ?? [],
  );
  const [drawerField, setDrawerField] = useState<EvidenceField | null>(null);
  const [closedEditorEventId, setClosedEditorEventId] = useState<string | null>(null);
  const editorRef = useRef<HTMLElement>(null);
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
    setFeedback({ tone: "info", message: "正在保存日程修改..." });
    const submitted = draft;
    const editableChanged = sourceDraft && (draft.startTime !== sourceDraft.startTime || draft.durationMinutes !== sourceDraft.durationMinutes ||
      draft.note !== sourceDraft.note || draft.status !== sourceDraft.status || draft.confirmConditions || removeRequested);
    const releaseProtection = !draft.locked && Boolean(editableChanged) &&
      (originalLocked || selectedEvent.status === "confirmed" && draft.status === "suggested");
    try {
      const conditionFields = ["exposure", "effortSteps", "effortWalkingMeters", "effortWalkingMinutes", "effortAscentMeters", "effortCableCar", "conditionsQuote"] as const;
      if (!removeRequested && sourceDraft && conditionFields.some(key => draft[key] !== sourceDraft[key]) && !draft.confirmConditions) throw new Error("环境或体力信息已修改，请勾选确认标注后保存。");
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
        message: payload.plan.mutationStatus === "unchanged" ? "内容没有变化，已保留当前修订。"
          : `已保存至计划 V${payload.plan.versionNumber} · 编辑 ${payload.plan.editRevision ?? 0}。`,
      });
    } catch (error) {
      setFeedback({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "保存失败。当前计划保持不变，请稍后重试。",
      });
    } finally {
      setIsSaving(false);
    }
  };

  const eventEditor = selectedEvent && draft ? (
        <section
          id={`plan-event-editor-${selectedEvent.id}`}
          ref={editorRef}
          tabIndex={-1}
          data-testid="timeline-event-editor"
          aria-labelledby="plan-event-edit-title"
          className={styles.inlineEditor}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3
              id="plan-event-edit-title"
              className="flex min-w-0 items-center gap-2 text-lg font-semibold text-charcoal"
            >
              <PencilLine aria-hidden="true" className="size-5 shrink-0 text-sage" />
              编辑：{selectedEvent.title}
            </h3>
            {originalLocked ? (
              <span className="inline-flex min-h-9 items-center gap-2 rounded-md bg-white px-3 text-sm font-medium text-charcoal">
                <Lock aria-hidden="true" className="size-4" />
                已锁定
              </span>
            ) : null}
            <button type="button" onClick={closeEditor} className={styles.closeEditor} disabled={isSaving} aria-label="收起日程编辑">
              <X aria-hidden="true" className="size-4" />收起编辑
            </button>
          </div>

          {ticketManaged ? <div className="mt-3 rounded-md bg-sage-soft p-3 text-sm leading-6 text-charcoal"><p>当前交通由有效票面固定，请在门到门交通中记录已办妥的退票或替换事实。</p><button type="button" onClick={() => onEventSelect(selectedEvent.id, "transport", selectedEvent.dayNumber)} className="mt-2 min-h-11 rounded-md border border-sage bg-white px-3 font-semibold text-sage">管理这项交通票面</button></div> : null}

          <section
            aria-labelledby="event-evidence-title"
            className="mt-4 rounded-md border border-sand/80 bg-white p-4"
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

          {conflicts.length > 0 ? <div role="alert" className="mt-4 rounded-md bg-clay-soft px-4 py-3 text-sm leading-6 text-clay-ink">
            <p>新版本也修改了{conflicts.map((field) => draftFieldLabels[field]).join("、")}。你的未保存输入已保留，请核对后保存；选择“取消修改”可采用新版本的值。</p>
            <ul className="mt-2">{conflicts.map((field) => <li key={field}>新版{draftFieldLabels[field]}：{sourceDraft ? incomingDraftValue(field, sourceDraft[field]) : "（未知）"}</li>)}</ul>
          </div> : null}
          <form onSubmit={saveEdit} className="mt-4 grid gap-4 sm:grid-cols-2">
            <label className="block text-sm font-medium text-charcoal">
              开始时间
              <input
                type="time"
                value={draft.startTime}
                disabled={fieldsDisabled}
                onChange={(event) =>
                  setDraft({ ...draft, startTime: event.target.value })
                }
                className="mt-2 min-h-12 w-full rounded-md border border-sand bg-white px-4 py-3 text-base text-charcoal focus:border-sage focus:outline-none disabled:bg-graphite/10"
              />
            </label>
            <label className="block text-sm font-medium text-charcoal">
              时长（分钟）
              <input
                type="number"
                min={1}
                max={1440}
                step={1}
                value={draft.durationMinutes}
                disabled={fieldsDisabled}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    durationMinutes: Number(event.target.value),
                  })
                }
                className="mt-2 min-h-12 w-full rounded-md border border-sand bg-white px-4 py-3 text-base text-charcoal focus:border-sage focus:outline-none disabled:bg-graphite/10"
              />
            </label>
            <label className="block text-sm font-medium text-charcoal sm:col-span-2">
              备注
              <textarea
                value={draft.note}
                disabled={fieldsDisabled}
                maxLength={6000}
                rows={6}
                onChange={(event) =>
                  setDraft({ ...draft, note: event.target.value })
                }
                className="mt-2 min-h-20 w-full rounded-md border border-sand bg-white px-4 py-3 text-base leading-7 text-charcoal focus:border-sage focus:outline-none disabled:bg-graphite/10"
              />
            </label>

            <fieldset data-review="activity-conditions" disabled={fieldsDisabled} className="rounded-md border border-sand bg-white p-3 sm:col-span-2">
              <legend className="px-1 text-sm font-medium text-charcoal">活动环境与体力</legend>
              <p className="text-sm leading-6 text-graphite">{exposureLabels[projectActivityExposure(selectedEvent).value]} · {activitySourceLabels[projectActivityExposure(selectedEvent).source.kind]}。{projectActivityExposure(selectedEvent).reason}</p>
              <p className="text-sm leading-6 text-graphite">环境依据：{selectedEvent.exposureSource?.quote || "未记录"}。体力来源：{activitySourceLabels[selectedEvent.effort?.source.kind ?? "unknown"]}；依据：{selectedEvent.effort?.source.quote || "未记录"}。强度等级不能代替台阶、爬升和步行数值，索道需求不代表当天运营。</p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <label>活动环境<select aria-label="活动环境" value={draft.exposure} onChange={event => setDraft({ ...draft, exposure: event.target.value as ActivityExposure })} className="mt-1 w-full rounded border border-sand p-2">{Object.entries(exposureLabels).map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></label>
                {([["effortSteps", "台阶数"], ["effortWalkingMeters", "步行距离（米）"], ["effortWalkingMinutes", "步行时长（分钟）"], ["effortAscentMeters", "爬升（米）"]] as const).map(([key,label]) => <label key={key}>{label}<input type="number" min={0} aria-label={label} placeholder="未知留空" value={draft[key]} onChange={event => setDraft({ ...draft, [key]: event.target.value })} className="mt-1 w-full rounded border border-sand p-2" /></label>)}
                <label>是否必须乘坐索道<select aria-label="是否必须乘坐索道" value={draft.effortCableCar} onChange={event => setDraft({ ...draft, effortCableCar: event.target.value as Draft["effortCableCar"] })} className="mt-1 w-full rounded border border-sand p-2"><option value="unknown">未知</option><option value="yes">必须</option><option value="no">不必</option></select></label>
                <label className="sm:col-span-2">标注依据<input aria-label="环境与体力标注依据" maxLength={1200} value={draft.conditionsQuote} onChange={event => setDraft({ ...draft, conditionsQuote: event.target.value })} placeholder="说明具体路段和已掌握的信息" className="mt-1 w-full rounded border border-sand p-2" /></label>
              </div>
              <label className="mt-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.confirmConditions} onChange={event => setDraft({ ...draft, confirmConditions: event.target.checked })} />我确认保存以上标注；未知数值留空。用户标注不代表场地运营已核验。</label>
            </fieldset>
            <fieldset
              disabled={fieldsDisabled}
              className="rounded-md border border-sand bg-white p-3"
            >
              <legend className="px-1 text-sm font-medium text-charcoal">
                状态
              </legend>
              <div className="flex gap-4">
                {(["suggested", "confirmed"] as const).map((status) => (
                  <label
                    key={status}
                    className="inline-flex min-h-11 items-center gap-2 text-sm text-charcoal"
                  >
                    <input
                      type="radio"
                      name="event-status"
                      value={status}
                      checked={draft.status === status}
                      onChange={() => setDraft({ ...draft, status })}
                      className="size-5 text-sage"
                    />
                    {eventStatusLabels[status]}{status === "suggested" && selectedEvent.status === "confirmed" ? "（解除活动确认保护）" : ""}
                  </label>
                ))}
              </div>
            </fieldset>

            <label className="inline-flex min-h-12 items-center gap-3 rounded-md border border-sand bg-white px-4 text-sm font-medium text-charcoal">
              <input
                type="checkbox"
                checked={draft.locked}
                disabled={!canEdit || isSaving || ticketManaged}
                onChange={(event) =>
                  setDraft({ ...draft, locked: event.target.checked })
                }
                className="size-5 text-sage"
              />
              {originalLocked ? "保持锁定（取消后可与此次修改一并保存）" : "锁定这项安排"}
            </label>

            {removeRequested && <p role="status" className="rounded-lg border border-clay bg-clay-soft p-3 text-clay-ink sm:col-span-2">此安排将被移除。点击“确认移除安排”后生效；也可以撤销移除。</p>}
            <div className="flex flex-col gap-3 sm:col-span-2 sm:flex-row sm:flex-wrap">
              <button
                type="submit"
                disabled={!canEdit || isSaving || ticketManaged}
                className="inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-md bg-sage px-5 py-3 text-base font-semibold text-white transition-colors hover:bg-focus disabled:cursor-not-allowed disabled:bg-graphite/70 sm:flex-none"
              >
                <Save aria-hidden="true" className="size-5" />
                {isSaving ? "正在保存..." : removeRequested ? "确认移除安排" : "保存修改"}
              </button>
              <button
                type="button"
                onClick={() => {
                  resetDraft();
                  setRemoveRequested(false);
                  setFeedback(null);
                }}
                disabled={isSaving}
                className="inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-md border border-charcoal/20 bg-white px-5 py-3 text-base font-medium text-charcoal transition-colors hover:border-charcoal disabled:cursor-not-allowed disabled:opacity-70 sm:flex-none"
              >
                <X aria-hidden="true" className="size-5" />
                取消修改
              </button>
              <button
                type="button"
                onClick={() => setRemoveRequested((pending) => !pending)}
                disabled={!canEdit || isSaving || draft.locked || fixedEvent || ticketManaged || selectedEvent.status === "confirmed" && draft.status !== "suggested"}
                className="inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-md border border-clay px-5 py-3 text-base font-semibold text-clay-ink transition-colors hover:bg-clay-soft disabled:cursor-not-allowed disabled:opacity-50 sm:flex-none"
              >
                <Trash2 aria-hidden="true" className="size-5" />
                {removeRequested ? "撤销移除" : "移除安排"}
              </button>
            </div>
          </form>

          <p
            aria-live="polite"
            className={`mt-3 min-h-11 rounded-md px-4 py-3 text-sm leading-6 ${
              feedback?.tone === "error"
                ? "bg-clay-soft text-clay-ink"
                : feedback?.tone === "success"
                  ? "bg-sage-soft text-sage"
                  : "bg-white text-graphite"
            }`}
          >
            {feedback?.message ??
              (ticketManaged
                ? "有效票面不可在普通日程编辑中解除，请使用交通票面入口。"
                : originalLocked
                ? "已锁定的安排保持原时间、备注和状态；取消锁定后才能继续修改。"
                : canEdit
                  ? "每次保存都会为你留存新的行程版本（继承当前确认的出行需求），随时可回退对比。"
                  : "历史版本只读。")}
          </p>
        </section>
      ) : null;

  return (
    <div>
      <ol className={styles.timeline} aria-label="当日行程时间轴">
        {numberedEvents.map(({ event, visitLabel }, index) => {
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
              <div data-testid="timeline-event-card" className={`${styles.eventCard} ${compact ? styles.briefingCard : ""}`} data-category={category} data-event-type={event.type} data-selected={selectedEventId === event.id} data-highlighted={highlightedEventId === event.id}
                onMouseEnter={() => onEventHover?.(event.id)} onMouseLeave={() => onEventHover?.(null)}
                onFocus={() => onEventHover?.(event.id)} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) onEventHover?.(null); }}>
                {/* Keep the card first in the row and its trigger as its first
                    element: map linkage and layout checks rely on that structure. */}
                <button
                  type="button"
                  data-review={event.type === "activity" ? "open-activity-conditions" : undefined}
                  id={`timeline-event-trigger-${event.id}`}
                  onClick={() => { setClosedEditorEventId(null); onEventSelect(event.id, "timeline", day.dayNumber); }}
                  aria-expanded={visibleEditorEventId === event.id}
                  aria-controls={visibleEditorEventId === event.id ? `plan-event-editor-${event.id}` : undefined}
                  aria-label={`第 ${index + 1} 项：${event.title}`}
                  className={styles.eventMain}
                  title={compact ? `${event.title}${event.note ? ` · ${sanitizeTravelerText(event.note)}` : ""}` : undefined}
                >
                  {compact ? <>
                    <span className={styles.visitBadge} data-category={category} data-testid="timeline-visit-number">{visitLabel}</span>
                    <span className={styles.briefingBody}><span className={styles.briefingLabel}>行前提示 · {event.startTime}</span><strong>{event.title}</strong><EventNote note={event.note} compact /></span>
                  </> : <>
                    <span className={styles.timeRail}>
                      <span className={styles.visitBadge} data-category={category} data-testid="timeline-visit-number">{visitLabel}</span>
                      <span className={styles.timeRange}>{event.ticketTimingPending ? "票面时刻待补 / 冲突" : formatPlanEventTimeRange(event)}</span>
                      <span className={styles.categoryBadge} data-category={category}><CategoryIcon aria-hidden="true" className="size-3.5" />{presentation.label}</span>
                    </span>
                    <span className={styles.eventBody}>
                      <span className={styles.titleRow}>
                        <span className={styles.eventTitle}>{event.title}</span>
                      </span>
                      {event.locationName && event.locationName !== event.title ? <span className={styles.eventLocation}>{event.locationName}</span> : null}
                      <EventNote note={event.note} />
                    </span>
                  </>}
                </button>
                <EventNoteDetails note={event.note} eventTitle={event.title} compact={compact} />
                {!compact ? <div className={`${styles.cardMetaRow} mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#18221D]/8 pt-2.5 text-[13px] font-medium text-[#4A5850]`}>
                  <span className={styles.factFooter}>
                    <span className={styles.factItem}>
                      <span data-testid="timeline-event-cost" className={styles.factText}>{eventCost ? <strong>{formatCardCost(eventCost.minCents, eventCost.maxCents)}</strong> : "待确认"}</span>
                    </span>
                    <span className={styles.factItem}>
                      <span className={styles.factSeparator} aria-hidden="true">·</span>
                      <span className={styles.factText}>{formatGap(Math.max(1, Math.round(planEventDurationSeconds(event) / 60)))}</span>
                    </span>
                    {locked ? <span className={styles.factItem}><span className={styles.factSeparator} aria-hidden="true">·</span><span className={styles.factText}><Lock aria-hidden="true" className="size-3" />已锁定</span></span> : null}
                  </span>
                  <span className={styles.cardMetaRight}>
                    {event.type === "activity" ? <AttractionTimelineCard key={`${scope}/${event.id}`} tripId={tripId} plan={plan} event={event} visitLabel={visitLabel} actionsOnly onMap={() => onEventSelect(event.id, "map", day.dayNumber)} onSaved={(savedPlan) => { if (activeScope.current === scope && plan.isCurrent) onSaved(savedPlan); }} /> : null}
                    {event.type === "meal" ? <RestaurantTimelineCard key={`${scope}/${event.id}`} tripId={tripId} plan={plan} event={event} visitLabel={visitLabel} actionsOnly onMap={() => onEventSelect(event.id, "map", day.dayNumber)} onSaved={(savedPlan) => { if (activeScope.current === scope && plan.isCurrent) onSaved(savedPlan); }} /> : null}
                    {event.type !== "activity" && event.type !== "meal" ? <>
                      {event.type === "departure_transport" || event.type === "return_transport" ? <button type="button" onClick={() => onEventSelect(event.id, "transport", event.dayNumber)} className={styles.compactLink} aria-label="查看交通票面" title="查看交通票面"><TrainFront aria-hidden="true" className="size-3.5" /></button> : null}
                      <button type="button" onClick={() => onEventSelect(event.id, "map", day.dayNumber)} aria-label={`定位地图：${visitLabel}${event.title}`} title="地图与详情" className={styles.mapLink}><MapPin aria-hidden="true" className="size-3.5" />地图与详情</button>
                    </> : null}
                    {eventAdvisories.length ? <span className={styles.advisoryCorner}>
                      {eventAdvisories.map((item) => <button key={item.id} type="button" onClick={onAdvisories} className={styles.advisory} aria-label={`行程提醒：${item.title}`} title={`行程提醒：${item.title}`}><CircleAlert aria-hidden="true" className="size-3.5 shrink-0" /><span>{item.title}{item.acknowledged ? "（已知）" : ""}</span></button>)}
                    </span> : null}
                  </span>
                </div> : null}
              </div>
              {visibleEditorEventId === event.id ? eventEditor : null}
              {route ? <details className={styles.routeConnection}>
                <summary><ArrowDown aria-hidden="true" className="size-3 shrink-0" />{routeModeLabels[route.mode]}{routeUnavailable ? " · 暂无可用路线" : routeSeconds ? ` · 约 ${formatGap(Math.max(1, Math.round(routeSeconds / 60)))}` : ""}{routeReference?.requiresReconfirmation ? " · 原参考待复核" : ""}{route.conflict ? " · 衔接需调整" : ""}<span>查看路线</span></summary>
                <RouteSummary route={route} compact />
              </details> : connection ? <p className={styles.connection} data-conflict={Boolean(event.ticketTimingPending || next?.ticketTimingPending || connection.includes("冲突"))}><ArrowDown aria-hidden="true" className="size-3 shrink-0" />{connection}</p> : null}
            </li>
          );
        })}
      </ol>

      {!canEdit ? (
        <p className="mt-3 inline-flex min-h-9 items-center gap-2 rounded-md bg-clay-soft px-3 text-sm text-clay-ink">
          <CircleAlert aria-hidden="true" className="size-4" />
          历史版本不能编辑
        </p>
      ) : null}
      {originalLocked && selectedEvent && !ticketManaged ? (
        <p className="mt-3 inline-flex min-h-9 items-center gap-2 rounded-md bg-shell px-3 text-sm text-charcoal">
          <LockOpen aria-hidden="true" className="size-4" />
          取消锁定会创建新版本，但不会同时改动时间、状态或备注
        </p>
      ) : null}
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
    </div>
  );
}
