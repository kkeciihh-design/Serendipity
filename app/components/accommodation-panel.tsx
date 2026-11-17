"use client";
import { businessFetch } from "@/lib/business-fetch";

import { useEffect, useId, useRef, useState } from "react";
import type { RefObject } from "react";
import { BedDouble, ChevronDown, CircleAlert, Lock, MapPin, MapPinOff } from "lucide-react";
import { formatMoneyRange } from "@/lib/budget";
import { formatDayDate } from "@/lib/trip-format";
import { sanitizeTravelerText } from "@/lib/content-sanitizer";
import { nightsBetween, type StayInput, type StayPreview, type StayRecommendations } from "@/lib/accommodations";
import type { SignedPlaceCandidate } from "@/lib/places";
import type { MapMarker } from "@/lib/map-link";
import type { PlanVersionClient } from "./plan-overview";
import { MapCanvas } from "./map-canvas";

function reveal(ref: RefObject<HTMLDivElement | null>) {
  const behavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
  ref.current?.scrollIntoView({ behavior, block: "start" });
  ref.current?.querySelector("h4")?.focus({ preventScroll: true });
}

function parseMoneyInput(value: string): number | null {
  if (!value.trim()) return null;
  if (!/^\d+(?:\.\d{1,2})?$/.test(value.trim()) || Number(value) > 20_000_000) throw new Error("金额须为非负数，最多两位小数。");
  const [yuan, cents = ""] = value.trim().split(".");
  return Number(yuan) * 100 + Number(cents.padEnd(2, "0"));
}
function formatDistance(meters: number) {
  if (meters < 150) return "就在附近";
  if (meters < 1000) return `约 ${Math.round(meters / 100) * 100} 米`;
  return `约 ${(meters / 1000).toFixed(1)} 公里`;
}
export function AccommodationPanel({ tripId, plan, onSaved, selectedEventId, selectedDayNumber, onEventChange }: {
  tripId: string;
  plan: PlanVersionClient;
  onSaved: (plan: PlanVersionClient) => void;
  selectedEventId?: string | null;
  selectedDayNumber?: number;
  onEventChange?: (eventId: string, dayNumber: number) => void;
}) {
  const stays = plan.events.filter((e) => e.type === "accommodation");
  const requestedEventId = (stays.find(stay => stay.id === selectedEventId) ?? stays.find(stay => stay.dayNumber === selectedDayNumber) ?? stays[0])?.id ?? "";
  const [eventId, setEventId] = useState(requestedEventId);
  const [visited, setVisited] = useState<string[]>(requestedEventId ? [requestedEventId] : []);
  useEffect(() => {
    setEventId(requestedEventId);
    setVisited(current => !requestedEventId || current.includes(requestedEventId) ? current : [...current, requestedEventId]);
  }, [requestedEventId]);
  function selectStay(id: string) {
    const stay = stays.find(item => item.id === id);
    if (!stay) return;
    setEventId(id);
    setVisited(current => current.includes(id) ? current : [...current, id]);
    onEventChange?.(id, stay.dayNumber);
  }
  if (!stays.length) return <p className="grid place-items-center gap-2 rounded-xl border border-dashed border-line bg-surface px-6 py-10 text-center text-body text-ink-secondary"><BedDouble aria-hidden="true" className="size-(--icon-lg) text-ink-tertiary" />这一版行程没有安排住宿。</p>;
  return <section className="grid gap-6" aria-label="住宿区域推荐"><div className="flex flex-wrap items-end justify-between gap-4"><div><h3 className="flex items-center gap-2 font-serif text-h3 text-ink"><BedDouble className="size-(--icon-md) text-accent" aria-hidden="true" />这趟旅行，住在哪里</h3><p className="mt-1 text-small text-ink-secondary max-w-measure">先比较住哪一片更顺路，再定酒店和入住时间。</p></div>{stays.length === 1 ? <p className="text-small text-ink-tertiary">{formatDayDate(stays[0].date)}，{stays[0].locationName}</p> : <label className="grid min-w-0 text-label text-ink-secondary sm:w-72">查看哪晚的住宿<select className="field-control mt-1" value={eventId} onChange={(e) => selectStay(e.target.value)}>{stays.map((s) => <option key={s.id} value={s.id}>{formatDayDate(s.date)}，{s.locationName}</option>)}</select></label>}</div>
    {stays.filter(stay => stay.id === eventId || visited.includes(stay.id)).map(stay => <div key={`${plan.id}:${plan.editRevision ?? 0}:${stay.id}`} hidden={stay.id !== eventId} data-testid="accommodation-stay-editor" data-event-id={stay.id}><StayEditor {...{ tripId, plan, eventId: stay.id, onSaved }} /></div>)}
  </section>;
}
function StayEditor({ tripId, plan, eventId, onSaved }: { tripId: string; plan: PlanVersionClient; eventId: string; onSaved: (plan: PlanVersionClient) => void }) {
  const fieldGroupId = useId();
  const asideTitleId = `${fieldGroupId}-basis`;
  const mapId = `${fieldGroupId}-map`;
  const previewTitleId = `${fieldGroupId}-preview`;
  const [data, setData] = useState<StayRecommendations | null>(null), [error, setError] = useState("");
  const [loadingVisible, setLoadingVisible] = useState(false);
  const [busy, setBusy] = useState<string | null>(null), [retry, setRetry] = useState(0), [showMap, setShowMap] = useState(false);
  const [areaId, setAreaId] = useState(""), [kind, setKind] = useState<"area" | "hotel">("area");
  const [checkIn, setCheckIn] = useState(""), [checkOut, setCheckOut] = useState(""), [rooms, setRooms] = useState("1");
  const [min, setMin] = useState(""), [max, setMax] = useState(""), [morning, setMorning] = useState("07:00");
  const [checkInFrom, setCheckInFrom] = useState(""), [checkOutBy, setCheckOutBy] = useState("");
  const [storage, setStorage] = useState<StayInput["luggageStorage"]>("unknown"), [note, setNote] = useState("");
  const [mode, setMode] = useState<StayInput["routeMode"]>("public_transit");
  const [keywords, setKeywords] = useState(""), [candidates, setCandidates] = useState<SignedPlaceCandidate[]>([]), [hotelToken, setHotelToken] = useState<string | null>(null);
  const [searchCity, setSearchCity] = useState("");
  const [searchMessage, setSearchMessage] = useState(""), [preview, setPreview] = useState<StayPreview | null>(null);
  const control = useRef<AbortController | null>(null), previewRef = useRef<HTMLDivElement | null>(null);
  const hotelSearchRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => { if (kind === "hotel") hotelSearchRef.current?.focus(); }, [kind]);
  const endpoint = `/api/trips/${tripId}/plans/${plan.versionNumber}`;
  useEffect(() => {
    const controller = new AbortController(); control.current = controller;
    setLoadingVisible(false); setError("");
    const delay = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--delay-loading"));
    const loadingTimer = setTimeout(() => setLoadingVisible(true), delay);
    businessFetch(`${endpoint}/accommodations?eventId=${encodeURIComponent(eventId)}`, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]) }).then(async (r) => {
      const payload = await r.json(); if (!r.ok) throw new Error(payload.error); if (controller.signal.aborted) return;
      const d: StayRecommendations = payload.recommendations; setData(d); setAreaId(d.existing?.areaId ?? d.areas[0].id); setKind(d.existing?.kind ?? "area");
      setCheckIn(d.checkIn); setCheckOut(d.checkOut); setRooms(String(d.roomCount)); setKeywords(d.existing?.kind === "hotel" ? d.eventName : ""); setSearchCity(d.destinationContext.city ?? "");
      setMin(d.price.minCents === null ? "" : String(d.price.minCents / 100)); setMax(d.price.maxCents === null ? "" : String(d.price.maxCents / 100));
      setMorning(d.existing?.morningDepartureTime ?? "07:00"); setCheckInFrom(d.existing?.checkInFrom ?? ""); setCheckOutBy(d.existing?.checkOutBy ?? ""); setStorage(d.existing?.luggageStorage ?? "unknown"); setNote(d.existing?.conditionNote ?? ""); setError("");
    }).catch((e) => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "没能读出这晚的住宿建议，行程没有改动。点「重新加载」再试一次。"); }).finally(() => clearTimeout(loadingTimer));
    return () => { clearTimeout(loadingTimer); controller.abort(); control.current?.abort(); };
  }, [endpoint, eventId, retry, plan.editRevision]);
  useEffect(() => { if (preview) reveal(previewRef); }, [preview]);
  async function request(body: Record<string, unknown>, path: string, task: string) {
    control.current?.abort(); const controller = new AbortController(); control.current = controller; setBusy(task); setError("");
    try {
      const r = await businessFetch(`${endpoint}/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, expectedEditRevision: plan.editRevision ?? 0 }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(task === "预览" ? 100_000 : 30_000)]) });
      const p = await r.json(); if (!r.ok) throw new Error(p.error ?? "请求失败，请重试。");
      if (!controller.signal.aborted) return p;
    } catch (e) { if (!controller.signal.aborted) setError(e instanceof Error && !/Timeout|abort/i.test(e.message) ? e.message : task === "保存" ? "保存未及时返回，请刷新核对当前版本。" : "请求超时，请重试。"); }
    finally { if (!controller.signal.aborted) setBusy(null); }
  }
  async function search() {
    setCandidates([]); setHotelToken(null); setSearchMessage("");
    const p = await request({ eventId, city: searchCity, keywords }, "places", "搜索");
    if (p) { setCandidates(p.candidates); setSearchMessage(p.candidates.length ? "请核对具体酒店、城市与完整地址。地图地点不代表酒店有房。" : "没有找到具体酒店资料，请换完整名称搜索；仍可先保存区域偏好。"); }
  }
  async function makePreview() {
    try {
      const stay: StayInput = { areaId, kind, hotelToken, routeMode: mode, checkIn, checkOut, roomCount: Number(rooms), minCents: parseMoneyInput(min), maxCents: parseMoneyInput(max), morningDepartureTime: morning,
        checkInFrom: checkInFrom || null, checkOutBy: checkOutBy || null, luggageStorage: storage, conditionNote: note, acknowledged: true };
      const p = await request({ action: "preview", eventId, stay }, "accommodations", "预览"); if (p) setPreview(p.preview);
    } catch (e) { setError(e instanceof Error ? e.message : "请核对入住资料。"); }
  }
  async function save() { if (!preview) return; const p = await request({ action: "apply", eventId, previewToken: preview.previewToken }, "accommodations", "保存"); if (p) onSaved(p.plan); }
  if (!data) return error ? <div className="grid gap-4"><p role="alert" className="rounded-lg border border-danger-line bg-danger-bg px-4 py-3 text-small text-danger">{error}</p><button type="button" className="btn-secondary justify-self-start" onClick={() => setRetry((n) => n + 1)}>重新加载</button></div> : <div className={`grid gap-4 ${loadingVisible ? "" : "opacity-0"}`}>
    <p role="status" data-review-loading className="text-small text-ink-secondary">正在比较住宿片区…</p>
    <div aria-hidden="true" className="h-20 rounded-xl bg-sunken animate-pulse motion-reduce:animate-none" />
    <div aria-hidden="true" className="grid gap-4 lg:grid-cols-3">{[0, 1, 2].map((index) => <div key={index} className="h-64 rounded-xl bg-sunken animate-pulse motion-reduce:animate-none" />)}</div>
    <div aria-hidden="true" className="grid gap-5 lg:grid-cols-12"><div className="h-72 rounded-xl bg-sunken animate-pulse motion-reduce:animate-none lg:col-span-5" /><div className="h-96 rounded-xl bg-sunken animate-pulse motion-reduce:animate-none lg:col-span-7" /></div>
  </div>;
  const disabled = !!busy || !!preview || data.protection.length > 0;
  const markers: MapMarker[] = data.areas.flatMap((a, i) => a.reference ? [{ ...a.reference, placeId: `area-${a.id}`, precision: "area_reference" as const, name: `${a.name}（大致位置）`.slice(0, 160), events: [{ id: a.id, visitNumber: i + 1, title: a.name.slice(0, 120), timeRange: "还没定酒店" }] }] : []);
  const totalNights = nightsBetween(checkIn, checkOut);
  const selectedArea = data.areas.find((area) => area.id === areaId) ?? data.areas[0];
  const stayNote = sanitizeTravelerText(plan.events.find((event) => event.id === eventId)?.note);
  const first = data.areas[0];
  const shared = data.areas.every((a) => a.price.minCents === first.price.minCents && a.price.maxCents === first.price.maxCents && a.price.source === first.price.source);
  const firstDistanceEstimated = first.distances.some((d) => d.estimated && d.meters !== null);
  const sharedDistance = data.areas.every((a) => a.distances.some((d) => d.estimated && d.meters !== null) === firstDistanceEstimated);
  return <div className="grid gap-6">
    <div className="flex flex-wrap items-start gap-3 rounded-xl border border-line bg-surface p-4">
      <span className={`inline-flex h-(--chip-h) items-center rounded-full px-2.5 text-label ${data.existing ? data.existing.kind === "hotel" ? "bg-success-bg text-success" : "bg-accent-soft text-accent" : "bg-warning-bg text-warning"}`}>{data.existing ? data.existing.kind === "hotel" ? "已定酒店" : "已选片区" : "还没定住哪"}</span>
      <div><p className="text-title font-semibold text-ink">{data.eventName}</p><p className="text-small text-ink-secondary">{data.conclusion}</p></div>
    </div>
    <div className="grid gap-4">
      {data.protection.map((p) => <p key={p} className="flex gap-2 rounded-lg border border-warning-line bg-warning-bg px-4 py-3 text-small text-warning"><Lock aria-hidden="true" className="size-(--icon-sm) shrink-0" />{p}</p>)}
      {preview ? <p className="text-caption text-ink-tertiary">先在下方确认或返回修改，再换片区</p> : null}
      <fieldset disabled={disabled} className="grid gap-4 lg:grid-cols-3 lg:grid-rows-[auto_auto_1fr_auto]">
        <legend className="mb-1 text-label font-semibold text-ink-secondary">{data.areas.length} 个片区可选</legend>
        {sharedDistance || shared ? <p className="text-caption text-ink-tertiary lg:col-span-3">{sharedDistance ? <span>{firstDistanceEstimated ? "距离按直线估算，部分地点用的是建议坐标。" : "距离按直线估算。"} </span> : null}{shared ? <span>每间每晚约 {formatMoneyRange(first.price.minCents, first.price.maxCents)} · {first.price.source}</span> : null}</p> : null}
        {data.areas.map((a, i) => <label key={a.id} className="grid min-w-0 cursor-pointer content-start gap-3 rounded-xl border border-line bg-surface p-5 shadow-elev-1 transition-colors duration-(--dur-fast) hover:border-line-strong has-[:checked]:border-accent has-[:checked]:bg-selected has-[:focus-visible]:shadow-ring-focus has-[:disabled]:cursor-not-allowed has-[:disabled]:hover:border-line has-[:disabled]:opacity-60 lg:row-span-4 lg:grid-rows-subgrid">
          <div className="flex items-center justify-between gap-2"><div className="flex flex-wrap items-center gap-2"><span className="text-eyebrow text-ink-tertiary">靠近{a.focus}</span>{i === 0 ? <span className="inline-flex h-6 items-center rounded-full bg-accent-soft px-2 text-caption text-accent">推荐先看</span> : null}</div><input type="radio" name={`area-${fieldGroupId}`} value={a.id} checked={areaId === a.id} onChange={() => setAreaId(a.id)} aria-label={`选择${a.name}`} className="size-4 shrink-0 accent-(--accent)" /></div>
          <div><h4 className="text-title font-semibold text-ink">{a.name}</h4><p className="text-small text-ink-secondary">{a.reasons[0]}</p></div>
          <div className="grid content-start gap-3">
            <dl className="grid gap-1.5 text-small">{a.distances.map((d) => <div key={d.label} className="flex items-baseline justify-between gap-3"><dt className="min-w-0 text-ink-secondary">{d.label}：{d.name}</dt><dd className="shrink-0 text-ink tabular-nums">{d.meters === null ? "暂未定位" : formatDistance(d.meters)}</dd></div>)}</dl>
            {!sharedDistance ? <p className="text-caption text-ink-tertiary">{a.distances.some((d) => d.estimated && d.meters !== null) ? "距离按直线估算，部分地点用的是建议坐标。" : "距离按直线估算。"}</p> : null}
            {!shared ? <div><p className="text-small font-semibold text-ink">每间每晚约 {formatMoneyRange(a.price.minCents, a.price.maxCents)}</p><p className="text-caption text-ink-tertiary">{a.price.source}</p></div> : null}
          </div>
          <div className="grid content-start gap-1.5">{a.conflicts.map((c) => <p key={c} className="flex gap-1.5 text-small text-danger"><CircleAlert aria-hidden="true" className="size-(--icon-sm) shrink-0" />{c}</p>)}</div>
        </label>)}
      </fieldset>
    </div>
    <div className="grid items-start gap-6 lg:grid-cols-12" data-testid="accommodation-workbench">
    <aside className="min-w-0 grid content-start gap-4 rounded-xl bg-sunken p-5 lg:col-span-5" aria-labelledby={asideTitleId}>
      <h4 id={asideTitleId} className="text-title font-semibold text-ink">为什么推荐这一片</h4>
      {stayNote && <p className="text-small text-ink-secondary">{stayNote}</p>}
      {selectedArea.reasons.length > 1 ? <div><p className="text-small font-semibold text-ink">选这片的理由</p><ul className="grid list-disc gap-1.5 pl-5 text-small text-ink-secondary">{selectedArea.reasons.slice(1).map((reason) => <li key={reason}>{reason}</li>)}</ul></div> : null}
      <details className="group"><summary className="inline-flex cursor-pointer list-none items-center gap-1 text-label text-accent [&::-webkit-details-marker]:hidden"><ChevronDown aria-hidden="true" className="size-(--icon-sm) transition-transform group-open:rotate-180" />这些建议的局限</summary><ul className="mt-2 grid list-disc gap-1 pl-5 text-small text-ink-secondary">{selectedArea.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></details>
      <button type="button" aria-expanded={showMap} aria-controls={mapId} className="btn-secondary h-(--control-h-sm) gap-1.5" onClick={() => setShowMap(!showMap)}><MapPin aria-hidden="true" className="size-(--icon-sm)" />{showMap ? "收起地图" : "在地图上看片区"}</button>
      <div id={mapId} hidden={!showMap}>{showMap ? markers.length ? <><div className="overflow-hidden rounded-lg border border-line"><MapCanvas markers={markers} focusEventId={areaId} onEventSelect={disabled ? undefined : setAreaId} /></div><p className="mt-2 text-caption text-ink-tertiary">圆点只表示片区的大致方位，不是酒店位置。</p></> : <p className="flex gap-2 text-small text-ink-secondary"><MapPinOff aria-hidden="true" className="size-(--icon-sm) shrink-0" />活动和返程站还没定位，暂时画不出片区。先到地图页确认地点。</p> : null}</div>
    </aside>
    <fieldset disabled={disabled} className="grid min-w-0 gap-5 rounded-xl border border-line bg-surface p-5 shadow-elev-1 lg:col-span-7">
      <legend className="float-left w-full text-title font-semibold text-ink">入住条件与费用</legend>
      {preview ? <p className="text-caption text-ink-tertiary">预览中，要改就点下方「返回修改」</p> : null}
      <div className="inline-flex rounded-full bg-sunken p-1">
        <label className="relative inline-flex h-(--control-h-sm) cursor-pointer items-center rounded-full px-4 text-label text-ink-secondary transition-colors duration-(--dur-fast) has-[:checked]:bg-surface has-[:checked]:text-ink has-[:checked]:shadow-elev-1 has-[:focus-visible]:shadow-ring-focus has-[:disabled]:cursor-not-allowed has-[:disabled]:text-ink-disabled after:absolute after:-inset-1.5"><input type="radio" name={`stay-kind-${fieldGroupId}`} checked={kind === "area"} onChange={() => setKind("area")} className="sr-only" />先保存区域偏好</label>
        <label className="relative inline-flex h-(--control-h-sm) cursor-pointer items-center rounded-full px-4 text-label text-ink-secondary transition-colors duration-(--dur-fast) has-[:checked]:bg-surface has-[:checked]:text-ink has-[:checked]:shadow-elev-1 has-[:focus-visible]:shadow-ring-focus has-[:disabled]:cursor-not-allowed has-[:disabled]:text-ink-disabled after:absolute after:-inset-1.5"><input type="radio" name={`stay-kind-${fieldGroupId}`} checked={kind === "hotel"} onChange={() => setKind("hotel")} className="sr-only" />确认具体酒店</label>
      </div>
      {kind === "hotel" && <div className="grid gap-3">
        <div className="grid gap-3 sm:grid-cols-[12rem_minmax(0,1fr)]"><label className="grid min-w-0 text-label text-ink-secondary">本次酒店所在城市 / 县域<input className="field-control mt-1" value={searchCity} onChange={(e) => { setSearchCity(e.target.value); setCandidates([]); setHotelToken(null); }} placeholder="先明确该晚所在城市" /></label><div className="flex min-w-0 items-end gap-3"><label className="grid min-w-0 flex-1 text-label text-ink-secondary">酒店完整名称<input ref={hotelSearchRef} className="field-control mt-1" value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder="输入具体门店名称" /></label><button type="button" disabled={!keywords.trim() || !searchCity.trim()} aria-busy={busy === "搜索"} className="btn-secondary sm:self-end" onClick={search}>{busy === "搜索" ? "正在搜索…" : "搜索酒店地点"}</button></div></div>
        {data.existing?.kind === "hotel" && !hotelToken && <p className="text-small text-ink-secondary">保留当前酒店：{data.eventName}；搜索并选择后才更换。</p>}<p role="status" className="text-small text-ink-secondary">{searchMessage}</p>
        <div className="grid gap-2">{candidates.map((c) => <label key={c.selectionToken} className="grid cursor-pointer gap-1 rounded-lg border border-line bg-surface p-3 text-small transition-colors duration-(--dur-fast) hover:border-line-strong has-[:checked]:border-accent has-[:checked]:bg-selected has-[:focus-visible]:shadow-ring-focus"><span className="text-body font-medium text-ink"><input type="radio" name={`hotel-${fieldGroupId}`} checked={hotelToken === c.selectionToken} onChange={() => setHotelToken(c.selectionToken)} className="size-4 accent-(--accent)" /> {c.name}（{c.city}）</span><span className="text-small text-ink-secondary">{c.address} · {c.category}</span><span className="text-caption text-ink-tertiary">{c.provider === "osm" ? "OpenStreetMap / Nominatim" : "高德地图"} · 获取于 {c.retrievedAt.slice(0, 10)} · 价格和房态未知</span></label>)}</div>
      </div>}
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_7rem]"><label className="min-w-0 text-sm">入住日期<input type="date" className="field-control mt-1" value={checkIn} min={plan.requestSnapshot.startDate ?? undefined} max={plan.requestSnapshot.endDate ?? undefined} onChange={(e) => setCheckIn(e.target.value)} /></label><label className="min-w-0 text-sm">离店日期<input type="date" className="field-control mt-1" value={checkOut} onChange={(e) => setCheckOut(e.target.value)} /></label><label className="min-w-0 text-sm">房间数<input type="number" min="1" max="100" className="field-control mt-1" value={rooms} onChange={(e) => setRooms(e.target.value)} /></label></div>
      <p className="text-small text-ink-secondary tabular-nums">本次 {Number.isFinite(totalNights) ? totalNights : "待填"} 晚 · {rooms || "待填"} 房，按实际入住晚数计费。</p>
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-2"><label className="min-w-0 text-sm">每房每晚下限（元）<input className="field-control mt-1 tabular-nums" inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} placeholder="未知" /></label><span className="pb-3 text-ink-tertiary">–</span><label className="min-w-0 text-sm">每房每晚上限（元，可空）<input className="field-control mt-1 tabular-nums" inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value)} placeholder="与下限相同" /></label></div>
      <p className="text-caption text-ink-tertiary">可填入心理价位作为预算参考（留空表示待定，0 表示免费）；实际房价请以预订平台为准。</p>
      <details className="group border-t border-line-hairline"><summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 py-3 text-label font-semibold text-ink hover:text-accent focus-visible:shadow-ring-focus [&::-webkit-details-marker]:hidden">入住时段、行李寄存与接驳（可选）<ChevronDown aria-hidden="true" className="size-(--icon-sm) text-ink-tertiary transition-transform duration-(--dur-fast) group-open:rotate-180 motion-reduce:transition-none" /></summary><div className="mt-3 space-y-4">
      <div className="grid gap-4 sm:grid-cols-3"><label className="text-sm">酒店可入住时间<input type="time" className="field-control mt-1" value={checkInFrom} onChange={(e) => setCheckInFrom(e.target.value)} /></label><label className="text-sm">酒店退房截止<input type="time" className="field-control mt-1" value={checkOutBy} onChange={(e) => setCheckOutBy(e.target.value)} /></label><label className="text-sm">每天早晨离店时刻<input type="time" className="field-control mt-1" value={morning} onChange={(e) => setMorning(e.target.value)} /></label></div>
      <div className="grid gap-4 sm:grid-cols-2"><label className="text-sm">行李寄存<select className="field-control mt-1" value={storage} onChange={(e) => setStorage(e.target.value as StayInput["luggageStorage"])}><option value="unknown">尚未确认</option><option value="available">已向酒店确认可寄存</option><option value="unavailable">酒店不可寄存</option></select></label><label className="text-sm">酒店接驳方式<select className="field-control mt-1" value={mode} onChange={(e) => setMode(e.target.value as StayInput["routeMode"])}><option value="public_transit">公共交通（资料不足时待确认）</option><option value="walking">步行</option><option value="driving">乘车路线参考（车费另确认）</option></select></label></div>
      <label className="block text-sm">入住与寄存条件来源说明<textarea className="field-control mt-1 py-2" maxLength={240} rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="例如：酒店前台告知的日期、房型容量、寄存时段与费用；尚未核对可留空" /></label>
      </div></details>
    </fieldset>
    </div>
    {error && <p role="alert" className="flex gap-2 rounded-lg border border-danger-line bg-danger-bg px-4 py-3 text-small text-danger"><CircleAlert aria-hidden="true" className="size-(--icon-sm) shrink-0" />{error}</p>}
    {preview && <div ref={previewRef} role="region" aria-labelledby={previewTitleId} className="grid gap-4 rounded-xl border border-accent-line bg-surface p-5 shadow-elev-2">
      <h4 id={previewTitleId} tabIndex={-1} className="text-title font-semibold text-ink">住宿调整预览</h4>
      <ul className="grid list-disc gap-1 pl-5 text-small text-ink">{preview.changes.map((c) => <li key={c}>{c}</li>)}</ul>
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-lg bg-sunken p-3"><p className="text-caption text-ink-tertiary">现在</p><p className="text-title font-semibold tabular-nums">{formatMoneyRange(preview.beforeBudget.totalMinCents, preview.beforeBudget.totalMaxCents)}</p></div>
        <div className="rounded-lg bg-sunken p-3"><p className="text-caption text-ink-tertiary">调整后</p><p className={`text-title font-semibold tabular-nums ${preview.beforeBudget.totalMinCents !== preview.afterBudget.totalMinCents || preview.beforeBudget.totalMaxCents !== preview.afterBudget.totalMaxCents ? "text-accent" : ""}`}>{formatMoneyRange(preview.afterBudget.totalMinCents, preview.afterBudget.totalMaxCents)}</p></div>
        {preview.afterBudget.unknownItemCount > 0 ? <p className="col-span-2 text-caption text-warning">另有{preview.afterBudget.unknownItemCount}项未知</p> : null}
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-small">{preview.routes.map((r, i) => <div key={i} className="col-span-2 grid grid-cols-subgrid"><dt className="text-ink-tertiary">{r.date} · {r.label}：</dt><dd className="text-ink tabular-nums">{r.durationSeconds === null ? "耗时待确认" : `预计${Math.ceil(r.durationSeconds / 60)}分钟`}</dd></div>)}</dl>
      {preview.conflicts.length > 0 ? <ul className="grid list-disc gap-1 rounded-lg border border-danger-line bg-danger-bg px-4 py-3 pl-5 text-small text-danger">{preview.conflicts.map((c) => <li role="alert" key={c}>{c}</li>)}</ul> : null}
      <details className="group border-t border-line-hairline"><summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 py-3 text-label font-semibold text-ink hover:text-accent focus-visible:shadow-ring-focus [&::-webkit-details-marker]:hidden">还要确认的 {preview.warnings.length} 项<ChevronDown aria-hidden="true" className="size-(--icon-sm) text-ink-tertiary transition-transform duration-(--dur-fast) group-open:rotate-180 motion-reduce:transition-none" /></summary><ul className="mt-2 grid list-disc gap-1 pl-5 text-small text-ink-secondary">{preview.warnings.map((w) => <li key={w}>{w}</li>)}</ul></details>
    </div>}
    <div className="flex flex-wrap items-center justify-end gap-2">
      {busy && busy !== "保存" && <button className="btn-ghost" onClick={() => { control.current?.abort(); setBusy(null); }}>取消本次查询</button>}
      {preview ? <>{!preview.canApply ? <p className="mr-auto text-caption text-danger">先解决上面的冲突</p> : null}<button className="btn-secondary" disabled={busy === "保存"} onClick={() => setPreview(null)}>返回修改</button><button className="app-primary-cta inline-flex h-(--control-h-md) items-center justify-center gap-2 px-4 text-label font-semibold focus-visible:shadow-ring-focus" aria-busy={busy === "保存"} disabled={!!busy || !preview.canApply} onClick={save}>{busy === "保存" ? "保存中…" : "保存住宿选择"}</button></> : <button className="app-primary-cta inline-flex h-(--control-h-md) items-center justify-center gap-2 px-4 text-label font-semibold focus-visible:shadow-ring-focus" aria-busy={busy === "预览"} disabled={disabled} onClick={makePreview}>{busy === "预览" ? "正在重算交通和预算…" : "预览住宿选择"}</button>}
    </div>
    <p className="text-caption text-ink-tertiary">这里保存的是你的住宿选择；房态、预订和实际价格请以酒店或预订平台为准。</p>
  </div>;
}
