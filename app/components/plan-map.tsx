"use client";
import { businessFetch } from "@/lib/business-fetch";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, BadgeCheck, CircleAlert, CircleDashed, Info, Loader2, Lock, MapPin, Route, Search, TriangleAlert } from "lucide-react";
import type { Place, SignedPlaceCandidate } from "@/lib/places";
import { buildPlanOverviewDays } from "@/lib/plan-overview";
import { numberPlanEvents } from "@/lib/map-link";
import { buildDailyRouteLinks, buildDailyRouteMarkers } from "@/lib/route-illustration";
import type { RouteMode } from "@/lib/routes";
import { cityRouteOriginIssue } from "@/lib/route-origin";
import { routeDayEvents, routeAdjacentPairs } from "@/lib/route-day";
import { buildAmapTransitLink } from "@/lib/transit-reference";
import { timelinePresentation } from "@/lib/timeline-presentation";
import type { PlanVersionClient } from "./plan-overview";
import { MapCanvas } from "./map-canvas";
import { ManualTransitForm } from "./manual-transit-form";
import { RouteSummary, routeModeLabels } from "./route-summary";
import { eventDestinationContext } from "@/lib/destination-context";
import { isAreaCandidate } from "@/lib/place-resolution";
import { formatDayDate } from "@/lib/trip-format";
import type { PlanEvent } from "@/lib/plan";

const panel = "rounded-xl border border-line-hairline bg-surface shadow-elev-1";
const field = "block h-(--input-h) w-full rounded-lg border border-line bg-surface px-3 text-body text-ink placeholder:text-ink-tertiary hover:border-line-strong focus-visible:border-accent disabled:bg-sunken disabled:text-ink-disabled";
const fieldMd = "block h-(--control-h-md) w-full rounded-lg border border-line bg-surface px-3 text-body text-ink placeholder:text-ink-tertiary hover:border-line-strong focus-visible:border-accent disabled:bg-sunken disabled:text-ink-disabled";
const btnText = "-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)";
const btnPrimary = "inline-flex h-(--control-h-md) items-center justify-center gap-2 rounded-lg bg-accent px-4 text-label text-accent-fg transition-colors duration-(--dur-fast) hover:bg-accent-hover active:bg-accent-active disabled:bg-sunken disabled:text-ink-disabled max-md:h-(--touch-min)";
const btnSecondary = "inline-flex h-(--control-h-md) items-center justify-center gap-2 rounded-lg border border-line bg-surface px-4 text-label text-ink transition-colors duration-(--dur-fast) hover:bg-hover active:bg-pressed disabled:text-ink-disabled max-md:h-(--touch-min)";
const btnGhost = "inline-flex h-(--control-h-sm) items-center gap-1.5 rounded-md px-3 text-label text-ink-secondary hover:bg-hover hover:text-ink active:bg-pressed";
const chip = "inline-flex h-(--chip-h) items-center gap-1 rounded-full px-2.5 text-caption font-medium";
const pinBadge = "grid h-(--chip-h) min-w-(--chip-h) shrink-0 place-items-center rounded-full border-2 border-surface bg-accent px-1 text-small font-semibold text-accent-fg tabular-nums shadow-elev-1 data-[status=source-resolved]:bg-warning-solid data-[status=ai-suggested]:border-dashed data-[status=ai-suggested]:border-accent data-[status=ai-suggested]:bg-surface data-[status=ai-suggested]:text-accent data-[status=unconfirmed]:border-dashed data-[status=unconfirmed]:border-ink-tertiary data-[status=unconfirmed]:bg-surface data-[status=unconfirmed]:text-ink-secondary";
const toneClass: Record<"info" | "warning" | "danger", string> = { info: "text-info", warning: "text-warning", danger: "text-danger" };

export type MapLinkTarget = "map" | "timeline" | "transport";

export function PlanMap({ tripId, plan, onSaved, selectedDayNumber, onDayChange, selectedEventId, onEventSelect }: {
  tripId: string;
  plan: PlanVersionClient;
  onSaved: (plan: PlanVersionClient) => void;
  selectedDayNumber: number;
  onDayChange: (day: number) => void;
  selectedEventId: string | null;
  onEventSelect: (eventId: string, target: MapLinkTarget, dayNumber: number) => void;
}) {
  const days = buildPlanOverviewDays(plan.events, plan.requestSnapshot);
  const day = days.some((item) => item.dayNumber === selectedDayNumber) ? selectedDayNumber : days[0]?.dayNumber ?? 1;
  const editor = useRef<HTMLElement>(null);
  const cityInput = useRef<HTMLInputElement>(null);
  const locationTrigger = useRef<HTMLButtonElement>(null);
  const [cityFilter, setCityFilter] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [city, setCity] = useState(plan.requestSnapshot.destination ?? "");
  const [keywords, setKeywords] = useState("");
  const [candidates, setCandidates] = useState<SignedPlaceCandidate[]>([]);
  const [selectedToken, setSelectedToken] = useState("");
  const [precision, setPrecision] = useState<Place["precision"]>("poi");
  const [busy, setBusy] = useState(false);
  const [routeBusyKey, setRouteBusyKey] = useState<string | null>(null);
  const [routeModes, setRouteModes] = useState<Record<string, RouteMode>>({});
  const [routeDepartures, setRouteDepartures] = useState<Record<string, string>>({});
  const [routeFeedback, setRouteFeedback] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ role: "status" | "alert"; text: string } | null>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const events = useMemo(() => numberPlanEvents(routeDayEvents(plan.events, plan.events.find((event) => event.dayNumber === day)?.date ?? "")), [plan.events, day]);
  const dayPlaces = (plan.places ?? []).filter((place) => events.some((item) => item.event.placeId === place.id));
  const allMarkers = useMemo(() => buildDailyRouteMarkers(events.map((item) => item.event), plan.places ?? [], plan.requestSnapshot.destination), [events, plan.places, plan.requestSnapshot.destination]);
  const cities = [...new Set(allMarkers.map((place) => place.city).filter(Boolean))].filter((city) => city !== "行程示意");
  const filter = cities.includes(cityFilter) ? cityFilter : "";
  const markers = useMemo(() => allMarkers.filter((marker) => !filter || marker.city === filter), [allMarkers, filter]);
  const mapRoutes = useMemo(() => buildDailyRouteLinks(events.map((item) => item.event), markers, (plan.routeLegs ?? []).filter((route) => {
    if (cityRouteOriginIssue(plan.events.find((event) => event.id === route.fromEventId))) return false;
    const key = `${route.fromEventId}->${route.toEventId}`;
    return (!routeModes[key] || routeModes[key] === route.mode) && (!routeDepartures[key] || routeDepartures[key] === route.departureTime);
  })), [plan.routeLegs, plan.events, routeModes, routeDepartures, markers, events]);
  const routePairs = routeAdjacentPairs(plan.events).filter(pair => pair.date === events[0]?.event.date).flatMap(pair => {
    const from = events.find(item => item.event.id === pair.from.id), to = events.find(item => item.event.id === pair.to.id);
    return from && to ? [{ from, to, key: pair.from.id + "->" + pair.to.id }] : [];
  });
  const editing = events.find((item) => item.event.id === editingId)?.event;
  const selected = candidates.find((candidate) => candidate.selectionToken === selectedToken);
  const areaOnly = selected && isAreaCandidate(selected);
  const resetSearch = () => { controller.current?.abort(); setCandidates([]); setSelectedToken(""); setFeedback(null); setBusy(false); };
  const selectEvent = useCallback((eventId: string) => {
    const event = plan.events.find((item) => item.id === eventId);
    if (event) onEventSelect(eventId, "timeline", event.dayNumber);
  }, [onEventSelect, plan.events]);

  const search = async () => {
    if (!editing) return;
    const active = new AbortController(); controller.current?.abort(); controller.current = active;
    setBusy(true); setCandidates([]); setSelectedToken(""); setFeedback({ role: "status", text: "正在搜索地点…" });
    try {
      const response = await businessFetch(`/api/trips/${tripId}/plans/${plan.versionNumber}/places`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expectedEditRevision: plan.editRevision ?? 0, eventId: editing.id, city, keywords }), signal: active.signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "没能搜索地点，原来的安排没有变。");
      if (active.signal.aborted) return;
      setCandidates(data.candidates); setFeedback({ role: "status", text: data.candidates.length ? "选一个最接近的，同名的多，看清城市和地址。" : "没找到这个地方。换个更具体的名字或附近的地标试试，原来的安排不受影响。" });
    } catch (error) { if (!active.signal.aborted) setFeedback({ role: "alert", text: error instanceof Error ? error.message : "没能搜索地点，原来的安排没有变。" }); }
    finally { if (!active.signal.aborted) setBusy(false); }
  };
  const save = async (remove = false) => {
    if (!editing) return;
    const active = new AbortController(); controller.current = active; setBusy(true); setSaving(true);
    try {
      const response = await businessFetch(`/api/trips/${tripId}/plans/${plan.versionNumber}/places`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expectedEditRevision: plan.editRevision ?? 0, eventId: editing.id, selectionToken: remove ? null : selectedToken, precision: areaOnly ? "area_reference" : precision }), signal: active.signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "没能保存地点，原来的安排没有变。");
      if (!active.signal.aborted) {
        setEditingId(null);
        setSaving(false);
        resetSearch();
        onSaved(data.plan);
        requestAnimationFrame(() => {
          locationTrigger.current = document.querySelector<HTMLButtonElement>(`button[aria-label="${CSS.escape(`定位：${editing.title}`)}"]`);
          locationTrigger.current!.focus();
        });
      }
    } catch (error) { if (!active.signal.aborted) setFeedback({ role: "alert", text: error instanceof Error ? error.message : "没能保存地点，原来的安排没有变。" }); }
    finally { if (!active.signal.aborted) { setBusy(false); setSaving(false); } }
  };
  const queryRoute = async (fromId: string, toId: string, mode: RouteMode, departureTime: string) => {
    if (!plan.isCurrent || mode === "public_transit") return;
    const key = `${fromId}->${toId}`;
    setRouteBusyKey(key);
    try {
      const response = await businessFetch(`/api/trips/${tripId}/plans/${plan.versionNumber}/routes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedEditRevision: plan.editRevision ?? 0,
          fromEventId: fromId,
          toEventId: toId,
          mode,
          departureTime,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "没能查到这段路线，原来的安排没有变。");
      setRouteFeedback((current) => ({ ...current, [key]: "" }));
      setRouteModes((current) => Object.fromEntries(Object.entries(current).filter(([routeKey]) => routeKey !== key)));
      setRouteDepartures((current) => Object.fromEntries(Object.entries(current).filter(([routeKey]) => routeKey !== key)));
      onSaved(data.plan);
    } catch (error) {
      setRouteFeedback((current) => ({
        ...current,
        [key]: error instanceof Error ? error.message : "没能查到这段路线，原来的安排没有变。",
      }));
    } finally {
      setRouteBusyKey(null);
    }
  };
  const hasCarryOver = events.some((item) => item.visitLabel === "宿");
  const openLocationEditor = (event: PlanEvent & { routeCarryOver?: boolean }, trigger: HTMLButtonElement) => {
    locationTrigger.current = trigger;
    const place = plan.places?.find((item) => item.id === event.placeId);
    const context = eventDestinationContext({ ...plan, places: plan.places ?? [] }, event);
    resetSearch(); setEditingId(event.id); setCity(context.city ?? ""); setKeywords(place ? place.name : context.targetName); setPrecision(place ? place.precision : (event.type === "accommodation" ? "area_reference" : "poi"));
    requestAnimationFrame(() => {
      editor.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest" });
      cityInput.current!.focus({ preventScroll: true });
    });
  };
  return <section className="grid gap-(--space-6)" aria-label="地图定位">
    <header className="flex flex-wrap items-center justify-between gap-x-(--space-6) gap-y-(--space-3)">
      <h3 className="flex items-center gap-(--space-2) font-serif text-h3 text-ink"><MapPin aria-hidden="true" className="size-(--icon-md) text-accent" />行程地点</h3>
      <div className="flex flex-wrap items-center gap-(--space-2)">
        <label><span className="sr-only">地图日期</span><select data-review="map-days" aria-label="地图日期" value={day} onChange={(event) => { resetSearch(); setEditingId(null); setCityFilter(""); onDayChange(Number(event.target.value)); }} className={`${fieldMd} w-56`}>{days.map((item) => <option key={item.dayNumber} value={item.dayNumber}>第 {item.dayNumber} 天 · {formatDayDate(item.date)}</option>)}</select></label>
        <label><span className="sr-only">地图范围</span><select aria-label="地图范围" value={filter} onChange={(event) => setCityFilter(event.target.value)} className={`${fieldMd} w-44`}><option value="">当天全部地点</option>{cities.map((item) => <option key={item} value={item}>只看{item}</option>)}</select></label>
      </div>
    </header>
    {!plan.isCurrent && <p className="flex items-center gap-(--space-2) rounded-lg bg-sunken px-(--space-4) py-(--space-3) text-small text-ink-secondary"><Lock aria-hidden="true" className="size-(--icon-sm)" />这是旧版本，只能查看。</p>}
    <div className="grid gap-(--space-8)">
    <div className="grid min-w-0 items-start gap-(--space-6) lg:grid-cols-[minmax(0,1fr)_var(--w-aside)]">
    <div className="min-w-0 lg:sticky lg:top-(--space-6) lg:flex lg:h-[min(calc(100dvh-2*var(--space-6)),var(--map-h-lg))] lg:flex-col">
    <MapCanvas fill className="lg:min-h-0 lg:flex-1" markers={markers} routes={mapRoutes} focusEventId={selectedEventId} onEventSelect={selectEvent} empty={<p className="grid justify-items-center gap-(--space-2) px-(--space-6) text-center text-small text-ink-secondary"><MapPin aria-hidden className="size-(--icon-lg) text-ink-disabled" />这天还没有要去的地方。</p>} />
    <div className="mt-(--space-2) flex flex-wrap items-center gap-x-(--space-4) gap-y-(--space-1) text-caption text-ink-tertiary">
      <ul aria-label="图例" className="flex flex-wrap gap-x-(--space-4) gap-y-(--space-1)">
        <li className="inline-flex items-center gap-(--space-1)"><span aria-hidden="true" className="size-2 rounded-full bg-accent" />已确认</li>
        <li className="inline-flex items-center gap-(--space-1)"><span aria-hidden="true" className="size-2 rounded-full border border-dashed border-accent" />建议位置</li>
        <li className="inline-flex items-center gap-(--space-1)"><span aria-hidden="true" className="w-4 border-t-2 border-dashed border-cat-other" />示意路线</li>
        {hasCarryOver && <li>宿：前一晚的住处</li>}
      </ul>
      <Link href="/settings#map-settings" className="btn-ghost ml-auto">地图服务设置</Link>
    </div>
    {dayPlaces.length === 0 && <p className="mt-(--space-1) text-small text-ink-secondary">这天的地点还没确认，先按建议位置画出路线。</p>}
    </div>
    <div className="grid min-w-0 gap-(--space-4)">
    {editing ? <section ref={editor} aria-labelledby="place-editor-title" className={`${panel} grid gap-(--space-4) p-(--space-5)`}>
      <h4 id="place-editor-title" className="text-title text-ink">给「{editing.title}」定位</h4>
      <form className="grid gap-(--space-3)" onSubmit={(event) => { event.preventDefault(); void search(); }}>
        <label className="grid gap-(--space-2) text-label text-ink">城市<input ref={cityInput} required value={city} maxLength={100} disabled={busy} className={field} onChange={(event) => { setCity(event.target.value); setCandidates([]); setSelectedToken(""); }} /></label>
        <label className="grid gap-(--space-2) text-label text-ink">地点名称或公共地标<input required value={keywords} maxLength={120} disabled={busy} className={field} aria-describedby="place-hint" onChange={(event) => { setKeywords(event.target.value); setCandidates([]); setSelectedToken(""); }} /><span id="place-hint" className="text-caption text-ink-tertiary">同名的地方多，写全称，比如「深圳北站」。不要填私人住址。</span></label>
        <button type="submit" disabled={busy} className={`${btnSecondary} justify-self-start`}><Search aria-hidden className="size-(--icon-sm)" />{busy && !saving ? "正在搜索…" : "搜索"}</button>
      </form>
      {feedback && <p role={feedback.role} className={feedback.role === "alert" ? "flex items-start gap-(--space-2) rounded-lg border border-danger-line bg-danger-bg px-(--space-3) py-(--space-2) text-small text-danger" : "text-small text-ink-secondary"}>{feedback.text}</p>}
      <fieldset className="grid gap-(--space-2)"><legend className="sr-only">搜索结果</legend>{candidates.map((candidate) => <label key={candidate.poiId} className="flex cursor-pointer items-start gap-(--space-3) rounded-lg border border-line-hairline p-(--space-3) hover:bg-hover has-[:checked]:border-accent has-[:checked]:bg-accent-soft"><input type="radio" name="place-candidate" className="mt-0.5 size-4 shrink-0 accent-accent" checked={selectedToken === candidate.selectionToken} onChange={() => setSelectedToken(candidate.selectionToken)} disabled={busy} /><span className="min-w-0 break-words text-small"><strong className="block font-medium text-ink">{candidate.name} · {candidate.city}</strong>{candidate.address}<span className="block text-caption text-ink-tertiary">{candidate.category}</span></span></label>)}</fieldset>
      {selected ? <label className="grid gap-(--space-2) text-label text-ink">精确程度<select value={areaOnly ? "area_reference" : precision} disabled={busy || Boolean(areaOnly)} onChange={(event) => setPrecision(event.target.value as Place["precision"])} className={field}><option value="poi">就是这个地方</option><option value="area_reference">大概在这一带</option></select></label> : null}
      <footer className="flex flex-wrap items-center justify-end gap-(--space-2) border-t border-line-hairline pt-(--space-4)">
        {busy && !saving && <button type="button" className={btnGhost} onClick={() => { resetSearch(); setFeedback({ role: "status", text: "已停止搜索。" }); }}>停止搜索</button>}
        {editing.placeId && <button type="button" disabled={busy} className={btnSecondary} onClick={() => void save(true)}>先不定地点</button>}
        <button type="button" disabled={busy} className={btnGhost} onClick={() => { resetSearch(); setEditingId(null); }}>取消</button>
        {!selected && !busy && <span className="text-caption text-ink-tertiary">先选一个搜索结果</span>}
        <button type="button" disabled={busy || !selected} className={btnPrimary} onClick={() => void save()}>{saving ? "正在保存…" : "保存地点"}</button>
      </footer>
    </section> : null}
    <div className={`${panel} min-w-0 divide-y divide-line-hairline`}>
    {(plan.tickets ?? []).some((ticket) => ticket.status === "active" && ticket.confirmedAt) ? <section aria-label="城际交通" className="px-(--space-5) pt-(--space-5)">
      <h4 className="text-title text-ink">城际交通</h4>
      <ul className="mt-(--space-2) divide-y divide-line-hairline">{(plan.tickets ?? []).filter((ticket) => ticket.status === "active" && ticket.confirmedAt).map((ticket) => <li key={ticket.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-(--space-3) py-(--space-3)"><p className="min-w-0 text-small text-ink"><span className="block text-caption text-ink-tertiary">{ticket.direction === "departure" ? "去程" : "返程"} · {ticket.serviceNumber || "车次未填"}</span>{ticket.fromName || "出发站未填"}{ticket.fromDetail ? ` ${ticket.fromDetail}` : ""} → {ticket.toName || "到达站未填"}{ticket.toDetail ? ` ${ticket.toDetail}` : ""}</p><button type="button" className="btn-ghost" onClick={() => onEventSelect(ticket.eventId, "transport", plan.events.find((event) => event.id === ticket.eventId)?.dayNumber ?? day)}>看车票</button></li>)}</ul>
    </section> : null}
    <section aria-label="当天路线" className="px-(--space-5) pb-(--space-2) pt-(--space-5)">
      <h4 className="flex items-center gap-(--space-2) text-title text-ink"><Route aria-hidden="true" className="size-(--icon-sm) text-accent" />当天路线</h4>
      <div className="mt-(--space-2) divide-y divide-line-hairline">
        {routePairs.length === 0 ? <p className="rounded-lg bg-sunken px-(--space-4) py-(--space-6) text-center text-small text-ink-secondary">确认两个以上地点后，就能查这天的路线。</p> : null}
        {routePairs.map(({ from, to, key }) => {
          const route = (plan.routeLegs ?? []).find((item) => item.fromEventId === from.event.id && item.toEventId === to.event.id);
          const originIssue = cityRouteOriginIssue(from.event);
          if (originIssue) return <article key={key} className="grid gap-(--space-3) py-(--space-4)">
            <h5 className="text-small font-medium text-ink">{from.visitLabel}{from.event.title} → {to.visitLabel}{to.event.title}</h5>
            <p className="text-caption text-danger">{originIssue}</p>
            {route ? <p className="text-small text-ink-secondary">原来的起点不对，这段路的耗时和到达时间不再作数。{!plan.isCurrent ? "费用按当时的记录保留。" : "没确认的路费要重新核对，已确认或已付的不变。"}</p> : null}
            <button type="button" className="btn-ghost justify-self-start" onClick={() => onEventSelect(from.event.id, "transport", from.event.dayNumber)}>去补到站后的接驳</button>
          </article>;
          const mode = routeModes[key] ?? route?.mode ?? "walking";
          const date = from.event.date;
          const sameDayConnection = (!from.event.endDate || from.event.endDate === date) && to.event.date === date;
          const departureTime = routeDepartures[key] ?? (route?.manualReference?.requiresReconfirmation ? from.event.endTime : route?.departureTime) ?? from.event.endTime;
          const busyRoute = routeBusyKey === key;
          const selectionChanged = Boolean(route && (route.mode !== mode || route.departureTime !== departureTime || route.date !== date));
          const fromPlace = plan.places?.find((place) => place.id === from.event.placeId);
          const toPlace = plan.places?.find((place) => place.id === to.event.placeId);
          const placesReady = Boolean(fromPlace && toPlace && fromPlace.precision === "poi" && toPlace.precision === "poi");
          const missingPlaceEvent = !fromPlace || fromPlace.precision !== "poi" ? from.event : to.event;
          const touchedTime = routeDepartures[key] !== undefined;
          const hint = !sameDayConnection ? { tone: "info" as const, Icon: Info, text: "这两项不在同一天，只能查同一天里的路线。", action: null }
            : touchedTime && (!departureTime || departureTime < from.event.endTime) ? { tone: "danger" as const, Icon: TriangleAlert, text: `出发时间不能早于上一项结束的 ${from.event.endTime}。`, action: null }
            : !placesReady && mode !== "public_transit" ? { tone: "warning" as const, Icon: CircleAlert, text: "起点或终点还没定到具体位置，先去定位再查路线。", action: <button type="button" className="btn-ghost" onClick={(event) => openLocationEditor(missingPlaceEvent, event.currentTarget)}>去定位</button> }
            : selectionChanged ? { tone: "info" as const, Icon: Info, text: "交通方式或出发时间改了，下面还是原来的路线，点「查路线」更新。", action: null } : null;
          const externalLink = fromPlace && toPlace ? buildAmapTransitLink(fromPlace, toPlace) : null;
          return <article key={key} className="grid gap-(--space-3) py-(--space-4)">
            <h5 className="text-small font-medium text-ink">{from.visitLabel}{from.event.title} → {to.visitLabel}{to.event.title}</h5>
            <form className="grid grid-cols-[minmax(0,1fr)_7rem] items-end gap-(--space-2)" onSubmit={(event) => { event.preventDefault(); void queryRoute(from.event.id, to.event.id, mode, departureTime); }}>
              <label className="grid gap-(--space-1) text-caption text-ink-tertiary">交通方式<select data-review="route-mode" value={mode} disabled={busyRoute || !plan.isCurrent} className={fieldMd} onChange={(event) => { setRouteModes((current) => ({ ...current, [key]: event.target.value as RouteMode })); setRouteFeedback((current) => ({ ...current, [key]: "" })); }}>
                {(Object.keys(routeModeLabels) as RouteMode[]).map((item) => <option key={item} value={item}>{routeModeLabels[item]}</option>)}
              </select></label>
              <label className="grid gap-(--space-1) text-caption text-ink-tertiary">出发时间<input required type="time" value={departureTime} min={from.event.endTime} disabled={busyRoute || !plan.isCurrent} className={`${fieldMd} tabular-nums`} onChange={(event) => { setRouteDepartures((current) => ({ ...current, [key]: event.target.value })); setRouteFeedback((current) => ({ ...current, [key]: "" })); }} /></label>
              {mode !== "public_transit" && placesReady && <button type="submit" aria-busy={busyRoute} disabled={busyRoute || !plan.isCurrent || !sameDayConnection} className="btn-secondary col-span-2 justify-self-end">{busyRoute ? <><Loader2 aria-hidden="true" className="size-(--icon-sm) animate-spin motion-reduce:animate-none" />正在查路线…</> : "查路线"}</button>}
            </form>
            {hint && <p role="status" className={`flex items-start gap-(--space-1) text-caption ${toneClass[hint.tone]}`}><hint.Icon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />{hint.text}{hint.action}</p>}
            {mode === "public_transit" ? <div className="grid gap-(--space-2) rounded-lg bg-sunken p-(--space-3) text-small text-ink-secondary">
              <p className="font-medium">公交和地铁要在高德地图里查，查好后记在下面。</p>
              {externalLink ? <a href={externalLink} target="_blank" rel="noopener noreferrer" className="btn-secondary justify-self-start">去高德查公交<ArrowUpRight aria-hidden="true" className="size-(--icon-sm)" /></a> : null}
              <p>打开后选 {formatDayDate(date)} {departureTime} 出发，高德不会自动带上时间。</p>
            </div> : null}
            {route ? <RouteSummary route={route} selectionChanged={selectionChanged} /> : null}
            {mode === "public_transit" ? <ManualTransitForm key={`${plan.id}/${key}/${date}`} tripId={tripId} plan={plan} fromEventId={from.event.id} toEventId={to.event.id} date={date} departureTime={departureTime} route={route} disabled={!plan.isCurrent || busyRoute || !sameDayConnection || !departureTime || departureTime < from.event.endTime} onSaved={onSaved} /> : null}
            {routeFeedback[key] ? <p className="text-caption text-danger" role="alert">{routeFeedback[key]}</p> : null}
          </article>;
        })}
      </div>
    </section>
    </div>
    </div>
    </div>
    <section aria-labelledby="day-places-title" className={`${panel} px-(--space-5) pb-(--space-2) pt-(--space-5)`}>
    <h4 id="day-places-title" className="text-title text-ink">当天地点</h4>
    <ul aria-label="当日活动地点" className="mt-(--space-2) grid gap-x-(--space-8) lg:grid-cols-2">
      {events.map(({ event, visitLabel, visitNumber }) => {
        const place = plan.places?.find((item) => item.id === event.placeId);
        const presentation = timelinePresentation(event);
        const category = presentation.category === "preparation" ? "prep" : presentation.category;
        const status = !place ? "ai-suggested" : place.confirmation === "user_confirmed" ? "user-confirmed" : "source-resolved";
        const statusKind = !place || place.precision === "area_reference" ? "neutral" : place.confirmation === "source_resolved" ? "warning" : "success";
        const statusLabel = !place ? "建议位置" : place.precision === "area_reference" ? "大致区域，不是订好的酒店" : place.confirmation === "source_resolved" ? "找到了地址，入口还要确认" : "已确认";
        const StatusIcon = statusKind === "success" ? BadgeCheck : statusKind === "warning" ? CircleAlert : CircleDashed;
        const statusTone = statusKind === "success" ? "bg-success-bg text-success" : statusKind === "warning" ? "bg-warning-bg text-warning" : "bg-sunken text-ink-secondary";
        const lockHint = event.ticketManaged ? "这个地点跟着车票走，要改请到「门到门交通」里改车票。" : event.locked || event.status === "confirmed" ? "这一项已锁定或已确认，先在日程里解锁再定位。" : null;
        return <li key={event.id} className="-mx-(--space-2) grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-(--space-3) gap-y-(--space-1) rounded-lg border-t border-line-hairline px-(--space-2) py-(--space-4) data-[selected=true]:bg-selected" data-category={category} data-selected={selectedEventId === event.id}>
          <span aria-hidden data-status={status} className={`${pinBadge} ${place && place.precision === "area_reference" ? "rounded-md" : ""}`}>{visitLabel === "宿" ? "宿" : visitNumber}</span>
          <div className="grid min-w-0 gap-(--space-1)">
            <p className="text-caption text-ink-tertiary tabular-nums">{event.ticketTimingPending ? "车票时间未填或有冲突" : `${event.startTime}–${event.endTime}`}</p>
            <h5 className="text-body font-medium text-ink">{event.title}</h5>
            <p className="break-words text-small text-ink-secondary">{place ? `${place.name} · ${place.city}` : event.locationName ?? "还没定地点"}</p>
            <span className={`${chip} ${statusTone}`}><StatusIcon aria-hidden className="size-3.5" />{statusLabel}</span>
            {lockHint && <p className="text-caption text-ink-tertiary">{lockHint}</p>}
          </div>
          <div className="flex flex-col items-end gap-(--space-1)">
            <button type="button" aria-label={`查看日程：${visitLabel}${event.title}`} className={btnText} onClick={() => onEventSelect(event.id, "timeline", event.dayNumber)}>查看日程</button>
            <button type="button" disabled={!plan.isCurrent || busy || event.locked || event.status === "confirmed"} aria-label={`定位：${event.title}`} className={btnText} onClick={(clickEvent) => openLocationEditor(event, clickEvent.currentTarget)}>定位</button>
          </div>
        </li>;
      })}
    </ul>
    </section>
    </div>
  </section>;
}
