"use client";
import { businessFetch } from "@/lib/business-fetch";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, CalendarClock, CircleAlert, Info, Loader2, Lock, MapPin, Route, Search, TriangleAlert } from "lucide-react";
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
import timelineStyles from "./plan-timeline.module.css";
import { eventDestinationContext } from "@/lib/destination-context";
import { isAreaCandidate } from "@/lib/place-resolution";
import { formatDayDate } from "@/lib/trip-format";
import type { PlanEvent } from "@/lib/plan";

const inputStyle = "mt-1 min-h-12 min-w-0 w-full rounded-md border border-sand bg-white px-3 py-2 text-base text-charcoal";
const actionStyle = "min-h-12 min-w-0 rounded-md border border-sage px-4 py-2 text-sm font-semibold text-sage disabled:opacity-50";
const panel = "rounded-xl border border-line-hairline bg-surface shadow-elev-1";
const fieldMd = "block h-(--control-h-md) w-full rounded-lg border border-line bg-surface px-3 text-body text-ink placeholder:text-ink-tertiary hover:border-line-strong focus-visible:border-accent disabled:bg-sunken disabled:text-ink-disabled";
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
  const [feedback, setFeedback] = useState("");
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
  const resetSearch = () => { controller.current?.abort(); setCandidates([]); setSelectedToken(""); setFeedback(""); setBusy(false); };
  const selectEvent = useCallback((eventId: string) => {
    const event = plan.events.find((item) => item.id === eventId);
    if (event) onEventSelect(eventId, "timeline", event.dayNumber);
  }, [onEventSelect, plan.events]);

  const search = async () => {
    if (!editing) return;
    const active = new AbortController(); controller.current?.abort(); controller.current = active;
    setBusy(true); setCandidates([]); setSelectedToken(""); setFeedback("正在搜索地点…");
    try {
      const response = await businessFetch(`/api/trips/${tripId}/plans/${plan.versionNumber}/places`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expectedEditRevision: plan.editRevision ?? 0, eventId: editing.id, city, keywords }), signal: active.signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "地点搜索失败。");
      if (active.signal.aborted) return;
      setCandidates(data.candidates); setFeedback(data.candidates.length ? "请核对城市、名称与完整地址，再选择地点。" : "没有找到地点。可换用更具体的名称或公共地标；此安排仍保留待确认位置。");
    } catch (error) { if (!active.signal.aborted) setFeedback(error instanceof Error ? error.message : "地点搜索失败，原行程已保留。"); }
    finally { if (!active.signal.aborted) setBusy(false); }
  };
  const save = async (remove = false) => {
    if (!editing) return;
    const active = new AbortController(); controller.current = active; setBusy(true); setSaving(true);
    try {
      const response = await businessFetch(`/api/trips/${tripId}/plans/${plan.versionNumber}/places`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expectedEditRevision: plan.editRevision ?? 0, eventId: editing.id, selectionToken: remove ? null : selectedToken, precision: areaOnly ? "area_reference" : precision }), signal: active.signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "保存地点失败。");
      if (!active.signal.aborted) {
        setEditingId(null);
        resetSearch();
        onSaved(data.plan);
      }
    } catch (error) { if (!active.signal.aborted) setFeedback(error instanceof Error ? error.message : "保存失败，原计划已保留。"); }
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
  const openLocationEditor = (event: PlanEvent & { routeCarryOver?: boolean }) => {
    const place = plan.places?.find((item) => item.id === event.placeId);
    const context = eventDestinationContext({ ...plan, places: plan.places ?? [] }, event);
    resetSearch(); setEditingId(event.id); setCity(context.city ?? ""); setKeywords(place ? place.name : context.targetName); setPrecision(place ? place.precision : (event.type === "accommodation" ? "area_reference" : "poi"));
    requestAnimationFrame(() => editor.current?.scrollIntoView({ behavior: "smooth", block: "center" }));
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
    <MapCanvas fill className="lg:min-h-0 lg:flex-1" markers={markers} routes={mapRoutes} focusEventId={selectedEventId} onEventSelect={selectEvent} />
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
            : !placesReady && mode !== "public_transit" ? { tone: "warning" as const, Icon: CircleAlert, text: "起点或终点还没定到具体位置，先去定位再查路线。", action: <button type="button" className="btn-ghost" onClick={() => openLocationEditor(missingPlaceEvent)}>去定位</button> }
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
    <div className="min-w-0 space-y-5">
    <ul aria-label="当日活动地点" className="grid min-w-0 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {events.map(({ event, visitLabel }) => {
        const place = plan.places?.find((item) => item.id === event.placeId);
        const presentation = timelinePresentation(event);
        const category = presentation.category === "preparation" ? "prep" : presentation.category;
        return <li key={event.id} className={`${timelineStyles.eventCard} min-w-0 p-4`} data-category={category} data-selected={selectedEventId === event.id}>
          <p className="flex items-center gap-2 text-sm text-graphite"><span aria-hidden="true" className={timelineStyles.visitBadge} data-category={category}>{visitLabel}</span>{event.ticketTimingPending ? "票面时刻待补 / 冲突" : `${event.startTime}–${event.endTime}`}</p>
          <h4 className="mt-1 font-semibold text-charcoal">{event.title}</h4>
          <p className="mt-1 break-words text-sm leading-6 text-charcoal">{place?.name ?? event.locationName ?? "尚未指定地点"}</p>
          <p className="mt-1 text-sm text-sage">{place ? place.precision === "area_reference" ? "区域参考点 · 并非已订酒店" : place.confirmation === "source_resolved" ? "来源已解析 · 具体入口待核对" : "用户已确认地点" : "建议位置 · 已纳入每日动线"}</p>
          {place ? <><p className="mt-1 break-words text-sm leading-6 text-graphite">{place.city} · {place.address}</p><p className="mt-1 text-xs leading-5 text-graphite">{place.source} · {place.coordinateSystem} · 查询于 {new Date(place.retrievedAt).toLocaleDateString("zh-CN")}</p></> : null}
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className={`${actionStyle} inline-flex items-center gap-2`} aria-label={`查看日程：${visitLabel}${event.title}`} title={`查看日程：${visitLabel}${event.title}`} onClick={() => onEventSelect(event.id, "timeline", event.dayNumber)}><CalendarClock className="size-4" />查看日程</button>
            <button type="button" disabled={!plan.isCurrent || busy || event.locked || event.status === "confirmed"} className={`${actionStyle} inline-flex items-center gap-2`} aria-label={`定位：${event.title}`} onClick={() => openLocationEditor(event)}><MapPin className="size-4" />{place ? "修改地点" : "搜索并定位"}</button>
          </div>
          {event.ticketManaged ? <p className="mt-1 text-xs text-graphite">地点由有效票面约束，变更请到门到门交通管理票据。</p> : event.locked || event.status === "confirmed" ? <p className="mt-1 text-xs text-graphite">先在时间轴解除锁定或确认，再修改地点。</p> : null}
        </li>;
      })}
    </ul>
    {editing ? <section ref={editor} className="min-w-0 rounded-2xl border border-sage bg-sage-soft/40 p-4" aria-label={`定位 ${editing.title}`}>
      <h4 className="font-semibold text-charcoal">为“{editing.title}”确认地点</h4>
      <form className="mt-3 grid min-w-0 gap-3 sm:grid-cols-2" onSubmit={(event) => { event.preventDefault(); void search(); }}>
        <label className="min-w-0 text-sm font-medium">所在城市<input required value={city} maxLength={100} disabled={busy} className={inputStyle} onChange={(event) => { setCity(event.target.value); setCandidates([]); setSelectedToken(""); }} /></label>
        <label className="min-w-0 text-sm font-medium">地点名称或公共地标<input required value={keywords} maxLength={120} disabled={busy} className={inputStyle} onChange={(event) => { setKeywords(event.target.value); setCandidates([]); setSelectedToken(""); }} /></label>
        <button type="submit" disabled={busy} className={`${actionStyle} self-end bg-white sm:col-span-2`}><Search className="mr-1 inline size-4" />{busy ? "处理中…" : "搜索地点"}</button>
      </form>
      <p className="mt-3 text-sm leading-6 text-graphite" role="status">{feedback || "同名站点请核对完整名称与所在城市，例如深圳站和深圳北站。"}</p>
      <div className="mt-3 grid gap-3 lg:grid-cols-2">{candidates.map((candidate) => <label key={candidate.poiId} className="flex cursor-pointer items-start gap-3 rounded-md border border-sand bg-white p-3"><input type="radio" name="place-candidate" className="mt-1 size-5 shrink-0" checked={selectedToken === candidate.selectionToken} onChange={() => setSelectedToken(candidate.selectionToken)} disabled={busy} /><span className="min-w-0 break-words text-sm leading-6"><strong className="block">{candidate.name} · {candidate.city}</strong>{candidate.address}<span className="block text-xs text-graphite">{candidate.category} · {candidate.coordinateSystem}</span></span></label>)}</div>
      {selected ? <label className="mt-3 block text-sm">地点精度<select value={areaOnly ? "area_reference" : precision} disabled={busy || Boolean(areaOnly)} onChange={(event) => setPrecision(event.target.value as Place["precision"])} className={inputStyle}><option value="poi">准确地点（已核对具体站点／门店）</option><option value="area_reference">区域参考点（不是已订酒店）</option></select></label> : null}
      <div className="mt-4 flex flex-wrap gap-3"><button type="button" disabled={busy || !selected} onClick={() => void save()} className={`${actionStyle} bg-sage text-white`}>确认地点并保存新版本</button>
        {editing.placeId ? <button type="button" disabled={busy} onClick={() => void save(true)} className={actionStyle}>改为待确认位置</button> : null}
        <button type="button" disabled={busy} onClick={() => { resetSearch(); setEditingId(null); }} className={actionStyle}>保留原状并关闭</button>
        {busy && !saving ? <button type="button" onClick={() => { resetSearch(); setFeedback("已取消查询，原计划保持不变。"); }} className={actionStyle}>取消请求</button> : null}</div>
    </section> : null}
    </div>
    </div>
  </section>;
}
