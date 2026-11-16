"use client";
import { businessFetch } from "@/lib/business-fetch";

import { ArrowRight, BusFront, ChevronDown, DoorOpen, ExternalLink, House, ImageUp, Lock, Luggage, MapPin, Plane, Plus, TicketCheck, TrainFront } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent, RefObject } from "react";
import type { PlanEvent } from "@/lib/plan";
import type { Place } from "@/lib/places";
import { routeDayEvents } from "@/lib/route-day";
import { ticketOriginApplicability } from "@/lib/route-origin";
import type { Ticket, TicketAction, TicketCore, TicketCostAllocation, TicketDirection, TicketMode } from "@/lib/tickets";
import { accessOriginBindingSchema, ticketChain, ticketTimingError, ticketWarnings } from "@/lib/tickets";
import { budgetFactorsFromSnapshot, costItemLineTotals, costPaymentLabels, formatMoneyRange, formatMoneyValue, hasProtectedCostFact, isBaseTransportCost } from "@/lib/budget";
import { ticketDuplicateHints } from "@/lib/ticket-import";
import { formatDayDate } from "@/lib/trip-format";
import { chinaDateTimeInput } from "@/lib/transit-reference";
import type { PlanVersionClient } from "./plan-overview";
import { TicketImportPanel, type ImportReview } from "./ticket-import-panel";

const directions = ["departure", "return"] as const;
const directionLabels = { departure: "去程", return: "返程" };
const modeLabels = { train: "高铁 / 火车", flight: "飞机" };
const statusLabels = { draft: "待确认", active: "有效", cancelled: "已退票", replaced: "已换票" };
const accessLabels = { walking: "步行", public_transit: "公交 / 地铁", driving: "驾车 / 出租车" };
type TicketDraft = { [K in keyof TicketCore]-?: string };
type TicketOperation = { kind: "cancel" | "activate_draft" | "resolve_cost"; ticketId: string };

function reveal(ref: RefObject<HTMLElement | null>) {
  const behavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
  ref.current?.scrollIntoView({ behavior, block: "start" });
  ref.current?.focus({ preventScroll: true });
}

function existingTicketCost(plan: PlanVersionClient, eventId: string) {
  return plan.costs.find((cost) => isBaseTransportCost(cost, eventId) && !cost.eventRemoved && hasProtectedCostFact(cost));
}

function selectedCostAllocation(plan: PlanVersionClient, eventId: string, choice: string): TicketCostAllocation {
  if (!existingTicketCost(plan, eventId) || choice === "separate") return { kind: "separate" };
  return choice === "pending" ? { kind: "pending" } : { kind: "existing", costId: choice };
}

function needsCostReview(plan: PlanVersionClient, ticket: Ticket) {
  return Boolean(ticket.confirmedAt && (ticket.costAllocation?.kind === "pending" ||
    !ticket.costAllocation && existingTicketCost(plan, ticket.eventId) && !plan.costs.some((cost) => cost.id === `ticket-${ticket.id}`)));
}

function TicketCostChoice({ plan, eventId, choice, onChange, disabled }: {
  plan: PlanVersionClient; eventId: string; choice: string; onChange: (value: string) => void; disabled: boolean;
}) {
  const base = existingTicketCost(plan, eventId);
  if (!base) return <p className="text-caption text-ink-tertiary">这张票单独记录票面费用；付款与退款仍在预算中核对。</p>;
  const total = costItemLineTotals(base, budgetFactorsFromSnapshot(plan.requestSnapshot));
  return <fieldset className="grid gap-2 border-t border-line-hairline pt-4">
    <legend className="float-left w-full text-label font-semibold text-ink">主票费用归属</legend>
    <p className="text-small text-ink-secondary">本次主交通已有费用：{formatMoneyRange(total.minCents, total.maxCents)}，{costPaymentLabels[base.paymentStatus]}。多人合计可能已包含这张票，请按实际付款核对。</p>
    <label className="grid min-w-0 text-label text-ink-secondary">这张票如何计费<select className="field-control mt-1 sm:max-w-(--w-compact)" value={choice} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
      <option value="pending">暂不确定，保存票面后继续核对</option><option value={base.id}>已包含在上述既有费用中，不再加一笔</option><option value="separate">不在上述费用内，另记这张票的费用</option>
    </select></label>
    <p className="text-caption text-ink-tertiary">未决时费用保持待确认，不把票面金额重复计入。关联不会改写既有金额、付款或退款；多张同行票可共同关联同一笔总费用。</p>
  </fieldset>;
}

function blankTicket(event: PlanEvent, direction: TicketDirection, mode: TicketMode): TicketDraft {
  return {
    eventId: event.id, direction, mode, serviceNumber: "", seat: "", date: "", departureTime: "",
    arrivalDate: "", arrivalTime: "", fromName: "", fromDetail: "", toName: "", toDetail: "",
    chainOriginName: "", accessOriginBinding: "", chainDestinationName: "", accessMode: "", accessDurationMinutes: "",
    accessFareCents: "", accessNote: "", egressMode: "", egressDurationMinutes: "",
    egressFareCents: "", egressNote: "", baggageNote: "", passengerCount: "1", fareCents: "",
    checkInCutoffMinutes: "", bagDropCutoffMinutes: "", boardingCutoffMinutes: "", bufferMinutes: "30", note: "",
  };
}

function ticketDraft(ticket: TicketCore, event: PlanEvent): TicketDraft {
  return Object.fromEntries(Object.keys(blankTicket(event, ticket.direction, ticket.mode)).map((key) => {
    const field = key as keyof TicketCore;
    const value = ticket[field];
    return [field, value == null ? "" : field === "accessOriginBinding" ? JSON.stringify(value) : field.endsWith("Cents") ? String(Number(value) / 100) : String(value)];
  })) as TicketDraft;
}

function draftCore(draft: TicketDraft): TicketCore {
  const numbers = new Set(["passengerCount", "bufferMinutes", "accessDurationMinutes", "egressDurationMinutes", "checkInCutoffMinutes", "bagDropCutoffMinutes", "boardingCutoffMinutes"]);
  const core: TicketCore = Object.fromEntries(Object.entries(draft).filter(([key]) => key !== "accessOriginBinding").map(([key, value]) => [key,
    !value.trim() ? null : key.endsWith("Cents") ? Math.round(Number(value) * 100) : numbers.has(key) ? Number(value) : value.trim(),
  ])) as Omit<TicketCore, "accessOriginBinding">;
  if (draft.accessOriginBinding) {
    const binding = accessOriginBindingSchema.safeParse(JSON.parse(draft.accessOriginBinding));
    if (binding.success) core.accessOriginBinding = binding.data;
  }
  return core.mode === "train" ? { ...core, checkInCutoffMinutes: null, bagDropCutoffMinutes: null } : core;
}

function money(cents: number | null) {
  return cents === null || !Number.isFinite(cents) ? "待确认" : `¥${formatMoneyValue(cents)}`;
}

function dateTime(date: string | null, time: string | null) {
  return `${date ?? "日期待补"} ${time ?? "时刻待补"}`;
}

function localTime(value: string | null) {
  if (!value) return "待补资料后计算";
  return new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(value));
}

function ticketName(ticket: TicketCore) {
  return `${ticket.serviceNumber || "班次待补"} · ${ticket.fromName || "出发站待补"} → ${ticket.toName || "到达站待补"}`;
}

function TicketDetails({ ticket }: { ticket: TicketCore }) {
  const missing = [!ticket.serviceNumber && "车次", !ticket.departureTime && "出发时刻", ticket.fareCents === null && "票价"].filter(Boolean);
  return <><dl className="grid min-w-0 grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-small">
    {ticket.seat ? <><dt className="text-ink-tertiary">座位（仅本机票面）</dt><dd className="break-words text-ink tabular-nums">{ticket.seat}</dd></> : null}
    {ticket.serviceNumber || ticket.fromName || ticket.toName ? <><dt className="text-ink-tertiary">班次与站点</dt><dd className="break-words text-ink tabular-nums">{modeLabels[ticket.mode]} · {ticketName(ticket)}</dd></> : null}
    {ticket.date || ticket.departureTime || ticket.fromDetail ? <><dt className="text-ink-tertiary">出发（北京时间）</dt><dd className="break-words text-ink tabular-nums">{ticket.date ? formatDayDate(ticket.date) : null} {ticket.departureTime}{ticket.fromDetail ? ` · ${ticket.fromDetail}` : ""}</dd></> : null}
    {ticket.arrivalDate || ticket.arrivalTime || ticket.toDetail ? <><dt className="text-ink-tertiary">到达（北京时间）</dt><dd className="break-words text-ink tabular-nums">{ticket.arrivalDate ? formatDayDate(ticket.arrivalDate) : null} {ticket.arrivalTime}{ticket.toDetail ? ` · ${ticket.toDetail}` : ""}</dd></> : null}
    {ticket.chainOriginName || ticket.chainDestinationName ? <><dt className="text-ink-tertiary">门到门</dt><dd className="break-words text-ink tabular-nums">{ticket.chainOriginName || "起点待补"} → {ticket.chainDestinationName || "终点待补"}</dd></> : null}
    {ticket.accessOriginBinding ? <><dt className="text-ink-tertiary">接驳起点关联</dt><dd className="break-words text-ink tabular-nums">{ticket.accessOriginBinding.kind === "independent" ? "独立集合点" : ticket.accessOriginBinding.kind === "event" ? "跟随所选日期的活动" : ticket.accessOriginBinding.kind === "place" ? "跟随已保存地点" : "旧参考未明确绑定，请核对"}</dd></> : null}
    {ticket.fareCents !== null ? <><dt className="text-ink-tertiary">票面金额</dt><dd className="break-words text-ink tabular-nums">{money(ticket.fareCents)} / 人 × {ticket.passengerCount || "人数待补"} 人 · 合计 {money(ticket.fareCents === null || !ticket.passengerCount ? null : ticket.fareCents * ticket.passengerCount)}</dd></> : null}
    {ticket.note ? <><dt className="text-ink-tertiary">备注</dt><dd className="break-words text-ink tabular-nums">{ticket.note}</dd></> : null}
  </dl>{missing.length ? <p className="mt-2 text-caption text-warning">还没填：{missing.join("、")}</p> : null}</>;
}

function JourneyChain({ ticket, events, places }: { ticket: Ticket; events: PlanEvent[]; places: Place[] }) {
  const times = ticketChain(ticket);
  const warnings = ticketWarnings(ticket, events);
  const flight = ticket.mode === "flight";
  const origin = ticketOriginApplicability({ events, places, tickets: [ticket] }, ticket);
  if (!origin.applicable && origin.reason) warnings.push(origin.reason);
  const access = (prefix: "access" | "egress") => {
    const mode = prefix === "access" ? ticket.accessMode : ticket.egressMode;
    const minutes = prefix === "access" ? ticket.accessDurationMinutes : ticket.egressDurationMinutes;
    const fare = prefix === "access" ? ticket.accessFareCents : ticket.egressFareCents;
    const note = prefix === "access" ? ticket.accessNote : ticket.egressNote;
    return `${mode ? accessLabels[mode] : "方式待补"} · ${prefix === "access" && !origin.applicable ? "原耗时不再适用，待核对" : minutes === null ? "耗时待补" : `${minutes} 分钟`} · ${money(fare)}${note ? ` · ${note}` : ""}`;
  };
  const steps = [
    { label: ticket.direction === "departure" ? "从出发点启程" : "离开住宿 / 活动点", title: ticket.chainOriginName || "门到门起点待补", detail: "建议出发时刻见上方时间红线，包含办理耗时与适用时刻复核。" },
    { label: "前往车站 / 机场", title: access("access"), detail: "人工记录的全段耗时需包含步行、候车与换乘。" },
    { label: flight ? "到机场办理" : "进站与安检", title: [ticket.fromName || "出发站点待补", ticket.fromDetail].filter(Boolean).join(" · "), detail: "到站、办理与到检票口时刻见红线详情，各个截止分别检查。" },
    { label: "城际主交通", title: `${ticket.serviceNumber || "班次待补"} · ${modeLabels[ticket.mode]}`, detail: `${dateTime(ticket.date, ticket.departureTime)} → ${dateTime(ticket.arrivalDate, ticket.arrivalTime)}` },
    { label: flight ? "落地、取行李与出机场" : "到站与出站", title: [ticket.toName || "到达站点待补", ticket.toDetail].filter(Boolean).join(" · "), detail: flight ? "取行李和出机场时间计入后段接驳，勿遗漏。" : "出站、步行与候车时间计入后段接驳。" },
    { label: ticket.direction === "return" ? "返家接驳" : "抵达后的接驳", title: access("egress"), detail: "公交 / 地铁需按实际到达日期与时刻核对末班。" },
    { label: ticket.direction === "return" ? "到达最终返回点" : "到达住宿 / 活动点", title: ticket.chainDestinationName || "门到门终点待补", detail: `估算抵达：${localTime(times.destinationArrivalAt)}` },
  ];
  return <div className="mt-4">
    <ol data-testid="transport-chain" aria-label={`${directionLabels[ticket.direction]}完整交通链`} className="space-y-2">
      {steps.map((step, index) => <li key={step.label} className="transport-chain-step flex min-w-0 gap-3">
        <div className="transport-chain-rail flex w-7 shrink-0 flex-col items-center"><span className={`transport-chain-seal flex size-7 items-center justify-center rounded-full text-xs font-semibold ring-1 ${index === 3 ? "bg-accent-soft text-accent ring-accent-line" : "bg-surface text-ink-secondary ring-line"}`}>{index + 1}</span></div>
        <div className="min-w-0 flex-1 pb-4"><p className="font-sans text-label text-accent-warm-fg">{step.label}</p><p className="mt-1 break-words text-body font-medium text-ink">{step.title}</p><p className="mt-1 text-small text-ink-secondary tabular-nums">{step.detail}</p></div>
      </li>)}
    </ol>
    <div className="rounded-md bg-sunken p-3 text-small text-ink-secondary">
      <p>行李：{ticket.baggageNote || "待确认；请核对件数、尺寸与托运要求"}</p>
      <p>{flight ? `值机截止：${ticket.checkInCutoffMinutes === null ? "待确认" : `起飞前 ${ticket.checkInCutoffMinutes} 分钟`}；托运截止：${ticket.bagDropCutoffMinutes === null ? "待确认" : `起飞前 ${ticket.bagDropCutoffMinutes} 分钟`}；` : ""}检票 / 登机截止：{ticket.boardingCutoffMinutes === null ? "待确认" : `发车 / 起飞前 ${ticket.boardingCutoffMinutes} 分钟`}。</p>
      <p>额外安全余量 {ticket.bufferMinutes} 分钟，只计一次。办理截止按你录入的规定计算；当前链条为人工资料估算，接驳班次尚需核对。</p>
    </div>
    {warnings.length > 0 ? <div className="mt-4 rounded-lg border border-warning-line bg-warning-bg px-4 py-3 text-small text-warning"><p className="font-medium">资料待补 / 衔接提醒</p><ul className="mt-1 grid list-disc gap-1 pl-5">{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></div> : null}
  </div>;
}

function TicketFields({ draft, setDraft, disabled, activeTicket, events, places }: { draft: TicketDraft; setDraft: (draft: TicketDraft) => void; disabled: boolean; activeTicket?: Ticket; events: PlanEvent[]; places: Place[] }) {
  const timingErrorId = useId();
  const originEvents = draft.date ? routeDayEvents(events, draft.date).filter((event) => event.id !== draft.eventId &&
    !["departure_transport", "return_transport", "local_transport"].includes(event.type) && event.locationName &&
    (!draft.departureTime || event.startTime < draft.departureTime)) : [];
  const originOptions = [
    { value: JSON.stringify({ version: 1, kind: "independent" }), label: "独立集合点（不随活动变化）", name: draft.chainOriginName },
    ...originEvents.map((event) => ({ value: JSON.stringify({ version: 1, kind: "event", eventId: event.id, date: draft.date }),
      label: `跟随活动：${draft.date} ${event.startTime} ${event.title} · ${event.locationName}`, name: event.locationName! })),
    ...places.filter((place) => place.precision === "poi" && originEvents.some((event) => event.placeId === place.id)).map((place) => ({
      value: JSON.stringify({ version: 1, kind: "place", placeId: place.id, date: draft.date }), label: `跟随地点：${place.name} · ${place.district || place.city}`, name: place.name })),
  ];
  const protectedFields = new Set<keyof TicketCore>(["mode", "serviceNumber", "date", "departureTime", "arrivalDate", "arrivalTime", "fromName", "fromDetail", "toName", "toDetail", "passengerCount", "fareCents", "seat"]);
  if (activeTicket && ticketTimingError(activeTicket)) {
    for (const key of ["date", "departureTime", "arrivalDate", "arrivalTime"] as const) protectedFields.delete(key);
  }
  const fieldDisabled = (key: keyof TicketCore) => disabled || Boolean(activeTicket && protectedFields.has(key) && activeTicket[key] != null && activeTicket[key] !== "");
  const timingError = ticketTimingError(draftCore(draft));
  const field = (key: keyof TicketDraft, label: string, type = "text", options: { min?: number; max?: number; maxLength?: number; step?: number; placeholder?: string } = {}, srPrefix?: string) => <label className="grid min-w-0 text-label text-ink-secondary"><span><span className="sr-only">{srPrefix}</span>{label}</span><input name={key} type={type} value={draft[key]} onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} disabled={fieldDisabled(key)} aria-invalid={key === "arrivalDate" || key === "arrivalTime" ? Boolean(timingError) : undefined} aria-describedby={(key === "arrivalDate" || key === "arrivalTime") && timingError ? timingErrorId : undefined} className="field-control mt-1" maxLength={120} {...options} /></label>;
  const accessFields = (prefix: "access" | "egress", label: string) => <fieldset className="min-w-0 grid gap-3 border-0 p-0">
    <legend className="mb-2 text-label font-semibold text-ink">{label}</legend>
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-[10rem_8rem_8rem_minmax(0,1fr)]">
      <label className="grid min-w-0 text-label text-ink-secondary"><span><span className="sr-only">{label}</span>方式</span><select value={draft[`${prefix}Mode`]} disabled={disabled} onChange={(event) => setDraft({ ...draft, [`${prefix}Mode`]: event.target.value })} className="field-control mt-1"><option value="">待确认</option>{Object.entries(accessLabels).map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label>
      {field(`${prefix}DurationMinutes`, "总耗时（分钟）", "number", { min: 1, max: 1440, step: 1 }, label)}
      {field(`${prefix}FareCents`, "费用（元）", "number", { min: 0, max: 10000, step: 0.01 }, label)}
      {field(`${prefix}Note`, "备注", "text", { maxLength: 240, placeholder: "适用日期时刻、候车、末班或自驾费用" }, label)}
    </div>
  </fieldset>;
  return <>
    {activeTicket && [...protectedFields].some((key) => activeTicket[key] != null && activeTicket[key] !== "") ? <p className="flex gap-2 rounded-lg bg-info-bg px-4 py-3 text-small text-info"><Lock aria-hidden="true" className="size-(--icon-sm) shrink-0" />已确认的车次、时间、站点、票价和座位不能直接改；改签请用「改签 / 换票」。</p> : null}
    <div className="grid gap-4">
    <div className="grid gap-3 sm:grid-cols-[10rem_minmax(0,1fr)_minmax(0,1fr)]">
      <label className="grid min-w-0 text-label text-ink-secondary">交通方式<select value={draft.mode} disabled={fieldDisabled("mode")} onChange={(event) => setDraft({ ...draft, mode: event.target.value })} className="field-control mt-1">{Object.entries(modeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      {field("serviceNumber", "车次 / 航班号", "text", { maxLength: 40 })}
      {field("seat", "座位 / 车厢", "text", { maxLength: 80 })}
    </div>
    <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_11rem_8rem]">
      {field("fromName", "出发站点 / 机场")}
      {field("date", "出发日期", "date")}{field("departureTime", "出发时刻", "time")}
    </div>
    <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_11rem_8rem]">
      {field("toName", "到达站点 / 机场")}
      {field("arrivalDate", "到达日期", "date")}{field("arrivalTime", "到达时刻", "time")}
      {timingError ? <p id={timingErrorId} role="alert" className="sm:col-span-3 text-caption text-danger">{timingError}</p> : null}
    </div>
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-[8rem_10rem_minmax(0,1fr)] sm:items-end">
      {field("passengerCount", "票面人数", "number", { min: 1, max: 20, step: 1 })}
      {field("fareCents", "每人票价（元）", "number", { min: 0, max: 20000000, step: 0.01 })}
      <p className="col-span-2 pb-3 text-small text-ink-secondary tabular-nums sm:col-span-1">合计 {money(draft.fareCents.trim() === "" || draft.passengerCount.trim() === "" ? null : Math.round(Number(draft.fareCents) * 100) * Number(draft.passengerCount))}</p>
    </div>
    </div>
    <p className="mt-2 text-caption text-ink-tertiary max-w-measure">北京时间 · 跨日到达请选正确日期 · 未知资料可留空</p>
    <details className="group border-t border-line-hairline">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 py-3 text-label font-semibold text-ink hover:text-accent focus-visible:shadow-ring-focus [&::-webkit-details-marker]:hidden">进出站口 / 航站楼详情<ChevronDown aria-hidden="true" className="size-(--icon-sm) text-ink-tertiary transition-transform duration-(--dur-fast) group-open:rotate-180 motion-reduce:transition-none" /></summary>
      <div className="grid gap-4 pb-4 sm:grid-cols-2">{field("fromDetail", "出发站 / 航站楼详情")}{field("toDetail", "到达站 / 航站楼详情")}</div>
    </details>
    <details className="group border-t border-line-hairline">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 py-3 text-label font-semibold text-ink hover:text-accent focus-visible:shadow-ring-focus [&::-webkit-details-marker]:hidden">门到门接驳（可稍后补充）<ChevronDown aria-hidden="true" className="size-(--icon-sm) text-ink-tertiary transition-transform duration-(--dur-fast) group-open:rotate-180 motion-reduce:transition-none" /></summary>
      <div className="grid gap-4 pb-4">
      <div className="mt-2 grid gap-3 sm:grid-cols-2">{field("chainOriginName", "门到门起点", "text", { placeholder: "家门口 / 公共地标 / 住宿" })}{field("chainDestinationName", "门到门终点", "text", { placeholder: "住宿 / 活动地点 / 最终返回点" })}</div>
      <label className="grid min-w-0 text-label text-ink-secondary">接驳起点关联<select data-review="transfer-origin-binding" value={draft.accessOriginBinding} disabled={disabled}
        onChange={(event) => { const option = originOptions.find((item) => item.value === event.target.value); setDraft({ ...draft, accessOriginBinding: event.target.value, chainOriginName: option?.name ?? draft.chainOriginName }); }} className="field-control mt-1">
        <option value="">旧参考 / 尚未明确关联</option>
        {draft.accessOriginBinding && !originOptions.some((option) => option.value === draft.accessOriginBinding) ? <option value={draft.accessOriginBinding}>原绑定不在当前日期，请重新选择</option> : null}
        {originOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select></label>
      <p className="mt-2 text-caption text-ink-tertiary max-w-measure">跟随活动时，日期、时刻或地点变化会使旧接驳参考失效。独立集合点由你明确核对，不会随同名活动变动。保存前请重新核对起点与耗时。</p>
      <div className="mt-3 grid gap-3">{accessFields("access", "前段接驳")}{accessFields("egress", "后段接驳")}</div>
      <p className="mt-2 text-caption text-ink-tertiary max-w-measure">总耗时包含步行、候车、换乘；后段还需包含出站或取行李。驾车费用未填时保持待确认，另核对路桥、燃油与停车。公交末班请按到达时刻核实。</p>
      </div>
    </details>
    <details className="group border-y border-line-hairline">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 py-3 text-label font-semibold text-ink hover:text-accent focus-visible:shadow-ring-focus [&::-webkit-details-marker]:hidden">行李、办理截止与安全余量<ChevronDown aria-hidden="true" className="size-(--icon-sm) text-ink-tertiary transition-transform duration-(--dur-fast) group-open:rotate-180 motion-reduce:transition-none" /></summary>
      <div className="grid gap-4 pb-4">
      <div className="grid gap-3 sm:grid-cols-2">
        {field("baggageNote", "行李 / 托运要求", "text", { maxLength: 240 })}
        {field("bufferMinutes", "额外安全余量（分钟）", "number", { min: 0, max: 240, step: 1 })}
        {draft.mode === "flight" ? <>{field("checkInCutoffMinutes", "值机截止（起飞前分钟）", "number", { min: 0, max: 240, step: 1 })}{field("bagDropCutoffMinutes", "托运截止（起飞前分钟）", "number", { min: 0, max: 240, step: 1 })}</> : null}
        {field("boardingCutoffMinutes", draft.mode === "flight" ? "登机截止（起飞前分钟）" : "检票截止（发车前分钟）", "number", { min: 0, max: 240, step: 1 })}
        {field("note", "票面备注 / 规定来源", "text", { maxLength: 240 })}
      </div>
      <p className="mt-2 text-caption text-ink-tertiary max-w-measure">截止分钟请据官方规定填写，没有依据时留空；无需托运可填写 0 并备注。初始安全余量 30 分钟为建议值，可调整；仅在办理截止之外增加一次。</p>
      </div>
    </details>
  </>;
}

function DirectionSection({ tripId, plan, direction, hidden, onSaved }: { tripId: string; plan: PlanVersionClient; direction: TicketDirection; hidden: boolean; onSaved: (plan: PlanVersionClient) => void }) {
  const event = plan.events.find((item) => item.type === (direction === "departure" ? "departure_transport" : "return_transport"));
  const tickets = (plan.tickets ?? []).filter((ticket) => ticket.direction === direction);
  const active = tickets.filter((ticket) => ticket.status === "active" && ticket.confirmedAt);
  const [mode, setMode] = useState<TicketMode>("train");
  const [draft, setDraft] = useState<TicketDraft | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [replacementId, setReplacementId] = useState<string | null>(null);
  const [editTicketId, setEditTicketId] = useState<string | null>(null);
  const [operation, setOperation] = useState<TicketOperation | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [operationAcknowledged, setOperationAcknowledged] = useState(false);
  const [duplicateDecision, setDuplicateDecision] = useState<"" | "same" | "companion">("");
  const [costChoice, setCostChoice] = useState("pending");
  const [busy, setBusy] = useState(false);
  const [importReview, setImportReview] = useState<ImportReview | null>(null);
  const [importKey, setImportKey] = useState(0);
  const [importOpen, setImportOpen] = useState(false);
  const importPanelId = useId();
  const [feedback, setFeedback] = useState<{ error: boolean; message: string } | null>(null);
  const editor = useRef<HTMLElement>(null);
  const operationPanel = useRef<HTMLElement>(null);
  const workCardTitle = useRef<HTMLHeadingElement>(null);
  const editorTitle = useRef<HTMLHeadingElement>(null);
  const operationTitle = useRef<HTMLHeadingElement>(null);
  const inFlight = useRef(false);
  const previousPlan = useRef(`${plan.id}/${plan.editRevision ?? 0}`);
  useEffect(() => {
    if (previousPlan.current !== `${plan.id}/${plan.editRevision ?? 0}`) {
      setAcknowledged(false);
      setOperationAcknowledged(false);
      setDuplicateDecision("");
      setCostChoice("pending");
      previousPlan.current = `${plan.id}/${plan.editRevision ?? 0}`;
    }
  }, [plan.id, plan.editRevision]);
  const target = tickets.find((ticket) => ticket.id === operation?.ticketId);
  const replaced = tickets.find((ticket) => ticket.id === replacementId);
  const edited = tickets.find((ticket) => ticket.id === editTicketId);
  const editedOrigin = edited ? ticketOriginApplicability({ events: plan.events, places: plan.places ?? [], tickets: plan.tickets ?? [] }, edited) : null;
  const replacementValid = !replacementId || replaced?.status === "active";
  const editValid = !editTicketId || edited?.status === "draft" || edited?.status === "active";
  const operationValid = operation?.kind === "cancel" ? target?.status === "active" : operation?.kind === "resolve_cost" ? Boolean(target?.confirmedAt) : target?.status === "draft";
  const draftDuplicates = operation?.kind === "activate_draft" && target?.importSource
    ? ticketDuplicateHints(plan.tickets ?? [], target, target.importSource, target.id) : [];
  const skipDuplicate = draftDuplicates.length > 0 && duplicateDecision === "same";

  const save = async (action: TicketAction) => {
    if (!plan.isCurrent || inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      const response = await businessFetch(`/api/trips/${tripId}/plans/${plan.versionNumber}/tickets`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...action, expectedEditRevision: plan.editRevision ?? 0 }) });
      const payload = await response.json().catch(() => null) as { error?: string; plan?: PlanVersionClient } | null;
      if (!response.ok || !payload?.plan) throw new Error(payload?.error ?? "没能保存这张票，行程没有改动。稍后再试一次。");
      onSaved(payload.plan);
      setImportKey((key) => key + 1);
      setImportOpen(false);
      setImportReview(null);
      setAcknowledged(false);
      setOperationAcknowledged(false);
      const remainsDraft = action.action === "create_draft" || action.action === "update_details" && tickets.find((ticket) => ticket.id === action.ticketId)?.status === "draft";
      setFeedback({ error: false, message: `已保存，存为第 ${payload.plan.versionNumber} 版。${remainsDraft ? "这张票还是草稿，确认后才算数。" : "看看下面的交通链，还有哪些要补。"}` });
      requestAnimationFrame(() => reveal(workCardTitle));
      return true;
    } catch (error) {
      setFeedback({ error: true, message: `${error instanceof Error ? error.message : "没能保存这张票。"} 填好的内容还在，稍后再试一次。` });
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const openEditor = (replacement?: Ticket, editDetails = false) => {
    if (!event) return;
    setImportReview(null);
    setCostChoice("pending");
    if (replacement && editDetails) {
      if (editTicketId !== replacement.id || !draft) setDraft(ticketDraft(replacement, event));
      setEditTicketId(replacement.id);
      setReplacementId(null);
    } else if (replacement) {
      if (replacementId !== replacement.id || !draft) setDraft(ticketDraft(replacement, event));
      setReplacementId(replacement.id);
      setEditTicketId(null);
    } else if (replacementId || editTicketId || !draft || importReview) {
      setDraft(blankTicket(event, direction, mode));
      setReplacementId(null);
      setEditTicketId(null);
    }
    setAcknowledged(false);
    setEditorOpen(true);
    setOperation(null);
    requestAnimationFrame(() => reveal(editorTitle));
  };

  const submit = async (formEvent: FormEvent<HTMLFormElement>) => {
    formEvent.preventDefault();
    if (!draft || !event || !replacementValid || !editValid) return;
    const button = (formEvent.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const core = { ...draftCore(draft), eventId: event.id, direction };
    const timingError = ticketTimingError(core);
    if (timingError) { setFeedback({ error: true, message: timingError }); return; }
    const isDraft = button?.value === "draft";
    if (!isDraft && !acknowledged) return;
    const imported = importReview ? { importSource: importReview.source, importResolution: importReview.resolution } : {};
    const action: TicketAction = editTicketId ? { action: "update_details", ticketId: editTicketId, ticket: core, acknowledged: true } : isDraft ? { action: "create_draft", ticket: core, ...imported } : replacementId
      ? { action: "replace", ticketId: replacementId, replacement: core, costAllocation: selectedCostAllocation(plan, event.id, costChoice), acknowledged: true, ...imported }
      : { action: "activate", ticket: core, costAllocation: selectedCostAllocation(plan, event.id, costChoice), acknowledged: true, ...imported };
    if (await save(action)) {
      setDraft(null);
      setEditorOpen(false);
      setReplacementId(null);
      setEditTicketId(null);
    }
  };

  const discardImport = () => {
    if (importReview) { setEditorOpen(false); setDraft(null); setImportReview(null); }
    setOperation(null);
    setAcknowledged(false);
    setOperationAcknowledged(false);
  };
  const closeImport = () => { discardImport(); setImportOpen(false); };

  return <section hidden={hidden} aria-label={`${directionLabels[direction]}交通`} className="mt-4 min-w-0">
    {!event ? <p className="rounded-md bg-clay-soft p-4 text-sm leading-6 text-clay-ink">这一版行程里没有{directionLabels[direction]}的交通安排，先在日程里加上再来录票。</p> : <>
      <div data-testid="transport-work-card" className="rounded-xl border border-line bg-surface p-6">
        <div className="flex flex-wrap items-center justify-between gap-3"><h4 ref={workCardTitle} tabIndex={-1} className="font-serif text-base font-semibold text-ink">{directionLabels[direction]} · {active.length ? `${active.length} 张票` : "还没有票"}</h4></div>
        <div aria-live="polite">{feedback ? <p role={feedback.error ? "alert" : "status"} className={`mt-3 rounded-lg px-4 py-3 text-small ${feedback.error ? "bg-danger-bg text-danger" : "bg-success-bg text-success"}`}>{feedback.message}</p> : null}</div>
        <div className="mt-4 flex flex-wrap items-start gap-2">
          <button type="button" data-review="open-ticket-create" disabled={!plan.isCurrent || busy} onClick={() => openEditor()} className="app-primary-cta inline-flex h-(--control-h-md) items-center justify-center gap-2 px-4 text-label font-semibold focus-visible:shadow-ring-focus"><Plus aria-hidden="true" className="size-4" />手动录入</button>
          {plan.isCurrent ? <button type="button" aria-expanded={importOpen} aria-controls={importPanelId} className="btn-secondary" disabled={busy} onClick={() => { if (importOpen) closeImport(); else setImportOpen(true); }}><ImageUp aria-hidden="true" className="size-(--icon-sm)" />{importOpen ? "收起并清除图片" : "从车票截图导入"}</button> : null}
          <a href={mode === "train" ? "https://www.12306.cn/index/" : "https://www.umetrip.com/"} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-label text-accent underline-offset-3 hover:underline"><ExternalLink aria-hidden="true" className="size-4" /><span className="sr-only">（新窗口打开）</span>{mode === "train" ? "去 12306 查车次" : "去航旅纵横查航班"}</a>
        </div>
        {plan.isCurrent && importOpen ? <TicketImportPanel id={importPanelId} key={importKey} tickets={tickets} disabled={busy} onDiscard={discardImport} onRefund={(ticketId) => { setOperation({ kind: "cancel", ticketId }); setOperationAcknowledged(false); setEditorOpen(false); requestAnimationFrame(() => reveal(operationTitle)); }} onReview={(review) => {
        const fields = Object.fromEntries(Object.entries(review.fields).map(([key, value]) => [key, value === null ? "" : key === "fareCents" ? String(Number(value) / 100) : String(value)]));
        setDraft({ ...blankTicket(event, direction, "train"), ...fields });
        setImportReview(review); setCostChoice("pending"); setReplacementId(review.resolution === "replacement" ? review.targetId ?? null : null); setEditTicketId(null); setOperation(null); setAcknowledged(false); setEditorOpen(true);
        requestAnimationFrame(() => reveal(editorTitle));
      }} /> : null}
        {active.length === 0 ? <div className="mt-5 border-t border-sand/70 pt-4">
          <h5 className="text-sm font-semibold">还没有票？先查班次，买好再录入</h5>
          <p className="mt-2 text-sm leading-6 text-graphite">建议 {formatDayDate(event.date)} {event.startTime} 出发，{event.endTime} 前到。车次、票价和余票以查询结果为准。</p>
          <div className="mt-3 inline-flex flex-wrap rounded-full bg-sunken p-1" aria-label="查哪种交通">{(["train", "flight"] as const).map((value) => <button type="button" key={value} aria-pressed={mode === value} onClick={() => setMode(value)} className="inline-flex h-(--control-h-sm) items-center justify-center gap-2 rounded-full px-4 text-label text-ink-secondary aria-pressed:bg-surface aria-pressed:text-ink aria-pressed:shadow-elev-1 focus-visible:shadow-ring-focus">{value === "train" ? <TrainFront aria-hidden="true" className="size-4" /> : <Plane aria-hidden="true" className="size-4" />}{modeLabels[value]}</button>)}</div>
          <ol aria-label="待完善的门到门步骤" className="transport-relay mt-3 flex max-w-full gap-2 overflow-x-auto rounded-lg border border-line-hairline bg-sunken p-3">
            {[
              { label: direction === "departure" ? "出发点" : "住宿 / 活动点", icon: House },
              { label: "前段接驳", icon: BusFront },
              { label: "进站 / 办理", icon: TicketCheck },
              { label: "城际交通", icon: mode === "flight" ? Plane : TrainFront },
              { label: "出站 / 取行李", icon: Luggage },
              { label: "后段接驳", icon: MapPin },
              { label: direction === "departure" ? "住宿 / 活动点" : "最终返回点", icon: DoorOpen },
            ].map(({ label, icon: StepIcon }, index) => <li key={label} className="flex min-w-28 flex-1 items-center gap-2">
              <div className="flex min-h-20 flex-1 flex-col items-center justify-center gap-1.5 rounded-md border border-line-hairline bg-surface px-3 py-2.5 text-center text-label font-medium text-ink-secondary">
                <span className="flex size-8 items-center justify-center rounded-full bg-surface text-ink-tertiary ring-1 ring-line"><StepIcon aria-hidden="true" className="size-(--icon-sm)" /></span>
                <span>{label}</span>
              </div>
              {index < 6 ? <ArrowRight aria-hidden="true" className="size-3.5 shrink-0 text-ink-disabled" /> : null}
            </li>)}
          </ol>
          <p className="mt-3 text-xs leading-5 text-graphite">买票、退票、改签都在官方平台办，办好再回来录入。</p>
        </div> : null}
      </div>
      {tickets.length > 0 ? <div className="mt-4 space-y-3" aria-label={`${directionLabels[direction]}的票`}>{tickets.map((ticket, index) => <article key={ticket.id} data-testid={`ticket-${ticket.id}`} aria-label={`${directionLabels[direction]}第 ${index + 1} 张票 ${ticket.serviceNumber || "车次未填"} ${statusLabels[ticket.status]}`} className="min-w-0 rounded-xl border border-line bg-surface p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2"><h5 className="text-title font-semibold">第 {index + 1} 张 {ticket.serviceNumber || "车次未填"}</h5><span className={`inline-flex h-(--chip-h) items-center rounded-full px-2.5 text-label font-medium ${ticket.status === "active" ? "bg-success-bg text-success" : ticket.status === "draft" ? "bg-warning-bg text-warning" : "bg-sunken text-ink-tertiary"}`}>{statusLabels[ticket.status]}</span></div>
        <TicketDetails ticket={ticket} />
        <p className="mt-2 text-caption text-ink-tertiary">{ticket.importSource ? "从截图识别、由你核对过，不等于官方出票信息；原图没有保存。" : null}{ticket.confirmedAt ? `${formatDayDate(chinaDateTimeInput(ticket.confirmedAt).slice(0, 10))} 确认` : "还没确认"}</p>
        {ticket.status === "active" && ticket.confirmedAt ? <JourneyChain ticket={ticket} events={plan.events} places={plan.places ?? []} /> : null}
        {ticket.status === "draft" ? <p className="mt-2 text-sm leading-6 text-graphite">草稿不影响日程，确认后才算数。</p> : null}
        {ticket.costAllocation?.kind === "existing" ? <p className="mt-2 text-sm leading-6 text-graphite">票价已算在原来那笔交通费里，不再另记；退款在预算里登记。</p> : null}
        {needsCostReview(plan, ticket) ? <div className="mt-3 rounded-lg bg-warning-bg px-4 py-3 text-small text-warning"><p>{ticket.costAllocation ? "这张票的费用还没定怎么记，暂时没算进预算。" : "这张票是旧版录入的，费用还没定怎么记，原来的金额没变。"}</p>{plan.isCurrent ? <button type="button" className="btn-secondary mt-2" disabled={busy} onClick={() => { setOperation({ kind: "resolve_cost", ticketId: ticket.id }); setCostChoice("pending"); setOperationAcknowledged(false); setEditorOpen(false); requestAnimationFrame(() => reveal(operationTitle)); }}>定一下怎么记账</button> : null}</div> : null}
        {ticket.status === "cancelled" || ticket.status === "replaced" ? <p className="mt-2 break-words text-sm leading-6 text-graphite">这张票已作废，不再影响日程。已付的钱还在预算里，退款记得去登记。</p> : null}
        {plan.isCurrent && (ticket.status === "active" || ticket.status === "draft") ? <div className="mt-3 flex flex-wrap gap-2 pt-4 border-t border-line-hairline">
          <button type="button" data-review="open-ticket-edit" disabled={busy} onClick={() => openEditor(ticket, true)} className="btn-secondary">{ticket.status === "draft" ? "编辑草稿" : "补充信息"}</button>
          {ticket.status === "active" ? <button type="button" disabled={busy} onClick={() => openEditor(ticket)} className="btn-secondary">改签 / 换票</button> : null}
          <button type="button" disabled={busy} onClick={() => { setOperation({ kind: ticket.status === "draft" ? "activate_draft" : "cancel", ticketId: ticket.id }); setOperationAcknowledged(false); setDuplicateDecision(""); setCostChoice("pending"); setEditorOpen(false); requestAnimationFrame(() => reveal(operationTitle)); }} className={ticket.status === "draft" ? "app-primary-cta inline-flex h-(--control-h-md) items-center justify-center gap-2 px-4 text-label font-semibold focus-visible:shadow-ring-focus" : "btn-ghost ml-auto text-label text-danger"}>{ticket.status === "draft" ? "确认这张票" : "登记退票"}</button>
        </div> : null}
      </article>)}</div> : null}
      {operation && target ? <section ref={operationPanel} aria-label={operation.kind === "cancel" ? "退票事实确认" : operation.kind === "resolve_cost" ? "票费归属确认" : "草稿票面确认"} className="mt-4 rounded-md border border-sage bg-white p-4">
        <h4 ref={operationTitle} tabIndex={-1} className="mb-3 text-base font-semibold">{operation.kind === "cancel" ? "核对指定退票" : operation.kind === "resolve_cost" ? "核对票费归属" : "核对草稿票面"}</h4>
        <TicketDetails ticket={target} />
        <p className="mt-2 break-all text-xs text-graphite">指定票据：{target.id}</p>
        <p className="mt-3 text-sm leading-6 text-graphite">{operation.kind === "cancel" ? "仅将这张票记为已退票，其他同行有效票继续保留。原付款不会自动清零；请在预算中记录已确认退款。" : operation.kind === "resolve_cost" ? "只核对这张票的费用归属，原票状态、其他同行票及已有付款退款保持不变。" : "确认后成为有效票。接驳或票面资料不足时会保存事实并显示待补提醒。"}</p>
        {draftDuplicates.length > 0 ? <div className="mt-3 rounded-md bg-clay-soft p-3 text-sm leading-6"><p>当前计划已有疑似同票，请重新核对本次关系：{draftDuplicates.map((hint) => hint.reason).join("；")}。</p><label className="mt-2 block">草稿与已有票的关系<select aria-label="草稿与已有票的关系" value={duplicateDecision} className="field-control mt-1" disabled={busy} onChange={(event) => { setDuplicateDecision(event.target.value as typeof duplicateDecision); setOperationAcknowledged(false); }}><option value="">请选择</option><option value="same">同一张票，跳过生效</option><option value="companion">不同同行者的独立票</option></select></label></div> : null}
        {operation.kind !== "cancel" && !skipDuplicate ? <TicketCostChoice plan={plan} eventId={target.eventId} choice={costChoice} disabled={busy} onChange={(value) => { setCostChoice(value); setOperationAcknowledged(false); }} /> : null}
        {!operationValid ? <p className="mt-3 text-sm text-clay-ink">该票状态已经变化，请关闭并重新选择。</p> : null}
        {!skipDuplicate ? <label className="mt-3 flex min-h-12 items-start gap-3 text-sm leading-6"><input type="checkbox" checked={operationAcknowledged} disabled={!plan.isCurrent || busy || !operationValid} onChange={(event) => setOperationAcknowledged(event.target.checked)} className="mt-1 size-5 shrink-0" />{operation.kind === "cancel" ? "我已在官方平台办妥这张票的退票" : operation.kind === "resolve_cost" ? "我已核对这张票与所选费用的归属" : "我已核对这张草稿，确认是已购有效票"}</label> : null}
        <div className="mt-3 flex flex-wrap gap-2"><button type="button" disabled={!plan.isCurrent || busy || !operationValid || !skipDuplicate && (!operationAcknowledged || draftDuplicates.length > 0 && !duplicateDecision)} onClick={async () => {
          if (skipDuplicate) { setOperation(null); setOperationAcknowledged(false); setFeedback({ error: false, message: "已跳过同一张票。草稿保持未生效，票据与费用没有增加。" }); return; }
          const action: TicketAction = operation.kind === "cancel" ? { action: "cancel", ticketId: target.id, acknowledged: true }
            : operation.kind === "resolve_cost" ? { action: "resolve_cost", ticketId: target.id, costAllocation: selectedCostAllocation(plan, target.eventId, costChoice), acknowledged: true }
            : { action: "activate_draft", ticketId: target.id, costAllocation: selectedCostAllocation(plan, target.eventId, costChoice), importResolution: duplicateDecision === "companion" ? "companion" : "new", acknowledged: true };
          if (await save(action)) setOperation(null);
        }} className="app-primary-cta inline-flex h-(--control-h-md) items-center justify-center gap-2 px-4 text-label font-semibold focus-visible:shadow-ring-focus">{busy ? "正在保存…" : skipDuplicate ? "跳过这张草稿" : operation.kind === "cancel" ? "确认记录退票" : operation.kind === "resolve_cost" ? "确认费用归属" : "确认草稿生效"}</button><button type="button" disabled={busy} onClick={() => { setOperation(null); setOperationAcknowledged(false); }} className="btn-secondary">取消操作</button></div>
      </section> : null}
      {editorOpen && draft ? <section ref={editor} data-review="ticket-editor" aria-label="录入车票" className="mt-4 min-w-0 rounded-xl border border-accent-line bg-surface p-6">
        <h4 ref={editorTitle} tabIndex={-1} className="text-base font-semibold">{importReview ? `核对识别出的${directionLabels[direction]}车票` : editTicketId ? edited?.status === "draft" ? "编辑草稿" : "补充这张票的信息" : replacementId ? "改签 / 换票" : `手动录入${directionLabels[direction]}的票`}</h4>
        <p className="mt-2 text-sm leading-6 text-graphite">{editTicketId && edited?.status === "active" ? ticketTimingError(edited) ? "到达时间早于出发时间，改一下日期或时刻。" : "可以补上空着的信息；改签过的票请用「改签 / 换票」。" : "先填车次、时间和票价，其余可以以后再补。"}</p>
        {editTicketId && edited?.status === "draft" ? <p className="mt-2 text-xs text-graphite">改完仍是草稿，需要再确认一次。</p> : null}
        {editedOrigin && !editedOrigin.applicable ? <p role="status" className="mt-3 rounded-md bg-warning-bg p-3 text-sm leading-6 text-warning">{editedOrigin.reason} 展开「出门和到站后的路程」，确认起点和路上要多久再保存。</p> : null}
        {replacementId ? <div className="mt-4 rounded-md border border-sand bg-shell p-3" aria-label="要换掉的票"><h5 className="mb-2 text-sm font-semibold">要换掉的票</h5>{replaced ? <TicketDetails ticket={replaced} /> : <p>原来的票已经不在了。</p>}</div> : null}
        <form onSubmit={submit} className="mt-4">
          <TicketFields draft={draft} setDraft={(next) => { setDraft(next); setAcknowledged(false); }} events={plan.events} places={plan.places ?? []} disabled={!plan.isCurrent || busy} activeTicket={editTicketId && edited?.status === "active" ? edited : undefined} />
          {!editTicketId ? <TicketCostChoice plan={plan} eventId={event.id} choice={costChoice} disabled={busy} onChange={(value) => { setCostChoice(value); setAcknowledged(false); }} /> : null}
          <details className="mt-4 rounded-lg bg-sunken p-4" open={Boolean(replacementId)}><summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold">{replacementId ? "新票预览" : "预览"}</summary><div className="mt-2" aria-label="新票预览"><TicketDetails ticket={draftCore(draft)} /></div></details>
          {replacementId ? <p className="mt-3 text-sm leading-6 text-graphite">只换掉上面这一张，同行人的票不受影响；新票票价和旧票退款在预算里分别登记。</p> : null}
          {!replacementValid ? <p className="mt-3 text-sm text-clay-ink">原来的票已经失效，收起后重新选一张。</p> : null}
          {!editValid ? <p className="mt-3 text-sm text-clay-ink">这张票刚刚有了变化，收起后重新打开。</p> : null}
          <label className="mt-3 flex min-h-12 items-start gap-3 text-sm leading-6"><input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} disabled={!plan.isCurrent || busy || !replacementValid || !editValid} className="mt-1 size-5 shrink-0" />{editTicketId ? editedOrigin && !editedOrigin.applicable ? "我核对过起点、时间和这次的改动" : "我核对过这次补充的信息" : replacementId ? "我已在官方平台办好改签 / 换票" : "这张票已经买好，信息核对无误"}</label>
          <div className="mt-3 flex flex-wrap justify-end gap-2">
            <button type="button" disabled={busy} onClick={() => { setEditorOpen(false); setAcknowledged(false); }} className="btn-ghost">先收起</button>
            {!replacementId && !editTicketId ? <button type="submit" value="draft" disabled={!plan.isCurrent || busy} className="btn-secondary">保存草稿</button> : null}
            <button type="submit" value="active" disabled={!plan.isCurrent || busy || !acknowledged || !replacementValid || !editValid} className="app-primary-cta inline-flex h-(--control-h-md) items-center justify-center gap-2 px-4 text-label font-semibold focus-visible:shadow-ring-focus">{busy ? "正在保存…" : editTicketId ? edited?.status === "draft" ? "保存草稿" : "保存" : replacementId ? "确认换票" : "保存这张票"}</button>
          </div>
        </form>
      </section> : null}
    </>}
  </section>;
}

export function TransportOverview({ tripId, plan, onSaved, direction, onDirectionChange }: { tripId: string; plan: PlanVersionClient; onSaved: (plan: PlanVersionClient) => void; direction: TicketDirection; onDirectionChange: (direction: TicketDirection) => void }) {
  return <section className="transport-atlas mt-4 min-w-0 max-w-(--w-narrow)" aria-label="往返交通">
    <h3 className="flex items-center gap-2 font-serif text-h3 text-ink">去程和回程，从出门到抵达</h3>
    <p className="mt-2 text-sm leading-6 text-graphite">录入买好的车票或机票，日程会按票上的时间排。</p>
    {!plan.isCurrent ? <p className="mt-3 rounded-md bg-info-bg p-3 text-sm leading-6 text-info">这是旧版本，只能查看当时的票。</p> : null}
    {!plan.requirementUpToDate && plan.isCurrent ? <p className="mt-3 rounded-md bg-warning-bg p-3 text-sm leading-6 text-warning">你改过需求，这一版行程还没更新；票照样可以录。</p> : null}
    <div className="mt-4 inline-flex rounded-full bg-sunken p-1" data-review="transport-directions" aria-label="交通方向">{directions.map((value) => <button type="button" key={value} aria-pressed={direction === value} onClick={() => onDirectionChange(value)} className="inline-flex h-(--control-h-sm) flex-1 items-center justify-center gap-2 rounded-full px-4 text-label text-ink-secondary aria-pressed:bg-surface aria-pressed:text-ink aria-pressed:shadow-elev-1 focus-visible:shadow-ring-focus sm:flex-none">{directionLabels[value]}</button>)}</div>
    {directions.map((value) => <DirectionSection key={`${tripId}/${value}`} tripId={tripId} plan={plan} direction={value} hidden={direction !== value} onSaved={onSaved} />)}
  </section>;
}
