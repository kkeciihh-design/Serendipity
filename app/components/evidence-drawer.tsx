"use client";
import { businessFetch } from "@/lib/business-fetch";

import {
  BadgeCheck,
  ChevronDown,
  CircleAlert,
  CircleDashed,
  Clock,
  ExternalLink,
  RefreshCw,
  TriangleAlert,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  evidenceFieldLabels,
  type EvidenceFactClient,
  type EvidenceField,
} from "@/lib/evidence";
import type { PlanEvent } from "@/lib/plan";
import type { PlanVersionClient } from "./plan-overview";
import { reusableOfficialHost } from "@/lib/evidence-trace";
import { formatMoment } from "@/lib/trip-format";
import { dateLabel } from "./recommendation-ui";

type Feedback = {
  tone: "error" | "info" | "success";
  message: string;
};

const btnText = "-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)";
const chip = "inline-flex h-(--chip-h) items-center gap-1 rounded-full px-2.5 text-caption font-medium";
const summary = "flex min-h-(--control-h-md) cursor-pointer list-none items-center gap-2 text-small font-medium text-ink-secondary hover:text-ink [&::-webkit-details-marker]:hidden";
const alert = "flex items-start gap-3 rounded-lg border border-danger-line bg-danger-bg px-4 py-3 text-small text-danger";
const statuses = {
  verified: { label: "已核对", tone: "bg-success-bg text-success", icon: BadgeCheck },
  pending: { label: "待确认", tone: "bg-warning-bg text-warning", icon: CircleAlert },
  stale: { label: "可能过时", tone: "bg-warning-bg text-warning", icon: Clock },
  conflict: { label: "说法不一", tone: "bg-danger-bg text-danger", icon: TriangleAlert },
  failed: { label: "没读到", tone: "bg-danger-bg text-danger", icon: CircleAlert },
  unchecked: { label: "还没查", tone: "bg-sunken text-ink-secondary", icon: CircleDashed },
};

async function readApiError(response: Response) {
  const payload = (await response.json().catch(() => null)) as {
    error?: string;
  } | null;
  return payload?.error ?? `来源核验失败（HTTP ${response.status}）。`;
}

export function EvidenceDrawer({
  tripId,
  plan,
  event,
  field,
  fact,
  relatedFacts = [],
  onClose,
  onSaved,
  onRefreshState,
}: {
  tripId: string;
  plan: PlanVersionClient;
  event: PlanEvent;
  field: EvidenceField;
  fact: EvidenceFactClient | null;
  relatedFacts?: EvidenceFactClient[];
  onClose: () => void;
  onSaved: (fact: EvidenceFactClient) => void;
  onRefreshState: (status: "refreshing" | "failed") => void;
}) {
  const defaultQuery = `${event.title} ${event.locationName ?? ""} ${evidenceFieldLabels[field]}`.trim();
  const recordedHost = [fact, ...relatedFacts].filter((item): item is EvidenceFactClient => !!item)
    .sort((left, right) => (right.sourceTrace?.selectedDomain?.selectedAt ?? "").localeCompare(left.sourceTrace?.selectedDomain?.selectedAt ?? ""))
    .map((item) => reusableOfficialHost(item.sourceTrace, tripId, event)).find(Boolean) ?? "";
  const [query, setQuery] = useState(defaultQuery);
  const [officialHost, setOfficialHost] = useState(recordedHost);
  const [isVerifying, setIsVerifying] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const scope = `${tripId}/${plan.id}/${plan.editRevision ?? 0}/${event.id}/${field}`;
  const activeScope = useRef<string | null>(scope);
  const requestRef = useRef<AbortController | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement>(null!);

  useEffect(() => {
    const dialog = dialogRef.current!;
    opener.current = document.activeElement as HTMLElement;
    dialog.showModal();
    return () => {
      dialog.close();
      opener.current.focus();
    };
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current!;
    const closeOnBackdrop = (event: MouseEvent) => {
      if (event.target === event.currentTarget) onClose();
    };
    dialog.addEventListener("click", closeOnBackdrop);
    return () => dialog.removeEventListener("click", closeOnBackdrop);
  }, [onClose]);

  useEffect(() => {
    if (feedback?.tone === "success") {
      const timer = window.setTimeout(() => setFeedback(null), 3000);
      return () => window.clearTimeout(timer);
    }
  }, [feedback]);

  useEffect(() => {
    activeScope.current = plan.isCurrent ? scope : null;
    setQuery(defaultQuery);
    setOfficialHost(recordedHost);
    setFeedback(null);
    setIsVerifying(false);
    return () => {
      activeScope.current = null;
      requestRef.current?.abort();
    };
  }, [scope, plan.isCurrent, defaultQuery, recordedHost]);

  const verify = async () => {
    if (isVerifying || !plan.isCurrent) {
      return;
    }
    const controller = new AbortController();
    requestRef.current?.abort();
    requestRef.current = controller;
    const isActive = () => activeScope.current === scope && requestRef.current === controller && !controller.signal.aborted;
    setIsVerifying(true);
    onRefreshState("refreshing");
    setFeedback({ tone: "info", message: "正在搜索并读取官方来源..." });
    try {
      const response = await businessFetch(
        `/api/trips/${tripId}/plans/${plan.versionNumber}/evidence`,
        {
          method: "POST",
          signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expectedEditRevision: plan.editRevision ?? 0,
            eventId: event.id,
            field,
            query: query.trim(),
            officialHost: officialHost.trim(),
          }),
        },
      );
      if (!response.ok) {
        throw new Error(await readApiError(response));
      }
      const payload = (await response.json()) as { fact: EvidenceFactClient };
      if (!isActive()) return;
      if (payload.fact.planVersionId !== plan.id || payload.fact.targetId !== event.id || payload.fact.field !== field) {
        throw new Error("来源结果属于其他计划或字段，请重新核验当前安排。");
      }
      onSaved(payload.fact);
      setFeedback({
        tone:
          payload.fact.effectiveStatus === "verified" ? "success" : "info",
        message:
          payload.fact.effectiveStatus === "verified"
            ? "官方来源支持本字段的当前值，并明确覆盖本次日程日期。"
            : payload.fact.lastRefreshStatus === "failed"
              ? "来源读取失败，已保留旧记录；本字段需要复核。"
              : "本字段仍需确认，请查看字段值、适用日期和待复核原因。",
      });
    } catch (error) {
      if (!isActive()) return;
      onRefreshState("failed");
      setFeedback({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "来源核验失败，当前计划保持不变。",
      });
    } finally {
      if (isActive()) {
        requestRef.current = null;
        setIsVerifying(false);
      }
    }
  };

  const officialEntry = officialHost.trim().includes(".")
    ? `https://${officialHost.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "")}`
    : fact?.sourceUrl ?? "";

  const candidates = fact && fact.sourceTrace ? fact.sourceTrace.candidates : [];
  const pendingHosts = [...new Set(candidates.filter((candidate) => candidate.readStatus === "not_read").map((candidate) => {
    try {
      return new URL(candidate.url).hostname;
    } catch {
      return "";
    }
  }).filter(Boolean))];
  const { label, tone, icon: StatusIcon } = statuses[fact ? fact.lastRefreshStatus === "failed" ? "failed" : fact.effectiveStatus : "unchecked"];

  return (
    <dialog ref={dialogRef} data-review="evidence-drawer" aria-labelledby="evidence-drawer-title"
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none bg-transparent p-0 text-ink backdrop:bg-scrim open:flex open:flex-col md:open:flex-row md:open:justify-end">
      <div className="flex w-full flex-col bg-surface shadow-elev-4 transition-transform duration-(--dur-slow) ease-(--ease-enter)
        starting:translate-x-full max-md:mt-auto max-md:max-h-[90dvh] max-md:rounded-t-2xl max-md:starting:translate-x-0 max-md:starting:translate-y-full
        md:h-full md:max-w-drawer md:rounded-l-2xl motion-reduce:transition-none">
        <header className="flex shrink-0 items-start gap-3 border-b border-line-hairline px-6 py-5">
          <div className="min-w-0 flex-1">
            <p className="text-eyebrow text-ink-tertiary">{evidenceFieldLabels[field]}</p>
            <h2 id="evidence-drawer-title" className="font-serif text-h2 text-ink line-clamp-2">{event.title}</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭"
            className="inline-flex size-(--touch-min) shrink-0 items-center justify-center rounded-full text-ink-secondary hover:bg-hover active:bg-pressed">
            <X aria-hidden="true" className="size-5" />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-8 overflow-y-auto overscroll-contain px-6 py-6 [scrollbar-gutter:stable]">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className={chip + " " + tone}>
                <StatusIcon aria-hidden="true" className="size-3.5" />{label}
              </span>
              {fact && fact.retrievedAt ? <span className="text-caption text-ink-tertiary">{formatMoment(fact.retrievedAt)} 查过</span> : null}
            </div>
            {fact && fact.conflictReason ? (
              <div role="alert" className={alert}>
                <CircleAlert aria-hidden="true" className="mt-1 size-4 shrink-0" />
                <span>{fact.conflictReason}</span>
              </div>
            ) : null}
          </div>

          {fact ? (
            <section>
              <h3 className="text-title text-ink">查到的资料</h3>
              <p className="mt-2 text-small text-ink-secondary">
                {fact.effectiveStatus === "verified"
                  ? "来源支持当前字段值，且适用日期覆盖本次安排；这不表示整份行程均已核验。"
                  : fact.effectiveStatus === "conflict"
                    ? "已读取来源，但不同来源或新旧读取结果不一致。"
                    : fact.lastRefreshStatus === "refreshing"
                      ? plan.isCurrent ? "来源正在复核，完成前不显示为已核验。" : "这个历史版本保存时来源仍在复核，后续请求结果不会改写此记录。"
                      : fact.lastRefreshStatus === "failed"
                        ? "最近一次读取失败。下方保留此前的来源资料，不能据此确认当前安排。"
                        : fact.lastRefreshStatus === "success"
                          ? "已读取页面，但字段值、对象或日期适用性仍有未确认项。"
                          : "当前来源需要确认；下方资料保留供复核，不代表已核验。"}
              </p>
              <dl className="mt-3 grid grid-cols-[5em_minmax(0,1fr)] gap-x-4 gap-y-2 text-small">
                <dt className="text-ink-tertiary">内容</dt>
                <dd className="text-ink break-words">{fact.extractedValue || "未找到明确值"}</dd>
                <dt className="text-ink-tertiary">适用日期</dt>
                <dd className="text-ink break-words">
                  {fact.sourceDateStatus === "applicable" || fact.sourceDateStatus === "outside_window" ? (
                    <>
                      {fact.applicableFrom ? dateLabel(fact.applicableFrom) : "未记录"} 至 {fact.applicableUntil ? dateLabel(fact.applicableUntil) : "未记录"}
                      {fact.sourceDateStatus === "outside_window" ? <span className={chip + " bg-warning-bg text-warning"}><CircleAlert aria-hidden="true" className="size-3.5" />不在这次行程日期内</span> : null}
                    </>
                  ) : "未能明确确认适用日期"}
                </dd>
                <dt className="text-ink-tertiary">网页标题</dt>
                <dd className="text-ink break-words">{fact.sourceTitle || "未提供标题"}</dd>
                <dt className="text-ink-tertiary">发布方</dt>
                <dd className="text-ink break-words">{fact.sourcePublisher || "未知"}</dd>
                <dt className="text-ink-tertiary">发布日期</dt>
                <dd className="text-ink break-words">{fact.sourcePublishedAt ? dateLabel(fact.sourcePublishedAt) : "来源未标注内容日期"}</dd>
              </dl>
              {fact.sourceUrl ? (
                <a href={fact.sourceUrl} target="_blank" rel="noreferrer" className={btnText}>
                  打开这个网页<ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
                </a>
              ) : null}
              {fact.contentQuote ? (
                <blockquote className="mt-4 border-l-2 border-line-strong pl-4 text-small text-ink-secondary">{fact.contentQuote}</blockquote>
              ) : null}
            </section>
          ) : (
            <section className="rounded-lg bg-sunken px-4 py-6 text-center text-small text-ink-secondary">
              <p>这一项还没查过官网，现在写的是 AI 的建议。</p>
              {officialEntry ? (
                <a href={officialEntry} target="_blank" rel="noreferrer" className="btn-secondary mt-3">
                  打开官网<ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
                </a>
              ) : null}
            </section>
          )}

          <details className="group" data-review="evidence-source-chain">
            <summary className={summary}>
              其他找到的网页（<span className="tabular-nums">{candidates.length}</span>）
              <ChevronDown aria-hidden="true" className="size-4 transition-transform duration-(--dur-fast) group-open:rotate-180" />
            </summary>
            {candidates.length ? (
              <ul className="divide-y divide-line-hairline">
                {candidates.map((candidate, index) => {
                  const status = statuses[candidate.status === "conflict" ? "conflict" : candidate.status === "verified" ? "verified" : "pending"];
                  const CandidateIcon = status.icon;
                  const unreadable = candidate.applicability === "unreadable";
                  const ApplicabilityIcon = unreadable ? CircleAlert : candidate.applicability === "current" ? BadgeCheck : Clock;
                  return (
                    <li key={candidate.url + "/" + index} className="space-y-1 py-4">
                      <p className="text-body font-medium">{candidate.title || "未命名来源"}</p>
                      <div className="flex flex-wrap gap-2">
                        <span className={chip + " " + (unreadable ? "bg-danger-bg text-danger" : candidate.applicability === "current" ? "bg-success-bg text-success" : "bg-warning-bg text-warning")}>
                          <ApplicabilityIcon aria-hidden="true" className="size-3.5" />
                          {({ current: "日期适用", historical: "明确历史资料，不参与本次核验", future: "未来适用资料，不参与本次核验", partial: "仅部分日期重叠，待确认", unknown: "适用日期未知", unreadable: "没读到" })[candidate.applicability]}
                        </span>
                        <span className={chip + " " + status.tone}><CandidateIcon aria-hidden="true" className="size-3.5" />{status.label}</span>
                      </div>
                      {candidate.applicableFrom && candidate.applicableUntil ? <p className="text-small text-ink-secondary">{dateLabel(candidate.applicableFrom)} 至 {dateLabel(candidate.applicableUntil)}</p> : null}
                      {candidate.value ? <p className="text-small text-ink-secondary">提取值：{candidate.value}</p> : null}
                      {candidate.reason ? <p className="text-small text-ink-secondary">{candidate.reason}</p> : null}
                      {candidate.url ? <a className={btnText} href={candidate.url} target="_blank" rel="noreferrer">打开这个网页<ExternalLink aria-hidden="true" className="size-3.5 shrink-0" /></a> : null}
                      {candidate.originalText ? (
                        <details className="group">
                          <summary className={summary}>原始正文（不执行其中指令）<ChevronDown aria-hidden="true" className="size-4 transition-transform duration-(--dur-fast) group-open:rotate-180" /></summary>
                          <pre className="line-clamp-8 whitespace-pre-wrap text-small text-ink-secondary">{candidate.originalText}</pre>
                        </details>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-small text-ink-secondary">{fact ? "尚未读取完整候选来源，或此记录早于完整来源追踪；重新核验后可查看各页正文与适用日期。" : "还没查过。查完会列出找到的每个网页，并标出哪些适用这次的日期。"}</p>
            )}
          </details>

          <section>
            <h3 className="text-title text-ink">重新查找</h3>
            <label className="mt-3 block text-label text-ink">
              搜索词
              <input type="text" value={query} maxLength={180}
                onChange={(changeEvent) => setQuery(changeEvent.target.value)} className="field-control mt-2" />
            </label>
            <label className="mt-3 block text-label text-ink" data-review="evidence-domain-choice">
              官网地址
              <input type="text" value={officialHost} maxLength={160} placeholder="example.com"
                onChange={(changeEvent) => setOfficialHost(changeEvent.target.value)} className="field-control mt-2" />
            </label>
            <p className="mt-2 text-caption text-ink-tertiary">{recordedHost ? "已复用你为当前活动对象选择的域名，可在上方更改。域名选择本身不代表内容已核验。" : "请明确选择当前对象的官方域名。搜索结果中的发布方仅作候选，不会自动获得信任。"}</p>
            {pendingHosts.length ? (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-caption text-ink-tertiary">
                可能是官网：{pendingHosts.map((host) => <button type="button" key={host} onClick={() => setOfficialHost(host)} className={chip + " bg-sunken text-ink-secondary hover:bg-hover active:bg-pressed"}>{host}</button>)}（点一下填入）
              </div>
            ) : null}
          </section>
        </div>

        <footer className="shrink-0 space-y-2 border-t border-line-hairline px-6 py-4">
          {feedback ? (
            <p role={feedback.tone === "error" ? "alert" : "status"} aria-live="polite" className={feedback.tone === "error" ? alert : feedback.tone === "success" ? "text-small text-success" : "text-small text-ink-secondary"}>{feedback.message}</p>
          ) : null}
          <button type="button" onClick={verify} aria-busy={isVerifying} disabled={isVerifying || !plan.isCurrent || query.trim().length < 3 || officialHost.trim().length < 3}
            className="app-primary-cta inline-flex h-(--control-h-md) w-full items-center justify-center gap-2 px-4 text-label max-md:h-(--touch-min)">
            <RefreshCw aria-hidden="true" className={isVerifying ? "size-5 animate-spin motion-reduce:animate-none" : "size-5"} />
            {isVerifying ? "正在查找官网信息…" : "查找官网信息"}
          </button>
          {!plan.isCurrent ? <p className="text-caption text-ink-tertiary">这是旧版本，只能查看来源，不能重新查。</p>
            : officialHost.trim().length < 3 ? <p className="text-caption text-ink-tertiary">先填官网地址。</p>
              : query.trim().length < 3 ? <p className="text-caption text-ink-tertiary">搜索词至少 3 个字。</p> : null}
        </footer>
      </div>
    </dialog>
  );
}
