"use client";
import { businessFetch } from "@/lib/business-fetch";

import { Check, ChevronRight, CircleAlert, MapPin, RefreshCw, Route, Utensils } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatMoneyRange } from "@/lib/budget";
import { formatPlanEventTimeRange } from "@/lib/plan-overview";
import type { PlanEvent } from "@/lib/plan";
import type { MealPricing, RestaurantCard, RestaurantPreview, RestaurantRecommendations } from "@/lib/restaurants";
import type { PlanVersionClient } from "./plan-overview";
import { DetailDrawer, FactBox, Gallery, Photo } from "./recommendation-ui";
import { RouteSummary } from "./route-summary";
import { ItineraryArrangementCard } from "./itinerary-arrangement-card";
import styles from "./plan-timeline.module.css";
import { CandidateSearchForm } from "./candidate-search-form";

type Feedback = { error: boolean; message: string };
type Action = "replace" | "search";

function RestaurantDetails({ card }: { card: RestaurantCard }) {
  return <div className="space-y-6">
    <Gallery card={card} />
    <p className="text-body text-ink-secondary">{card.description}</p>
    <section className="rounded-lg bg-accent-soft p-4">
      <h3 className="flex items-center gap-2 font-medium text-ink"><Utensils aria-hidden="true" className="size-5 text-accent" />为什么适合这顿饭</h3>
      <ul className="mt-3 list-disc space-y-2 pl-5 text-small text-ink marker:text-accent">{card.reasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul>
    </section>
    {card.warnings.length ? <section className="rounded-lg border border-warning-line bg-warning-bg p-4 text-small text-ink-secondary"><h3 className="flex items-center gap-2 font-medium text-warning"><CircleAlert aria-hidden="true" className="size-5" />用餐前确认这几件事</h3><ul className="mt-2 list-disc space-y-1 pl-5">{card.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></section> : null}
    <dl className="grid items-start gap-x-6 gap-y-5 sm:grid-cols-2">
      <div className="min-w-0 sm:col-span-2"><dt className="text-label text-ink-tertiary">地址</dt><dd className="mt-1 text-body text-ink">{card.address}</dd></div>
      <FactBox title="菜品" fact={card.dishes} sources={card.sources} />
      <div className="min-w-0"><dt className="text-label text-ink-tertiary">参考人均</dt><dd className="mt-1 text-body font-semibold text-ink">每人 {formatMoneyRange(card.price.minCents, card.price.maxCents)}</dd></div>
      <FactBox title="营业时间" fact={card.opening} sources={card.sources} />
      <div className="min-w-0"><dt className="text-label text-ink-tertiary">几个人吃合适</dt><dd className="mt-1 text-body text-ink">{card.diningFit}</dd></div>
      <div className="min-w-0"><dt className="text-label text-ink-tertiary">排队信息</dt><dd className="mt-1 text-body text-ink">{card.queueText}<p>用餐时长没算排队时间。</p></dd></div>
      <div className="min-w-0"><dt className="text-label text-ink-tertiary">用餐时长</dt><dd className="mt-1 text-body text-ink">{card.diningMinutes.min}–{card.diningMinutes.max} 分钟（估算）</dd></div>
    </dl>
    <section aria-label="用餐前后站衔接">
      <h3 className="flex items-center gap-2 font-semibold"><Route aria-hidden="true" className="size-5 text-accent" />前后怎么走</h3>
      <div className="mt-3 space-y-4 text-sm leading-6 text-ink-secondary">
        <div><p className="font-medium text-ink">上一站：{card.previousStop ?? "没有，这是当天第一站"}</p>{card.incomingRoute ? <RouteSummary route={card.incomingRoute} /> : <p>怎么过去还没查，在地图里看一下路线。</p>}</div>
        <div><p className="font-medium text-ink">下一站：{card.nextStop ?? "没有，这是当天最后一站"}</p>{card.outgoingRoute ? <RouteSummary route={card.outgoingRoute} /> : <p>{card.nextStop ? "怎么过去还没查，换餐厅时会一起检查路线。" : "之后没有别的安排。"}</p>}</div>
      </div>
    </section>
  </div>;
}

function MealDrawer({ event, data, loading, feedback, busy, onRetry, onReplace, onSearch, onClose }: {
  event: PlanEvent; data: RestaurantRecommendations | null; loading: boolean; feedback: Feedback | null; busy: Action | null;
  onRetry: () => void; onReplace: (candidateId: string, pricing: MealPricing) => void;
  onSearch: (input: { city: string; keywords: string }) => void; onClose: () => void;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [alternatives, setAlternatives] = useState(false);
  const saving = busy === "replace";
  const editable = data?.canEdit && !data.readOnly;
  const selectedCandidate = selectedId ? data?.candidates.find((card) => card.id === selectedId) ?? null : null;
  const selected = selectedCandidate ?? data?.current ?? null;
  const pricing = selectedCandidate && data ? {
    dinerCount: data.pricing.dinerCount,
    minCents: selectedCandidate.price.minCents,
    maxCents: selectedCandidate.price.maxCents,
  } : null;

  return <DetailDrawer review="restaurant-candidates-dialog" titleId="restaurant-drawer-title" eyebrow={<>第 {event.dayNumber} 天 {formatPlanEventTimeRange(event)}</>}
    title={selected?.name ?? event.title} badge={selectedId ? <span className="mt-2 inline-flex h-6 items-center rounded-full bg-accent-soft px-2 text-caption font-medium text-accent">候选</span> : null}
    closeLabel="关闭餐厅详情" busy={saving} onClose={onClose} bodyRef={bodyRef} footer={<>
      {data?.readOnly ? <p className="py-2 text-small text-ink-secondary">历史版本只能查看，切换到当前计划后才能更换。</p>
        : selectedId && pricing ? <button type="button" onClick={() => onReplace(selectedId, pricing)} disabled={!editable || busy !== null || selectedCandidate?.eligibility === "excluded"} aria-busy={saving} className="inline-flex h-(--control-h-lg) w-full items-center justify-center gap-2 rounded-lg bg-accent px-6 text-body-lg font-medium text-accent-fg transition-colors duration-(--dur-fast) hover:bg-accent-hover active:bg-accent-active disabled:cursor-not-allowed disabled:bg-sunken disabled:text-ink-disabled">{saving ? <RefreshCw aria-hidden="true" className="size-5 animate-spin" /> : null}{saving ? "正在更换…" : "换成这个"}</button>
        : <p className="py-2 text-small text-ink-secondary">选中一个候选餐厅即可更换。</p>}
      {saving ? <p className="text-small text-ink-tertiary">正在保存，完成后就能关闭。</p> : null}
    </>}>
    {loading ? <div data-review-loading role="status" className={styles.skeleton + " space-y-3"}><span className="sr-only">正在读取这一天的餐厅资料…</span><div className="aspect-[3/2] rounded-xl bg-sunken" /><div className="h-4 w-2/3 rounded-sm bg-sunken" /><div className="h-4 w-1/2 rounded-sm bg-sunken" /></div> : null}
    {feedback ? <div role={feedback.error ? "alert" : "status"} className={feedback.error ? "rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger" : "text-small text-ink-secondary"}><p>{feedback.message}</p>{feedback.error && !data ? <button type="button" onClick={onRetry} disabled={loading} className="mt-2 inline-flex h-(--control-h-sm) items-center gap-1 rounded-lg border border-line bg-surface px-3 text-small font-medium text-ink transition-colors duration-(--dur-fast) hover:border-line-strong hover:bg-hover active:bg-pressed disabled:cursor-not-allowed disabled:bg-sunken disabled:text-ink-disabled"><RefreshCw aria-hidden="true" className="size-4" />重试读取</button> : null}</div> : null}
    {selected ? <RestaurantDetails key={selected.id} card={selected} /> : null}
    {!loading && !selected ? <ItineraryArrangementCard event={event} kind="restaurant" /> : null}
    {data ? <section aria-label="餐厅候选" className="space-y-3">
      <h3 className="text-title text-ink">换一家餐厅</h3>
      {data.protectionReasons.length ? <ul className="space-y-1 text-small text-warning">{data.protectionReasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul> : null}
      <div className="flex flex-wrap gap-2">
        {selectedId ? <button type="button" onClick={() => setSelectedId(null)} disabled={busy !== null} className="inline-flex h-(--control-h-sm) items-center gap-1 rounded-lg px-2 text-small font-medium text-accent transition-colors duration-(--dur-fast) hover:bg-hover active:bg-pressed disabled:cursor-not-allowed disabled:text-ink-disabled">返回当前用餐</button> : null}
        {data.candidates.length ? <button type="button" onClick={() => setAlternatives(!alternatives)} aria-expanded={alternatives} className="inline-flex h-(--control-h-sm) items-center gap-1 rounded-lg px-2 text-small font-medium text-accent transition-colors duration-(--dur-fast) hover:bg-hover active:bg-pressed">{alternatives ? "收起" : "查看"}餐厅候选（{data.candidates.length}）<ChevronRight aria-hidden="true" className={alternatives ? "size-4 rotate-90" : "size-4"} /></button> : null}
      </div>
      {!data.candidates.length ? <p className="text-small text-ink-secondary">附近暂时没有更合适的餐厅，可以在下面按店名搜一家。</p> : null}
      {alternatives ? <div className="space-y-2">{data.candidates.map((card) => <button key={card.id} type="button" onClick={() => { setSelectedId(card.id); bodyRef.current?.scrollTo({ top: 0 }); }} disabled={busy !== null} aria-pressed={selectedId === card.id} className={"flex w-full items-start justify-between gap-3 rounded-lg border p-3 text-left transition-colors duration-(--dur-fast) disabled:cursor-not-allowed disabled:bg-sunken disabled:text-ink-disabled " + (selectedId === card.id ? "border-accent-line bg-selected" : "border-line bg-surface hover:border-line-strong hover:bg-hover active:bg-pressed")}><span className="min-w-0"><span className="block font-medium text-ink">{card.name}</span><span className="mt-1 block text-small text-ink-secondary">每人 {formatMoneyRange(card.price.minCents, card.price.maxCents)} {card.service === "individual" ? "可按碗点餐" : card.service === "small_plates" ? "小份小吃多" : "接待人数还没确认"}</span><span className="block text-small text-ink-tertiary">{card.opening.text}</span></span>{selectedId === card.id ? <Check aria-hidden="true" className="mt-1 size-5 shrink-0 text-accent" /> : null}</button>)}</div> : null}
      <CandidateSearchForm key={data.eventId + "/" + data.searchContext.city} context={data.searchContext} disabled={!editable || busy !== null} searching={busy === "search"} onSearch={(input) => { setSelectedId(null); setAlternatives(true); onSearch(input); }} />
          {data.notices.length ? <details className="group border-t border-line-hairline pt-2 text-caption text-ink-tertiary"><summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">用餐前小贴士<ChevronRight aria-hidden="true" className="size-4 transition-transform group-open:rotate-90" /></summary><ul className="space-y-1 pb-2">{data.notices.map((notice, index) => <li key={index}>{notice}</li>)}</ul></details> : null}
    </section> : null}
  </DetailDrawer>;
}

export function RestaurantTimelineCard({ tripId, plan, event, visitLabel, onSaved, onMap }: { tripId: string; plan: PlanVersionClient; event: PlanEvent; visitLabel: string; onSaved: (plan: PlanVersionClient) => void; onMap: () => void }) {
  const [data, setData] = useState<RestaurantRecommendations | null>(null), [loading, setLoading] = useState(true), [open, setOpen] = useState(false), [retry, setRetry] = useState(0);
  const [feedback, setFeedback] = useState<Feedback | null>(null), [busy, setBusy] = useState<Action | null>(null);
  const scope = `${tripId}/${plan.id}/${plan.editRevision ?? 0}/${event.id}`, endpoint = `/api/trips/${tripId}/plans/${plan.versionNumber}/restaurants`;
  const activeScope = useRef<string | null>(scope), requestRef = useRef<AbortController | null>(null);
  useEffect(() => {
    activeScope.current = scope; const controller = new AbortController(); requestRef.current = controller;
    setData(null); setLoading(true); setFeedback(null); setBusy(null);
    const current = () => activeScope.current === scope && requestRef.current === controller;
    const timeout = window.setTimeout(() => controller.abort(), 30_000);
    void (async () => {
      try {
        const response = await businessFetch(`${endpoint}?eventId=${encodeURIComponent(event.id)}`, { cache: "no-store", signal: controller.signal });
        const payload = await response.json().catch(() => null);
        if (!current() || controller.signal.aborted) return;
        if (!response.ok) throw new Error(payload?.error ?? "没能读到这家餐厅的资料，请稍后再试。");
        if (payload?.recommendations?.planVersionId !== plan.id || payload.recommendations.eventId !== event.id) throw new Error("行程刚有变动，资料对不上了，再读取一次。");
        setData(payload.recommendations);
      } catch (error) { if (current()) setFeedback({ error: true, message: controller.signal.aborted ? "读取餐厅资料太久没有回应，再试一次。" : error instanceof Error ? error.message : "没能读到这家餐厅的资料，请稍后再试。" }); }
      finally { window.clearTimeout(timeout); if (current()) setLoading(false); }
    })();
    return () => { activeScope.current = null; window.clearTimeout(timeout); requestRef.current?.abort(); };
  }, [scope, endpoint, plan.id, plan.isCurrent, event.id, retry]);
  const perform = async (action: Action, candidateId: string | null, pricing?: MealPricing, search?: { city: string; keywords: string }) => {
    if (busy || !data?.canEdit || !plan.isCurrent) return;
    if (action === "replace" && (!candidateId || !pricing)) return;
    const controller = new AbortController(); requestRef.current?.abort(); requestRef.current = controller;
    const current = () => activeScope.current === scope && requestRef.current === controller;
    const active = () => current() && !controller.signal.aborted;
    let timedOut = false;
    const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, action === "replace" ? 120_000 : 30_000);
    setBusy(action);
    setFeedback({ error: false, message: action === "search" ? "正在按店名找餐厅…" : "正在检查并更换…" });
    const send = async (body: Record<string, unknown>) => {
      const response = await businessFetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal, body: JSON.stringify(body) });
      const payload = await response.json().catch(() => null);
      if (!active()) return null;
      if (!response.ok) throw new Error(payload?.error ?? "没能完成这一步，当前安排没有变。请稍后再试。");
      return payload;
    };
    try {
      if (action === "search") {
        const payload = await send({ action, expectedEditRevision: plan.editRevision ?? 0, eventId: event.id, ...search });
        if (!payload) return;
        if (payload.recommendations?.planVersionId !== plan.id || payload.recommendations.eventId !== event.id) throw new Error("行程刚有变动，请重新搜索。");
        setData(payload.recommendations);
        setFeedback({ error: false, message: payload.recommendations.candidates.length ? "找到了几家餐厅，选一家就能更换。" : "这一带没找到合适的餐厅，换个更具体的店名试试。" });
      } else {
        const candidate = data.candidates.find((card) => card.id === candidateId);
        const selectionToken = candidate?.selectionToken;
        if (!candidate || (candidate.id.startsWith("source:") && !selectionToken) || !candidateId || !pricing) throw new Error("这个候选已失效，请重新选择。");
        const previewPayload = await send({ action: "preview", expectedEditRevision: plan.editRevision ?? 0, eventId: event.id, candidateId, pricing, selectionToken });
        if (!previewPayload) return;
        const replacementPreview = previewPayload.preview as RestaurantPreview | undefined;
        if (!replacementPreview || replacementPreview.eventId !== event.id || replacementPreview.candidateId !== candidateId) throw new Error("候选和这一餐对不上，请重新选择。");
        if (!replacementPreview.canApply) throw new Error(replacementPreview.conflicts[0] ?? "这家餐厅与当前行程有冲突，换一个试试。");
        const payload = await send({ action: "apply", expectedEditRevision: plan.editRevision ?? 0, eventId: event.id, previewToken: replacementPreview.previewToken });
        if (!payload) return;
        if (payload.plan?.tripId !== tripId || payload.plan.id === plan.id || !payload.plan.isCurrent) throw new Error("保存结果对不上，刷新页面看看行程有没有更新。");
        setOpen(false);
        onSaved(payload.plan);
      }
    } catch (error) {
      if (current() && (timedOut || !controller.signal.aborted)) setFeedback({ error: true, message: timedOut
        ? action === "search" ? "搜索太久没有回应，换个店名再试，行程没有变。" : "更换流程超时了，刷新页面确认行程状态后再试。"
        : error instanceof Error ? error.message : "没能完成这一步，请稍后再试。" });
    } finally {
      window.clearTimeout(timeout);
      if (current()) setBusy(null);
    }
  };
  const close = () => {
    if (busy === "replace") return;
    if (busy === "search") { requestRef.current?.abort(); setBusy(null); setFeedback(null); }
    setOpen(false);
  };
  const photo = data?.current?.images.find((item) => item.entryId === data.current?.id && item.entityName === data.current?.name && item.displayAllowed) ?? null;
  return <>
    <div className={styles.recommendationWithPhoto}>
      <span className={styles.timelineThumbnail}><Photo key={data?.current?.sourcePhoto?.id ?? photo?.id ?? "missing"} photo={photo} sourcePhoto={data?.current?.sourcePhoto} candidate={data?.current?.location} compact /></span>
      <button type="button" data-review="open-restaurant-candidates" onClick={() => setOpen(true)} aria-label={`查看餐厅详情：${event.title}`} aria-haspopup="dialog" className={styles.recommendationLink}>餐厅详情<ChevronRight aria-hidden="true" className="size-4" /></button>
      <button type="button" onClick={onMap} aria-label={`在地图上看：${visitLabel}${event.title}`} className={styles.mapLink}><MapPin aria-hidden="true" className="size-4" />在地图上看</button>
    </div>
    {open ? <MealDrawer event={event} data={data} loading={loading} feedback={feedback} busy={busy} onRetry={() => setRetry((value) => value + 1)} onReplace={(candidateId, pricing) => void perform("replace", candidateId, pricing)} onSearch={(input) => void perform("search", null, undefined, input)} onClose={close} /> : null}
  </>;
}
