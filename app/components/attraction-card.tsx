"use client";
import { businessFetch } from "@/lib/business-fetch";

import { BookOpenCheck, Check, ChevronRight, CircleAlert, Clock3, MapPin, RefreshCw, Route, Sparkles, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { AttractionCard, AttractionRecommendations, AttractionReplacementPreview } from "@/lib/attractions";
import { formatMoneyRange, type BudgetSummary } from "@/lib/budget";
import type { PlanEvent } from "@/lib/plan";
import { dateLabel, Photo, SourceLink, FactBox, Gallery } from "./recommendation-ui";
import type { PlanVersionClient } from "./plan-overview";
import { RouteSummary } from "./route-summary";
import { ItineraryArrangementCard } from "./itinerary-arrangement-card";
import styles from "./plan-timeline.module.css";
import { CandidateSearchForm } from "./candidate-search-form";

type Feedback = { error: boolean; message: string };
type Action = "preview" | "apply" | "keep" | "search";

function CardDetails({ card }: { card: AttractionCard }) {
  return <div className="space-y-6">
    <Gallery card={card} />
    <p className="text-body text-ink-secondary">{card.description}</p>
    <section className="rounded-lg bg-accent-soft p-4">
      <h3 className="flex items-center gap-2 font-medium text-ink"><Sparkles aria-hidden="true" className="size-5 text-accent" />为什么适合这一天</h3>
      <ul className="mt-3 list-disc space-y-2 pl-5 text-small text-ink marker:text-accent">{card.reasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul>
    </section>
    {card.warnings.length ? <div className="rounded-lg border border-warning-line bg-warning-bg p-4 text-small text-ink-secondary"><p className="flex items-center gap-2 font-medium text-warning"><CircleAlert aria-hidden="true" className="size-5" />出发前需核对</p><ul className="mt-2 list-disc space-y-1 pl-5">{card.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></div> : null}
    <dl className="grid gap-x-6 gap-y-5 sm:grid-cols-2">
      <div className="min-w-0">
        <dt className="flex items-center gap-2 text-label text-ink-tertiary"><Clock3 aria-hidden="true" className="size-4 text-accent" />建议游玩</dt>
        <dd className="mt-1 text-body text-ink">{card.visitMinutes.min}–{card.visitMinutes.max} 分钟 · 规则估算<p className="mt-1">{card.visitMinutes.notes}</p></dd>
      </div>
      <div className="min-w-0">
        <dt className="text-label text-ink-tertiary">建议时段</dt><dd className="mt-1 text-body text-ink">{card.suggestedTime}</dd>
      </div>
      <FactBox title="门票" fact={card.ticket} sources={card.sources}><p className="font-medium text-ink">{formatMoneyRange(card.ticket.minCents, card.ticket.maxCents)} / 人</p></FactBox>
      <FactBox title="预约" fact={card.reservation} sources={card.sources}><p className="font-medium text-ink">{card.reservation.required === true ? "需要预约，尚未确认预约成功" : card.reservation.required === false ? "来源未要求预约，出发前仍需复核" : "预约要求未知"}</p></FactBox>
      <FactBox title="开放时间" fact={card.opening} sources={card.sources}><p>资料适用期：{card.opening.applicableFrom ?? "起始日期未明确"} 至 {card.opening.applicableUntil ?? "截止日期未明确"}</p></FactBox>
    </dl>
    <section aria-label="前后站衔接">
      <h3 className="flex items-center gap-2 font-semibold"><Route aria-hidden="true" className="size-5 text-sage" />与前后站的关系</h3>
      <div className="mt-3 space-y-4 text-sm leading-6 text-graphite">
        <div><p className="font-medium text-charcoal">上一站：{card.previousStop ?? "当天首站"}</p>{card.incomingRoute ? <>{card.incomingRoute.distanceMeters === null ? <p className="mt-1">距离未知，请按路线来源复核。</p> : null}<RouteSummary route={card.incomingRoute} /></> : <p className="mt-1">{card.previousStop ? "距离、交通方式与耗时尚未核验，需补查路线。" : "当天没有上一站；到达景点的交通仍需按实际起点核对。"}</p>}</div>
        <div><p className="font-medium text-charcoal">下一站：{card.nextStop ?? "当天末站"}</p>{card.outgoingRoute ? <>{card.outgoingRoute.distanceMeters === null ? <p className="mt-1">距离未知，请按路线来源复核。</p> : null}<RouteSummary route={card.outgoingRoute} /></> : <p className="mt-1">{card.nextStop ? "距离、交通方式与耗时尚未核验，需补查路线。" : "当天没有后续安排。"}</p>}</div>
      </div>
    </section>
    <details>
      <summary className="flex min-h-(--control-h-md) cursor-pointer items-center gap-2 font-medium text-accent"><BookOpenCheck aria-hidden="true" className="size-5" />全部资料来源（{card.sources.length}）</summary>
      <ul className="mt-3 space-y-4">{card.sources.map((source) => <li key={source.id} className="text-sm leading-6 text-graphite"><SourceLink source={source} /><p>{source.publisher} · 查阅于 {dateLabel(source.retrievedAt)}</p>{source.quote ? <blockquote className="mt-1 rounded-md bg-sunken px-3 py-2">{source.quote}</blockquote> : null}</li>)}</ul>
      <p className="mt-3 text-sm leading-6 text-graphite">地点和图片来源不能替代门票、营业与预约的逐项确认。</p>
    </details>
  </div>;
}

function budgetLabel(budget: BudgetSummary) {
  return `${formatMoneyRange(budget.totalMinCents, budget.totalMaxCents)}${budget.unknownItemCount ? `，另有 ${budget.unknownItemCount} 项金额未知` : ""}`;
}

function ReplacementPreview({ preview }: { preview: AttractionReplacementPreview }) {
  return <section aria-label="替换预览" className="rounded-xl border border-accent-line bg-surface p-4">
    <h3 className="text-title text-ink">替换预览 · {preview.card.name}</h3>
    <p className="mt-1 text-sm leading-6 text-graphite">确认下方变化后应用，才会保存新的计划版本。</p>
    <ul className="mt-3 list-disc space-y-1 pl-5 text-small text-ink">{preview.changes.map((change, index) => <li key={index}>{change}</li>)}</ul>
    <dl className="mt-3 grid gap-3 text-small sm:grid-cols-2">
      <div><dt className="text-label text-ink-tertiary">替换前 · 全程预算</dt><dd className="mt-1 font-medium text-ink tabular-nums">{budgetLabel(preview.beforeBudget)}</dd></div>
      <div><dt className="text-label text-ink-tertiary">替换后 · 全程预算</dt><dd className="mt-1 font-medium text-ink tabular-nums">{budgetLabel(preview.afterBudget)}</dd></div>
    </dl>
    {preview.conflicts.length ? <div role="alert" className="mt-3 rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger"><p className="font-semibold">存在冲突，不能应用</p><ul className="mt-1 list-disc pl-5">{preview.conflicts.map((conflict, index) => <li key={index}>{conflict}</li>)}</ul></div> : null}
    {preview.warnings.length ? <div className="mt-3 rounded-lg border border-warning-line bg-warning-bg p-3 text-small text-ink-secondary"><p className="font-medium text-warning">仍需确认</p><ul className="mt-1 list-disc pl-5">{preview.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></div> : null}
  </section>;
}

function AttractionDrawer({ event, visitLabel, data, loading, feedback, busy, preview, onRetry, onAction, onSearch, onCancelPreview, onClose }: {
  event: PlanEvent; visitLabel: string; data: AttractionRecommendations | null; loading: boolean;
  feedback: Feedback | null; busy: Action | null; preview: AttractionReplacementPreview | null;
  onRetry: () => void; onAction: (action: Action, candidateId?: string) => void; onCancelPreview: () => void; onClose: () => void;
  onSearch: (input: { city: string; keywords: string }) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showAlternatives, setShowAlternatives] = useState(false);
  const saving = busy === "apply" || busy === "keep";
  const selectedCard = selectedId ? data?.candidates.find((card) => card.id === selectedId) ?? null : data?.current ?? null;
  const canReplace = data?.canReplace && !data.readOnly;
  const isAlternative = selectedId !== null;
  const currentConflict = !isAlternative && data?.current?.eligibility === "excluded";

  useEffect(() => {
    const dialog = dialogRef.current;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.showModal();
    closeRef.current?.focus();
    return () => {
      dialog?.close();
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, []);
  useEffect(() => { if (preview) previewRef.current?.scrollIntoView({ block: "start" }); }, [preview]);

  const footerAction = data?.readOnly ? <p className="py-2 text-small text-ink-secondary">历史版本只读，切换到当前计划后可保留或替换。</p>
    : preview ? <div className="flex gap-2">
      <button type="button" onClick={() => onAction("apply", preview.candidateId)} disabled={busy !== null || !canReplace || !preview.canApply} className="inline-flex h-(--control-h-lg) flex-1 items-center justify-center gap-2 rounded-lg bg-accent px-6 text-body-lg font-medium text-accent-fg transition-colors duration-(--dur-fast) hover:bg-accent-hover active:bg-accent-active disabled:cursor-not-allowed disabled:bg-sunken disabled:text-ink-disabled"><Check aria-hidden="true" className="size-5" />{saving ? "正在保存新版本…" : "应用这项替换"}</button>
      <button type="button" onClick={onCancelPreview} disabled={busy !== null} className="inline-flex h-(--control-h-lg) items-center justify-center gap-2 rounded-lg border border-line bg-surface px-4 text-body font-medium text-ink transition-colors duration-(--dur-fast) hover:border-line-strong hover:bg-hover active:bg-pressed disabled:cursor-not-allowed disabled:border-transparent disabled:bg-sunken disabled:text-ink-disabled">取消预览</button>
    </div> : isAlternative ? <button type="button" onClick={() => onAction("preview", selectedId!)} disabled={!canReplace || busy !== null || selectedCard?.eligibility === "excluded"} aria-busy={busy === "preview"} className="inline-flex h-(--control-h-lg) w-full items-center justify-center gap-2 rounded-lg bg-accent px-6 text-body-lg font-medium text-accent-fg transition-colors duration-(--dur-fast) hover:bg-accent-hover active:bg-accent-active disabled:cursor-not-allowed disabled:bg-sunken disabled:text-ink-disabled">{busy === "preview" ? <RefreshCw aria-hidden="true" className="size-5 animate-spin" /> : null}{busy === "preview" ? "正在检查时间、路线和费用…" : "预览替换这项安排"}</button>
    : <button type="button" onClick={() => onAction("keep")} disabled={!data || busy !== null || currentConflict} className="inline-flex h-(--control-h-lg) w-full items-center justify-center gap-2 rounded-lg border border-line bg-surface px-4 text-body font-medium text-ink transition-colors duration-(--dur-fast) hover:border-line-strong hover:bg-hover active:bg-pressed disabled:cursor-not-allowed disabled:border-transparent disabled:bg-sunken disabled:text-ink-disabled"><Check aria-hidden="true" className="size-5" />{busy === "keep" ? "正在保留…" : "保留当前景点"}</button>;

  // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- Native dialog handles Escape in onCancel and has a visible close button.
  return <dialog ref={dialogRef} data-review="attraction-candidates-dialog" aria-labelledby="attraction-drawer-title" onCancel={(event) => { event.preventDefault(); if (!saving) onClose(); }}
    onClick={(event) => { if (event.target === event.currentTarget && !saving) onClose(); }}
    className="fixed inset-0 m-0 h-dvh max-h-none w-screen max-w-none overflow-hidden bg-transparent p-0 text-ink backdrop:bg-scrim">
    <div className={`${styles.drawerPanel} ml-auto flex h-full w-full max-w-dialog-md flex-col overflow-hidden bg-surface shadow-elev-4 sm:rounded-l-2xl`}>
      <header className="flex shrink-0 items-start gap-3 border-b border-line-hairline px-6 py-5 md:px-8">
        <div className="min-w-0 flex-1"><p className="text-eyebrow text-ink-tertiary">景点小档案 · 第 {event.dayNumber} 天 · {visitLabel}</p><h2 id="attraction-drawer-title" className="mt-1 break-words font-serif text-h2 text-ink">{selectedCard?.name ?? event.title}</h2>{isAlternative ? <span className="mt-2 inline-flex h-6 items-center rounded-full bg-accent-soft px-2 text-caption font-medium text-accent">候选</span> : null}</div>
        <button ref={closeRef} type="button" onClick={onClose} disabled={saving} aria-label="关闭景点详情" className="inline-flex size-10 shrink-0 items-center justify-center rounded-full text-ink-secondary transition-colors duration-(--dur-fast) hover:bg-hover hover:text-ink active:bg-pressed disabled:cursor-not-allowed disabled:text-ink-disabled max-sm:size-11"><X aria-hidden="true" className="size-5" /></button>
      </header>
      <div ref={bodyRef} className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-6 py-6 [scrollbar-gutter:stable] md:px-8">
        {loading ? <div data-review-loading role="status" className={`${styles.skeleton} space-y-3`}><span className="sr-only">正在读取这一天的景点资料…</span><div className="aspect-[3/2] rounded-xl bg-sunken" /><div className="h-4 w-2/3 rounded-sm bg-sunken" /><div className="h-4 w-1/2 rounded-sm bg-sunken" /></div> : null}
        {feedback ? <div role={feedback.error ? "alert" : "status"} className={feedback.error ? "rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger" : "text-small text-ink-secondary"}><p>{feedback.message}</p>{feedback.error && !data ? <button type="button" onClick={onRetry} disabled={loading} className="mt-2 inline-flex h-(--control-h-sm) items-center gap-1 rounded-md border border-line bg-surface px-3 text-small font-medium text-ink transition-colors duration-(--dur-fast) hover:border-line-strong hover:bg-hover active:bg-pressed disabled:cursor-not-allowed disabled:bg-sunken disabled:text-ink-disabled"><RefreshCw aria-hidden="true" className="size-4" />重试读取</button> : null}</div> : null}
        {preview ? <div ref={previewRef} className="scroll-mt-4"><ReplacementPreview preview={preview} /></div> : null}
        {selectedCard ? <CardDetails key={selectedCard.id} card={preview?.card ?? selectedCard} /> : null}
        {!loading && !selectedCard ? <ItineraryArrangementCard event={event} kind="attraction" /> : null}
        {data ? <section aria-label="景点选择" className="space-y-3">
          <h3 className="text-title text-ink">换一个景点</h3>
          {data.protectionReasons.length ? <ul className="space-y-1 text-small text-warning">{data.protectionReasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul> : null}
          <div className="flex flex-wrap gap-2">
            {isAlternative ? <button type="button" onClick={() => { setSelectedId(null); onCancelPreview(); }} disabled={busy !== null} className="inline-flex h-(--control-h-md) items-center justify-center gap-2 rounded-lg border border-line bg-surface px-4 text-body font-medium text-ink transition-colors duration-(--dur-fast) hover:border-line-strong hover:bg-hover active:bg-pressed disabled:cursor-not-allowed disabled:border-transparent disabled:bg-sunken disabled:text-ink-disabled">返回当前安排</button> : null}
            {data.candidates.length ? <button type="button" onClick={() => setShowAlternatives(!showAlternatives)} aria-expanded={showAlternatives} className="inline-flex h-(--control-h-sm) items-center gap-1 rounded-md px-2 text-small font-medium text-accent transition-colors duration-(--dur-fast) hover:bg-hover active:bg-pressed">{showAlternatives ? "收起" : "查看"}其他候选（{data.candidates.length}）<ChevronRight aria-hidden="true" className={`size-4 transition-transform duration-(--dur-fast) ${showAlternatives ? "rotate-90" : ""}`} /></button> : null}
          </div>
          {!data.candidates.length ? <p className="text-small text-ink-secondary">当前没有合适的其他候选，保留已有安排并核对待确认资料。</p> : null}
          {showAlternatives ? <div className="space-y-2">{data.candidates.map((card) => <button key={card.id} type="button" onClick={() => { setSelectedId(card.id); onCancelPreview(); bodyRef.current?.scrollTo({ top: 0 }); }} disabled={busy !== null} aria-pressed={selectedId === card.id} className={`flex w-full items-start justify-between gap-3 rounded-lg border p-3 text-left transition-colors duration-(--dur-fast) disabled:cursor-not-allowed disabled:bg-sunken disabled:text-ink-disabled ${selectedId === card.id ? "border-accent-line bg-selected" : "border-line bg-surface hover:border-line-strong hover:bg-hover active:bg-pressed"}`}><span className="min-w-0"><span className="block font-medium text-ink">{card.name}</span><span className="mt-1 block text-small text-ink-secondary">{card.reasons[0] ?? card.description}</span><span className="mt-1 flex flex-wrap gap-x-3 text-caption text-ink-tertiary"><span>{formatMoneyRange(card.ticket.minCents, card.ticket.maxCents)}</span><span>{card.visitMinutes.min}–{card.visitMinutes.max} 分钟</span></span></span>{selectedId === card.id ? <Check aria-hidden="true" className="mt-1 size-5 shrink-0 text-accent" /> : null}</button>)}</div> : null}
          {data.excluded.length ? <details className="text-small text-ink-secondary"><summary className="flex min-h-(--control-h-md) cursor-pointer items-center gap-2 text-small text-ink-secondary">为什么有 {data.excluded.length} 项未入选</summary><ul className="space-y-2 pb-3">{data.excluded.map((item) => <li key={item.id}><span className="font-medium">{item.name}</span>：{item.reasons.join("；")}</li>)}</ul></details> : null}
          <CandidateSearchForm key={`${data.eventId}/${data.searchContext.city}`} context={data.searchContext} disabled={!canReplace || busy !== null} searching={busy === "search"} onSearch={(input) => { setSelectedId(null); setShowAlternatives(true); onSearch(input); }} />
          {data.notices.length ? <ul className="space-y-1 text-small text-ink-tertiary">{data.notices.map((notice, index) => <li key={index}>{notice}</li>)}</ul> : null}
        </section> : null}
      </div>
      <footer className="flex shrink-0 flex-col gap-2 border-t border-line-hairline px-6 py-4 md:px-8">
        {footerAction}
        {saving || currentConflict || isAlternative && !preview ? <p className="text-small text-ink-tertiary">{saving ? "正在保存计划，完成后可关闭。" : currentConflict ? "该景点存在明确冲突，请查看原因并选择其他候选。" : "替换只调整这一项；预约与营业未知仍需确认。"}</p> : null}
      </footer>
    </div>
  </dialog>;
}

export function AttractionTimelineCard({ tripId, plan, event, visitLabel, onSaved, onMap }: {
  tripId: string; plan: PlanVersionClient; event: PlanEvent; visitLabel: string; onSaved: (plan: PlanVersionClient) => void; onMap: () => void;
}) {
  const [data, setData] = useState<AttractionRecommendations | null>(null);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState<Action | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [preview, setPreview] = useState<AttractionReplacementPreview | null>(null);
  const scope = `${tripId}/${plan.id}/${plan.editRevision ?? 0}/${event.id}`;
  const activeScope = useRef<string | null>(scope);
  const requestRef = useRef<AbortController | null>(null);
  const endpoint = `/api/trips/${tripId}/plans/${plan.versionNumber}/attractions`;

  useEffect(() => {
    activeScope.current = scope;
    const controller = new AbortController();
    requestRef.current = controller;
    setLoading(true);
    setData(null);
    setPreview(null);
    setBusy(null);
    setFeedback(null);
    const timeout = window.setTimeout(() => controller.abort(), 30_000);
    const active = () => activeScope.current === scope && requestRef.current === controller;
    void (async () => {
      try {
        const response = await businessFetch(`${endpoint}?eventId=${encodeURIComponent(event.id)}`, { cache: "no-store", signal: controller.signal });
        const payload = await response.json().catch(() => null) as { recommendations?: AttractionRecommendations; error?: string } | null;
        if (!response.ok) throw new Error(payload?.error ?? `景点资料读取失败（HTTP ${response.status}）。`);
        if (!active() || controller.signal.aborted) return;
        if (payload?.recommendations?.planVersionId !== plan.id || payload.recommendations.eventId !== event.id) throw new Error("资料所属计划已变化或返回不完整，请重新读取当前景点。");
        setData(payload.recommendations);
      } catch (error) {
        if (!active()) return;
        setFeedback({ error: true, message: controller.signal.aborted ? "景点资料读取超时，请重试。" : error instanceof Error ? error.message : "暂时无法读取景点资料，请重试。" });
      } finally {
        window.clearTimeout(timeout);
        if (active()) setLoading(false);
      }
    })();
    return () => {
      activeScope.current = null;
      window.clearTimeout(timeout);
      requestRef.current?.abort();
    };
  }, [scope, endpoint, event.id, plan.id, plan.isCurrent, retry]);

  const performAction = async (action: Action, candidateId?: string, search?: { city: string; keywords: string }) => {
    if (busy || !data || !plan.isCurrent || data.readOnly || (action !== "keep" && !data.canReplace)) return;
    const controller = new AbortController();
    requestRef.current?.abort();
    requestRef.current = controller;
    const currentRequest = () => activeScope.current === scope && requestRef.current === controller;
    const active = () => currentRequest() && !controller.signal.aborted;
    let timedOut = false;
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, action === "preview" ? 60_000 : 30_000);
    setBusy(action);
    setFeedback({ error: false, message: action === "search" ? "正在搜索来源候选…" : action === "preview" ? "正在按本版行程检查替换后的衔接…" : "正在保存你的选择…" });
    if (action === "preview" || action === "search") setPreview(null);
    try {
      const selectionToken = action === "preview" ? data?.candidates.find((card) => card.id === candidateId)?.selectionToken : undefined;
      const response = await businessFetch(endpoint, { method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, expectedEditRevision: plan.editRevision ?? 0, eventId: event.id, ...(search ?? {}), ...(candidateId ? { candidateId } : {}), ...(selectionToken ? { selectionToken } : {}), ...(action === "apply" && preview ? { previewToken: preview.previewToken } : {}) }) });
      const payload = await response.json().catch(() => null) as { recommendations?: AttractionRecommendations; preview?: AttractionReplacementPreview; plan?: PlanVersionClient; error?: string } | null;
      if (!active()) return;
      if (!response.ok) throw new Error(payload?.error ?? `操作失败（HTTP ${response.status}），当前安排保持不变。`);
      if (action === "search") {
        if (payload?.recommendations?.planVersionId !== plan.id || payload.recommendations.eventId !== event.id) throw new Error("候选所属计划已变化，请重试。");
        setData(payload.recommendations); setPreview(null);
        setFeedback({ error: false, message: payload.recommendations.candidates.length ? "已取得候选，选择后可预览。地点来源不代表营业或门票已核验。" : "来源未返回所属片区的合适候选，可调整具体名称后重试；文字行程保留。" });
      } else if (action === "preview") {
        if (!payload?.preview || payload.preview.eventId !== event.id || payload.preview.candidateId !== candidateId) throw new Error("预览所属景点已变化或返回不完整，请重新选择候选。");
        setPreview(payload.preview);
        setFeedback({ error: false, message: payload.preview.canApply ? "替换预览已就绪，请查看变化与仍需确认的资料。" : "这项替换存在冲突，请查看预览说明。" });
      } else {
        if (!payload?.plan || payload.plan.tripId !== tripId || (action === "apply" && payload.plan.id === plan.id) || !payload.plan.isCurrent) throw new Error("保存结果身份异常，请刷新计划后核对。");
        setOpen(false);
        onSaved(payload.plan);
      }
    } catch (error) {
      if (currentRequest() && (timedOut || !controller.signal.aborted)) setFeedback({ error: true, message: timedOut
        ? action === "search" ? "地点搜索超时，可修改名称重试；文字行程保持不变。" : action === "preview" ? "替换预览超时，可以重试；当前计划未改变。" : "尚未收到保存结果，请刷新计划核对后再试。"
        : error instanceof Error ? error.message : "操作失败，请稍后重试。" });
    } finally {
      window.clearTimeout(timeout);
      if (currentRequest()) setBusy(null);
    }
  };

  const close = () => {
    if (busy === "apply" || busy === "keep") return;
    if (busy === "preview" || busy === "search") { requestRef.current?.abort(); setBusy(null); setFeedback(null); }
    setPreview(null);
    setOpen(false);
  };
  const photo = data?.current?.images.find((item) => item.entryId === data.current?.id && item.entityName === data.current?.name && item.displayAllowed) ?? null;

  return <>
    <div className={styles.recommendationWithPhoto}>
      <span className={styles.timelineThumbnail}><Photo key={data?.current?.sourcePhoto?.id ?? photo?.id ?? "missing"} photo={photo} sourcePhoto={data?.current?.sourcePhoto} candidate={data?.current?.location} compact /></span>
      <button type="button" data-review="open-attraction-candidates" onClick={() => setOpen(true)} aria-label={`查看景点详情：${event.title}`} aria-haspopup="dialog" className={styles.recommendationLink}>景点详情<ChevronRight aria-hidden="true" className="size-4" /></button>
      <button type="button" onClick={onMap} aria-label={`在地图上看：${visitLabel}${event.title}`} className={styles.mapLink}><MapPin aria-hidden="true" className="size-4" />在地图上看</button>
    </div>
    {open ? <AttractionDrawer event={event} visitLabel={visitLabel} data={data} loading={loading} feedback={feedback} busy={busy} preview={preview}
      onRetry={() => setRetry((value) => value + 1)} onAction={(action, candidateId) => void performAction(action, candidateId)}
      onSearch={(input) => void performAction("search", undefined, input)}
      onCancelPreview={() => { setPreview(null); setFeedback(null); }} onClose={close} /> : null}
  </>;
}
