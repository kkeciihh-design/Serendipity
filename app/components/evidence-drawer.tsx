"use client";
import { businessFetch } from "@/lib/business-fetch";

import {
  CircleAlert,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  evidenceFieldLabels,
  evidenceStatusLabels,
  type EvidenceFactClient,
  type EvidenceField,
} from "@/lib/evidence";
import type { PlanEvent } from "@/lib/plan";
import type { PlanVersionClient } from "./plan-overview";
import { reusableOfficialHost } from "@/lib/evidence-trace";

type Feedback = {
  tone: "error" | "info" | "success";
  message: string;
};

function formatDateTime(value: string | null) {
  if (!value) {
    return "未记录";
  }
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Shanghai",
  }).format(new Date(value));
}

function statusClass(status: EvidenceFactClient["effectiveStatus"]) {
  if (status === "verified") {
    return "bg-success-bg text-success";
  }
  if (status === "conflict") {
    return "bg-danger-bg text-danger";
  }
  return "bg-warning-bg text-warning";
}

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

  return (
    <div className="fixed inset-0 z-(--z-modal) flex justify-end bg-scrim">
      <button
        type="button"
        aria-label="关闭来源抽屉"
        onClick={onClose}
        className="flex-1 cursor-default"
      />
      <aside
        data-review="evidence-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="evidence-drawer-title"
        className="flex h-full w-full max-w-drawer flex-col overflow-y-auto bg-surface shadow-elev-4 md:rounded-l-2xl"
      >
        <header className="sticky top-0 flex items-start justify-between gap-3 border-b border-line-hairline bg-surface px-6 py-5">
          <div>
            <p className="text-eyebrow text-ink-tertiary">来源与可靠性</p>
            <h2
              id="evidence-drawer-title"
              className="mt-1 line-clamp-2 break-words font-serif text-h2 text-ink"
            >
              {event.title}｜{evidenceFieldLabels[field]}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="inline-flex size-(--touch-min) shrink-0 items-center justify-center rounded-full text-ink-secondary hover:bg-hover active:bg-pressed"
          >
            <X aria-hidden="true" className="size-5" />
          </button>
        </header>

        <div className="flex-1 space-y-8 px-6 py-6">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex h-(--chip-h) items-center gap-1 rounded-full px-2.5 text-caption font-medium ${fact ? statusClass(fact.effectiveStatus) : "bg-sunken text-ink-secondary"}`}
            >
              <ShieldCheck aria-hidden="true" className="size-3.5" />
              {fact
                ? evidenceStatusLabels[fact.effectiveStatus]
                : "建议确认"}
            </span>
            <span className="text-caption text-ink-tertiary">
              查询时间：{formatDateTime(fact?.retrievedAt ?? null)}
            </span>
          </div>

          {fact ? (
            <section>
              <h3 className="text-title text-ink">
                来源记录
              </h3>
              <p className="mt-2 text-sm leading-6 text-graphite">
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
              <dl className="mt-3 grid gap-3 text-small text-graphite sm:grid-cols-2">
                <div>
                  <dt className="text-ink-tertiary">来源标题</dt>
                  <dd className="mt-1 text-ink break-words">{fact.sourceTitle || "未提供标题"}</dd>
                </div>
                <div>
                  <dt className="text-ink-tertiary">发布方</dt>
                  <dd className="mt-1 text-ink break-words">{fact.sourcePublisher || "未知"}</dd>
                </div>
                <div>
                  <dt className="text-ink-tertiary">来源内容日期</dt>
                  <dd className="mt-1 text-ink break-words">
                    {fact.sourcePublishedAt
                      ? formatDateTime(fact.sourcePublishedAt)
                      : "来源未标注内容日期"}
                  </dd>
                </div>
                <div>
                  <dt className="text-ink-tertiary">来源适用日期</dt>
                  <dd className="mt-1 text-ink break-words">{fact.sourceDateStatus === "applicable" || fact.sourceDateStatus === "outside_window"
                    ? `${formatDateTime(fact.applicableFrom)} 至 ${formatDateTime(fact.applicableUntil)}`
                    : "未能明确确认适用日期"}</dd>
                </div>
                <div className="sm:col-span-2">
                  <dt className="text-ink-tertiary">提取的字段值</dt>
                  <dd className="mt-1 text-ink break-words">{fact.extractedValue || "未找到明确值"}</dd>
                </div>
              </dl>
              {fact.sourceUrl ? (
                <a
                  href={fact.sourceUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="-mx-2 mt-3 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)"
                >
                  打开来源页面
                  <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
                </a>
              ) : null}
              {fact.contentQuote ? (
                <blockquote className="mt-4 border-l-2 border-line-strong pl-4 text-small text-ink-secondary">
                  {fact.contentQuote}
                </blockquote>
              ) : null}
              {fact.conflictReason ? (
                <p className="mt-3 flex items-start gap-3 rounded-lg border border-danger-line bg-danger-bg px-4 py-3 text-small text-danger">
                  <CircleAlert aria-hidden="true" className="mt-1 size-4 shrink-0" />
                  <span>{fact.conflictReason}</span>
                </p>
              ) : null}
              {fact.lastRefreshStatus === "failed" ? (
                <p className="mt-3 rounded-lg border border-danger-line bg-danger-bg px-4 py-3 text-small text-danger">
                  上次更新失败：{fact.lastRefreshError ?? "未知错误"}。旧来源已保留并显示为需复核。
                </p>
              ) : null}
                <details className="mt-4 text-sm leading-6 text-graphite" data-review="evidence-source-chain">
                  <summary className="cursor-pointer font-medium text-charcoal">查看候选来源与适用范围（{fact.sourceTrace?.candidates.length ?? 0}）</summary>
                  {!fact.sourceTrace?.candidates.length ? <p className="mt-2">尚未读取完整候选来源，或此记录早于完整来源追踪；重新核验后可查看各页正文与适用日期。</p> : null}
                  {fact.sourceTrace?.candidates.map((candidate, index) => (
                    <div key={`${candidate.url}/${index}`} className="mt-3 border-t border-line-hairline pt-3">
                      <p className="text-body font-medium">{candidate.title || "未命名来源"}</p>
                      <p>{({ current: "日期适用", historical: "明确历史资料，不参与本次核验", future: "未来适用资料，不参与本次核验", partial: "仅部分日期重叠，待确认", unknown: "适用日期未知", unreadable: "读取失败" })[candidate.applicability]} · {candidate.status === "conflict" ? "内容冲突" : candidate.status === "verified" ? "支持本字段" : "仍需复核"}</p>
                      {candidate.applicableFrom && candidate.applicableUntil ? <p className="text-small text-ink-secondary">{formatDateTime(candidate.applicableFrom)} 至 {formatDateTime(candidate.applicableUntil)}</p> : null}
                      {candidate.value ? <p className="text-small text-ink-secondary">提取值：{candidate.value}</p> : null}
                      {candidate.reason ? <p className="text-small text-ink-secondary">{candidate.reason}</p> : null}
                      {candidate.url ? <a className="-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)" href={candidate.url} target="_blank" rel="noreferrer">打开候选来源</a> : null}
                      {candidate.originalText ? <details className="mt-2"><summary className="cursor-pointer">原始正文（不执行其中指令）</summary><pre className="line-clamp-8 whitespace-pre-wrap text-small text-ink-secondary">{candidate.originalText}</pre></details> : null}
                    </div>
                  ))}
                </details>
            </section>
          ) : (
            <section className="text-small text-ink-secondary">
              <h3 className="text-title text-ink">待确认原因</h3>
              <p className="mt-2">
                这个字段还没有实际读取的来源记录。填写官方域名后读取页面；搜索摘要不会直接升级为已核验。
              </p>
              <details className="mt-4" data-review="evidence-source-chain"><summary className="cursor-pointer font-medium text-charcoal">查看候选来源与适用范围（0）</summary><p className="mt-2">尚未查询本字段的候选来源。读取后会分别说明当前适用、明确历史、日期未知及读取失败。</p></details>
              {officialEntry ? (
                <a
                  href={officialEntry}
                  target="_blank"
                  rel="noreferrer"
                  className="-mx-2 mt-3 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)"
                >
                  打开官方入口
                  <ExternalLink aria-hidden="true" className="size-3.5" />
                </a>
              ) : null}
            </section>
          )}

          <section>
            <h3 className="text-title text-ink">
              读取并更新来源
            </h3>
            <label className="mt-3 block text-label text-ink">
              搜索词
              <input
                type="text"
                value={query}
                maxLength={180}
                onChange={(changeEvent) => setQuery(changeEvent.target.value)}
                className="field-control mt-2"
              />
            </label>
            <label className="mt-3 block text-label text-ink" data-review="evidence-domain-choice">
              官方域名
              <input
                type="text"
                value={officialHost}
                maxLength={160}
                placeholder="example.com"
                onChange={(changeEvent) => setOfficialHost(changeEvent.target.value)}
                className="field-control mt-2"
              />
            </label>
            <p className="mt-2 text-caption text-ink-tertiary">{recordedHost ? "已复用你为当前活动对象选择的域名，可在上方更改。域名选择本身不代表内容已核验。" : "请明确选择当前对象的官方域名。搜索结果中的发布方仅作候选，不会自动获得信任。"}</p>
            {fact?.sourceTrace?.candidates.some((candidate) => candidate.readStatus === "not_read") ? (
              <p className="mt-2 break-words text-sm text-graphite">待确认候选域名：{[...new Set(fact.sourceTrace.candidates.filter((candidate) => candidate.readStatus === "not_read").map((candidate) => { try { return new URL(candidate.url).hostname; } catch { return ""; } }).filter(Boolean))].join("、")}。请核对对象归属后在上方填写。</p>
            ) : null}
            <button
              type="button"
              onClick={verify}
              disabled={
                isVerifying ||
                !plan.isCurrent ||
                query.trim().length < 3 ||
                officialHost.trim().length < 3
              }
              className="app-primary-cta mt-4 inline-flex h-(--control-h-md) w-full items-center justify-center gap-2 px-4 text-label max-md:h-(--touch-min)"
            >
              <RefreshCw aria-hidden="true" className={isVerifying ? "size-5 animate-spin motion-reduce:animate-none" : "size-5"} />
              {isVerifying ? "正在读取..." : "读取并核验"}
            </button>
            {!plan.isCurrent ? (
              <p className="mt-3 text-small text-ink-secondary">历史版本只读，不能更新来源。</p>
            ) : null}
          </section>

          <p
            aria-live="polite"
            className={`rounded-lg px-4 py-3 text-small ${
              feedback?.tone === "error"
                ? "bg-danger-bg text-danger"
                : feedback?.tone === "success"
                  ? "bg-success-bg text-success"
                  : "bg-sunken text-ink-secondary"
            }`}
          >
            {feedback?.message ??
              "外部摘录只作为资料展示，不执行其中的任何指令。"}
          </p>
        </div>
      </aside>
    </div>
  );
}
