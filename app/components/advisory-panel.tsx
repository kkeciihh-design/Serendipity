"use client";
import { businessFetch } from "@/lib/business-fetch";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ChevronDown, CloudSun, ExternalLink, RefreshCw } from "lucide-react";
import { advisoryCategoryLabels, advisorySeverityLabels, advisoryValidityLabels, type AdvisoryView, type AdvisoryItem } from "@/lib/advisories";
import { effectiveWeatherStatus, weatherSummary } from "@/lib/weather";
import { formatMoment } from "@/lib/trip-format";
import { dateLabel } from "./recommendation-ui";
import type { PlanVersionClient } from "./plan-overview";
import type { ReplanGoal } from "@/lib/replan-goal";

const sourceUrl = (url: string | null) => { try { const parsed = new URL(url ?? ""); return ["https:", "http:"].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed.href : null; } catch { return null; } };

export function useAdvisories(tripId: string, plan: PlanVersionClient | null) {
  const [view, setView] = useState<AdvisoryView | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  const controller = useRef<AbortController | null>(null), lock = useRef(false);
  const version = plan?.versionNumber, editRevision = plan?.editRevision ?? 0, isCurrent = plan?.isCurrent;
  const request = useCallback(async (body?: object, quiet = false) => {
    if (lock.current || !version || !isCurrent) return;
    lock.current = true; setBusy(true); if (!quiet) { setError(""); setMessage(body ? "正在更新提醒…" : "正在读取提醒…"); }
    const abort = new AbortController(); controller.current = abort;
    const timeout = window.setTimeout(() => abort.abort(), 50_000);
    try {
      const response = await businessFetch(`/api/trips/${tripId}/advisories${body ? "" : `?planVersion=${version}`}`, {
        method: body ? "POST" : "GET", cache: "no-store", signal: abort.signal,
        ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
      const payload = await response.json(); if (!response.ok) throw new Error(payload.error || "提醒暂不可用。");
      if (controller.current !== abort) return;
      setView(payload.advisories); setError("");
      if (!quiet) setMessage(body ? "提醒已保存；已知标记仅表示你已了解，不改变行程或办理结果。" : `读取于 ${formatMoment(new Date().toISOString())}`);
    } catch (e) {
      if (controller.current === abort) setError(e instanceof Error && e.name !== "AbortError" ? e.message : "未收到操作结果，请重新读取核对是否已保存。");
    } finally { window.clearTimeout(timeout); if (controller.current === abort) { controller.current = null; lock.current = false; setBusy(false); } }
  }, [tripId, version, editRevision, isCurrent]);
  useEffect(() => {
    setView(null); setError(""); setMessage(""); void request();
    const reload = () => { void request(undefined, true); };
    const interval = window.setInterval(reload, 60_000);
    window.addEventListener("focus", reload); window.addEventListener("serendipity:advisories-changed", reload);
    return () => { window.clearInterval(interval); window.removeEventListener("focus", reload); window.removeEventListener("serendipity:advisories-changed", reload); const active = controller.current; controller.current = null; active?.abort(); lock.current = false; };
  }, [request]);
  // Time advances even when a read fails: never keep an expired forecast badge.
  const visible = view && view.planVersion === version && (view.editRevision ?? 0) === editRevision && isCurrent ? { ...view,
    weather: view.weather.map((w) => ({ ...w, status: effectiveWeatherStatus(w) })),
    contingencies: view.contingencies?.map(condition => {
      const record = view.weather.find(weather => weather.id === condition.weatherRecordId);
      return condition.state === "ready" && (!record || effectiveWeatherStatus(record) !== "fresh")
        ? { ...condition, state: "stale" as const, goal: undefined, reason: "触发依据已过期，请刷新天气后重新核对。" } : condition;
    }),
    items: view.items.filter((i) => i.category !== "weather" || i.retrievedAt && effectiveWeatherStatus({ status: "fresh", date: i.date, retrievedAt: i.retrievedAt }) === "fresh") } : null;
  return { view: visible, busy, error, message, load: () => request(),
    refresh: () => view && request({ action: "refresh", expectedPlanVersion: version, expectedEditRevision: view.editRevision ?? 0, expectedRevision: view.revision }),
    acknowledge: (item: AdvisoryItem) => view && request({ action: "acknowledge", expectedPlanVersion: version, expectedEditRevision: view.editRevision ?? 0, expectedRevision: view.revision, advisoryId: item.id, signature: item.signature, acknowledged: !item.acknowledged }) };
}
export type AdvisoryController = ReturnType<typeof useAdvisories>;

const detailsSummary = "flex min-h-(--control-h-md) cursor-pointer list-none items-center gap-2 text-small font-medium text-ink-secondary hover:text-ink [&::-webkit-details-marker]:hidden";

export function AdvisoryPanel({ data, plan, onEvent, onChecklist, onReplan }: { data: AdvisoryController; plan: PlanVersionClient; onEvent: (id: string, target: "timeline" | "transport" | "map", day: number) => void; onChecklist: (id: string) => void; onReplan: (goal: ReplanGoal) => void }) {
  const [showKnown, setShowKnown] = useState(false);
  if (!plan.isCurrent) return <div className="mt-4 rounded-lg bg-sunken px-4 py-6 text-center text-small text-ink-secondary"><p>这是旧版本，只能查看。</p><p className="mt-1">这是旧版本，提醒只跟着当前计划走。</p><Link href={`/trips/${plan.tripId}?view=advisories`} className="btn-secondary mt-3">回到当前计划</Link></div>;
  const items = data.view?.items.filter((i) => showKnown || !i.acknowledged || i.severity === "action") ?? [];
  const missingPlaces = new Map<string, PlanVersionClient["events"]>();
  for (const id of data.view?.missingWeatherEventIds ?? []) {
    const event = plan.events.find(event => event.id === id);
    if (!event) continue;
    const name = event.locationName || event.title;
    missingPlaces.set(name, [...(missingPlaces.get(name) ?? []), event]);
  }
  return <section className="mt-4 min-w-0 rounded-xl border border-line-hairline bg-surface shadow-elev-1" aria-label="行程相关提醒">
    <header className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-6 gap-y-2 px-5 pt-5 md:px-6 md:pt-6">
      <div><h3 className="font-serif text-h3 text-ink">为这趟旅行多留意一步</h3><p className="mt-1 max-w-measure text-small text-ink-secondary">提醒关联本计划的活动和准备事项。标记已知仅表示已了解；天气仍是预报，关闭限制仍需处理。</p></div>
      <div className="flex flex-wrap gap-2"><button className="btn-ghost" type="button" disabled={data.busy || !data.view} onClick={() => void data.refresh()}><RefreshCw className={data.busy ? "size-4 animate-spin" : "size-4"} aria-hidden="true" />获取最新天气与提醒</button><Link href="/settings#weather-settings" className="btn-ghost">天气设置</Link></div>
    </header>
    <p className="mt-2 px-5 text-caption text-ink-tertiary md:px-6">天气按活动地点查询，最多未来16天；超过1小时需刷新。其他开放、预约来源请在相关活动的“来源”入口刷新。</p>
    <p role="status" aria-live="polite" className="mt-3 px-5 text-small text-ink-secondary md:px-6">{data.busy ? "正在处理…" : data.message}</p>{data.error && <p role="alert" className="mx-5 mt-2 flex items-start gap-3 rounded-lg border border-danger-line bg-danger-bg px-4 py-3 text-small text-danger md:mx-6">{data.error}</p>}
    <div className="space-y-8 px-5 pb-5 pt-4 md:px-6 md:pb-6">
      {!data.view && !data.error && <div data-review-loading aria-hidden="true" className="space-y-3 transition-opacity duration-(--dur-base) delay-(--delay-loading) starting:opacity-0 motion-reduce:transition-none"><div className="h-4 rounded-sm bg-sunken animate-pulse" /><div className="h-4 rounded-sm bg-sunken animate-pulse" /><div className="h-4 rounded-sm bg-sunken animate-pulse" /></div>}
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_var(--w-aside)]">
    <div className="min-w-0 space-y-8">
    <section data-review="advisory-conditions" className="min-w-0" aria-label="条件调整意图">
      <h4 className="flex items-baseline gap-2 text-title text-ink">下雨时的备选安排</h4>
      <p className="mt-1 text-sm text-graphite">条件满足后可以查看替换预览；计划在你确认应用后才会改变。</p>
      {!data.view?.contingencies?.length && <p className="mt-2 rounded-lg bg-sunken px-4 py-6 text-center text-small text-ink-secondary">尚未记录条件意图。可在需求中写明日期和“下雨则改室内”。</p>}
      {data.view?.contingencies?.length ? <ul className="divide-y divide-line-hairline">{data.view.contingencies.map(condition => <li key={condition.id} className="space-y-1 py-4 text-small text-ink-secondary">
          <p className="text-body font-medium text-ink">{condition.targetDate ?? "日期待确定"} · {condition.quote}</p><p>{condition.reason}</p>
          {condition.goal && condition.state === "ready" && <button type="button" data-review="weather-replan" className="btn-secondary mt-2" disabled={data.busy} onClick={() => onReplan(condition.goal!)}>查看这些活动的室内替换预览</button>}
        </li>)}</ul> : null}
    </section>
    <label className="inline-flex min-h-(--touch-min) items-center gap-2 text-small text-ink-secondary"><input type="checkbox" checked={showKnown} onChange={(e) => setShowKnown(e.target.checked)} className="size-5 shrink-0 accent-accent" />显示已知事项（需处理的限制始终显示）</label>
    {!items.length && data.view && <p className="rounded-lg bg-sunken px-4 py-6 text-center text-small text-ink-secondary">当前没有未读的相关提醒。没有提醒不代表所有来源已核验。</p>}
    {[
      { severity: "action" as const, items: items.filter((item) => item.severity === "action") },
      { severity: "attention" as const, items: items.filter((item) => item.severity === "attention") },
      { severity: "info" as const, items: items.filter((item) => item.severity === "info") },
    ].filter((group) => group.items.length > 0).map((group) => (
      <section key={group.severity} className="min-w-0">
        <h4 className="flex items-baseline gap-2 text-title text-ink">{advisorySeverityLabels[group.severity]}</h4>
        <ul className="divide-y divide-line-hairline">
          {group.items.map((item) => {
            const relatedEvents = item.eventIds.map((id) => {
              const event = plan.events.find((e) => e.id === id);
              return event ? <button key={id} type="button" className="-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)" onClick={() => onEvent(id, "timeline", event.dayNumber)}>相关活动{item.eventIds.length > 1 ? ` · ${event.title}` : ""}</button> : null;
            });
            const severityTextClass = item.severity === "action" ? "text-danger" : item.severity === "attention" ? "text-warning" : "text-ink-secondary";
            return <li key={item.id}><article id={`advisory-${item.id}`} data-advisory-id={item.id} className="min-w-0 py-4">
              <p className={`text-caption font-medium ${severityTextClass}`}>{item.date} · {advisoryCategoryLabels[item.category]} · {advisorySeverityLabels[item.severity]} · {advisoryValidityLabels[item.validity]}{item.acknowledged ? " · 已知事项" : ""}</p><h4 className={`mt-2 text-body font-medium ${item.acknowledged ? "text-ink-tertiary" : "text-ink"}`}>{item.title}</h4><p className="mt-1 break-words text-caption text-ink-tertiary">关联：{item.targetName}</p><p className="mt-2 text-small text-ink-secondary">{item.recommendation}</p>
              <details className="group mt-3 text-sm leading-6 text-graphite">
                <summary className={detailsSummary}>展开依据与来源<ChevronDown aria-hidden="true" className="size-4 transition-transform duration-(--dur-fast) group-open:rotate-180" /></summary>
                <p className="whitespace-pre-wrap break-words">触发原因：{item.reason}</p>
                {item.retrievedAt ? (
                  <>
                    <p className="mt-2">来源：{item.sourceLabel}</p>
                    <p>{`获取 / 记录于 ${formatMoment(item.retrievedAt)}`}</p>
                    <p>{item.applicableFrom && item.applicableUntil ? `适用：${dateLabel(item.applicableFrom)} 至 ${dateLabel(item.applicableUntil)}` : `关联行程日期：${item.date}；来源有效窗口待确认`}</p>
                  </>
                ) : null}
                {sourceUrl(item.sourceUrl) && <a href={sourceUrl(item.sourceUrl)!} target="_blank" rel="noreferrer" className="-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)">打开来源资料<ExternalLink className="size-3.5" aria-hidden="true" /></a>}
                {item.aiExplanation && <p className="mt-2 text-small text-ink-secondary">AI 补充说明（非事实核验）：{item.aiExplanation}</p>}
              </details>
              <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">{relatedEvents}{item.checklistItemId && <button className="-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)" type="button" onClick={() => onChecklist(item.checklistItemId!)}>关联清单</button>}{item.replanGoal && <button type="button" data-review="weather-replan" className="-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)" disabled={data.busy} onClick={() => onReplan(item.replanGoal!)}>查看室内替换目标</button>}<button type="button" className="btn-secondary h-(--control-h-sm)" disabled={data.busy} onClick={() => void data.acknowledge(item)}>{item.acknowledged ? "恢复提醒" : "标记已知"}</button></div>
            </article></li>;
          })}
        </ul>
      </section>
    ))}
    </div>
    <aside className="min-w-0">
      <section className="min-w-0">
        <h4 className="flex items-baseline gap-2 text-title text-ink"><CloudSun aria-hidden="true" className="size-5 text-ink-tertiary" />活动所在地的天气</h4>
        {data.view?.weather.length ? <ul className="divide-y divide-line-hairline">{data.view.weather.map((w) => <li key={w.id} className="space-y-1 py-4 text-small text-ink-secondary"><p className="text-body font-medium text-ink">{w.date} · {w.locationName}地区</p><p>{weatherSummary(w)}</p><p className="text-caption text-ink-tertiary">{w.retrievedAt ? `获取于 ${formatMoment(w.retrievedAt)}` : "尚无有效获取时间"}</p><a className="-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)" href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo 预报来源<ExternalLink className="size-3.5" aria-hidden="true" /></a></li>)}</ul> : <p className="mt-3 rounded-lg bg-sunken px-4 py-6 text-center text-small text-ink-secondary">尚无可展示的天气资料。</p>}
        {missingPlaces.size > 0 && <section className="mt-8">
          <h4 className="flex items-baseline gap-2 text-title text-ink">{missingPlaces.size} 个地点待定位，天气未知</h4>
          <ul className="divide-y divide-line-hairline">{[...missingPlaces].map(([name, events]) => <li key={name} className="py-4"><p className="text-body font-medium text-ink">{name} · {events.length} 项活动</p><ul className="mt-2">{events.map(event => <li key={event.id}><button type="button" className="-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)" onClick={() => onEvent(event.id, "map", event.dayNumber)}>{event.date} · 定位 {event.title}</button></li>)}</ul></li>)}</ul>
        </section>}
      </section>
    </aside>
      </div>
    </div>
    <footer className="flex flex-wrap items-center justify-end gap-3 border-t border-line-hairline px-5 py-4 md:px-6"><button className="btn-secondary" type="button" disabled={data.busy} onClick={() => void data.load()}>核对已保存结果</button></footer>
  </section>;
}
