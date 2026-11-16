"use client";
import { businessFetch } from "@/lib/business-fetch";

import { BookOpenCheck, Check, ChevronRight, CircleAlert, MapPin, RefreshCw, Route, Utensils } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatMoneyRange } from "@/lib/budget";
import { formatPlanEventTimeRange } from "@/lib/plan-overview";
import type { PlanEvent } from "@/lib/plan";
import type { MealPricing, RestaurantCard, RestaurantPreview, RestaurantRecommendations } from "@/lib/restaurants";
import type { PlanVersionClient } from "./plan-overview";
import { dateLabel, DetailDrawer, FactBox, Gallery, Photo, SourceLink } from "./recommendation-ui";
import { RouteSummary } from "./route-summary";
import { ItineraryArrangementCard } from "./itinerary-arrangement-card";
import styles from "./plan-timeline.module.css";
import { CandidateSearchForm } from "./candidate-search-form";

type Feedback = { error: boolean; message: string };
type Action = "preview" | "apply" | "search";
const money = (value: number | null) => value === null ? "" : String(value / 100);
function parseMoney(value: string): number | null {
  if (!value.trim()) return null;
  if (!/^\d+(?:\.\d{1,2})?$/.test(value.trim()) || Number(value) > 20_000_000) throw new Error("人均请填数字，最多两位小数。");
  const [yuan, cents = ""] = value.trim().split(".");
  return Number(yuan) * 100 + Number(cents.padEnd(2, "0"));
}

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
      <FactBox title="人均参考" fact={card.price} sources={card.sources}><p className="font-semibold text-charcoal">每人 {formatMoneyRange(card.price.minCents, card.price.maxCents)}</p></FactBox>
      <FactBox title="营业时间" fact={card.opening} sources={card.sources} />
      <div className="min-w-0"><dt className="text-label text-ink-tertiary">几个人吃合适</dt><dd className="mt-1 text-body text-ink">{card.diningFit}</dd></div>
      <div className="min-w-0"><dt className="text-label text-ink-tertiary">排队信息</dt><dd className="mt-1 text-body text-ink">{card.queueText}<p>用餐时长没算排队时间。</p></dd></div>
      <div className="min-w-0"><dt className="text-label text-ink-tertiary">用餐时长</dt><dd className="mt-1 text-body text-ink">{card.diningMinutes.min}–{card.diningMinutes.max} 分钟（估算）</dd></div>
    </dl>
    <section aria-label="用餐前后站衔接">
      <h3 className="flex items-center gap-2 font-semibold"><Route aria-hidden="true" className="size-5 text-sage" />前后怎么走</h3>
      <div className="mt-3 space-y-4 text-sm leading-6 text-graphite">
        <div><p className="font-medium text-charcoal">上一站：{card.previousStop ?? "没有，这是当天第一站"}</p>{card.incomingRoute ? <RouteSummary route={card.incomingRoute} /> : <p>怎么过去还没查，在地图里看一下路线。</p>}</div>
        <div><p className="font-medium text-charcoal">下一站：{card.nextStop ?? "没有，这是当天最后一站"}</p>{card.outgoingRoute ? <RouteSummary route={card.outgoingRoute} /> : <p>{card.nextStop ? "怎么过去还没查，换餐厅时会一起检查路线。" : "之后没有别的安排。"}</p>}</div>
      </div>
    </section>
    <details><summary className="flex min-h-(--control-h-md) cursor-pointer items-center gap-2 font-medium text-accent"><BookOpenCheck aria-hidden="true" className="size-5" />资料来源（{card.sources.length}）</summary><ul className="mt-3 space-y-3">{card.sources.map((source) => { const retrieved = dateLabel(source.retrievedAt); return <li key={source.id} className="text-sm leading-6 text-graphite"><SourceLink source={source} /><p>{source.publisher}{retrieved ? `，${retrieved} 查阅` : ""}</p>{source.quote ? <blockquote className="mt-1 rounded-md bg-sunken px-3 py-2">{source.quote}</blockquote> : null}</li>; })}</ul></details>
  </div>;
}

function MealDrawer({ event, data, loading, feedback, busy, preview, onRetry, onAction, onSearch, onCancelPreview, onClose }: {
  event: PlanEvent; data: RestaurantRecommendations | null; loading: boolean; feedback: Feedback | null;
  busy: Action | null; preview: RestaurantPreview | null; onRetry: () => void;
  onAction: (action: Action, candidateId: string | null, pricing?: MealPricing) => void; onCancelPreview: () => void; onClose: () => void;
  onSearch: (input: { city: string; keywords: string }) => void;
}) {
  const bodyRef = useRef<HTMLDivElement>(null), previewRef = useRef<HTMLElement>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null), [alternatives, setAlternatives] = useState(false);
  const [diners, setDiners] = useState(String(data?.pricing.dinerCount ?? 1));
  const [min, setMin] = useState(money(data?.pricing.minCents ?? null)), [max, setMax] = useState(money(data?.pricing.maxCents ?? null));
  const [inputError, setInputError] = useState<string | null>(null);
  const selected = selectedId ? data?.candidates.find((card) => card.id === selectedId) ?? null : data?.current ?? null;
  const saving = busy === "apply", editable = data?.canEdit && !data.readOnly;
  useEffect(() => { if (data) { setDiners(String(data.pricing.dinerCount)); setMin(money(data.pricing.minCents)); setMax(money(data.pricing.maxCents)); } }, [data]);
  useEffect(() => { if (preview) previewRef.current?.scrollIntoView({ block: "start" }); }, [preview]);
  const choose = (id: string | null) => {
    const card = id ? data?.candidates.find((item) => item.id === id) : null;
    setSelectedId(id); setMin(money(id ? card?.price.minCents ?? null : data?.pricing.minCents ?? null)); setMax(money(id ? card?.price.maxCents ?? null : data?.pricing.maxCents ?? null)); setInputError(null); onCancelPreview();
  };
  const submit = () => {
    try {
      const dinerCount = Number(diners), minCents = parseMoney(min), maxCents = parseMoney(max);
      if (!Number.isInteger(dinerCount) || dinerCount < 1 || dinerCount > 100) throw new Error("人数请填 1 到 100 之间的整数。");
      if (maxCents !== null && (minCents === null || maxCents < minCents)) throw new Error("先填人均下限，上限不能比它低。");
      setInputError(null); onAction("preview", selectedId, { dinerCount, minCents, maxCents });
    } catch (error) { setInputError(error instanceof Error ? error.message : "有一项没填对，看一下。"); }
  };
  let estimate = "待确认";
  try { const lower = parseMoney(min), upper = parseMoney(max); if (Number.isInteger(Number(diners)) && Number(diners) > 0) estimate = formatMoneyRange(lower === null ? null : lower * Number(diners), lower === null ? null : (upper ?? lower) * Number(diners)); } catch { /* Validation is shown on preview. */ }

  const pricingChanged = Boolean(data) && (diners !== String(data!.pricing.dinerCount) || min !== money(data!.pricing.minCents) || max !== money(data!.pricing.maxCents));
  const previewPrimary = Boolean(selectedId) || pricingChanged;
  const footer = <>
    {data?.readOnly ? <p className="py-2 text-small text-ink-secondary">历史版本只能查看，切换到当前计划后才能调整这一餐。</p> : preview ? <div className="flex gap-2">
      <button type="button" onClick={() => onAction("apply", selectedId)} disabled={!editable || busy !== null || !preview.canApply} className="inline-flex h-(--control-h-lg) flex-1 items-center justify-center gap-2 rounded-lg bg-accent px-6 text-body-lg font-medium text-accent-fg transition-colors duration-(--dur-fast) hover:bg-accent-hover active:bg-accent-active disabled:cursor-not-allowed disabled:bg-sunken disabled:text-ink-disabled"><Check aria-hidden="true" className="size-5" />{saving ? "正在保存新版本…" : "应用用餐调整"}</button>
      <button type="button" onClick={onCancelPreview} disabled={busy !== null} className="inline-flex h-(--control-h-lg) items-center justify-center gap-2 rounded-lg border border-line bg-surface px-4 text-body font-medium text-ink transition-colors duration-(--dur-fast) hover:border-line-strong hover:bg-hover active:bg-pressed disabled:cursor-not-allowed disabled:border-transparent disabled:bg-sunken disabled:text-ink-disabled">取消预览</button>
    </div> : <button type="button" onClick={submit} disabled={!editable || busy !== null || (!selectedId && data?.current?.eligibility === "excluded")} aria-busy={busy === "preview"} className={`inline-flex h-(--control-h-lg) w-full items-center justify-center gap-2 rounded-lg px-6 text-body-lg font-medium transition-colors duration-(--dur-fast) disabled:cursor-not-allowed disabled:bg-sunken disabled:text-ink-disabled ${previewPrimary ? "bg-accent text-accent-fg hover:bg-accent-hover active:bg-accent-active" : "border border-line bg-surface text-ink hover:border-line-strong hover:bg-hover active:bg-pressed disabled:border-transparent"}`}>{busy === "preview" ? <RefreshCw aria-hidden="true" className="size-5 animate-spin" /> : null}{busy === "preview" ? "正在检查营业、路线和费用…" : selectedId ? "预览替换餐厅" : "预览本餐人数与预算"}</button>}
    {saving ? <p className="text-small text-ink-tertiary">正在保存，完成后就能关闭。</p> : null}
  </>;

  return <DetailDrawer review="restaurant-candidates-dialog" titleId="restaurant-drawer-title" eyebrow={<>第 {event.dayNumber} 天 {formatPlanEventTimeRange(event)}</>} title={selected?.name ?? event.title}
    badge={selectedId ? <span className="mt-2 inline-flex h-6 items-center rounded-full bg-accent-soft px-2 text-caption font-medium text-accent">候选</span> : null}
    closeLabel="关闭餐厅详情" busy={saving} onClose={onClose} bodyRef={bodyRef} footer={footer}>
    {loading ? <div data-review-loading role="status" className={`${styles.skeleton} space-y-3`}><span className="sr-only">正在读取菜品、营业和用餐资料…</span><div className="aspect-[3/2] rounded-xl bg-sunken" /><div className="h-4 w-2/3 rounded-sm bg-sunken" /><div className="h-4 w-1/2 rounded-sm bg-sunken" /></div> : null}
    {feedback ? <div role={feedback.error ? "alert" : "status"} className={feedback.error ? "rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger" : "text-small text-ink-secondary"}><p>{feedback.message}</p>{feedback.error && !data ? <button type="button" onClick={onRetry} disabled={loading} className="mt-2 inline-flex h-(--control-h-sm) items-center gap-1 rounded-md border border-line bg-surface px-3 text-small font-medium text-ink transition-colors duration-(--dur-fast) hover:border-line-strong hover:bg-hover active:bg-pressed disabled:cursor-not-allowed disabled:bg-sunken disabled:text-ink-disabled"><RefreshCw aria-hidden="true" className="size-4" />重试读取</button> : null}</div> : null}
    {preview ? <section ref={previewRef} aria-label="用餐调整预览" className="rounded-xl border border-accent-line bg-surface p-4">
      <h3 className="text-title text-ink">调整之后</h3>
      <ul className="mt-3 list-disc space-y-1 pl-5 text-small text-ink">{preview.changes.map((change, index) => <li key={index}>{change}</li>)}</ul>
      <dl className="mt-3 grid gap-3 text-small sm:grid-cols-2">
        <div><dt className="text-label text-ink-tertiary">现在的总预算：</dt><dd className="mt-1 font-medium text-ink tabular-nums">{formatMoneyRange(preview.beforeBudget.totalMinCents, preview.beforeBudget.totalMaxCents)}，还有 {preview.beforeBudget.unknownItemCount} 项费用没定</dd></div>
        <div><dt className="text-label text-ink-tertiary">调整后的总预算：</dt><dd className="mt-1 font-medium text-ink tabular-nums">{formatMoneyRange(preview.afterBudget.totalMinCents, preview.afterBudget.totalMaxCents)}，还有 {preview.afterBudget.unknownItemCount} 项费用没定</dd></div>
      </dl>
      {preview.conflicts.length ? <div role="alert" className="mt-3 rounded-lg border border-danger-line bg-danger-bg p-3 text-small text-danger"><p className="font-medium">有冲突，暂时不能应用</p><ul className="mt-1 list-disc pl-5">{preview.conflicts.map((message, index) => <li key={index}>{message}</li>)}</ul></div> : null}
      {preview.warnings.length ? <div className="mt-3 rounded-lg border border-warning-line bg-warning-bg p-3 text-small text-ink-secondary"><p className="font-medium text-warning">用餐前还要确认</p><ul className="mt-1 list-disc space-y-1 pl-5">{preview.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></div> : null}
    </section> : null}
    {selected ? <RestaurantDetails key={selected.id} card={preview?.card ?? selected} /> : null}
    {!loading && !selected ? <ItineraryArrangementCard event={event} kind="restaurant" /> : null}
    {data ? <>
      <fieldset disabled={!editable || busy !== null || preview !== null} className={`${styles.drawerForm} grid min-w-0 gap-5 sm:grid-cols-3`}>
        <legend className="mb-2 text-title text-ink">人数和人均</legend>
        <p className="text-small text-ink-secondary sm:col-span-3">原计划这一餐 {formatMoneyRange(data.currentMealTotal.minCents, data.currentMealTotal.maxCents)}。人均不清楚可以留空。</p>
        <label className="grid gap-2"><span className="text-label text-ink-secondary">本餐人数</span><input type="number" min="1" max="100" step="1" value={diners} onChange={(event) => setDiners(event.target.value)} aria-invalid={Boolean(inputError)} aria-describedby={inputError ? "meal-pricing-error" : undefined} /></label>
        <label className="grid gap-2"><span className="text-label text-ink-secondary">人均下限（元）</span><input inputMode="decimal" value={min} placeholder="可以留空" onChange={(event) => setMin(event.target.value)} aria-invalid={Boolean(inputError)} aria-describedby={inputError ? "meal-pricing-error" : undefined} /></label>
        <label className="grid gap-2"><span className="text-label text-ink-secondary">人均上限（元，可空）</span><input inputMode="decimal" value={max} placeholder="与下限相同" onChange={(event) => setMax(event.target.value)} aria-invalid={Boolean(inputError)} aria-describedby={inputError ? "meal-pricing-error" : undefined} /></label>
        {inputError ? <p id="meal-pricing-error" role="alert" className="text-small text-danger sm:col-span-3">{inputError}</p> : null}
        <p aria-live="polite" className="text-small text-ink-secondary sm:col-span-3">本餐预计合计：<strong className="font-semibold text-ink tabular-nums">{estimate}</strong>，按 {diners || "待填"} 人算</p>
      </fieldset>
      <section aria-label="餐厅候选" className="space-y-3">
        <h3 className="text-title text-ink">换一家餐厅</h3>
        {data.protectionReasons.length ? <ul className="space-y-1 text-small text-warning">{data.protectionReasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul> : null}
        <div className="flex flex-wrap gap-2">
          {selectedId ? <button type="button" onClick={() => choose(null)} disabled={busy !== null} className="inline-flex h-(--control-h-sm) items-center gap-1 rounded-md px-2 text-small font-medium text-accent transition-colors duration-(--dur-fast) hover:bg-hover active:bg-pressed disabled:cursor-not-allowed disabled:text-ink-disabled">返回当前用餐</button> : null}
          {data.candidates.length ? <button type="button" onClick={() => setAlternatives(!alternatives)} aria-expanded={alternatives} className="inline-flex h-(--control-h-sm) items-center gap-1 rounded-md px-2 text-small font-medium text-accent transition-colors duration-(--dur-fast) hover:bg-hover active:bg-pressed">{alternatives ? "收起" : "查看"}餐厅候选（{data.candidates.length}）<ChevronRight aria-hidden="true" className={`size-4 transition-transform duration-(--dur-fast) ${alternatives ? "rotate-90" : ""}`} /></button> : null}
        </div>
        {!data.candidates.length ? <p className="text-small text-ink-secondary">附近暂时没有更合适的餐厅，可以在下面按店名搜一家。</p> : null}
        {alternatives ? <div className="space-y-2">{data.candidates.map((card) => <button key={card.id} type="button" onClick={() => { choose(card.id); bodyRef.current?.scrollTo({ top: 0 }); }} disabled={busy !== null} aria-pressed={selectedId === card.id} className={`flex w-full items-start justify-between gap-3 rounded-lg border p-3 text-left transition-colors duration-(--dur-fast) disabled:cursor-not-allowed disabled:bg-sunken disabled:text-ink-disabled ${selectedId === card.id ? "border-accent-line bg-selected" : "border-line bg-surface hover:border-line-strong hover:bg-hover active:bg-pressed"}`}><span className="min-w-0"><span className="block font-medium text-ink">{card.name}</span><span className="mt-1 block text-small text-ink-secondary">每人 {formatMoneyRange(card.price.minCents, card.price.maxCents)} {card.service === "individual" ? "可按碗点餐" : card.service === "small_plates" ? "小份小吃多" : "接待人数还没确认"}</span><span className="block text-small text-ink-tertiary">{card.opening.text}</span></span>{selectedId === card.id ? <Check aria-hidden="true" className="mt-1 size-5 shrink-0 text-accent" /> : null}</button>)}</div> : null}
        {data.excluded.length ? <details className="text-small text-ink-secondary"><summary className="flex min-h-(--control-h-md) cursor-pointer items-center gap-2 text-small text-ink-secondary">另有 {data.excluded.length} 家没有入选，看看原因</summary>{data.excluded.map((item) => <p key={item.id}>{item.name}：{item.reasons.join("；")}</p>)}</details> : null}
        <CandidateSearchForm key={`${data.eventId}/${data.searchContext.city}`} context={data.searchContext} disabled={!editable || busy !== null} searching={busy === "search"} onSearch={(input) => { choose(null); setAlternatives(true); onSearch(input); }} />
        {data.notices.length ? <ul className="space-y-1 text-small text-ink-tertiary">{data.notices.map((notice, index) => <li key={index}>{notice}</li>)}</ul> : null}
      </section>
    </> : null}
  </DetailDrawer>;
}

export function RestaurantTimelineCard({ tripId, plan, event, visitLabel, onSaved, onMap }: { tripId: string; plan: PlanVersionClient; event: PlanEvent; visitLabel: string; onSaved: (plan: PlanVersionClient) => void; onMap: () => void }) {
  const [data, setData] = useState<RestaurantRecommendations | null>(null), [loading, setLoading] = useState(true), [open, setOpen] = useState(false), [retry, setRetry] = useState(0);
  const [feedback, setFeedback] = useState<Feedback | null>(null), [busy, setBusy] = useState<Action | null>(null), [preview, setPreview] = useState<RestaurantPreview | null>(null);
  const scope = `${tripId}/${plan.id}/${plan.editRevision ?? 0}/${event.id}`, endpoint = `/api/trips/${tripId}/plans/${plan.versionNumber}/restaurants`;
  const activeScope = useRef<string | null>(scope), requestRef = useRef<AbortController | null>(null);
  useEffect(() => {
    activeScope.current = scope; const controller = new AbortController(); requestRef.current = controller;
    setData(null); setLoading(true); setFeedback(null); setPreview(null); setBusy(null);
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
    if (busy || !data?.canEdit || !plan.isCurrent || (action === "apply" && !preview)) return;
    const controller = new AbortController(); requestRef.current?.abort(); requestRef.current = controller;
    const current = () => activeScope.current === scope && requestRef.current === controller;
    let timedOut = false; const timeout = window.setTimeout(() => { timedOut = true; controller.abort(); }, action === "preview" ? 60_000 : 30_000);
    setBusy(action); setFeedback({ error: false, message: action === "search" ? "正在按店名找餐厅…" : action === "preview" ? "正在检查这一餐的调整…" : "正在保存用餐安排…" });
    if (action === "preview" || action === "search") setPreview(null);
    try {
      const response = await businessFetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify(action === "search" ? { action, expectedEditRevision: plan.editRevision ?? 0, eventId: event.id, ...search } : action === "preview" ? { action, expectedEditRevision: plan.editRevision ?? 0, eventId: event.id, candidateId, pricing, selectionToken: data?.candidates.find((card) => card.id === candidateId)?.selectionToken } : { action, expectedEditRevision: plan.editRevision ?? 0, eventId: event.id, previewToken: preview!.previewToken }) });
      const payload = await response.json().catch(() => null);
      if (!current() || controller.signal.aborted) return;
      if (!response.ok) throw new Error(payload?.error ?? "没能完成这一步，当前安排没有变。请稍后再试。");
      if (action === "search") {
        if (payload?.recommendations?.planVersionId !== plan.id || payload.recommendations.eventId !== event.id) throw new Error("行程刚有变动，请重新搜索。");
        setData(payload.recommendations); setPreview(null);
        setFeedback({ error: false, message: payload.recommendations.candidates.length ? "找到了几家餐厅，选一家就能预览。" : "这一带没找到合适的餐厅，换个更具体的店名试试。" });
      } else if (action === "preview") {
        if (payload?.preview?.eventId !== event.id || payload.preview.candidateId !== candidateId) throw new Error("预览和这一餐对不上，请重新预览。");
        setPreview(payload.preview); setFeedback({ error: false, message: payload.preview.canApply ? "预览好了，看看有哪些变化。" : "这一餐的调整有冲突，原因写在预览里。" });
      } else {
        if (payload?.plan?.tripId !== tripId || (payload.plan.id === plan.id && payload.plan.mutationStatus !== "unchanged") || !payload.plan.isCurrent) throw new Error("保存结果对不上，刷新页面看看行程有没有更新。");
        setOpen(false); onSaved(payload.plan);
      }
    } catch (error) { if (current() && (timedOut || !controller.signal.aborted)) setFeedback({ error: true, message: timedOut ? action === "search" ? "搜索太久没有回应，换个店名再试，行程没有变。" : action === "preview" ? "用餐预览超时了，行程没有变，可以再试一次。" : "还没收到保存结果，刷新页面看看是否已保存。" : error instanceof Error ? error.message : "没能完成这一步，请稍后再试。" }); }
    finally { window.clearTimeout(timeout); if (current()) setBusy(null); }
  };
  const close = () => { if (busy === "apply") return; if (busy === "preview" || busy === "search") { requestRef.current?.abort(); setBusy(null); setFeedback(null); } setPreview(null); setOpen(false); };
  const photo = data?.current?.images.find((item) => item.entryId === data.current?.id && item.entityName === data.current?.name && item.displayAllowed) ?? null;
  return <>
    <div className={styles.recommendationWithPhoto}>
      <span className={styles.timelineThumbnail}><Photo key={data?.current?.sourcePhoto?.id ?? photo?.id ?? "missing"} photo={photo} sourcePhoto={data?.current?.sourcePhoto} candidate={data?.current?.location} compact /></span>
      <button type="button" data-review="open-restaurant-candidates" onClick={() => setOpen(true)} aria-label={`查看餐厅详情：${event.title}`} aria-haspopup="dialog" className={styles.recommendationLink}>餐厅详情<ChevronRight aria-hidden="true" className="size-4" /></button>
      <button type="button" onClick={onMap} aria-label={`在地图上看：${visitLabel}${event.title}`} className={styles.mapLink}><MapPin aria-hidden="true" className="size-4" />在地图上看</button>
    </div>
    {open ? <MealDrawer event={event} data={data} loading={loading} feedback={feedback} busy={busy} preview={preview} onRetry={() => setRetry((value) => value + 1)} onAction={(action, candidateId, pricing) => void perform(action, candidateId, pricing)} onSearch={(input) => void perform("search", null, undefined, input)} onCancelPreview={() => { setPreview(null); setFeedback(null); }} onClose={close} /> : null}
  </>;
}
