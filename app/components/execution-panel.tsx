"use client";
import { businessFetch } from "@/lib/business-fetch";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, BadgeCheck, Check, ChevronDown, Info, LoaderCircle, LocateFixed, MapPin, RefreshCw } from "lucide-react";
import { executionSummary, executionTiming, orderedExecutionEvents, type ExecutionChange, type ExecutionView } from "@/lib/execution";
import { formatCountdown, liveRedlineCheck, redlineUrgency, type RedlineResult } from "@/lib/redlines";
import { formatDayDate, formatMoment } from "@/lib/trip-format";
import type { PlanVersionClient } from "./plan-overview";
import { TripBottomNav } from "./trip-bottom-nav";
import { useForegroundRefresh, useTravelClock } from "./use-travel-clock";
import { routeModeLabels } from "./route-summary";
import { getTripHardTimeConstraints } from "@/lib/trip-hard-constraints";
type Data = { execution: ExecutionView; plan: PlanVersionClient; serverNow: string };
const btnOnAccent = "inline-flex h-(--control-h-lg) items-center justify-center gap-2 rounded-lg bg-surface px-5 text-label text-accent transition-colors duration-(--dur-fast) hover:bg-accent-soft active:bg-selected disabled:bg-accent-hover disabled:text-accent-fg/60";
const btnOnAccentGhost = "inline-flex h-(--control-h-lg) items-center justify-center gap-2 rounded-lg border border-accent-fg/40 px-5 text-label text-accent-fg transition-colors duration-(--dur-fast) hover:bg-accent-hover active:bg-accent-active disabled:text-accent-fg/50";
const btnText = "-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)";
const chip = "inline-flex h-(--chip-h) items-center gap-1 rounded-full px-2.5 text-caption font-medium";

export function ExecutionPanel({ tripId }: { tripId: string }) {
  const [data, setData] = useState<Data | null>(null), [redlines, setRedlines] = useState<RedlineResult[] | null>(null);
  const [error, setError] = useState(""), [message, setMessage] = useState(""), [geoMessage, setGeoMessage] = useState("");
  const [busy, setBusy] = useState(false), [needsRead, setNeedsRead] = useState(true), [manual, setManual] = useState(""), [selectedEventId, setSelectedEventId] = useState("");
  const [locating, setLocating] = useState(false);
  const busyRef = useRef(false), serial = useRef(0);
  const { now, reliable, message: clockMessage, calibrate, invalidate } = useTravelClock();
  const readRedlines = useCallback(async (plan: PlanVersionClient, sequence: number) => {
    try {
      const response = await businessFetch(`/api/trips/${tripId}/plans/${plan.versionNumber}/redlines`, { cache: "no-store", signal: AbortSignal.timeout(15_000) });
      const payload = await response.json();
      if (sequence !== serial.current) return;
      if (!response.ok || !payload.isCurrent) throw new Error();
      setRedlines(payload.redlines);
    } catch { if (sequence === serial.current) setRedlines(null); }
  }, [tripId]);
  const refresh = useCallback(async () => {
    if (busyRef.current) return;
    const sequence = ++serial.current, sent = Date.now();
    try {
      const response = await businessFetch(`/api/trips/${tripId}/execution`, { cache: "no-store", signal: AbortSignal.timeout(15_000) });
      const payload = await response.json();
      if (sequence !== serial.current) return;
      if (!response.ok) throw new Error(payload.error || "没能读到旅行进度，稍后再试。");
      calibrate(payload.serverNow, sent); setData(payload); setError(""); setNeedsRead(false); setRedlines(null);
      await readRedlines(payload.plan, sequence);
    } catch (e) {
      if (sequence !== serial.current) return;
      invalidate(true); setNeedsRead(true); setRedlines(null); setError(e instanceof TypeError ? "现在连不上，先显示上次的进度。联网后点「刷新」。" : e instanceof Error ? e.message : "没能读到进度，再试一次。");
    }
  }, [tripId, calibrate, invalidate, readRedlines]);
  useForegroundRefresh(refresh, invalidate);
  useEffect(() => () => { serial.current++; }, []);
  async function save(change: ExecutionChange, locationRequest = false) {
    if (!data || busyRef.current || needsRead) return;
    busyRef.current = true; setBusy(true); setError(""); setMessage("");
    const sequence = ++serial.current, sent = Date.now();
    try {
      const response = await businessFetch(`/api/trips/${tripId}/execution`, { method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(15_000),
        body: JSON.stringify({ expectedPlanVersion: data.plan.versionNumber, expectedEditRevision: data.plan.editRevision ?? 0, expectedRevision: data.execution.revision, change }) });
      const payload = await response.json();
      if (sequence !== serial.current) return;
      if (!response.ok) throw new Error(payload.error || "没能保存，点「刷新」看看现在的进度。");
      setData(payload); calibrate(payload.serverNow, sent); setNeedsRead(false); setMessage("已保存");
      if (locationRequest) setGeoMessage("位置已记下，步骤没有变。");
      void readRedlines(payload.plan, sequence);
    } catch (e) {
      if (sequence !== serial.current) return;
      invalidate(true); setNeedsRead(true); setError(`${e instanceof TypeError ? "现在连不上。" : e instanceof Error ? e.message : "没连上。"} 点「刷新」看看有没有保存。`);
    } finally { busyRef.current = false; setBusy(false); }
  }
  async function locate() {
    if (!window.isSecureContext || !navigator.geolocation) { setGeoMessage("这个浏览器用不了定位，手动填位置就行。"); return; }
    setLocating(true); setGeoMessage("正在定位…");
    try {
      const position = await new Promise<GeolocationPosition>((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: false, timeout: 10_000, maximumAge: 0 }));
      await save({ action: "locate", latitude: position.coords.latitude, longitude: position.coords.longitude, accuracy: position.coords.accuracy }, true);
    } catch { setGeoMessage("没能定位，可能没开权限。手动填位置不影响其他功能。"); }
    finally { setLocating(false); }
  }
  const state = data?.execution, plan = data?.plan;
  const summary = state && plan ? executionSummary(plan.events, state, now ?? Date.parse(data!.serverNow)) : null;
  const current = summary?.current, currentItem = state?.items.find((i) => i.eventId === current?.id);
  const currentId = current ? current.id : "";
  useEffect(() => { setSelectedEventId(currentId); }, [currentId]);
  const timing = current && now !== null ? executionTiming(current, now) : null;
  const done = new Set(state?.items.filter((i) => i.completedAt).map((i) => i.eventId) ?? []);
  const nextRedline = redlines?.filter((r) => !done.has(r.input.eventId)).sort((a, b) => (Date.parse(a.suggestedAt ?? a.input.departureAt ?? "") || Infinity) - (Date.parse(b.suggestedAt ?? b.input.departureAt ?? "") || Infinity))[0];
  const urgency = nextRedline && now !== null ? redlineUrgency(nextRedline.suggestedAt, now) : null;
  const check = nextRedline && now !== null ? liveRedlineCheck(nextRedline, now, reliable) : null;
  const location = state?.location;
  const next = summary?.next;
  const route = plan?.routeLegs?.find((r) => r.fromEventId === current?.id && r.toEventId === next?.id);
  return <>
    {error && <div role="alert" className="mt-3 flex items-start gap-3 rounded-lg border border-danger-line bg-danger-bg px-4 py-3 text-small text-danger"><p className="min-w-0 flex-1">{error}</p><button type="button" className={btnText + " shrink-0 text-danger"} disabled={busy} onClick={() => void refresh()}>刷新</button></div>}
    {message && <p role="status" aria-live="polite" className="mt-3 text-small text-success">{message}</p>}
    {!data && !error && <div data-review-loading className="mt-4 grid gap-3"><p role="status" aria-live="polite" className="text-small text-ink-secondary">正在读取进度…</p><div aria-hidden="true" className="h-48 rounded-xl bg-sunken animate-pulse" /></div>}
    {state && plan && summary && <>
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] lg:gap-8">
        <div className="min-w-0 space-y-5">
          <div className="flex items-center justify-between gap-4">
            <p className="text-small text-ink-secondary">{summary.status === "active" ? current ? `旅行进行中 · 第 ${current.dayNumber} 天` : "旅行进行中" : summary.status === "ended" ? "旅行结束了" : "还没出发"}</p>
            <div className="flex items-center gap-3">
              <p data-testid="execution-clock" className="text-title tabular-nums text-ink">{now === null ? "正在对时…" : formatMoment(new Date(now).toISOString()).slice(-5)}</p>
              <button type="button" aria-label="刷新" title="刷新" className="btn-ghost inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg px-3 text-small" disabled={busy} onClick={() => void refresh()}><RefreshCw className="size-4" aria-hidden="true" />刷新</button>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <progress aria-label="旅行完成进度" className="h-1.5 w-40 appearance-none overflow-hidden rounded-full bg-sunken md:w-56 [&::-webkit-progress-bar]:bg-sunken [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-accent [&::-moz-progress-bar]:bg-accent" value={summary.completedCount} max={plan.events.length || 1} />
            <span className="text-caption tabular-nums text-ink-secondary">已完成 {summary.completedCount} / {plan.events.length}</span>
          </div>
          {!reliable && clockMessage && <p className="text-caption text-warning">{clockMessage}</p>}
          <section aria-label="当前步骤" data-surface="stage" className="rounded-xl bg-accent p-6 text-accent-fg md:p-8">
            {summary.status === "ended" ? <>
              <Check className="size-7" aria-hidden="true" />
              <h2 className="mt-3 font-serif text-h2">这一程，走完了</h2>
              <p className="mt-2 text-small">{formatMoment(state.endedAt)} 走完。一路的到达和完成记录都留着。</p>
              <Link className={btnOnAccent + " mt-6"} href={`/trips/${tripId}`}>回到行程</Link>
            </> : current ? <>
              <div className="flex flex-wrap items-center gap-2"><p className="text-eyebrow text-accent-fg/80">{state.startedAt ? "现在" : "从这里开始"}</p>{needsRead && <span className={chip + " bg-sunken text-ink-secondary"}>上次的进度</span>}</div>
              <h2 className="mt-3 break-words font-serif text-h2">{current.title}</h2>
              <p className="mt-2 flex items-start gap-2 text-small"><MapPin className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{current.locationName}</p>
              <p className="mt-3 text-small">计划 {current.startTime}–{current.endDate && current.endDate !== current.date ? `${formatDayDate(current.endDate)} ` : ""}{current.endTime}</p>
              <p data-testid="execution-timing" className="mt-2 text-title tabular-nums">{currentItem?.completedAt ? "已完成" : currentItem?.arrivedAt ? "已到达" : timing?.phase === "future" ? `还有 ${formatCountdown(timing.seconds)} 开始` : timing?.phase === "ongoing" ? `还有 ${formatCountdown(timing.seconds)} 结束` : timing ? timing.seconds >= 86_400 ? `已过计划日期 ${Math.floor(timing.seconds / 86_400)} 天` : `已超出计划 ${formatCountdown(timing.seconds)}` : "时间待定"}</p>
              <div className="mt-6 grid gap-3 sm:grid-cols-2">{!state.startedAt ? <button type="button" className={btnOnAccent + " sm:col-span-2"} disabled={busy || needsRead} onClick={() => void save({ action: "start", eventId: current.id })}>开始旅行</button> : <>
                {currentItem?.arrivedAt ? <p className="self-center text-small tabular-nums">{formatMoment(currentItem.arrivedAt)} 到达</p> : <button type="button" className={btnOnAccentGhost} disabled={busy || needsRead || Boolean(currentItem?.completedAt)} onClick={() => void save({ action: "arrive", eventId: current.id })}>我到了</button>}
                <button type="button" className={btnOnAccent} disabled={busy || needsRead || Boolean(currentItem?.completedAt)} onClick={() => void save({ action: "complete", eventId: current.id })}><Check className="size-4" aria-hidden="true" />完成这一步</button>
              </>}</div>
              {needsRead && <p className="mt-3 text-caption text-accent-fg/80">先点右上角刷新。</p>}
            </> : <p className="text-title">{summary.status === "active" ? "旅行进行中" : "还没出发"}</p>}
            {summary.status !== "ended" && <div className="mt-5 space-y-2">
              {state.startedAt && summary.earlierIncompleteCount > 0 && <p className="text-caption text-accent-fg/80">前面还有 {summary.earlierIncompleteCount} 步没记完成，可以在下面补上。</p>}
              {summary.scheduleEnded && <p className="rounded-lg bg-warning-bg px-3 py-2 text-small text-warning">行程日期已经过了，还有几步没记完成。</p>}
              {!plan.requirementUpToDate && <p className="rounded-lg bg-warning-bg px-3 py-2 text-small text-warning">需求改过了，这里还按原来的计划记录，看看后面的安排要不要调整。</p>}
            </div>}
          </section>
          {state.startedAt && !state.endedAt && <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
            <label className="block min-w-0 text-label text-ink">换一步<select className="field-control mt-2 min-w-0" value={selectedEventId} disabled={busy || needsRead} onChange={(event) => setSelectedEventId(event.target.value)}>{orderedExecutionEvents(plan.events).map((e) => <option key={e.id} value={e.id}>第 {e.dayNumber} 天 {e.startTime} {e.title}{done.has(e.id) ? "（已完成）" : ""}</option>)}</select></label>
            <button type="button" className="btn-secondary self-end sm:h-(--input-h)" disabled={busy || needsRead} onClick={() => void save({ action: "select", eventId: selectedEventId })}>切到这一步</button>
          </div>}
        </div>
        <div className="min-w-0 space-y-5">
          {next && summary.status !== "ended" && <section aria-label="接下来" className="rounded-xl border border-line-hairline bg-surface p-5 shadow-elev-1">
            <h2 className="flex items-baseline gap-2 text-title text-ink"><ArrowRight className="size-4" aria-hidden="true" />接下来</h2>
            <h3 className="mt-2 break-words text-body font-medium text-ink">{next.title}</h3>
            <p className="mt-1 text-small text-ink-secondary">{next.startTime} · {next.locationName}</p>
            {route ? <p className="mt-3 flex flex-wrap items-center gap-2 text-small"><span>{routeModeLabels[route.mode]} · {route.durationSeconds === null ? "时间待定" : `约 ${Math.ceil(route.durationSeconds / 60)} 分钟`}</span>{route.status === "verified" && <span>按原计划时间查的</span>}<span className={chip + (route.status === "verified" ? " bg-success-bg text-success" : " bg-info-bg text-info")}>{route.status === "verified" ? <><BadgeCheck className="size-3.5" aria-hidden="true" />已核对</> : <><Info className="size-3.5" aria-hidden="true" />估算</>}</span></p> : next?.type === "departure_transport" || next?.type === "return_transport" ? <p className="mt-3 text-small">这是跨城交通段，请按车次或航班时间提前前往站点。</p> : <p className="mt-3 text-small">这两站之间还没有路线，打开地图看看怎么走。</p>}
            {route && <p className="mt-1 text-caption text-ink-tertiary">按 {route.departureTime} 从上一站出发查的，没有按你现在的位置重查。</p>}
            <Link className={btnText + " mt-3"} href={`/trips/${tripId}?view=map#plan-views`}>看地图和路线</Link>
          </section>}
          <section aria-label="我在哪" className="rounded-xl border border-line-hairline bg-surface p-5 shadow-elev-1">
            <h2 className="text-title text-ink">我在哪</h2>
            <p className="mt-2 break-words text-small">{location?.source === "manual" ? `${location.label}（手动填的）` : location?.source === "geolocation" ? `已定位，误差约 ${Math.round(location.accuracy)} 米` : summary.estimatedLocation ? `按计划应该在${summary.estimatedLocation}附近` : "还不知道你在哪，可以手动填，也可以定位。"}</p>
            {location && <p className="mt-2 text-caption text-ink-tertiary">{formatMoment(location.recordedAt)} 记录{now !== null && now - Date.parse(location.recordedAt) > 300_000 ? "已经是 5 分钟前的位置了。" : ""}</p>}
            <div className="mt-3">
              <button type="button" className="app-primary-cta inline-flex min-h-(--control-h-lg) w-full items-center justify-center gap-2 px-5 text-label" aria-busy={locating} disabled={busy || needsRead || locating} onClick={() => void locate()}>{locating ? <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <LocateFixed className="size-4" aria-hidden="true" />}用当前定位</button>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">{location && <button type="button" className={btnText + " text-danger"} disabled={busy || needsRead} onClick={() => void save({ action: "clear_location" })}>清除记录</button>}</div>
            <details className="group mt-2">
              <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-2 text-small font-medium text-accent [&::-webkit-details-marker]:hidden">手动输入位置<ChevronDown aria-hidden="true" className="size-4 transition-transform group-open:rotate-180" /></summary>
              <div className="mt-2 grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
                <label className="block min-w-0 text-label text-ink">手动填位置<input value={manual} onChange={(event) => setManual(event.target.value)} maxLength={120} placeholder="例如：车站进站口或酒店大堂" className="field-control mt-2" /></label>
                <button type="button" className="btn-secondary self-end sm:h-(--input-h)" disabled={busy || needsRead || !manual.trim()} onClick={() => void save({ action: "manual_location", label: manual.trim() })}>保存</button>
              </div>
            </details>
            {geoMessage && <p role="status" className="mt-3 text-small text-ink-secondary">{geoMessage}</p>}
            <p className="mt-3 text-caption text-ink-tertiary">只记最近一次位置，不记录轨迹。</p>
          </section>
          {summary.status !== "ended" && <section aria-label="下一班车" className={`rounded-xl border p-5 ${urgency?.color === "red" || check?.status === "infeasible" ? "border-danger-line bg-danger-bg" : "border-line-hairline bg-surface shadow-elev-1"}`}>
            <h2 className="text-title text-ink">下一班车</h2>
            {getTripHardTimeConstraints(plan.requestSnapshot).map((constraint) => <p key={`${constraint.kind}-${constraint.time}`} data-testid="execution-hard-time" className="mt-3 text-small text-ink-secondary">{constraint.date} · {constraint.label}</p>)}
            {!redlines ? <p className="mt-3 text-small">出门时间还没算出来，先点「刷新」。</p> : !nextRedline ? <p className="mt-3 text-small">接下来没有要赶的车。</p> : <>
              <p className="mt-3 text-h3 font-semibold tabular-nums text-ink">最晚 {formatMoment(nextRedline.suggestedAt)} 出门</p>
              <p className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-small tabular-nums text-ink-secondary"><span>{urgency?.remainingSeconds === null ? "还算不出剩多久" : (urgency?.remainingSeconds ?? 0) <= 0 ? "该出门了" : `还有 ${formatCountdown(urgency!.remainingSeconds!)}`}</span><span className="text-caption text-ink-tertiary">{nextRedline.input.direction === "departure" ? "去程" : "返程"} · {nextRedline.precision === "verified" ? "已核对" : "估算"}</span></p>
              <p className="mt-2 text-small">{check?.status === "infeasible" ? "按现在的安排赶不上，看看车票，或调整后面的行程。" : check?.status === "insufficient_margin" ? "时间很紧，尽快出发。" : check?.status === "feasible" ? "按估算来得及，路上留意时间。" : "来不来得及还说不准。"}</p>
            </>}
            <Link className={btnText + " mt-3"} href={`/trips/${tripId}?view=map#plan-views`}>查看交通安排</Link>
          </section>}
        </div>
      </div>
      {state.items.length > 0 && <details className="group"><summary className="flex min-h-(--control-h-md) cursor-pointer list-none items-center gap-2 text-small font-medium text-ink-secondary hover:text-ink [&::-webkit-details-marker]:hidden">到达和完成记录<ChevronDown aria-hidden="true" className="size-4 transition-transform duration-(--dur-fast) group-open:rotate-180" /></summary><ul className="mt-3 divide-y divide-line-hairline text-small">{state.items.map((item) => <li key={item.eventId} className="py-3"><strong>{item.title}</strong><p className="tabular-nums">{item.arrivedAt ? `${formatMoment(item.arrivedAt)} 到达` : "没记到达"} · {item.completedAt ? `${formatMoment(item.completedAt)} 完成` : "未完成"}</p></li>)}</ul></details>}
      <footer className="space-y-3">
        <Link className="btn-secondary w-full" href={`/trips/${tripId}?view=timeline#plan-views`}>计划有变？调整剩余行程</Link>
      </footer>
    </>}
    <TripBottomNav tripId={tripId} />
  </>;
}
