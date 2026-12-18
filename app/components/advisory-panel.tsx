"use client";
import { businessFetch } from "@/lib/business-fetch";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { BedDouble, ChevronDown, Clock, CloudRain, CloudSun, ExternalLink, TrainFront, Ticket, Users, RefreshCw } from "lucide-react";
import { advisoryValidityLabels, type AdvisoryView, type AdvisoryItem } from "@/lib/advisories";
import { effectiveWeatherStatus, weatherSummary } from "@/lib/weather";
import { formatDayDate, formatMoment } from "@/lib/trip-format";
import type { PlanVersionClient } from "./plan-overview";
import type { ReplanGoal } from "@/lib/replan-goal";

const sourceUrl = (url: string | null) => { try { const parsed = new URL(url ?? ""); return ["https:", "http:"].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed.href : null; } catch { return null; } };

export function useAdvisories(tripId: string, plan: PlanVersionClient | null) {
  const [view, setView] = useState<AdvisoryView | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  const controller = useRef<AbortController | null>(null), lock = useRef(false);
  const version = plan?.versionNumber, editRevision = plan?.editRevision ?? 0, isCurrent = plan?.isCurrent;
  const request = useCallback(async (body?: object, quiet = false) => {
    if (lock.current || !version || !isCurrent) return;
    lock.current = true; setBusy(true); if (!quiet) { setError(""); setMessage(body ? "正在刷新天气和提醒…" : "正在读取提醒…"); }
    const abort = new AbortController(); controller.current = abort;
    const timeout = window.setTimeout(() => abort.abort(), 50_000);
    try {
      const response = await businessFetch(`/api/trips/${tripId}/advisories${body ? "" : `?planVersion=${version}`}`, {
        method: body ? "POST" : "GET", cache: "no-store", signal: abort.signal,
        ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
      const payload = await response.json(); if (!response.ok) throw new Error(payload.error || "没能读到提醒，稍后再试。");
      if (controller.current !== abort) return;
      setView(payload.advisories); setError("");
      if (!quiet) setMessage(body ? "已保存。「知道了」只是收起提醒，事情还要照常办。" : `${formatMoment(new Date().toISOString())} 更新`);
    } catch (e) {
      if (controller.current === abort) setError(e instanceof Error && e.name !== "AbortError" ? e.message : "没收到结果，不确定有没有保存。点「重新读取」看一下。");
    } finally { window.clearTimeout(timeout); if (controller.current === abort) { controller.current = null; lock.current = false; setBusy(false); } }
  }, [tripId, version, isCurrent]);
  useEffect(() => {
    setView(null); setError(""); setMessage(""); void request();
    const reload = () => { void request(undefined, true); };
    const interval = window.setInterval(reload, 60_000);
    window.addEventListener("focus", reload); window.addEventListener("serendipity:advisories-changed", reload);
    return () => { window.clearInterval(interval); window.removeEventListener("focus", reload); window.removeEventListener("serendipity:advisories-changed", reload); const active = controller.current; controller.current = null; active?.abort(); lock.current = false; };
  }, [request, editRevision]);
  useEffect(() => {
    const timer = window.setTimeout(() => setMessage(""), 3000);
    return () => window.clearTimeout(timer);
  }, [message]);
  // Time advances even when a read fails: never keep an expired forecast badge.
  const visible = view && view.planVersion === version && (view.editRevision ?? 0) === editRevision && isCurrent ? { ...view,
    weather: view.weather.map((w) => ({ ...w, status: effectiveWeatherStatus(w) })),
    contingencies: view.contingencies?.map(condition => {
      const record = view.weather.find(weather => weather.id === condition.weatherRecordId);
      return condition.state === "ready" && (!record || effectiveWeatherStatus(record) !== "fresh")
        ? { ...condition, state: "stale" as const, goal: undefined, reason: "天气预报已过时，刷新后再看要不要换室内。" } : condition;
    }),
    items: view.items.filter((i) => i.category !== "weather" || i.retrievedAt && effectiveWeatherStatus({ status: "fresh", date: i.date, retrievedAt: i.retrievedAt }) === "fresh") } : null;
  return { view: visible, busy, error, message, load: () => request(),
    refresh: () => view && request({ action: "refresh", expectedPlanVersion: version, expectedEditRevision: view.editRevision ?? 0, expectedRevision: view.revision }),
    acknowledge: (item: AdvisoryItem) => view && request({ action: "acknowledge", expectedPlanVersion: version, expectedEditRevision: view.editRevision ?? 0, expectedRevision: view.revision, advisoryId: item.id, signature: item.signature, acknowledged: !item.acknowledged }) };
}
export type AdvisoryController = ReturnType<typeof useAdvisories>;

const detailsSummary = "flex min-h-(--control-h-md) cursor-pointer list-none items-center gap-2 text-small font-medium text-ink-secondary hover:text-ink [&::-webkit-details-marker]:hidden";
const btnText = "-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)";

const categoryIcons = {
  accommodation: BedDouble,
  reservation: Ticket,
  opening_hours: Clock,
  queue: Users,
  transport: TrainFront,
  weather: CloudRain,
};

export function AdvisoryPanel({ data, plan, onEvent, onChecklist, onReplan }: { data: AdvisoryController; plan: PlanVersionClient; onEvent: (id: string, target: "timeline" | "transport" | "map", day: number) => void; onChecklist: (id: string) => void; onReplan: (goal: ReplanGoal) => void }) {
  const [showKnown, setShowKnown] = useState(false);
  if (!plan.isCurrent) return <div className="mt-4 rounded-lg bg-sunken px-4 py-6 text-center text-small text-ink-secondary"><p>这是旧版本，只能查看。</p><p className="mt-1">这是旧版本，提醒只跟着当前计划走。</p><Link href={`/trips/${plan.tripId}?view=advisories`} className="btn-secondary mt-3">回到当前计划</Link></div>;

  const items = data.view?.items.filter((item) => showKnown || !item.acknowledged || item.severity === "action") ?? [];
  const groups = [
    { severity: "action" as const, title: "需要处理", items: items.filter((item) => item.severity === "action") },
    { severity: "attention" as const, title: "留意", items: items.filter((item) => item.severity === "attention") },
    { severity: "info" as const, title: "了解一下", items: items.filter((item) => item.severity === "info") },
  ];
  const missingPlaces = new Map<string, PlanVersionClient["events"]>();
  for (const id of data.view?.missingWeatherEventIds ?? []) {
    const event = plan.events.find((candidate) => candidate.id === id);
    if (!event) continue;
    const name = event.locationName || event.title;
    missingPlaces.set(name, [...(missingPlaces.get(name) ?? []), event]);
  }
  const accommodationGroups = new Map<string, AdvisoryItem[]>();
  for (const item of items) {
    const key = item.category === "accommodation" && item.severity !== "action" ? JSON.stringify([item.targetName, item.title, item.recommendation, item.severity, item.validity]) : item.id;
    accommodationGroups.set(key, [...(accommodationGroups.get(key) ?? []), item]);
  }
  const groupedItems = [...accommodationGroups.values()].map((group) => ({ item: group[0], duplicates: group.slice(1) }));

  return <section className="mt-4 min-w-0 rounded-xl border border-line-hairline bg-surface shadow-elev-1" aria-labelledby="advisory-panel-title">
    <header className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-6 gap-y-2 px-5 pt-5 md:px-6 md:pt-6">
      <div><h3 id="advisory-panel-title" className="font-serif text-h3 text-ink">行程提醒</h3><p className="mt-1 max-w-measure text-small text-ink-secondary">出发前要留意的事，按轻重排好了。</p></div>
      <div className="flex flex-wrap gap-2"><button className="btn-ghost" type="button" aria-busy={data.busy} disabled={data.busy || !data.view} onClick={() => void data.refresh()}><RefreshCw className={data.busy ? "size-4 animate-spin" : "size-4"} aria-hidden="true" />刷新天气与提醒</button><Link href="/settings#weather-settings" className="btn-ghost">天气设置</Link></div>
    </header>
    <div className="mt-3 px-5 md:px-6"><p role="status" aria-live="polite" className="text-small text-ink-secondary">{data.busy ? "正在刷新…" : data.message}</p>{data.error && <div role="alert" className="mt-2 flex items-start gap-3 rounded-lg border border-danger-line bg-danger-bg px-4 py-3 text-small text-danger"><p className="min-w-0 flex-1">{data.error}</p><button className={btnText + " shrink-0 text-danger"} type="button" disabled={data.busy} onClick={() => void data.load()}>重新读取</button></div>}</div>
    <div className="space-y-8 px-5 pb-5 pt-4 md:px-6 md:pb-6">
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_var(--w-aside)]">
      <div className="min-w-0 space-y-8">
        {groups.filter((group) => group.items.length > 0).map((group, index) => <section key={group.severity} className="min-w-0"><div className="flex flex-wrap items-center justify-between gap-3"><h4 className="text-title text-ink"><span>{group.title}</span> <span className="text-caption text-ink-tertiary">{group.items.length}</span></h4>{index === 0 && <label className="inline-flex min-h-(--touch-min) items-center gap-2 text-small text-ink-secondary"><input type="checkbox" checked={showKnown} onChange={(event) => setShowKnown(event.target.checked)} className="size-5 shrink-0 accent-accent" />显示已知道的提醒</label>}</div><ul className="divide-y divide-line-hairline">{groupedItems.filter(({ item }) => item.severity === group.severity).map(({ item, duplicates }) => {
          const Icon = categoryIcons[item.category];
          const n = duplicates.length;
          const relatedEvents = item.eventIds.map((id) => {
            const event = plan.events.find((candidate) => candidate.id === id);
            return event ? <button key={id} type="button" className={btnText} onClick={() => onEvent(id, "timeline", event.dayNumber)}>看安排{item.eventIds.length > 1 ? `「${event.title}」` : ""}</button> : null;
          });
          return <li key={item.id} id={`advisory-${item.id}`} data-advisory-id={item.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 py-4"><Icon className="mt-0.5 size-4 text-ink-tertiary" aria-hidden="true" /><div className="min-w-0"><h4 className={`text-body font-medium ${item.acknowledged ? "text-ink-tertiary" : "text-ink"}`}>{item.title}</h4><p className="text-caption text-ink-tertiary">{formatDayDate(item.date)} · {item.targetName}</p><p className="mt-1 text-small text-ink-secondary">{item.recommendation}</p>{item.validity !== "valid" && <span className="mt-1 inline-flex items-center rounded-full bg-sunken px-2 py-1 text-caption text-ink-secondary">{advisoryValidityLabels[item.validity]}</span>}{item.acknowledged && <span className="ml-2 mt-1 inline-flex items-center rounded-full bg-sunken px-2 py-1 text-caption text-ink-secondary">（已知道）</span>}
            <details className="group mt-1"><summary className={detailsSummary}>为什么提醒<ChevronDown aria-hidden="true" className="size-4 transition-transform duration-(--dur-fast) group-open:rotate-180" /></summary><p className="whitespace-pre-wrap break-words text-small text-ink-secondary">{item.reason}</p>{item.retrievedAt && <><p className="mt-2 text-small text-ink-secondary">{item.sourceLabel}</p><p className="text-small text-ink-secondary">{`${formatMoment(item.retrievedAt)} 更新`}</p><p className="text-small text-ink-secondary">{item.applicableFrom && item.applicableUntil ? `适用：${formatMoment(item.applicableFrom)}–${formatMoment(item.applicableUntil)}` : `对应 ${formatDayDate(item.date)}；资料没写适用时间`}</p></>}{sourceUrl(item.sourceUrl) && <a href={sourceUrl(item.sourceUrl)!} target="_blank" rel="noreferrer" className={btnText}>打开资料网页<ExternalLink className="ml-1 inline size-3.5" aria-hidden="true" /></a>}{item.aiExplanation && <p className="mt-2 text-small text-ink-secondary">AI 的补充（未经核对）：{item.aiExplanation}</p>}</details>
            <div className="mt-1 flex flex-wrap gap-x-4">{item.category === "queue" && item.eventIds.length > 1 ? <details className="group w-full"><summary className={detailsSummary}>查看 {item.eventIds.length} 餐相关安排<ChevronDown aria-hidden="true" className="size-4 transition-transform duration-(--dur-fast) group-open:rotate-180" /></summary><div className="flex flex-wrap gap-x-4">{relatedEvents}</div></details> : relatedEvents}{item.checklistItemId && <button className={btnText} type="button" onClick={() => onChecklist(item.checklistItemId!)}>去清单</button>}{item.replanGoal && <button type="button" data-review="weather-replan" className={btnText} disabled={data.busy} onClick={() => onReplan(item.replanGoal!)}>看室内替换方案</button>}</div></div><button type="button" className="btn-secondary h-(--control-h-sm)" disabled={data.busy} onClick={() => void data.acknowledge(item)}>{item.acknowledged ? "恢复提醒" : "知道了"}</button>{duplicates.length > 0 && <details className="group col-start-2"><summary className={detailsSummary}>另有 {n} 天同样的提醒<ChevronDown aria-hidden="true" className="size-4 transition-transform duration-(--dur-fast) group-open:rotate-180" /></summary><ul className="divide-y divide-line-hairline">{duplicates.map((duplicate) => <li key={duplicate.id} id={`advisory-${duplicate.id}`} data-advisory-id={duplicate.id} className="flex items-center justify-between gap-3 py-2"><span>{formatDayDate(duplicate.date)}</span><button type="button" className={btnText} disabled={data.busy} onClick={() => void data.acknowledge(duplicate)}>{duplicate.acknowledged ? "恢复提醒" : "知道了"}</button></li>)}</ul></details>}</li>;
        })}</ul></section>)}
        {!data.view && !data.error && <div data-review-loading aria-hidden="true" className="space-y-3 transition-opacity duration-(--dur-base) delay-(--delay-loading) starting:opacity-0 motion-reduce:transition-none"><div className="h-4 rounded-sm bg-sunken animate-pulse" /><div className="h-4 rounded-sm bg-sunken animate-pulse" /><div className="h-4 rounded-sm bg-sunken animate-pulse" /></div>}
        {data.view && !items.length && <div><label className="inline-flex min-h-(--touch-min) items-center gap-2 text-small text-ink-secondary"><input type="checkbox" checked={showKnown} onChange={(event) => setShowKnown(event.target.checked)} className="size-5 shrink-0 accent-accent" />显示已知道的提醒</label><p className="rounded-lg bg-sunken px-4 py-6 text-center text-small text-ink-secondary">眼下没有要留意的提醒。</p></div>}
        <section data-review="advisory-conditions" aria-label="下雨时的备选安排" className="min-w-0"><h4 className="text-title text-ink">下雨时的备选安排</h4><p className="mt-1 text-small text-ink-secondary">预报下雨时可以先看替换方案，你确认后才会改行程。</p>{data.view && !data.view.contingencies?.length && <div className="mt-3 rounded-lg bg-sunken px-4 py-6 text-center text-small text-ink-secondary">还没设下雨备选。在需求里写一句「11月8日下雨就改室内」就行。 <Link href="#request-workspace" className="btn-secondary ml-2">去写需求</Link></div>}{data.view?.contingencies?.length ? <ul className="divide-y divide-line-hairline">{data.view.contingencies.map((condition) => <li key={condition.id} className="py-4 text-small text-ink-secondary"><p className="text-body font-medium text-ink">{condition.targetDate ? formatDayDate(condition.targetDate) : "日期未定"}：{condition.quote}</p><p>{condition.reason}</p>{condition.goal && condition.state === "ready" && <button type="button" data-review="weather-replan" className="btn-secondary mt-2" disabled={data.busy} onClick={() => onReplan(condition.goal!)}>看室内替换方案</button>}</li>)}</ul> : null}</section>
      </div>
      <aside className="min-w-0"><section className="min-w-0"><h4 className="flex items-baseline gap-2 text-title text-ink"><CloudSun aria-hidden="true" className="size-5 text-ink-tertiary" />天气</h4>{data.view ? data.view.weather.length ? <ul className="divide-y divide-line-hairline">{data.view.weather.map((w) => <li key={w.id} className="py-4"><p className="text-body font-medium text-ink">{formatDayDate(w.date)} · {w.locationName}</p><p className="text-small text-ink-secondary">{weatherSummary(w)}</p><p className="text-caption text-ink-tertiary">{w.retrievedAt ? `${formatMoment(w.retrievedAt)} 更新` : "还没更新过"}</p></li>)}</ul> : <p className="mt-3 rounded-lg bg-sunken px-4 py-6 text-center text-small text-ink-secondary">还没有天气预报，出发前 16 天内会显示。</p> : null}<p className="mt-2 text-caption text-ink-tertiary"><a className={btnText} href="https://open-meteo.com/" target="_blank" rel="noreferrer">天气来自 Open-Meteo<ExternalLink className="size-3.5" aria-hidden="true" /></a></p>{missingPlaces.size > 0 && <details className="group mt-6"><summary className={detailsSummary}>{missingPlaces.size} 个地点还没定位，查不到天气<ChevronDown aria-hidden="true" className="size-4 transition-transform duration-(--dur-fast) group-open:rotate-180" /></summary><ul className="divide-y divide-line-hairline">{[...missingPlaces].map(([name, events]) => <li key={name} className="py-3"><p className="text-body font-medium text-ink">{name}（{events.length} 项安排）</p>{events.map((event) => <button key={event.id} type="button" className={btnText} onClick={() => onEvent(event.id, "map", event.dayNumber)}>在地图上定位「{event.title}」</button>)}</li>)}</ul></details>}</section></aside>
    </div>
    </div>
  </section>;
}
