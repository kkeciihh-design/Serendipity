"use client";
import { businessFetch } from "@/lib/business-fetch";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Bell, CloudSun, RefreshCw } from "lucide-react";
import { advisoryCategoryLabels, advisorySeverityLabels, advisoryValidityLabels, type AdvisoryView, type AdvisoryItem } from "@/lib/advisories";
import { effectiveWeatherStatus, weatherSummary } from "@/lib/weather";
import type { PlanVersionClient } from "./plan-overview";
import type { ReplanGoal } from "@/lib/replan-goal";

const time = (date: string) => new Date(date).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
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
      if (!quiet) setMessage(body ? "提醒已保存；已知标记仅表示你已了解，不改变行程或办理结果。" : `读取于 ${time(new Date().toISOString())}`);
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

export function AdvisorySummary({ data, onOpen }: { data: AdvisoryController; onOpen: () => void }) {
  const active = data.view?.items.filter((i) => !i.acknowledged || i.severity === "action") ?? [];
  return <section className="mt-4 rounded-md border border-sand bg-[#F2ECE1] p-4" aria-label="行程关键提醒">
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="flex items-center gap-2 font-semibold text-charcoal"><Bell className="size-4 text-sage" aria-hidden="true" />行程提醒{data.view ? ` · ${active.length} 项需留意` : ""}</h3><button type="button" className="btn-secondary" onClick={onOpen}>查看行程提醒</button></div>
    {active.length ? <ul className="mt-2 space-y-1 text-sm leading-6 text-graphite">{active.slice(0, 3).map((i) => <li key={i.id}>{i.date} · {i.targetName}：{i.title}{i.acknowledged ? "（已知，限制仍适用）" : ""}</li>)}</ul> : <p className="mt-2 text-sm leading-6 text-graphite">{data.error || (data.view ? "暂未发现需处理的条件提醒；尚未查询的天气与来源仍需确认。" : "正在读取与本次行程有关的提醒…")}</p>}
  </section>;
}

export function AdvisoryPanel({ data, plan, onEvent, onChecklist, onReplan }: { data: AdvisoryController; plan: PlanVersionClient; onEvent: (id: string, target: "timeline" | "transport" | "map", day: number) => void; onChecklist: (id: string) => void; onReplan: (goal: ReplanGoal) => void }) {
  const [showKnown, setShowKnown] = useState(false);
  if (!plan.isCurrent) return <div className="mt-4 rounded-md bg-white p-5"><p>这里是历史计划，当前提醒不作为历史快照展示。</p><Link href={`/trips/${plan.tripId}?view=advisories`} className="btn-secondary mt-3">返回当前行程提醒</Link></div>;
  const items = data.view?.items.filter((i) => showKnown || !i.acknowledged || i.severity === "action") ?? [];
  const missingPlaces = new Map<string, PlanVersionClient["events"]>();
  for (const id of data.view?.missingWeatherEventIds ?? []) {
    const event = plan.events.find(event => event.id === id);
    if (!event) continue;
    const name = event.locationName || event.title;
    missingPlaces.set(name, [...(missingPlaces.get(name) ?? []), event]);
  }
  return <section className="mt-4 grid min-w-0 items-start gap-6 lg:grid-cols-12" aria-label="行程相关提醒">
    <div className="min-w-0 space-y-4 lg:col-span-4 lg:sticky lg:top-5">
    <div className="rounded-2xl border border-[#C8DDD3] bg-gradient-to-br from-[#E9F2EC] via-[#F2F7FA] to-[#FFFFFF] p-5 shadow-sm"><h3 className="text-2xl font-bold text-charcoal">为这趟旅行多留意一步</h3><p className="mt-2 text-sm leading-6 text-graphite">提醒关联本计划的活动和准备事项。标记已知仅表示已了解；天气仍是预报，关闭限制仍需处理。</p>
      <div className="mt-4 flex flex-wrap gap-2"><button className="btn-secondary" type="button" disabled={data.busy || !data.view} onClick={() => void data.refresh()}><RefreshCw className="size-4" aria-hidden="true" />获取最新天气与提醒</button><button className="btn-secondary" type="button" disabled={data.busy} onClick={() => void data.load()}>核对已保存结果</button><Link href="/settings#weather-settings" className="btn-secondary">天气设置</Link></div>
      <p className="mt-2 text-xs leading-5 text-graphite">天气按活动地点查询，最多未来16天；超过1小时需刷新。其他开放、预约来源请在相关活动的“来源”入口刷新。</p>
      <p role="status" className="mt-3 text-sm leading-6 text-graphite">{data.busy ? "正在处理…" : data.message}</p>{data.error && <p role="alert" className="mt-2 rounded bg-clay-soft p-3 text-sm text-clay-ink">{data.error}</p>}
    </div>
    <details open className="min-w-0 rounded-2xl border border-sand bg-white p-4 shadow-sm"><summary className="min-h-11 cursor-pointer font-semibold text-charcoal"><CloudSun aria-hidden="true" className="mr-2 inline size-5 text-sage" />活动所在地的天气</summary>
      <div className="grid min-w-0 gap-3 md:grid-cols-2 lg:grid-cols-1">{data.view?.weather.map((w) => <div key={w.id} className="min-w-0 rounded-xl border border-[#C8DCEB] bg-gradient-to-br from-[#EEF6FC] to-[#F7FBFE] p-4 text-sm leading-6 shadow-xs"><p className="font-semibold">{w.date} · {w.locationName}地区</p><p>{weatherSummary(w)}</p><p className="text-xs text-graphite">{w.retrievedAt ? `获取于 ${time(w.retrievedAt)}（北京时间）` : "尚无有效获取时间"}</p><a className="text-sage underline" href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo 预报来源</a></div>)}</div>
      {!data.view?.weather.length && <p className="text-sm text-graphite">尚无可展示的天气资料。</p>}
      {missingPlaces.size > 0 && <details className="mt-3 text-sm text-graphite"><summary className="min-h-11 cursor-pointer">{missingPlaces.size} 个地点待定位，天气未知</summary>
        {[...missingPlaces].map(([name, events]) => <details key={name} className="border-t border-sand py-2">
          <summary className="min-h-11 cursor-pointer">{name} · {events.length} 项活动</summary>
          <ul>{events.map(event => <li key={event.id}><button type="button" className="-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)" onClick={() => onEvent(event.id, "map", event.dayNumber)}>{event.date} · 定位 {event.title}</button></li>)}</ul>
        </details>)}</details>}
    </details>
    </div>
    <div className="min-w-0 space-y-3 lg:col-span-8">
    <section data-review="advisory-conditions" className="rounded-xl border border-sand bg-white p-4" aria-label="条件调整意图">
      <h4 className="font-semibold text-charcoal">下雨时的备选安排</h4>
      <p className="mt-1 text-sm text-graphite">条件满足后可以查看替换预览；计划在你确认应用后才会改变。</p>
      {!data.view?.contingencies?.length && <p className="mt-2 text-sm text-graphite">尚未记录条件意图。可在需求中写明日期和“下雨则改室内”。</p>}
      {data.view?.contingencies?.map(condition => <div key={condition.id} className="mt-3 border-t border-sand pt-3 text-sm">
        <p className="font-semibold">{condition.targetDate ?? "日期待确定"} · {condition.quote}</p><p className="mt-1">{condition.reason}</p>
        {condition.goal && condition.state === "ready" && <button type="button" data-review="weather-replan" className="btn-secondary mt-2" disabled={data.busy} onClick={() => onReplan(condition.goal!)}>查看这些活动的室内替换预览</button>}
      </div>)}
    </section>
    <label className="flex min-h-11 items-center gap-3 rounded-xl border border-sand bg-white px-4 py-3 text-sm text-graphite"><input type="checkbox" checked={showKnown} onChange={(e) => setShowKnown(e.target.checked)} className="size-5 shrink-0 accent-sage" />显示已知事项（需处理的限制始终显示）</label>
    {!items.length && data.view && <p className="rounded bg-shell p-4 text-sm text-graphite">当前没有未读的相关提醒。没有提醒不代表所有来源已核验。</p>}
    {items.map((item) => {
      const relatedEvents = item.eventIds.map((id) => {
        const event = plan.events.find((e) => e.id === id);
        return event ? <button key={id} type="button" className="-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)" onClick={() => onEvent(id, "timeline", event.dayNumber)}>相关活动{item.eventIds.length > 1 ? ` · ${event.title}` : ""}</button> : null;
      });
      const severityClass = item.severity === "action"
        ? "border-l-4 border-l-clay border-[#EBCBC5] bg-clay-soft"
        : item.severity === "attention"
          ? "border-l-4 border-l-[#9E6B28] border-[#E4DDD0] bg-white"
          : "border-l-4 border-l-[#9E6B28] border-[#C8DCEB] bg-[#F4F9FC]";
      const severityTextClass = item.severity === "action" ? "text-clay-ink" : "text-[#8C5A20]";
      const card = <article key={item.id} id={`advisory-${item.id}`} data-advisory-id={item.id} className={`min-w-0 rounded-xl border p-4 shadow-xs ${severityClass}`}>
      <p className={`text-xs font-semibold ${severityTextClass}`}>{item.date} · {advisoryCategoryLabels[item.category]} · {advisorySeverityLabels[item.severity]} · {advisoryValidityLabels[item.validity]}{item.acknowledged ? " · 已知事项" : ""}</p><h4 className="mt-2 text-lg font-semibold text-charcoal">{item.title}</h4><p className="mt-1 break-words text-sm font-semibold text-charcoal">关联：{item.targetName}</p><p className="mt-2 text-sm leading-6 text-graphite">{item.recommendation}</p>
      <details className="mt-3 text-sm leading-6 text-graphite">
        <summary className="min-h-11 cursor-pointer font-medium text-sage">展开依据与来源</summary>
        <p className="whitespace-pre-wrap break-words">触发原因：{item.reason}</p>
        {item.retrievedAt ? (
          <>
            <p className="mt-2">来源：{item.sourceLabel}</p>
            <p>{`获取 / 记录于 ${time(item.retrievedAt)}（北京时间）`}</p>
            <p>{item.applicableFrom && item.applicableUntil ? `适用：${time(item.applicableFrom)} 至 ${time(item.applicableUntil)}（北京时间）` : `关联行程日期：${item.date}；来源有效窗口待确认`}</p>
          </>
        ) : null}
        {sourceUrl(item.sourceUrl) && <a href={sourceUrl(item.sourceUrl)!} target="_blank" rel="noreferrer" className="text-sage underline">打开来源资料</a>}
        {item.aiExplanation && <p className="mt-2 rounded bg-shell p-2">AI 补充说明（非事实核验）：{item.aiExplanation}</p>}
      </details>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">{relatedEvents}{item.checklistItemId && <button className="-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)" type="button" onClick={() => onChecklist(item.checklistItemId!)}>关联清单</button>}{item.replanGoal && <button type="button" data-review="weather-replan" className="-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)" disabled={data.busy} onClick={() => onReplan(item.replanGoal!)}>查看室内替换目标</button>}<button type="button" className="-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)" disabled={data.busy} onClick={() => void data.acknowledge(item)}>{item.acknowledged ? "恢复提醒" : "标记已知"}</button></div>
    </article>;
      const repeated = item.category === "accommodation" && item.severity !== "action" && items.findIndex(previous =>
        previous.targetName === item.targetName && previous.title === item.title && previous.recommendation === item.recommendation
        && previous.severity === item.severity && previous.validity === item.validity) < items.indexOf(item);
      return repeated ? <details key={item.id} className="rounded-lg border border-sand bg-white p-3"><summary className="min-h-11 cursor-pointer">{item.date} · {item.targetName} · 同项住宿提醒</summary>{card}</details> : card;
    })}
    </div>
  </section>;
}
