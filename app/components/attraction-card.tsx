"use client";
import { businessFetch } from "@/lib/business-fetch";

import { Check, ChevronRight, CircleAlert, Clock3, MapPin, RefreshCw, Route, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { AttractionCard, AttractionRecommendations, AttractionReplacementPreview } from "@/lib/attractions";
import { formatPlanEventTimeRange } from "@/lib/plan-overview";
import { formatMoneyRange } from "@/lib/budget";
import type { PlanEvent } from "@/lib/plan";
import { DetailDrawer, Photo, FactBox, Gallery } from "./recommendation-ui";
import type { PlanVersionClient } from "./plan-overview";
import { RouteSummary } from "./route-summary";
import { ItineraryArrangementCard } from "./itinerary-arrangement-card";
import styles from "./plan-timeline.module.css";
import { CandidateSearchForm } from "./candidate-search-form";

type Feedback = { error: boolean; message: string };
type Action = "replace" | "keep" | "search";

function CardDetails({ card }: { card: AttractionCard }) {
  return <div className="space-y-6">
    <Gallery card={card} />
    <p className="text-body text-ink-secondary">{card.description}</p>
    <section className="rounded-lg bg-accent-soft p-4">
      <h3 className="flex items-center gap-2 font-medium text-ink"><Sparkles aria-hidden="true" className="size-5 text-accent" />为什么适合这一天</h3>
      <ul className="mt-3 list-disc space-y-2 pl-5 text-small text-ink marker:text-accent">{card.reasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul>
    </section>
    {card.warnings.length ? <div className="rounded-lg border border-warning-line bg-warning-bg p-4 text-small text-ink-secondary"><p className="flex items-center gap-2 font-medium text-warning"><CircleAlert aria-hidden="true" className="size-5" />出发前确认这几件事</p><ul className="mt-2 list-disc space-y-1 pl-5">{card.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></div> : null}
    <dl className="grid items-start gap-x-6 gap-y-5 sm:grid-cols-2">
      <div className="min-w-0">
        <dt className="flex items-center gap-2 text-label text-ink-tertiary"><Clock3 aria-hidden="true" className="size-4 text-accent" />建议游玩</dt>
        <dd className="mt-1 text-body text-ink">{card.visitMinutes.min}–{card.visitMinutes.max} 分钟（估算）<p className="mt-1">{card.visitMinutes.notes}</p></dd>
      </div>
      <div className="min-w-0">
        <dt className="text-label text-ink-tertiary">建议时段</dt><dd className="mt-1 text-body text-ink">{card.suggestedTime}</dd>
      </div>
      <FactBox title="门票" fact={card.ticket} sources={card.sources}><p className="font-medium text-ink">每人 {formatMoneyRange(card.ticket.minCents, card.ticket.maxCents)}</p></FactBox>
      <FactBox title="预约" fact={card.reservation} sources={card.sources}><p className="font-medium text-ink">{card.reservation.required === true ? "要预约，还没确认约上" : card.reservation.required === false ? "资料里没说要预约" : "不清楚要不要预约"}</p></FactBox>
      <FactBox title="开放时间" fact={card.opening} sources={card.sources} />
    </dl>
    <section aria-label="前后站衔接">
      <h3 className="flex items-center gap-2 font-semibold"><Route aria-hidden="true" className="size-5 text-accent" />前后怎么走</h3>
      <div className="mt-3 space-y-4 text-sm leading-6 text-ink-secondary">
        <div><p className="font-medium text-ink">上一站：{card.previousStop ?? "没有，这是当天第一站"}</p>{card.incomingRoute ? <>{card.incomingRoute.distanceMeters === null ? <p className="mt-1">距离还不知道，出发前查一下路线。</p> : null}<RouteSummary route={card.incomingRoute} /></> : <p className="mt-1">{card.previousStop ? "怎么过去还没查，出发前看一下路线。" : "从住处过来的路，按实际出发地查一下。"}</p>}</div>
        <div><p className="font-medium text-ink">下一站：{card.nextStop ?? "没有，这是当天最后一站"}</p>{card.outgoingRoute ? <>{card.outgoingRoute.distanceMeters === null ? <p className="mt-1">距离还不知道，出发前查一下路线。</p> : null}<RouteSummary route={card.outgoingRoute} /></> : <p className="mt-1">{card.nextStop ? "怎么过去还没查，出发前看一下路线。" : "之后没有别的安排。"}</p>}</div>
      </div>
    </section>
  </div>;
}

function AttractionDrawer({ event, data, loading, feedback, busy, onRetry, onAction, onSearch, onClose }: {
  event: PlanEvent; data: AttractionRecommendations | null; loading: boolean;
  feedback: Feedback | null; busy: Action | null;
  onRetry: () => void; onAction: (action: Action, candidateId?: string) => void; onClose: () => void;
  onSearch: (input: { city: string; keywords: string }) => void;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showAlternatives, setShowAlternatives] = useState(false);
  const saving = busy === "replace" || busy === "keep";
  const selectedCard = selectedId ? data?.candidates.find((card) => card.id === selectedId) ?? null : data?.current ?? null;
  const canReplace = data?.canReplace && !data.readOnly;
  const isAlternative = selectedId !== null;
  const currentConflict = !isAlternative && data?.current?.eligibility === "excluded";
  const footerAction = data?.readOnly
    ? <p className="py-2 text-small text-ink-secondary">历史版本只能查看，切换到当前计划后才能替换。</p>
    : isAlternative
      ? <button type="button" onClick={() => onAction("replace", selectedId!)} disabled={!canReplace || busy !== null || selectedCard?.eligibility === "excluded"} aria-busy={busy === "replace"} className="inline-flex h-(--control-h-lg) w-full items-center justify-center gap-2 rounded-lg bg-accent px-6 text-body-lg font-medium text-accent-fg transition-colors duration-(--dur-fast) hover:bg-accent-hover active:bg-accent-active disabled:cursor-not-allowed disabled:bg-sunken disabled:text-ink-disabled">{busy === "replace" ? <RefreshCw aria-hidden="true" className="size-5 animate-spin" /> : null}{busy === "replace" ? "正在更换…" : "换成这个"}</button>
      : <button type="button" onClick={() => onAction("keep")} disabled={!data || busy !== null || currentConflict} className="inline-flex h-(--control-h-lg) w-full items-center justify-center gap-2 rounded-lg border border-line bg-surface px-4 text-body font-medium text-ink transition-colors duration-(--dur-fast) hover:border-line-strong hover:bg-hover active:bg-pressed disabled:cursor-not-allowed disabled:border-transparent disabled:bg-sunken disabled:text-ink-disabled"><Check aria-hidden="true" className="size-5" />{busy === "keep" ? "正在保留…" : "保留当前景点"}</button>;

  return <DetailDrawer review="attraction-candidates-dialog" titleId="attraction-drawer-title" eyebrow={<>第 {event.dayNumber} 天 {formatPlanEventTimeRange(event)}</>}
    title={selectedCard?.name ?? event.title} badge={isAlternative ? <span className="mt-2 inline-flex h-6 items-center rounded-full bg-accent-soft px-2 text-caption font-medium text-accent">候选</span> : null}
    closeLabel="关闭景点详情" busy={saving} onClose={onClose} bodyRef={bodyRef} footer={<>
      {footerAction}
      {saving || currentConflict || isAlternative ? <p className="text-small text-ink-tertiary">{saving ? "正在保存，完成后就能关闭。" : currentConflict ? "这个景点和行程有冲突，换一个候选吧。" : "只替换选中的这一项。"}</p> : null}
    </>}>
        {loading ? <div data-review-loading role="status" className={styles.skeleton + " space-y-3"}><span className="sr-only">正在读取这一天的景点资料…</span><div className="aspect-[3/2] rounded-xl bg-sunken" /><div className="h-4 w-2/3 rounded-sm bg-sunken" /><div className="h-4 w-1/2 rounded-sm bg-sunken" /></div> : null}
        {feedback ? <div role={feedback.error ? "alert" : "status"} className={feedback.error ? "rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger" : "text-small text-ink-secondary"}><p>{feedback.message}</p>{feedback.error && !data ? <button type="button" onClick={onRetry} disabled={loading} className="mt-2 inline-flex h-(--control-h-sm) items-center gap-1 rounded-lg border border-line bg-surface px-3 text-small font-medium text-ink transition-colors duration-(--dur-fast) hover:border-line-strong hover:bg-hover active:bg-pressed disabled:cursor-not-allowed disabled:bg-sunken disabled:text-ink-disabled"><RefreshCw aria-hidden="true" className="size-4" />重试读取</button> : null}</div> : null}
        {selectedCard ? <CardDetails key={selectedCard.id} card={selectedCard} /> : null}
        {!loading && !selectedCard ? <ItineraryArrangementCard event={event} kind="attraction" /> : null}
        {data ? <section aria-label="景点选择" className="space-y-3">
          <h3 className="text-title text-ink">换一个景点</h3>
          {data.protectionReasons.length ? <ul className="space-y-1 text-small text-warning">{data.protectionReasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul> : null}
          <div className="flex flex-wrap gap-2">
            {isAlternative ? <button type="button" onClick={() => setSelectedId(null)} disabled={busy !== null} className="inline-flex h-(--control-h-md) items-center justify-center gap-2 rounded-lg border border-line bg-surface px-4 text-body font-medium text-ink transition-colors duration-(--dur-fast) hover:border-line-strong hover:bg-hover active:bg-pressed disabled:cursor-not-allowed disabled:border-transparent disabled:bg-sunken disabled:text-ink-disabled">返回当前安排</button> : null}
            {data.candidates.length ? <button type="button" onClick={() => setShowAlternatives(!showAlternatives)} aria-expanded={showAlternatives} className="inline-flex h-(--control-h-sm) items-center gap-1 rounded-lg px-2 text-small font-medium text-accent transition-colors duration-(--dur-fast) hover:bg-hover active:bg-pressed">{showAlternatives ? "收起" : "查看"}其他候选（{data.candidates.length}）<ChevronRight aria-hidden="true" className={showAlternatives ? "size-4 rotate-90" : "size-4"} /></button> : null}
          </div>
          {!data.candidates.length ? <p className="text-small text-ink-secondary">附近暂时没有更合适的景点，可以在下面按名称搜一个。</p> : null}
          {showAlternatives ? <div className="space-y-2">{data.candidates.map((card) => <button key={card.id} type="button" onClick={() => { setSelectedId(card.id); bodyRef.current?.scrollTo({ top: 0 }); }} disabled={busy !== null} aria-pressed={selectedId === card.id} className={"flex w-full items-start justify-between gap-3 rounded-lg border p-3 text-left transition-colors duration-(--dur-fast) disabled:cursor-not-allowed disabled:bg-sunken disabled:text-ink-disabled " + (selectedId === card.id ? "border-accent-line bg-selected" : "border-line bg-surface hover:border-line-strong hover:bg-hover active:bg-pressed")}><span className="min-w-0"><span className="block font-medium text-ink">{card.name}</span><span className="mt-1 block text-small text-ink-secondary">{card.reasons[0] ?? card.description}</span><span className="mt-1 flex flex-wrap gap-x-3 text-caption text-ink-tertiary"><span>{formatMoneyRange(card.ticket.minCents, card.ticket.maxCents)}</span><span>{card.visitMinutes.min}–{card.visitMinutes.max} 分钟</span></span></span>{selectedId === card.id ? <Check aria-hidden="true" className="mt-1 size-5 shrink-0 text-accent" /> : null}</button>)}</div> : null}
          <CandidateSearchForm key={data.eventId + "/" + data.searchContext.city} context={data.searchContext} disabled={!canReplace || busy !== null} searching={busy === "search"} onSearch={(input) => { setSelectedId(null); setShowAlternatives(true); onSearch(input); }} />
          {data.notices.length ? <details className="group border-t border-line-hairline pt-2 text-caption text-ink-tertiary"><summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">出发前小贴士<ChevronRight aria-hidden="true" className="size-4 transition-transform group-open:rotate-90" /></summary><ul className="space-y-1 pb-2">{data.notices.map((notice, index) => <li key={index}>{notice}</li>)}</ul></details> : null}
        </section> : null}
  </DetailDrawer>;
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
    setBusy(null);
    setFeedback(null);
    const timeout = window.setTimeout(() => controller.abort(), 30_000);
    const active = () => activeScope.current === scope && requestRef.current === controller;
    void (async () => {
      try {
        const response = await businessFetch(`${endpoint}?eventId=${encodeURIComponent(event.id)}`, { cache: "no-store", signal: controller.signal });
        const payload = await response.json().catch(() => null) as { recommendations?: AttractionRecommendations; error?: string } | null;
        if (!response.ok) throw new Error(payload?.error ?? `没能读到这个景点的资料，请稍后再试。`);
        if (!active() || controller.signal.aborted) return;
        if (payload?.recommendations?.planVersionId !== plan.id || payload.recommendations.eventId !== event.id) throw new Error("行程刚有变动，资料对不上了，再读取一次。");
        setData(payload.recommendations);
      } catch (error) {
        if (!active()) return;
        setFeedback({ error: true, message: controller.signal.aborted ? "读取景点资料太久没有回应，再试一次。" : error instanceof Error ? error.message : "没能读到这个景点的资料，请稍后再试。" });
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
    if (action === "replace" && !candidateId) return;
    const controller = new AbortController();
    requestRef.current?.abort();
    requestRef.current = controller;
    const currentRequest = () => activeScope.current === scope && requestRef.current === controller;
    const active = () => currentRequest() && !controller.signal.aborted;
    let timedOut = false;
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, action === "replace" ? 120_000 : 30_000);
    setBusy(action);
    setFeedback({ error: false, message: action === "search" ? "正在按名称找地点…" : action === "replace" ? "正在检查并更换…" : "正在保存你的选择…" });
    type Result = { recommendations?: AttractionRecommendations; preview?: AttractionReplacementPreview; plan?: PlanVersionClient; error?: string };
    const send = async (body: Record<string, unknown>): Promise<Result | null> => {
      const response = await businessFetch(endpoint, { method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const payload = await response.json().catch(() => null) as Result | null;
      if (!active()) return null;
      if (!response.ok) throw new Error(payload?.error ?? "没能完成这一步，当前安排没有变。请稍后再试。");
      return payload;
    };
    try {
      let payload: Result | null;
      if (action === "search") {
        payload = await send({ action, expectedEditRevision: plan.editRevision ?? 0, eventId: event.id, ...(search ?? {}) });
        if (!payload) return;
        if (payload.recommendations?.planVersionId !== plan.id || payload.recommendations.eventId !== event.id) throw new Error("行程刚有变动，请重新搜索。");
        setData(payload.recommendations);
        setFeedback({ error: false, message: payload.recommendations.candidates.length ? "找到了几个地方，选一个就能更换。" : "这一带没找到合适的地方，换个更具体的名称试试。" });
      } else {
        if (action === "replace") {
          const candidate = data.candidates.find((card) => card.id === candidateId);
          const selectionToken = candidate?.selectionToken;
          if (!candidate || (candidate.id.startsWith("source:") && !selectionToken)) throw new Error("这个候选已失效，请重新选择。");
          const previewPayload = await send({ action: "preview", expectedEditRevision: plan.editRevision ?? 0, eventId: event.id, candidateId, selectionToken });
          if (!previewPayload) return;
          const replacementPreview = previewPayload.preview;
          if (!replacementPreview || replacementPreview.eventId !== event.id || replacementPreview.candidateId !== candidateId) throw new Error("候选和当前安排对不上，请重新选择。");
          if (!replacementPreview.canApply) throw new Error(replacementPreview.conflicts[0] ?? "这个候选与当前行程有冲突，换一个试试。");
          payload = await send({ action: "apply", expectedEditRevision: plan.editRevision ?? 0, eventId: event.id, candidateId, previewToken: replacementPreview.previewToken });
        } else {
          payload = await send({ action: "keep", expectedEditRevision: plan.editRevision ?? 0, eventId: event.id });
        }
        if (!payload) return;
        if (!payload.plan || payload.plan.tripId !== tripId || (action === "replace" && payload.plan.id === plan.id) || !payload.plan.isCurrent) throw new Error("保存结果对不上，刷新页面看看行程有没有更新。");
        setOpen(false);
        onSaved(payload.plan);
      }
    } catch (error) {
      if (currentRequest() && (timedOut || !controller.signal.aborted)) setFeedback({ error: true, message: timedOut
        ? action === "search" ? "搜索太久没有回应，换个名称再试，行程没有变。" : action === "replace" ? "更换流程超时了，刷新页面确认行程状态后再试。" : "还没收到保存结果，刷新页面看看是否已保存。"
        : error instanceof Error ? error.message : "没能完成这一步，请稍后再试。" });
    } finally {
      window.clearTimeout(timeout);
      if (currentRequest()) setBusy(null);
    }
  };

  const close = () => {
    if (busy === "replace" || busy === "keep") return;
    if (busy === "search") { requestRef.current?.abort(); setBusy(null); setFeedback(null); }
    setOpen(false);
  };
  const photo = data?.current?.images.find((item) => item.entryId === data.current?.id && item.entityName === data.current?.name && item.displayAllowed) ?? null;

  return <>
    <div className={styles.recommendationWithPhoto}>
      <span className={styles.timelineThumbnail}><Photo key={data?.current?.sourcePhoto?.id ?? photo?.id ?? "missing"} photo={photo} sourcePhoto={data?.current?.sourcePhoto} candidate={data?.current?.location} compact /></span>
      <button type="button" data-review="open-attraction-candidates" onClick={() => setOpen(true)} aria-label={`查看景点详情：${event.title}`} aria-haspopup="dialog" className={styles.recommendationLink}>景点详情<ChevronRight aria-hidden="true" className="size-4" /></button>
      <button type="button" onClick={onMap} aria-label={`在地图上看：${visitLabel}${event.title}`} className={styles.mapLink}><MapPin aria-hidden="true" className="size-4" />在地图上看</button>
    </div>
    {open ? <AttractionDrawer event={event} data={data} loading={loading} feedback={feedback} busy={busy}
      onRetry={() => setRetry((value) => value + 1)} onAction={(action, candidateId) => void performAction(action, candidateId)}
      onSearch={(input) => void performAction("search", undefined, input)} onClose={close} /> : null}
  </>;
}
