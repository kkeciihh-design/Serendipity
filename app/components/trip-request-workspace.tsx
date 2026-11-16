"use client";
import { businessFetch } from "@/lib/business-fetch";

import {
  BadgeCheck,
  Bot,
  CircleAlert,
  Clock3,
  LoaderCircle,
  Save,
  X,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { coordinateBudgetPolicy, readBudgetPolicy, withBudgetTarget, type BudgetAmount } from "@/lib/budget-policy";
import {
  emptyRequestSnapshot,
  REQUEST_FIELD_KEYS,
  type DefaultAssumption,
  type RequestFieldKey,
  type RequestQuestion,
  type RequestSnapshot,
} from "@/lib/trip-request";
import styles from "./plan-workspace.module.css";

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

type Feedback = {
  tone: "error" | "info" | "success";
  message: string;
};

const MAX_REQUEST_LENGTH = 3000;
const countCharacters = (text: string) => Array.from(text).length;
const sameJson = (left: unknown, right: unknown) =>
  JSON.stringify(left) === JSON.stringify(right);

const requestFieldLabels: Record<(typeof REQUEST_FIELD_KEYS)[number], string> = { destination: "目的地", startDate: "出发日期", endDate: "返程日期", travelerCount: "出行人数", budgetAmountCents: "预算目标", budgetScope: "预算类型", pace: "旅行节奏", interests: "兴趣偏好", accommodation: "住宿偏好", constraints: "出行限制" };

function sourceHint(kind: RequestSnapshot["fieldSources"][RequestFieldKey]) {
  return {
    unspecified: null,
    ai_extracted: "AI 推断",
    program_derived: "自动识别",
    default_assumption: "默认值",
    user_confirmed: null,
  }[kind];
}

function sourceText(source: BudgetAmount["source"] | undefined) {
  return source ? {
    legacy_text: `原话「${source.quote}」`,
    ai_extracted: `原话「${source.quote}」`,
    user_confirmed: "你在这里填写",
    legacy_field: "原来填写的预算",
    program_derived: "自动识别",
    default_assumption: "默认值",
  }[source.kind] : "未设置";
}

async function readApiError(response: Response) {
  const payload = (await response.json().catch(() => null)) as {
    error?: string;
  } | null;
  return (
    payload?.error ??
    "没能连上服务，你正在编辑的内容还在，稍后再试。"
  );
}

function formatMoney(cents: number) {
  return (cents / 100).toFixed(2).replace(/\.00$/, "");
}

function formatAssumptionValue(field: RequestFieldKey, value: string) {
  if (field === "budgetScope" && value === "total") return "全程总预算";
  if (field === "budgetScope" && value === "per_person") return "人均预算";
  if (field === "pace" && value === "relaxed") return "轻松";
  if (field === "pace" && value === "balanced") return "均衡";
  if (field === "pace" && value === "packed") return "紧凑";
  if (field === "travelerCount" && /^\d+$/.test(value)) return `${value} 人`;
  if (field === "budgetAmountCents" && /^\d+$/.test(value)) return formatMoney(Number(value));
  return value;
}

export function TripRequestWorkspace({
  initialRequest,
  onStateChange,
  onRecordChange,
  onClose,
}: {
  initialRequest: TripRequestClient;
  onRecordChange?: (record: TripRequestClient) => void;
  onClose?: () => void;
  onStateChange?: (state: {
    requestRevision: number;
    confirmed: boolean;
    hasUnsavedEdits: boolean;
  }) => void;
}) {
  const router = useRouter();
  const [record, setRecord] = useState(initialRequest);
  const [originalRequest, setOriginalRequest] = useState(
    initialRequest.originalRequest,
  );
  const [snapshot, setSnapshot] = useState(
    initialRequest.extractedRequest ?? emptyRequestSnapshot(),
  );
  const [interestsText, setInterestsText] = useState(
    (initialRequest.extractedRequest?.interests ?? []).join("\n"),
  );
  const [constraintsText, setConstraintsText] = useState(
    (initialRequest.extractedRequest?.constraints ?? []).join("\n"),
  );
  const [budgetText, setBudgetText] = useState(
    initialRequest.extractedRequest?.budgetAmountCents !== null &&
      initialRequest.extractedRequest?.budgetAmountCents !== undefined
      ? formatMoney(initialRequest.extractedRequest.budgetAmountCents)
      : "",
  );
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [isExtracting, setIsExtracting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);
  const snapshotRef = useRef(snapshot);
  const originalRequestRef = useRef(originalRequest);
  const interestsTextRef = useRef(interestsText);
  const constraintsTextRef = useRef(constraintsText);
  const budgetTextRef = useRef(budgetText);

  useEffect(() => {
    snapshotRef.current = snapshot;
    originalRequestRef.current = originalRequest;
    interestsTextRef.current = interestsText;
    constraintsTextRef.current = constraintsText;
    budgetTextRef.current = budgetText;
  }, [snapshot, originalRequest, interestsText, constraintsText, budgetText]);

  const savedSnapshot = record.extractedRequest ?? emptyRequestSnapshot();
  const originalDirty = originalRequest !== record.originalRequest;
  const snapshotDirty =
    !sameJson(snapshot, savedSnapshot) ||
    (interestsText !== snapshot.interests.join("\n") && !sameJson(
      snapshot.interests,
      interestsText
        .split(/\n|[、；;]/)
        .map((item) => item.trim())
        .filter(Boolean),
    )) ||
    (constraintsText !== snapshot.constraints.join("\n") && !sameJson(
      snapshot.constraints,
      constraintsText
        .split(/\n|[、；;]/)
        .map((item) => item.trim())
        .filter(Boolean),
    )) ||
    (snapshot.budgetAmountCents !== null &&
      budgetText !== formatMoney(snapshot.budgetAmountCents)) ||
    (snapshot.budgetAmountCents === null && budgetText !== "");
  const hasUnsavedEdits = originalDirty || snapshotDirty;
  const characterCount = countCharacters(originalRequest);
  const isRequestTooLong = characterCount > MAX_REQUEST_LENGTH;
  const canExtract =
    !hasUnsavedEdits && !isExtracting && !isSaving && !isConfirming;
  const canSave =
    !isSaving &&
    !isExtracting &&
    !isConfirming &&
    hasUnsavedEdits &&
    !isRequestTooLong &&
    originalRequest.trim().length > 0 &&
    Boolean(record.extractedRequest || originalDirty);
  const isConfirmed =
    record.confirmedRevision === record.requestRevision &&
    record.confirmedRequest !== null;
  const canConfirm =
    !hasUnsavedEdits &&
    !isConfirming &&
    !isSaving &&
    !isExtracting &&
    record.extractedRequest !== null;
  const primary = hasUnsavedEdits ? "save" : canConfirm ? "confirm" : null;

  useEffect(() => {
    onStateChange?.({
      requestRevision: record.requestRevision,
      confirmed: isConfirmed,
      hasUnsavedEdits,
    });
  }, [record.requestRevision, isConfirmed, hasUnsavedEdits, onStateChange]);

  useEffect(() => {
    onRecordChange?.(record);
  }, [record, onRecordChange]);

  const setSnapshotField = <K extends RequestFieldKey>(
    field: K,
    value: RequestSnapshot[K],
  ) => {
    setSnapshot((previous) => ({
      ...previous,
      [field]: value,
      fieldSources: {
        ...previous.fieldSources,
        [field]: "user_confirmed",
      },
    }));
  };

  const updateInterests = (value: string) => {
    setInterestsText(value);
    const items = value
      .split(/\n|[、；;]/)
      .map((item) => item.trim())
      .filter(Boolean);
    setSnapshot((previous) => ({
      ...previous,
      interests: items,
      fieldSources: {
        ...previous.fieldSources,
        interests: "user_confirmed",
      },
    }));
  };

  const updateConstraints = (value: string) => {
    setConstraintsText(value);
    const items = value
      .split(/\n|[、；;]/)
      .map((item) => item.trim())
      .filter(Boolean);
    setSnapshot((previous) => ({
      ...previous,
      constraints: items,
      fieldSources: {
        ...previous.fieldSources,
        constraints: "user_confirmed",
      },
    }));
  };

  const updateBudget = (value: string) => {
    setBudgetText(value);
    const amount = Number(value);
    const cents =
      value.trim() === "" || !Number.isFinite(amount) || amount < 0
        ? null
        : Math.round(amount * 100);
    setSnapshot((previous) => ({ ...withBudgetTarget(previous, cents, previous.budgetScope ?? "total"),
      fieldSources: { ...previous.fieldSources, budgetAmountCents: "user_confirmed", budgetScope: "user_confirmed" } }));
  };
  const policy = readBudgetPolicy(snapshot);
  const updateHardLimit = (value: string, scope = policy.hardLimit?.scope ?? "total") => {
    const amount = value.trim() === "" ? null : Math.round(Number(value) * 100);
    if (amount !== null && (!Number.isFinite(amount) || amount < 0)) return;
    setSnapshot((previous) => ({ ...previous, budgetPolicy: {
      ...readBudgetPolicy(previous), coordination: "keep_separate", legacyConflicts: undefined,
      hardLimit: amount === null ? null : { amountCents: amount, scope,
        source: { kind: "user_confirmed", quote: `你填写的上限 ${amount / 100} 元（${scope === "per_person" ? "人均" : "全程"}）` } },
    } }));
  };

  const applyRecord = useCallback((next: TripRequestClient, keepLocalEdits: boolean) => {
    setRecord(next);
    if (!keepLocalEdits) {
      setOriginalRequest(next.originalRequest);
      setSnapshot(next.extractedRequest ?? emptyRequestSnapshot());
      setInterestsText(
        (next.extractedRequest?.interests ?? []).join("\n"),
      );
      setConstraintsText(
        (next.extractedRequest?.constraints ?? []).join("\n"),
      );
      setBudgetText(
        next.extractedRequest?.budgetAmountCents != null
          ? formatMoney(next.extractedRequest.budgetAmountCents)
          : "",
      );
    }
  }, []);

  useEffect(() => {
    if (initialRequest.tripId !== record.tripId) return;
    const hasNewRevision = initialRequest.requestRevision > record.requestRevision;
    const hasNewConfirmation = initialRequest.requestRevision === record.requestRevision &&
      initialRequest.confirmedRevision === initialRequest.requestRevision && initialRequest.confirmedRequest !== null &&
      (!isConfirmed || Date.parse(initialRequest.confirmedAt ?? "") > Date.parse(record.confirmedAt ?? ""));
    // Router refresh can bring back an older snapshot while a local save is in
    // flight. Only a newer revision or confirmation may replace the saved base.
    if (!hasNewRevision && !hasNewConfirmation) return;
    applyRecord(initialRequest, hasUnsavedEdits);
    setFeedback({
      tone: hasUnsavedEdits ? "info" : "success",
      message: hasUnsavedEdits
        ? "需求有了新版本，你刚输入的内容还在，核对后保存并确认。"
        : `需求已更新${initialRequest.confirmedRevision === initialRequest.requestRevision ? "，已确认。" : "，核对后确认一下。"}`,
    });
  }, [initialRequest, record, isConfirmed, hasUnsavedEdits, applyRecord]);

  const captureEdits = () => ({ originalRequest, snapshot, interestsText, constraintsText, budgetText });
  const editedSince = (sent: ReturnType<typeof captureEdits>) =>
    originalRequestRef.current !== sent.originalRequest ||
    !sameJson(snapshotRef.current, sent.snapshot) ||
    interestsTextRef.current !== sent.interestsText ||
    constraintsTextRef.current !== sent.constraintsText ||
    budgetTextRef.current !== sent.budgetText;

  const saveRequest = async () => {
    if (!canSave) {
      return;
    }

    const sent = captureEdits();
    setIsSaving(true);
    setFeedback({ tone: "info", message: "正在保存需求…" });
    try {
      const response = await businessFetch(`/api/trips/${record.tripId}/request`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedRequestRevision: record.requestRevision,
          originalRequest,
          request: snapshot,
        }),
      });
      if (!response.ok) {
        throw new Error(await readApiError(response));
      }

      const payload = (await response.json()) as { request: TripRequestClient };
      const keepLocalEdits = editedSince(sent);
      applyRecord(payload.request, keepLocalEdits);
      router.refresh();
      setFeedback({
        tone: "success",
        message: keepLocalEdits
          ? "已保存。你刚输入的内容还没保存，保存后再确认。"
          : "已保存，确认后才能用它生成行程。",
      });
    } catch (error) {
      setFeedback({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "没能保存需求，你正在编辑的内容还在，稍后再试。",
      });
    } finally {
      setIsSaving(false);
    }
  };

  const extractRequest = async () => {
    if (!canExtract) {
      setFeedback({
        tone: "info",
        message: "先保存修改，再让 AI 理解。",
      });
      return;
    }

    const sourceRevision = record.requestRevision;
    const sourceOriginal = record.originalRequest;
    const sourceSnapshot = record.extractedRequest;
    setIsExtracting(true);
    setFeedback({ tone: "info", message: "AI 正在理解你的原话…" });
    try {
      const response = await businessFetch(
        `/api/trips/${record.tripId}/request/extract`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expectedRequestRevision: sourceRevision,
          }),
        },
      );
      if (!response.ok) {
        throw new Error(await readApiError(response));
      }

      const payload = (await response.json()) as { request: TripRequestClient };
      const localEdited =
        originalRequestRef.current !== sourceOriginal ||
        !sameJson(snapshotRef.current, sourceSnapshot ?? emptyRequestSnapshot()) ||
        (interestsTextRef.current !== snapshotRef.current.interests.join("\n") && !sameJson(
          snapshotRef.current.interests,
          interestsTextRef.current
            .split(/\n|[、；;]/)
            .map((item) => item.trim())
            .filter(Boolean),
        )) ||
        (constraintsTextRef.current !== snapshotRef.current.constraints.join("\n") && !sameJson(
          snapshotRef.current.constraints,
          constraintsTextRef.current
            .split(/\n|[、；;]/)
            .map((item) => item.trim())
            .filter(Boolean),
        ));

      applyRecord(payload.request, localEdited);
      router.refresh();
      setFeedback({
        tone: localEdited ? "info" : "success",
        message: localEdited
          ? "AI 已整理好，你刚改的内容没有被覆盖，核对后保存。"
          : "AI 已整理好，看看下面的内容和问题，没问题就确认。",
      });
    } catch (error) {
      setFeedback({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "AI 没能理解这段原话，需求没有改动，稍后再试。",
      });
    } finally {
      setIsExtracting(false);
    }
  };

  const confirmRequest = async () => {
    if (!canConfirm) {
      return;
    }

    const sent = captureEdits();
    setIsConfirming(true);
    setFeedback({ tone: "info", message: "正在确认需求…" });
    try {
      const response = await businessFetch(
        `/api/trips/${record.tripId}/request/confirm`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expectedRequestRevision: record.requestRevision,
          }),
        },
      );
      if (!response.ok) {
        throw new Error(await readApiError(response));
      }

      const payload = (await response.json()) as { request: TripRequestClient };
      const keepLocalEdits = editedSince(sent);
      applyRecord(payload.request, keepLocalEdits);
      setFeedback({
        tone: "success",
        message: keepLocalEdits
          ? "已确认。你刚输入的内容还没保存，保存后需要再确认一次。"
          : "已确认，可以生成行程了。",
      });
    } catch (error) {
      setFeedback({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "没能确认需求，稍后再试。",
      });
    } finally {
      setIsConfirming(false);
    }
  };

  const questionRows = record.pendingQuestions ?? [];
  const assumptions = record.defaultAssumptions ?? [];

  return (
    <section
      id="request-workspace"
      className="scroll-mt-6 rounded-xl border border-line-hairline bg-surface p-5 sm:p-8"
    >
      <header className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <h2 className="text-h3 text-ink">旅行需求</h2>
        <span
          title={`第 ${record.requestRevision} 次修改`}
          className={`inline-flex h-(--chip-h) shrink-0 items-center gap-1.5 rounded-full px-2.5 text-label ${
            hasUnsavedEdits
              ? "bg-warning-bg text-warning"
              : isConfirmed
                ? "bg-success-bg text-success"
                : "bg-sunken text-ink-secondary"
          }`}
        >
          {hasUnsavedEdits ? (
            <CircleAlert aria-hidden="true" className="size-4" />
          ) : isConfirmed ? (
            <BadgeCheck aria-hidden="true" className="size-4" />
          ) : (
            <Clock3 aria-hidden="true" className="size-4" />
          )}
          {hasUnsavedEdits
            ? "有修改未保存"
            : isConfirmed
              ? "已确认"
              : "待你确认"}
        </span>
        </div>
        {onClose ? <button type="button" onClick={onClose} aria-label="收起需求" className="inline-flex size-(--control-h-md) items-center justify-center rounded-full text-ink-secondary hover:bg-hover hover:text-ink active:bg-pressed"><X className="size-5" aria-hidden="true" /></button> : null}
      </header>

      <label
        htmlFor="trip-request-original"
        className="mt-6 block text-title text-ink"
      >
        你的旅行想法
      </label>
      <textarea
        id="trip-request-original"
        value={originalRequest}
        onChange={(event) => setOriginalRequest(event.target.value)}
        rows={6}
        placeholder="比如：和伴侣去泉州三天，节奏轻松，预算 3500 元。"
        aria-describedby="trip-request-count request-workspace-feedback"
        aria-invalid={isRequestTooLong}
        className="field-control mt-2 h-auto min-h-30 resize-y py-3 leading-(--lh-body-lg) transition-colors focus-visible:border-accent focus-visible:shadow-ring-focus focus-visible:outline-none disabled:cursor-not-allowed disabled:border-transparent aria-[invalid=true]:border-danger"
      />
      <div className="mt-2 flex items-start justify-between gap-3 text-small">
      {isRequestTooLong ? <p className="text-danger">超出 {characterCount - MAX_REQUEST_LENGTH} 字，删减后才能保存。</p> : <span />}
      <p
        id="trip-request-count"
        className={`shrink-0 tabular-nums ${
          isRequestTooLong ? "text-danger" : "text-ink-tertiary"
        }`}
      >
        {characterCount} / {MAX_REQUEST_LENGTH}
      </p>
      </div>

      <fieldset className="mt-6 grid gap-x-4 gap-y-5 sm:mt-8 sm:grid-cols-2 lg:grid-cols-4">
        <legend className="mb-4 text-title text-ink">行程</legend>
        <div className="lg:col-span-2">
          <div className="flex items-baseline justify-between gap-2">
          <label htmlFor="request-destination" className="text-label text-ink">
            {requestFieldLabels.destination}
          </label>
          {sourceHint(snapshot.fieldSources.destination) ? <span className="text-caption text-ink-tertiary">{sourceHint(snapshot.fieldSources.destination)}</span> : null}
          </div>
          <input
            id="request-destination"
            placeholder="如：泉州"
            value={snapshot.destination ?? ""}
            onChange={(event) => setSnapshotField("destination", event.target.value || null)}
            className="field-control mt-2 transition-colors focus-visible:shadow-ring-focus focus-visible:outline-none disabled:cursor-not-allowed disabled:border-transparent aria-[invalid=true]:border-danger"
          />
        </div>

          <div>
            <div className="flex items-baseline justify-between gap-2">
            <label htmlFor="request-start-date" className="text-label text-ink">
              {requestFieldLabels.startDate}
            </label>
            {sourceHint(snapshot.fieldSources.startDate) ? <span className="text-caption text-ink-tertiary">{sourceHint(snapshot.fieldSources.startDate)}</span> : null}
            </div>
            <input
              type="date"
              id="request-start-date"
              value={snapshot.startDate ?? ""}
              onChange={(event) => setSnapshotField("startDate", event.target.value || null)}
              className="field-control mt-2 transition-colors focus-visible:shadow-ring-focus focus-visible:outline-none disabled:cursor-not-allowed disabled:border-transparent aria-[invalid=true]:border-danger"
            />
          </div>
          <div>
            <div className="flex items-baseline justify-between gap-2">
            <label htmlFor="request-end-date" className="text-label text-ink">
              {requestFieldLabels.endDate}
            </label>
            {sourceHint(snapshot.fieldSources.endDate) ? <span className="text-caption text-ink-tertiary">{sourceHint(snapshot.fieldSources.endDate)}</span> : null}
            </div>
            <input
              type="date"
              id="request-end-date"
              value={snapshot.endDate ?? ""}
              onChange={(event) => setSnapshotField("endDate", event.target.value || null)}
              className="field-control mt-2 transition-colors focus-visible:shadow-ring-focus focus-visible:outline-none disabled:cursor-not-allowed disabled:border-transparent aria-[invalid=true]:border-danger"
            />
          </div>

          <div>
            <div className="flex items-baseline justify-between gap-2">
            <label htmlFor="request-travelers" className="text-label text-ink">
              {requestFieldLabels.travelerCount}
            </label>
            {sourceHint(snapshot.fieldSources.travelerCount) ? <span className="text-caption text-ink-tertiary">{sourceHint(snapshot.fieldSources.travelerCount)}</span> : null}
            </div>
            <input
              type="number"
              min={1}
              max={20}
              id="request-travelers"
              value={snapshot.travelerCount ?? ""}
              onChange={(event) =>
                setSnapshotField(
                  "travelerCount",
                  event.target.value ? Number(event.target.value) : null,
                )
              }
              className="field-control mt-2 transition-colors focus-visible:shadow-ring-focus focus-visible:outline-none disabled:cursor-not-allowed disabled:border-transparent aria-[invalid=true]:border-danger"
            />
          </div>
          <div>
            <div className="flex items-baseline justify-between gap-2">
            <label htmlFor="request-pace" className="text-label text-ink">
              {requestFieldLabels.pace}
            </label>
            {sourceHint(snapshot.fieldSources.pace) ? <span className="text-caption text-ink-tertiary">{sourceHint(snapshot.fieldSources.pace)}</span> : null}
            </div>
            <select
              id="request-pace"
              value={snapshot.pace ?? "balanced"}
              onChange={(event) =>
                setSnapshotField(
                  "pace",
                  event.target.value as RequestSnapshot["pace"],
                )
              }
              className="field-control mt-2 transition-colors focus-visible:shadow-ring-focus focus-visible:outline-none disabled:cursor-not-allowed disabled:border-transparent aria-[invalid=true]:border-danger"
            >
              <option value="relaxed">轻松</option>
              <option value="balanced">均衡</option>
              <option value="packed">紧凑</option>
            </select>
          </div>
      </fieldset>

      <fieldset className="mt-6 grid gap-x-4 gap-y-5 sm:mt-8 sm:grid-cols-2 lg:grid-cols-4">
        <legend className="mb-4 text-title text-ink">预算</legend>
          <div>
            <div className="flex items-baseline justify-between gap-2">
            <label htmlFor="request-budget" className="text-label text-ink">
              {requestFieldLabels.budgetAmountCents}（元）
            </label>
            {sourceHint(snapshot.fieldSources.budgetAmountCents) ? <span className="text-caption text-ink-tertiary">{sourceHint(snapshot.fieldSources.budgetAmountCents)}</span> : null}
            </div>
            <input
              type="number"
              min={0}
              step="0.01"
              id="request-budget"
              value={budgetText}
              onChange={(event) => updateBudget(event.target.value)}
              className="field-control mt-2 transition-colors focus-visible:shadow-ring-focus focus-visible:outline-none disabled:cursor-not-allowed disabled:border-transparent aria-[invalid=true]:border-danger"
            />
            <p className="mt-2 text-caption text-ink-tertiary">依据：{sourceText(policy.target?.source)}</p>
          </div>
          <div>
            <div className="flex items-baseline justify-between gap-2">
            <label htmlFor="request-budget-scope" className="text-label text-ink">
              {requestFieldLabels.budgetScope}
            </label>
            {sourceHint(snapshot.fieldSources.budgetScope) ? <span className="text-caption text-ink-tertiary">{sourceHint(snapshot.fieldSources.budgetScope)}</span> : null}
            </div>
            <select
              id="request-budget-scope"
              value={snapshot.budgetScope ?? "total"}
              onChange={(event) => setSnapshot((previous) => ({
                ...withBudgetTarget(previous, previous.budgetAmountCents, event.target.value as "total" | "per_person"),
                fieldSources: { ...previous.fieldSources, budgetScope: "user_confirmed" },
              }))}
              className="field-control mt-2 transition-colors focus-visible:shadow-ring-focus focus-visible:outline-none disabled:cursor-not-allowed disabled:border-transparent aria-[invalid=true]:border-danger"
            >
              <option value="total">全程总预算</option>
              <option value="per_person">人均预算</option>
            </select>
          </div>

        <fieldset data-review="budget-policy" className="grid gap-x-4 gap-y-5 sm:grid-cols-2 lg:col-span-4">
          <legend className="mb-1 text-body font-medium text-ink">预算上限</legend>
          <p className="col-span-full -mt-3 text-small text-ink-secondary">目标是想花多少，上限是最多花多少；超过上限的方案不会采用。</p>
            <label className="text-label text-ink">上限金额（元）
              <input type="number" min={0} step="0.01" placeholder="留空表示不设上限" value={policy.hardLimit ? formatMoney(policy.hardLimit.amountCents) : ""}
                onChange={(event) => updateHardLimit(event.target.value)} className="field-control mt-2 transition-colors focus-visible:shadow-ring-focus focus-visible:outline-none disabled:cursor-not-allowed disabled:border-transparent aria-[invalid=true]:border-danger" />
            </label>
            <label className="text-label text-ink">上限类型
              <select value={policy.hardLimit?.scope ?? "total"} disabled={!policy.hardLimit}
                onChange={(event) => updateHardLimit(String(policy.hardLimit!.amountCents / 100), event.target.value as "total" | "per_person")}
                className="field-control mt-2 transition-colors focus-visible:shadow-ring-focus focus-visible:outline-none disabled:cursor-not-allowed disabled:border-transparent aria-[invalid=true]:border-danger">
                <option value="total">全程总预算</option><option value="per_person">人均预算</option>
              </select>
            </label>
          <p className="col-span-full text-caption text-ink-tertiary">依据：{sourceText(policy.hardLimit?.source)}</p>
          {policy.legacyConflicts?.length ? <p role="alert" className="col-span-full flex items-center gap-2 rounded-md bg-warning-bg px-3 py-2 text-small text-warning"><CircleAlert aria-hidden="true" className="size-4" />原话里写了几个不同的上限：{policy.legacyConflicts.join("；")}。填一个你认可的上限。</p> : null}
          {policy.target && policy.hardLimit ? <fieldset className="col-span-full">
            <legend className="sr-only">上限与目标的关系</legend>
            {policy.coordination === "needs_confirmation" ? <p role="alert" className="mb-2 flex items-center gap-2 rounded-md bg-warning-bg px-3 py-2 text-small text-warning"><CircleAlert aria-hidden="true" className="size-4" />预算目标改了，上限要不要跟着改？</p> : null}
            <div className="inline-flex rounded-lg bg-sunken p-1">
              {([["keep_separate", `上限保持 ${formatMoney(policy.hardLimit.amountCents)} 元`], ["sync_target", "上限改成和目标一样"]] as const).map(([choice, label]) =>
                <label key={choice} className="inline-flex h-(--control-h-sm) cursor-pointer items-center rounded-md border border-transparent px-3 text-small text-ink-secondary transition-colors hover:text-ink has-[:checked]:border-line has-[:checked]:bg-surface has-[:checked]:font-medium has-[:checked]:text-ink has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-(--focus-color)">
                  <input type="radio" name="budget-coordination" className="sr-only" checked={policy.coordination === choice} disabled={choice === "sync_target" && !policy.target} onChange={() => setSnapshot((previous) => ({ ...previous, budgetPolicy: coordinateBudgetPolicy(readBudgetPolicy(previous), choice) }))} />{label}
                </label>)}
            </div>
            {policy.coordination === "sync_target" ? <p className="mt-2 text-caption text-ink-tertiary">保存并确认后生效。</p> : null}
          </fieldset> : null}
        </fieldset>
      </fieldset>

      <fieldset className="mt-6 grid gap-x-4 gap-y-5 sm:mt-8 lg:grid-cols-2">
        <legend className="mb-4 text-title text-ink">偏好与限制</legend>
        <div>
          <div className="flex items-baseline justify-between gap-2">
          <label htmlFor="request-interests" className="text-label text-ink">
            {requestFieldLabels.interests}
          </label>
          {sourceHint(snapshot.fieldSources.interests) ? <span className="text-caption text-ink-tertiary">{sourceHint(snapshot.fieldSources.interests)}</span> : null}
          </div>
          <textarea
            id="request-interests"
            rows={2}
            placeholder="每行一项，如：古城漫步、闽南小吃"
            value={interestsText}
            onChange={(event) => updateInterests(event.target.value)}
            className="field-control mt-2 h-auto field-sizing-content min-h-24 resize-y py-3 transition-colors focus-visible:shadow-ring-focus focus-visible:outline-none disabled:cursor-not-allowed disabled:border-transparent aria-[invalid=true]:border-danger"
          />
        </div>

        <div>
          <div className="flex items-baseline justify-between gap-2">
          <label htmlFor="request-accommodation" className="text-label text-ink">
            {requestFieldLabels.accommodation}
          </label>
          {sourceHint(snapshot.fieldSources.accommodation) ? <span className="text-caption text-ink-tertiary">{sourceHint(snapshot.fieldSources.accommodation)}</span> : null}
          </div>
          <input
            id="request-accommodation"
            placeholder="如：住老城区，安静，能寄存行李"
            value={snapshot.accommodation ?? ""}
            onChange={(event) => setSnapshotField("accommodation", event.target.value || null)}
            className="field-control mt-2 transition-colors focus-visible:shadow-ring-focus focus-visible:outline-none disabled:cursor-not-allowed disabled:border-transparent aria-[invalid=true]:border-danger"
          />
        </div>

        <div className="lg:col-span-2">
          <div className="flex items-baseline justify-between gap-2">
          <label htmlFor="request-constraints" className="text-label text-ink">
            {requestFieldLabels.constraints}
          </label>
          {sourceHint(snapshot.fieldSources.constraints) ? <span className="text-caption text-ink-tertiary">{sourceHint(snapshot.fieldSources.constraints)}</span> : null}
          </div>
          <textarea
            id="request-constraints"
            rows={2}
            placeholder="每行一项，如：11月9日 16:00 前到泉州站"
            value={constraintsText}
            onChange={(event) => updateConstraints(event.target.value)}
            className="field-control mt-2 h-auto field-sizing-content min-h-24 resize-y py-3 transition-colors focus-visible:shadow-ring-focus focus-visible:outline-none disabled:cursor-not-allowed disabled:border-transparent aria-[invalid=true]:border-danger"
          />
        </div>
      </fieldset>

      <section data-review="request-contingencies" aria-labelledby="request-contingencies-title" className="mt-8 border-t border-line-hairline pt-6">
        <h3 id="request-contingencies-title" className="text-title text-ink">条件安排</h3>
        <p className="mt-1 text-small text-ink-secondary">有天气依据时才会给出替换建议，不会自动改行程。</p>
        {snapshot.contingencies?.length ? <ul className="mt-3 divide-y divide-line-hairline">{snapshot.contingencies.map(item => <li key={item.id} className={`grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 py-3 ${item.status === "disabled" ? "text-ink-tertiary" : "text-ink"}`}>
          <input id={`contingency-${item.id}`} type="checkbox" className="mt-1 size-4 accent-(--accent)" checked={item.status !== "disabled"} onChange={event => setSnapshot({ ...snapshot, contingencies: snapshot.contingencies!.map(condition => condition.id === item.id ? { ...condition, status: event.target.checked ? "pending" : "disabled" } : condition) })} />
          <label htmlFor={`contingency-${item.id}`} className="text-body">{item.quote}</label>
          <div className="col-start-2 flex flex-wrap items-center gap-2">
          <label className={`text-label ${item.status === "disabled" ? "text-ink-tertiary" : "text-ink-secondary"}`}>适用日期<input type="date" aria-label={`适用日期：${item.quote}`} className="field-control mt-2 transition-colors focus-visible:shadow-ring-focus focus-visible:outline-none disabled:cursor-not-allowed disabled:border-transparent aria-[invalid=true]:border-danger sm:w-48" value={item.targetDate ?? ""} onChange={event => setSnapshot({ ...snapshot, contingencies: snapshot.contingencies!.map(condition => condition.id === item.id ? { ...condition, targetDate: event.target.value || null, dayNumber: null } : condition) })} /></label>
          {item.status !== "disabled" ? <span className="inline-flex h-6 items-center rounded-full bg-warning-bg px-2 text-caption text-warning">看天气再定</span> : null}
          </div>
        </li>)}</ul> : <p className="mt-2 text-small text-ink-secondary">还没有条件安排。可以在原话里写一句「第二天下雨就改去室内」。</p>}
      </section>
      {questionRows.length > 0 ? (
        <section aria-labelledby="request-questions-title" className="mt-8 rounded-lg border border-warning-line bg-warning-bg p-4 sm:p-5">
          <h3 id="request-questions-title" className="flex items-center gap-2 text-title text-ink">
            <CircleAlert aria-hidden="true" className="size-5 text-warning" />还需要你确认 {questionRows.length} 件事
          </h3>
          <ol className="mt-3 grid gap-4">
            {questionRows.map((question) => (
              <li key={question.id} className="grid gap-1">
                <p className="text-body font-medium text-ink">{question.question}</p>
                <p className="text-small text-ink-secondary">{question.reason}</p>
                {question.suggestedAnswer ? (
                  <p className="text-small text-accent">
                    建议：{question.suggestedAnswer}
                  </p>
                ) : null}
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      {(snapshot.factDiagnostics?.length ?? 0) > 0 ? (
        <div className="mt-8 border-t border-line-hairline pt-6">
          <h3 className="text-title text-ink">需要核对的地方</h3>
          <ul className="mt-3 grid gap-3">
            {snapshot.factDiagnostics!.map((diagnostic, index) => (
              <li key={`${diagnostic.code}-${index}`} className="grid gap-1">
                <p className="text-body text-ink">{diagnostic.message}</p>
                {diagnostic.quote ? <blockquote className="border-l-2 border-line pl-3 text-small text-ink-secondary">你的原话：「{diagnostic.quote}」</blockquote> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {assumptions.length > 0 ? (
        <div className="mt-8 border-t border-line-hairline pt-6">
          <h3 className="text-title text-ink">默认假设</h3>
          <dl className="mt-3 grid gap-3">
            {assumptions.map((assumption) => (
              <div key={`${assumption.field}-${assumption.value}`} className="grid gap-0.5">
                <dt className="text-label text-ink-secondary">{requestFieldLabels[assumption.field] ?? "其他"}</dt>
                <dd className="text-body text-ink">{formatAssumptionValue(assumption.field, assumption.value)}</dd>
                <dd className="text-small text-ink-tertiary">{assumption.reason}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}

      <div className={`${styles.requestActions} sticky z-(--z-sticky) -mx-5 -mb-5 mt-8 flex flex-wrap items-center gap-3 rounded-b-xl border-t border-line-hairline bg-surface px-5 py-3 sm:-mx-8 sm:-mb-8 sm:px-8`}>
        <div
          id="request-workspace-feedback"
          aria-live="polite"
          className={`min-w-0 flex-1 text-small ${
            feedback?.tone === "error"
              ? "rounded-md bg-danger-bg px-3 py-2 text-danger"
              : feedback?.tone === "success"
                ? "text-success"
                : "text-ink-secondary"
          }`}
        >
          {feedback?.message}
        </div>
        <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={saveRequest}
          disabled={!canSave}
          aria-busy={isSaving}
          className={`${styles.requestAction} ${primary === "save" ? "app-primary-cta" : "btn-secondary"} inline-flex h-(--control-h-md) items-center justify-center gap-2 rounded-lg px-4 text-body font-medium transition-colors hover:border-line-strong disabled:cursor-not-allowed disabled:border-transparent disabled:bg-sunken disabled:text-ink-disabled`}
        >
          {isSaving ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" /> : <Save aria-hidden="true" className="size-4" />}
          {isSaving ? "正在保存…" : "保存需求"}
        </button>
        <button
          type="button"
          onClick={extractRequest}
          disabled={!canExtract}
          aria-busy={isExtracting}
          className={`${styles.requestAction} btn-secondary h-(--control-h-md) text-body font-medium hover:border-line-strong disabled:cursor-not-allowed disabled:border-transparent disabled:bg-sunken disabled:text-ink-disabled`}
        >
          {isExtracting ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" /> : <Bot aria-hidden="true" className="size-4" />}
          {isExtracting ? "正在理解…" : "AI 理解需求"}
        </button>
        <button
          type="button"
          onClick={confirmRequest}
          disabled={!canConfirm}
          aria-busy={isConfirming}
          className={`${styles.requestAction} ${primary === "confirm" ? "app-primary-cta" : "btn-secondary"} inline-flex h-(--control-h-md) items-center justify-center gap-2 rounded-lg px-4 text-body font-medium transition-colors hover:border-line-strong disabled:cursor-not-allowed disabled:border-transparent disabled:bg-sunken disabled:text-ink-disabled`}
        >
          {isConfirming ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" /> : <BadgeCheck aria-hidden="true" className="size-4" />}
          {isConfirming ? "正在确认…" : "确认这些需求"}
        </button>
        </div>
      </div>
    </section>
  );
}
