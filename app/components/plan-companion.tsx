"use client";

import { Bell, Check, ChevronDown, MapPin, Maximize2, Wallet } from "lucide-react";
import { useMemo } from "react";
import { calculateBudgetSummary } from "@/lib/budget";
import { presentBudgetSummary, travelBudgetCategories } from "@/lib/budget-presentation";
import { numberPlanEvents } from "@/lib/map-link";
import { buildDailyRouteLinks, buildDailyRouteMarkers } from "@/lib/route-illustration";
import { cityRouteOriginIssue } from "@/lib/route-origin";
import { routeDayEvents } from "@/lib/route-day";
import { formatDayDate } from "@/lib/trip-format";
import type { PlanOverviewDay } from "@/lib/plan-overview";
import type { AdvisoryController } from "./advisory-panel";
import { MapCanvas } from "./map-canvas";
import type { PlanVersionClient } from "./plan-overview";
import styles from "./plan-workspace.module.css";

const panel = "rounded-xl border border-line-hairline bg-surface shadow-elev-1";
const btnText = styles.textAction;
const btnIcon = "inline-grid size-(--control-h-sm) place-items-center rounded-md text-ink-secondary transition-colors duration-(--dur-fast) hover:bg-hover hover:text-ink active:bg-pressed";
const noteList = "divide-y divide-line-hairline";
const noteRow = "grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-(--space-2) py-(--space-2)";

export function PlanCompanion({ plan, day, selectedEventId, highlightedEventId, onEventHover, advisories, onEventSelect, onMap, onBudget, onAdvisories }: {
  plan: PlanVersionClient;
  day: PlanOverviewDay;
  selectedEventId: string | null;
  highlightedEventId: string | null;
  onEventHover: (id: string | null) => void;
  advisories: AdvisoryController;
  onEventSelect: (id: string) => void;
  onMap: () => void;
  onBudget: () => void;
  onAdvisories: () => void;
}) {
  const events = useMemo(() => routeDayEvents(plan.events, day.date), [plan.events, day.date]);
  const markers = useMemo(() => buildDailyRouteMarkers(events, plan.places ?? [], plan.requestSnapshot.destination), [events, plan.places, plan.requestSnapshot.destination]);
  const routes = useMemo(() => buildDailyRouteLinks(events, markers, (plan.routeLegs ?? []).filter((route) =>
    !cityRouteOriginIssue(plan.events.find((event) => event.id === route.fromEventId)))), [plan, markers, events]);
  const siteEvents = useMemo(() => {
    const locatedEventIds = new Set(markers.flatMap((marker) => marker.events.map((event) => event.id)));
    return numberPlanEvents(events).filter(({ event }) => locatedEventIds.has(event.id));
  }, [events, markers]);
  const budget = useMemo(() => calculateBudgetSummary(plan.costs, plan.requestSnapshot), [plan]);
  const active = advisories.view?.items.filter((item) => item.date === day.date && (!item.acknowledged || item.severity === "action")) ?? [];
  const visibleActive = active.slice(0, 3);
  const remainingActive = active.slice(3);
  const categories = travelBudgetCategories(budget);
  const presentation = presentBudgetSummary(budget);
  const hasKnownCosts = presentation.total.state === "complete" || presentation.total.state === "partial";
  const chartCategories = categories.filter((item) => item.maxTotalCents > 0);
  const pendingLimit = Math.max(0, 3 - visibleActive.length);
  const visiblePending = plan.pendingItems.slice(0, pendingLimit);
  const remainingPending = plan.pendingItems.slice(pendingLimit);
  const warningCount = plan.validationResults.warnings.length;
  const remainingCount = remainingActive.length + remainingPending.length + warningCount;
  const emptyDay = <p className="grid justify-items-center gap-(--space-2) px-(--space-6) text-center text-small text-ink-secondary"><MapPin aria-hidden className="size-(--icon-lg) text-ink-disabled" />这天还没有要去的地方。</p>;

  return <aside aria-label="当天概览" className={styles.companion}>
    <section className={`${panel} overflow-hidden`} aria-labelledby="companion-map-title">
      <header className="flex items-center justify-between gap-(--space-2) px-(--space-4) pb-(--space-3) pt-(--space-4)">
        <h3 id="companion-map-title" className="font-serif text-title text-ink">第 {day.dayNumber} 天的路线</h3>
        <button type="button" onClick={onMap} aria-label="打开完整地图" className={btnIcon}><Maximize2 aria-hidden className="size-(--icon-sm)" /></button>
      </header>
      <MapCanvas markers={markers} routes={routes} focusEventId={selectedEventId} highlightedEventId={highlightedEventId} onEventHover={onEventHover} onEventSelect={onEventSelect} compact bleed title="当天路线地图" empty={emptyDay} />
      {siteEvents.length > 0 && <ol aria-label="当天的站点" className="flex flex-wrap gap-(--space-1) p-(--space-4)">{siteEvents.map(({ event, visitNumber, visitLabel }) => <li key={event.id}>
        <button type="button" data-highlighted={highlightedEventId === event.id || selectedEventId === event.id} onMouseEnter={() => onEventHover(event.id)} onMouseLeave={() => onEventHover(null)} onFocus={() => onEventHover(event.id)} onBlur={() => onEventHover(null)} onClick={() => onEventSelect(event.id)} className="inline-flex h-(--chip-h) max-w-full items-center gap-(--space-1) rounded-full border border-line-hairline bg-surface pl-(--space-1) pr-(--space-2) text-caption text-ink-secondary transition-colors duration-(--dur-fast) hover:bg-hover active:bg-pressed data-[highlighted=true]:border-accent data-[highlighted=true]:bg-accent-soft data-[highlighted=true]:text-accent">
          <span className="grid size-5 shrink-0 place-items-center rounded-full bg-sunken font-semibold tabular-nums">{visitLabel === "宿" ? "宿" : visitNumber}</span>
          <span className="truncate">{markers.find((marker) => marker.events.some((item) => item.id === event.id))?.name ?? event.title}</span>
        </button>
      </li>)}</ol>}
    </section>

    <section aria-labelledby="companion-budget-title" className={`${panel} grid gap-(--space-3) p-(--space-4)`}>
      <header className="flex items-center justify-between gap-(--space-2)">
        <h3 id="companion-budget-title" className="flex items-center gap-(--space-2) text-title text-ink"><Wallet aria-hidden className="size-(--icon-sm) text-accent" />{presentation.total.label}</h3>
        <button type="button" className={btnText} onClick={onBudget}>查看明细</button>
      </header>
      <p data-testid="companion-budget-total" className={hasKnownCosts ? "font-serif text-h1 text-ink tabular-nums" : "text-title text-ink-secondary"}>{presentation.total.amountText}</p>
      {presentation.total.detail && <p className="text-small text-ink-secondary">{presentation.total.detail}</p>}
      <p className={presentation.comparison.tone === "danger" ? "text-small text-danger" : presentation.comparison.tone === "warning" ? "text-small text-warning" : "text-small text-ink-secondary"}>{presentation.comparison.description}</p>
      <p data-testid="companion-budget-per-person" className="text-small text-ink-secondary tabular-nums">{presentation.total.state === "partial" ? "已知人均" : "人均"} {presentation.perPerson.amountText} · {budget.factors.travelerCount} 人</p>
      {chartCategories.length > 0 && <div className={styles.budgetBar} aria-hidden="true" data-testid="companion-budget-bar">{chartCategories.map((item) => <span key={item.category} data-category={item.category} style={{ flex: item.maxTotalCents }} />)}</div>}
      <dl className={styles.budgetCategories}>{categories.map((item) => <div key={item.category} className="flex min-w-0 flex-wrap items-baseline justify-between gap-(--space-2) text-small">
        <dt className="flex items-center gap-(--space-2) text-ink-tertiary"><span aria-hidden data-category={item.category} className="size-2 shrink-0 rounded-full bg-(--cat-transit)" />{item.label}</dt>
        <dd className="ml-auto text-right font-medium text-ink tabular-nums">{item.amount.valueText}{item.amount.detail && <span className="block text-caption font-normal text-ink-secondary">{item.amount.detail}</span>}</dd>
      </div>)}</dl>
    </section>

    <section aria-labelledby="companion-notes-title" className={`${panel} grid gap-(--space-3) p-(--space-4)`}>
      <header className="flex items-center justify-between gap-(--space-2)">
        <h3 id="companion-notes-title" className="flex items-center gap-(--space-2) text-title text-ink"><Bell aria-hidden className="size-(--icon-sm) text-accent" />出发前，留意一下</h3>
        <button type="button" onClick={onAdvisories} className={btnText}>全部提醒</button>
      </header>
      {advisories.error ? <div className="flex items-center justify-between gap-(--space-2)"><p role="alert" className="text-small text-danger">没能读取提醒，其他内容不受影响。</p><button type="button" className={btnText} onClick={() => void advisories.load()}>重试</button></div>
        : advisories.busy ? <div data-review-loading aria-hidden className="grid gap-(--space-2) transition-opacity duration-(--dur-base) delay-(--delay-loading) starting:opacity-0 motion-reduce:transition-none"><span className="h-4 rounded-sm bg-sunken" /><span className="h-4 rounded-sm bg-sunken" /></div>
          : null}
            {(visibleActive.length > 0 || visiblePending.length > 0) && <ul className={noteList}>
              {visibleActive.map((item) => <li key={item.id} className={noteRow}><span aria-hidden className="mt-2 size-2 rounded-full bg-warning-solid" /><button type="button" onClick={onAdvisories} className="text-left text-small text-ink hover:text-accent">{item.targetName}：{item.title}</button></li>)}
              {visiblePending.map((item) => <li key={item.id} className={noteRow}><span aria-hidden className="mt-2 size-2 rounded-full border border-accent-line" /><details className="group min-w-0"><summary className="flex cursor-pointer list-none items-center gap-(--space-2) text-small text-ink [&::-webkit-details-marker]:hidden"><span className="min-w-0 flex-1">{item.title}</span><ChevronDown aria-hidden className="size-(--icon-sm) text-ink-tertiary transition-transform duration-(--dur-fast) group-open:rotate-180" /></summary><p className="mt-(--space-1) text-small text-ink-secondary">{item.reason}</p>{item.requiredBefore && <p className="text-caption text-ink-tertiary">{formatDayDate(item.requiredBefore)} 前确认</p>}</details></li>)}
            </ul>}
            {remainingCount > 0 && <details className={`group ${styles.notesDetails}`}><summary className="flex min-h-(--control-h-md) cursor-pointer list-none items-center justify-between text-small text-ink-tertiary [&::-webkit-details-marker]:hidden">还有 {remainingCount} 项<ChevronDown aria-hidden className="size-(--icon-sm) transition-transform duration-(--dur-fast) group-open:rotate-180" /></summary><ul className={noteList}>
              {remainingActive.map((item) => <li key={item.id} className={noteRow}><span aria-hidden className="mt-2 size-2 rounded-full bg-warning-solid" /><button type="button" onClick={onAdvisories} className="text-left text-small text-ink hover:text-accent">{item.targetName}：{item.title}</button></li>)}
              {remainingPending.map((item) => <li key={item.id} className={noteRow}><span aria-hidden className="mt-2 size-2 rounded-full border border-accent-line" /><div><strong className="font-medium text-ink-secondary">{item.title}</strong><p className="text-ink-tertiary">{item.reason}</p>{item.requiredBefore && <span className="text-caption text-ink-tertiary">{formatDayDate(item.requiredBefore)} 前确认</span>}</div></li>)}
              {plan.validationResults.warnings.map((warning) => <li key={warning} className={noteRow}><span aria-hidden className="mt-2 size-2 rounded-full border border-accent-line" /><span className="text-small text-ink-secondary">{warning}</span></li>)}
            </ul></details>}
            {!advisories.error && !advisories.busy && advisories.view && !active.length && !plan.pendingItems.length && !warningCount && <p className="flex items-center gap-(--space-2) text-caption text-success"><Check aria-hidden className="size-(--icon-sm)" />出发前没有要特别留意的事。</p>}
    </section>
  </aside>;
}
