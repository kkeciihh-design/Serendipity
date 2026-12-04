"use client";

import { newPlanningTraceId, planningHeaders } from "@/lib/planning-trace";
import { businessFetch } from "@/lib/business-fetch";
import { readBudgetPolicy, withBudgetTarget } from "@/lib/budget-policy";
import { useRouter } from "next/navigation";
import { LoaderCircle, Save, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  emptyRequestSnapshot,
  type DefaultAssumption,
  type RequestFieldKey,
  type RequestQuestion,
  type RequestSnapshot,
} from "@/lib/trip-request";

export type TripRequestClient = {
  id: string;
  tripId: string;
  originalRequest: string;
  requestRevision: number;
  extractedRequest: RequestSnapshot | null;
  defaultAssumptions: DefaultAssumption[] | null;
  pendingQuestions: RequestQuestion[] | null;
  confirmedRequest: RequestSnapshot | null;
  confirmedRevision: number | null;
  confirmedAt: string | null;
  updatedAt: string;
};

type Feedback = { tone: "error" | "info" | "success"; message: string };
type EditableField = "destination" | "startDate" | "endDate" | "travelerCount" | "pace";

const MAX_REQUEST_LENGTH = 3000;
const sameJson = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const formatMoney = (cents: number | null) => cents === null ? "" : (cents / 100).toFixed(2).replace(/\.00$/, "");

async function readApiError(response: Response) {
  const payload = (await response.json().catch(() => null)) as { error?: string } | null;
  return payload?.error ?? "没能连接服务，你正在编辑的内容还在，稍后再试。";
}

function parseBudget(text: string) {
  const value = text.trim();
  if (!value) return null;
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) throw new Error("预算请填写不超过两位小数的金额。");
  const cents = Math.round(Number(value) * 100);
  if (!Number.isSafeInteger(cents) || cents > 2_000_000_000) throw new Error("预算金额超出可填写范围。");
  return cents;
}

function snapshotWithBudget(snapshot: RequestSnapshot, budgetText: string): RequestSnapshot {
  if (budgetText === formatMoney(snapshot.budgetAmountCents)) return snapshot;
  const amount = parseBudget(budgetText);
  const scope = amount === null ? null : snapshot.budgetScope ?? "total";
  const updated = withBudgetTarget(snapshot, amount, scope);
  const policy = updated.budgetPolicy ?? readBudgetPolicy(updated);
  const budgetPolicy = policy.hardLimit
    ? { ...policy, coordination: "keep_separate" as const }
    : policy.coordination === "needs_confirmation"
      ? { ...policy, coordination: undefined }
      : policy;
  return {
    ...updated,
    budgetPolicy,
    fieldSources: {
      ...updated.fieldSources,
      budgetAmountCents: "user_confirmed",
      budgetScope: "user_confirmed",
    },
  };
}

function preserveExplicitFields(extracted: RequestSnapshot, edited: RequestSnapshot): RequestSnapshot {
  const merged: RequestSnapshot = { ...extracted, fieldSources: { ...extracted.fieldSources } };
  const fields: RequestFieldKey[] = [
    "destination", "startDate", "endDate", "travelerCount", "budgetAmountCents", "budgetScope", "pace",
  ];
  for (const field of fields) {
    if (edited.fieldSources[field] !== "user_confirmed") continue;
    Object.assign(merged, { [field]: edited[field] });
    merged.fieldSources[field] = "user_confirmed";
  }
  if (edited.fieldSources.budgetAmountCents === "user_confirmed" || edited.fieldSources.budgetScope === "user_confirmed") {
    merged.budgetPolicy = edited.budgetPolicy;
  }
  return merged;
}

export function TripRequestWorkspace({
  initialRequest,
  onStateChange,
  onRecordChange,
  onRegenerate,
  onClose,
}: {
  initialRequest: TripRequestClient;
  onRecordChange?: (record: TripRequestClient) => void;
  onRegenerate?: (requestRevision: number, confirmedRequest: TripRequestClient, traceId: string) => void;
  onClose?: () => void;
  onStateChange?: (state: { requestRevision: number; confirmed: boolean; hasUnsavedEdits: boolean }) => void;
}) {
  const router = useRouter();
  const [record, setRecord] = useState(initialRequest);
  const [originalRequest, setOriginalRequest] = useState(initialRequest.originalRequest);
  const [snapshot, setSnapshot] = useState(initialRequest.extractedRequest ?? emptyRequestSnapshot());
  const [budgetText, setBudgetText] = useState(formatMoney(initialRequest.extractedRequest?.budgetAmountCents ?? null));
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [needsExtraction, setNeedsExtraction] = useState(false);
  const editGeneration = useRef(0);
  const savedRecord = useRef(initialRequest);

  const applyRecord = useCallback((next: TripRequestClient, preserveEdits = false) => {
    const previous = savedRecord.current;
    const previousSnapshot = previous.extractedRequest ?? emptyRequestSnapshot();
    const nextSnapshot = next.extractedRequest ?? emptyRequestSnapshot();
    savedRecord.current = next;
    setRecord(next);
    setOriginalRequest(current => preserveEdits && current !== previous.originalRequest ? current : next.originalRequest);
    setSnapshot(current => {
      if (!preserveEdits) return nextSnapshot;
      const merged = { ...nextSnapshot, fieldSources: { ...nextSnapshot.fieldSources } };
      for (const key of Object.keys(current) as (keyof RequestSnapshot)[]) {
        if (key === "fieldSources") continue;
        const sourceChanged = current.fieldSources[key as RequestFieldKey] !== previousSnapshot.fieldSources[key as RequestFieldKey];
        if (sameJson(current[key], previousSnapshot[key]) && !sourceChanged) continue;
        Object.assign(merged, { [key]: current[key] });
        if (key in current.fieldSources) merged.fieldSources[key as RequestFieldKey] = current.fieldSources[key as RequestFieldKey];
      }
      return merged;
    });
    setBudgetText(current => preserveEdits && current !== formatMoney(previousSnapshot.budgetAmountCents)
      ? current : formatMoney(nextSnapshot.budgetAmountCents));
  }, []);

  const savedSnapshot = record.extractedRequest ?? emptyRequestSnapshot();
  const snapshotDirty = !sameJson(snapshot, savedSnapshot) || budgetText !== formatMoney(snapshot.budgetAmountCents);
  const hasUnsavedEdits = originalRequest !== record.originalRequest || snapshotDirty;
  const isConfirmed = record.confirmedRevision === record.requestRevision && record.confirmedRequest !== null;

  useEffect(() => {
    onStateChange?.({ requestRevision: record.requestRevision, confirmed: isConfirmed, hasUnsavedEdits });
  }, [record.requestRevision, isConfirmed, hasUnsavedEdits, onStateChange]);

  useEffect(() => {
    onRecordChange?.(record);
  }, [record, onRecordChange]);

  useEffect(() => {
    if (initialRequest.tripId !== record.tripId) return;
    const newerRevision = initialRequest.requestRevision > record.requestRevision;
    const newerConfirmation = initialRequest.requestRevision === record.requestRevision &&
      initialRequest.confirmedRevision === initialRequest.requestRevision && initialRequest.confirmedRequest !== null &&
      (!record.confirmedAt || Date.parse(initialRequest.confirmedAt ?? "") > Date.parse(record.confirmedAt));
    const newerSnapshot = initialRequest.requestRevision === record.requestRevision && initialRequest.updatedAt > record.updatedAt;
    if (newerRevision || newerConfirmation || newerSnapshot) applyRecord(initialRequest, hasUnsavedEdits);
  }, [initialRequest, record, hasUnsavedEdits, applyRecord]);

  const setField = <K extends EditableField>(field: K, value: RequestSnapshot[K]) => {
    editGeneration.current++;
    setSnapshot((previous) => ({
      ...previous,
      [field]: value,
      fieldSources: { ...previous.fieldSources, [field]: "user_confirmed" },
    }));
  };

  const saveAndRegenerate = async () => {
    if (isSaving) return;
    const trimmedRequest = originalRequest.trim();
    if (!trimmedRequest) {
      setFeedback({ tone: "error", message: "先写下你的旅行想法。" });
      return;
    }
    if (Array.from(originalRequest).length > MAX_REQUEST_LENGTH) {
      setFeedback({ tone: "error", message: "旅行想法最多 " + MAX_REQUEST_LENGTH + " 字。" });
      return;
    }

    let editedSnapshot: RequestSnapshot;
    try {
      editedSnapshot = snapshotWithBudget(snapshot, budgetText);
    } catch (error) {
      setFeedback({ tone: "error", message: error instanceof Error ? error.message : "预算金额不正确。" });
      return;
    }

    const traceId = newPlanningTraceId();
    const submittedGeneration = editGeneration.current;
    const hasNewEdits = () => editGeneration.current !== submittedGeneration;
    const pauseForEdits = () => {
      if (!hasNewEdits()) return false;
      setFeedback({ tone: "info", message: "新输入已保留，请再次保存并重新生成行程。" });
      return true;
    };
    const shouldExtract = needsExtraction || !record.extractedRequest || originalRequest !== record.originalRequest;
    setIsSaving(true);
    setFeedback({ tone: "info", message: "正在保存并准备新行程…" });

    try {
      const saveDraft = async (current: TripRequestClient, nextSnapshot: RequestSnapshot, actor: "user" | "system") => {
        const response = await businessFetch("/api/trips/" + current.tripId + "/request", {
          method: "PATCH",
          headers: { "Content-Type": "application/json", ...planningHeaders(traceId, actor) },
          body: JSON.stringify({
            expectedRequestRevision: current.requestRevision,
            originalRequest,
            request: nextSnapshot,
          }),
        });
        if (!response.ok) throw new Error(await readApiError(response));
        const payload = (await response.json()) as { request: TripRequestClient };
        applyRecord(payload.request, hasNewEdits());
        return payload.request;
      };

      let currentRecord = await saveDraft(record, editedSnapshot, "user");
      if (pauseForEdits()) return;

      if (shouldExtract) {
        setNeedsExtraction(true);
        setFeedback({ tone: "info", message: "正在整理旅行想法…" });
        const response = await businessFetch("/api/trips/" + currentRecord.tripId + "/request/extract", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...planningHeaders(traceId, "system") },
          body: JSON.stringify({ expectedRequestRevision: currentRecord.requestRevision }),
        });
        if (!response.ok) throw new Error(await readApiError(response));
        const payload = (await response.json()) as { request: TripRequestClient };
        const extractedSnapshot = payload.request.extractedRequest;
        if (!extractedSnapshot) throw new Error("没有读到整理后的旅行需求，请稍后再试。");
        currentRecord = payload.request;
        applyRecord(currentRecord, hasNewEdits());
        setNeedsExtraction(false);
        if (pauseForEdits()) return;

        const mergedSnapshot = preserveExplicitFields(extractedSnapshot, editedSnapshot);
        if (!sameJson(mergedSnapshot, extractedSnapshot)) {
          currentRecord = await saveDraft(currentRecord, mergedSnapshot, "system");
          if (pauseForEdits()) return;
        }
      }

      setFeedback({ tone: "info", message: "正在确认需求…" });
      const confirmResponse = await businessFetch("/api/trips/" + currentRecord.tripId + "/request/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...planningHeaders(traceId, "system") },
        body: JSON.stringify({ expectedRequestRevision: currentRecord.requestRevision }),
      });
      if (!confirmResponse.ok) throw new Error(await readApiError(confirmResponse));
      const confirmed = (await confirmResponse.json()) as { request: TripRequestClient };
      applyRecord(confirmed.request, hasNewEdits());
      if (pauseForEdits()) return;
      onRecordChange?.(confirmed.request);
      onStateChange?.({ requestRevision: confirmed.request.requestRevision, confirmed: true, hasUnsavedEdits: false });
      setFeedback({ tone: "success", message: "需求已保存，正在生成新行程…" });
      router.refresh();
      onRegenerate?.(confirmed.request.requestRevision, confirmed.request, traceId);
    } catch (error) {
      setFeedback({
        tone: "error",
        message: error instanceof Error ? error.message : "没能保存并重新生成行程，稍后再试。",
      });
    } finally {
      setIsSaving(false);
    }
  };

  const updateDestination = (value: string) => setField("destination", value.trim() ? value : null);
  const updateDate = (field: "startDate" | "endDate", value: string) => setField(field, value || null);

  return (
    <section id="request-workspace" className="scroll-mt-6 rounded-xl border border-line-hairline bg-surface p-5 sm:p-6">
      <header className="flex items-center justify-between gap-3">
        <h2 className="text-h3 text-ink">旅行需求</h2>
        {onClose ? <button type="button" onClick={onClose} aria-label="收起需求" className="inline-flex size-(--control-h-md) items-center justify-center rounded-full text-ink-secondary hover:bg-hover hover:text-ink active:bg-pressed"><X aria-hidden="true" className="size-5" /></button> : null}
      </header>

      <label htmlFor="trip-request-original" className="mt-5 block text-title text-ink">你的旅行想法</label>
      <textarea
        id="trip-request-original"
        value={originalRequest}
        onChange={(event) => { editGeneration.current++; setOriginalRequest(event.target.value); }}
        maxLength={MAX_REQUEST_LENGTH * 2}
        rows={4}
        placeholder="说说想去哪里、想怎么玩……"
        className="field-control mt-2 w-full resize-y"
      />
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        <label className="min-w-0 text-label text-ink-secondary">
          目的地
          <input className="field-control mt-1 w-full min-w-0" value={snapshot.destination ?? ""} onChange={(event) => updateDestination(event.target.value)} maxLength={120} />
        </label>
        <label className="min-w-0 text-label text-ink-secondary">
          出发日期
          <input className="field-control mt-1 w-full min-w-0" type="date" value={snapshot.startDate ?? ""} onChange={(event) => updateDate("startDate", event.target.value)} />
        </label>
        <label className="min-w-0 text-label text-ink-secondary">
          返程日期
          <input className="field-control mt-1 w-full min-w-0" type="date" value={snapshot.endDate ?? ""} onChange={(event) => updateDate("endDate", event.target.value)} />
        </label>
        <label className="min-w-0 text-label text-ink-secondary">
          出行人数
          <input className="field-control mt-1 w-full min-w-0" type="number" min={1} max={20} step={1} value={snapshot.travelerCount ?? ""} onChange={(event) => setField("travelerCount", event.target.value ? Number(event.target.value) : null)} />
        </label>
        <label className="min-w-0 text-label text-ink-secondary">
          预算（元，可选）
          <input className="field-control mt-1 w-full min-w-0" inputMode="decimal" value={budgetText} onChange={(event) => { editGeneration.current++; setBudgetText(event.target.value); }} placeholder="不填也可以" />
        </label>
        <label className="min-w-0 text-label text-ink-secondary">
          节奏
          <select className="field-control mt-1 w-full min-w-0" value={snapshot.pace ?? ""} onChange={(event) => setField("pace", event.target.value as NonNullable<RequestSnapshot["pace"]>)}>
            <option value="">自动安排</option>
            <option value="relaxed">轻松</option>
            <option value="balanced">均衡</option>
            <option value="packed">紧凑</option>
          </select>
        </label>
      </div>

      {feedback ? <p role={feedback.tone === "error" ? "alert" : "status"} aria-live="polite" className={feedback.tone === "error" ? "mt-4 text-small text-danger" : feedback.tone === "success" ? "mt-4 text-small text-success" : "mt-4 text-small text-ink-secondary"}>{feedback.message}</p> : null}
      <div className="mt-5 flex justify-end">
        <button type="button" onClick={() => void saveAndRegenerate()} disabled={isSaving} aria-busy={isSaving} className="app-primary-cta inline-flex h-(--control-h-lg) items-center justify-center gap-2 px-5 text-label disabled:cursor-not-allowed disabled:opacity-70">
          {isSaving ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin" /> : <Save aria-hidden="true" className="size-4" />}
          {isSaving ? "正在保存并生成行程…" : "保存并重新生成行程"}
        </button>
      </div>
    </section>
  );
}
