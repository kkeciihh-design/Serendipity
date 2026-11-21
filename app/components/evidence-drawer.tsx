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
  return payload?.error ?? `没能查到官网信息，行程没有改动。稍后再试一次。`;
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
    setFeedback({ tone: "info", message: "正在查找官网信息…" });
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
        throw new Error("查到的结果不属于这一项，行程没有改动。请重新查一次。");
      }
      onSaved(payload.fact);
      setFeedback({
        tone:
          payload.fact.effectiveStatus === "verified" ? "success" : "info",
        message:
          payload.fact.effectiveStatus === "verified"
            ? "已核对：官网信息和这项安排对得上，日期也适用。"
            : payload.fact.lastRefreshStatus === "failed"
              ? "这次没读到网页，之前的记录还在，建议稍后再查一次。"
              : "这一项还没确认。看看下面的内容、适用日期，以及为什么需要再核对。",
      });
    } catch (error) {
      if (!isActive()) return;
      onRefreshState("failed");
      setFeedback({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "没能查到官网信息，行程没有改动。稍后再试一次。",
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
                {fact.lastRefreshStatus === "failed"
                  ? "这次没读到网页。下面是之前的记录，不能用来确认现在的安排。"
                  : fact.effectiveStatus === "verified"
                    ? "官网信息和这项安排对得上，日期也适用。其他项目要分别核对。"
                    : fact.effectiveStatus === "conflict"
                      ? "几份资料说法不一样，以官网当天公告为准。"
                      : fact.lastRefreshStatus === "refreshing"
                        ? plan.isCurrent ? "正在重新查，查完前不会标成已核对。" : "这个旧版本保存时还在查，之后的结果不会改到这里。"
                        : fact.lastRefreshStatus === "success"
                          ? "网页读到了，但内容、地点或日期还有没对上的地方。"
                          : "这份资料还要再确认，下面的内容先留着参考。"}
              </p>
              <dl className="mt-3 grid grid-cols-[5em_minmax(0,1fr)] gap-x-4 gap-y-2 text-small">
                <dt className="text-ink-tertiary">内容</dt>
                <dd className="text-ink break-words">{fact.extractedValue || "网页上没写清楚"}</dd>
                <dt className="text-ink-tertiary">适用日期</dt>
                <dd className="text-ink break-words">
                  {fact.sourceDateStatus === "applicable" || fact.sourceDateStatus === "outside_window" ? (
                    <>
                      {fact.applicableFrom ? dateLabel(fact.applicableFrom) : "没有记录"} 至 {fact.applicableUntil ? dateLabel(fact.applicableUntil) : "没有记录"}
                      {fact.sourceDateStatus === "outside_window" ? <span className={chip + " bg-warning-bg text-warning"}><CircleAlert aria-hidden="true" className="size-3.5" />不在这次行程日期内</span> : null}
                    </>
                  ) : "没看出适用哪几天"}
                </dd>
                <dt className="text-ink-tertiary">网页标题</dt>
                <dd className="text-ink break-words">{fact.sourceTitle || "没有标题"}</dd>
                <dt className="text-ink-tertiary">发布方</dt>
                <dd className="text-ink break-words">{fact.sourcePublisher || "未知"}</dd>
                <dt className="text-ink-tertiary">发布日期</dt>
                <dd className="text-ink break-words">{fact.sourcePublishedAt ? dateLabel(fact.sourcePublishedAt) : "网页没写日期"}</dd>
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
                      <p className="text-body font-medium">{candidate.title || "没有标题的网页"}</p>
                      <div className="flex flex-wrap gap-2">
                        <span className={chip + " " + (unreadable ? "bg-danger-bg text-danger" : candidate.applicability === "current" ? "bg-success-bg text-success" : "bg-warning-bg text-warning")}>
                          <ApplicabilityIcon aria-hidden="true" className="size-3.5" />
                          {({ current: "日期适用", historical: "旧资料，没有采用", future: "以后才适用，没有采用", partial: "只覆盖部分日期，待确认", unknown: "没写适用日期", unreadable: "没读到" })[candidate.applicability]}
                        </span>
                        <span className={chip + " " + status.tone}><CandidateIcon aria-hidden="true" className="size-3.5" />{status.label}</span>
                      </div>
                      {candidate.applicableFrom && candidate.applicableUntil ? <p className="text-small text-ink-secondary">{dateLabel(candidate.applicableFrom)} 至 {dateLabel(candidate.applicableUntil)}</p> : null}
                      {candidate.value ? <p className="text-small text-ink-secondary">内容：{candidate.value}</p> : null}
                      {candidate.reason ? <p className="text-small text-ink-secondary">{candidate.reason}</p> : null}
                      {candidate.url ? <a className={btnText} href={candidate.url} target="_blank" rel="noreferrer">打开这个网页<ExternalLink aria-hidden="true" className="size-3.5 shrink-0" /></a> : null}
                      {candidate.originalText ? (
                        <details className="group">
                          <summary className={summary}>网页原文<ChevronDown aria-hidden="true" className="size-4 transition-transform duration-(--dur-fast) group-open:rotate-180" /></summary>
                          <pre className="line-clamp-8 whitespace-pre-wrap text-small text-ink-secondary">{candidate.originalText}</pre>
                        </details>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-small text-ink-secondary">{fact ? "这条记录没有保存其他网页，重新查一次就能看到。" : "还没查过。查完会列出找到的每个网页，并标出哪些适用这次的日期。"}</p>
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
              <input type="text" value={officialHost} maxLength={160} placeholder="例如 www.dpm.org.cn"
                onChange={(changeEvent) => setOfficialHost(changeEvent.target.value)} className="field-control mt-2" />
            </label>
            <p className="mt-2 text-caption text-ink-tertiary">{recordedHost ? "沿用了你上次为这个地方填的官网，可以改。" : "填这个地方的官网地址。搜索结果里的网站只作参考，不会直接采用。"}</p>
            {pendingHosts.length ? (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-caption text-ink-tertiary">
                可能是官网：{pendingHosts.map((host) => <button type="button" key={host} onClick={() => setOfficialHost(host)} className="inline-flex min-h-(--touch-min) items-center md:min-h-(--chip-h)"><span className={chip + " bg-sunken text-ink-secondary hover:bg-hover active:bg-pressed"}>{host}</span></button>)}（点一下填入）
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
