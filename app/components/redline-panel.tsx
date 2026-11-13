"use client";
import { businessFetch } from "@/lib/business-fetch";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useForegroundRefresh, useTravelClock } from "./use-travel-clock";
import { useRouter } from "next/navigation";
import { BadgeCheck, CircleAlert, CircleDashed, Clock3, Plane, TrainFront, TriangleAlert } from "lucide-react";
import { defaultRedlinePreferences, type RedlinePreferences } from "@/lib/redline-preferences";
import { formatCountdown, formatRedlineTime, liveRedlineCheck, redlineNeedsAttention, redlineUrgency, reverseCandidate, type ForwardCheck, type RedlineResult } from "@/lib/redlines";
import { formatMoment } from "@/lib/trip-format";
import type { Ticket } from "@/lib/tickets";
import type { PlanVersionClient } from "./plan-overview";

const statusText = { feasible: "按现在的安排来得及", insufficient_margin: "已过建议出门时间，时间很紧", infeasible: "按估算赶不上，截止时间也还要再确认", unknown: "现在出发来不来得及，还说不准" };
const deadlineStatus = { met: "来得及", insufficient_margin: "时间很紧", missed: "赶不上截止时间", unknown: "待确认" };
const precisionText = { verified: "已核对", estimated: "估算", pending_confirmation: "待确认" };
const chip = "inline-flex h-(--chip-h) items-center gap-1 rounded-full px-2.5 text-caption font-medium";
const btnText = "-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)";
const field = "block h-(--input-h) w-full rounded-lg border border-line bg-surface px-3 text-body text-ink placeholder:text-ink-tertiary hover:border-line-strong focus-visible:border-accent disabled:bg-sunken disabled:text-ink-disabled";

function CheckDetails({ check, title }: { check: ForwardCheck | null; title: string }) {
  return <tr className="border-b border-line-hairline">
    <th scope="row" className="py-3 pr-3 text-left"><h5 className="text-small font-medium text-ink">{title}</h5></th>
    <td className="py-3 text-small tabular-nums text-ink-secondary">{check ? `${formatMoment(check.departureAt)} 出发：` : "缺少路线或截止时间，还算不出来。"}</td>
    <td className="py-3 text-small text-ink-secondary">{check ? <span className={`${chip} ${check.status === "feasible" ? "bg-success-bg text-success" : check.status === "unknown" ? "bg-sunken text-ink-secondary" : "bg-warning-bg text-warning"}`}>{statusText[check.status]}</span> : null}</td>
  </tr>;
}

function Preferences({ ticket, result, tripId, plan, onSaved, onDirty }: {
  ticket: Ticket; result: RedlineResult; tripId: string; plan: PlanVersionClient;
  onSaved: (plan: PlanVersionClient) => void; onDirty: (dirty: boolean) => void;
}) {
  const initial = ticket.redlinePreferences ?? defaultRedlinePreferences(ticket.bufferMinutes);
  const [draft, setDraft] = useState<RedlinePreferences>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  function update<K extends keyof RedlinePreferences>(key: K, value: RedlinePreferences[K]) {
    const next = { ...draft, [key]: value };
    setDraft(next); onDirty(JSON.stringify(next) !== JSON.stringify(initial));
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setSaving(true); setError("");
    try {
      const response = await businessFetch(`/api/trips/${tripId}/plans/${plan.versionNumber}/tickets`, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedEditRevision: plan.editRevision ?? 0, action: "update_redline", ticketId: ticket.id, preferences: draft }) });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "没能保存，再试一次。");
      onSaved(payload.plan);
    } catch (e) { setError(e instanceof Error ? e.message : "没能保存，再试一次。"); }
    finally { setSaving(false); }
  }
  // Local preview changes only explicit buffers and handling durations. Route
  // validation remains a server operation; a draft is never marked executable.
  const previewInput = { ...result.input, buffers: [
    { id: "draft", label: "调整后的总缓冲", reason: "未保存预览", seconds: draft.extraBufferSeconds + (draft.firstVisit ? 300 : 0) + (draft.slowWalking ? 300 : 0) + (draft.baggage === "checked" ? 300 : 0) },
  ], steps: result.input.steps.filter((s) => s.id !== "bag" || draft.baggage !== "none").map((s) => ({ ...s,
    seconds: s.id === "security" ? draft.securitySeconds : s.id === "gate" ? draft.gateWalkingSeconds : s.id === "checkin" ? draft.checkInSeconds : s.id === "bag" ? draft.bagDropSeconds : s.seconds })) };
  const preview = draft.baggage === initial.baggage && draft.minimumArrivalSeconds === initial.minimumArrivalSeconds ? reverseCandidate(previewInput) : null;
  const numeric: [keyof RedlinePreferences, string][] = [["securitySeconds", "排队、进站和安检"], ["gateWalkingSeconds", "站内步行"],
    ...(ticket.mode === "flight" ? [["checkInSeconds", "值机"], ["bagDropSeconds", "托运行李"]] as [keyof RedlinePreferences, string][] : []),
    ["extraBufferSeconds", "再多留一点时间"], ["minimumArrivalSeconds", "至少提前多久到站（可不填）"]];
  return <form onSubmit={save} className="mt-4 space-y-4">
    <p className="text-small text-ink-secondary">按你的习惯加时间。「至少提前到站」和截止时间取更早的那个。</p>
    <fieldset disabled={!plan.isCurrent || saving} className="grid gap-4 sm:grid-cols-2">
      <label className="block text-label text-ink">行李<select className={`${field} mt-2 min-w-0`} value={draft.baggage} onChange={(e) => update("baggage", e.target.value as RedlinePreferences["baggage"])}>
        <option value="unknown">还不确定</option><option value="none">轻装，不托运</option><option value="checked">大件行李，要托运</option>
      </select></label>
      <div className="flex flex-wrap gap-x-6 sm:items-end">
        <label className="flex min-h-11 items-center gap-2 text-small"><input type="checkbox" className="size-5 accent-accent" checked={draft.firstVisit} onChange={(e) => update("firstVisit", e.target.checked)} />第一次去（多留 5 分钟）</label>
        <label className="flex min-h-11 items-center gap-2 text-small"><input type="checkbox" className="size-5 accent-accent" checked={draft.slowWalking} onChange={(e) => update("slowWalking", e.target.checked)} />走得慢（多留 5 分钟）</label>
      </div>
      {numeric.map(([key, label]) => <label key={key} className="block text-label text-ink">{label}<span className="relative mt-2 block"><input type="number" inputMode="numeric" min="0" max="240" step="1" required={key !== "minimumArrivalSeconds"} className={`${field} pr-12 tabular-nums`}
        value={draft[key] === null ? "" : Number(draft[key]) / 60} onChange={(e) => update(key, e.target.value === "" && key === "minimumArrivalSeconds" ? null : Number(e.target.value) * 60)} /><span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-small text-ink-tertiary">分钟</span></span></label>)}
    </fieldset>
    {error ? <p role="alert" className="mt-3 flex items-start gap-3 rounded-lg border border-danger-line bg-danger-bg px-4 py-3 text-small text-danger">{error}</p> : null}
    <footer className="flex flex-wrap items-center justify-end gap-3">
      {dirty ? <p className="mr-auto text-small text-warning">改了还没保存，上面的出门时间暂时不准。{preview ? `按新条件估算，最晚 ${formatMoment(preview)} 出门；保存后会重新核对。` : "保存后会重新算出门时间。"}</p> : null}
      {plan.isCurrent ? <>{!dirty ? <p className="text-caption text-ink-tertiary">改了条件才能保存</p> : null}<button type="submit" className="app-primary-cta inline-flex h-(--control-h-md) items-center justify-center gap-2 px-4 text-label max-md:h-(--touch-min)" disabled={saving || !dirty}>{saving ? "正在保存…" : "保存并重新计算"}</button></> : <p className="text-small">历史版本只读；红线仅供查看历史依据。</p>}
    </footer>
  </form>;
}

export function RedlinePanel({ tripId, plan, onSaved, onlyRisks = false }: { tripId: string; plan: PlanVersionClient; onSaved: (plan: PlanVersionClient) => void; onlyRisks?: boolean }) {
  const router = useRouter();
  const [results, setResults] = useState<RedlineResult[] | null>(null);
  const [error, setError] = useState("");
  const { now, message: clockMessage, reliable, calibrate, invalidate } = useTravelClock();
  const [dirtyIds, setDirtyIds] = useState<string[]>([]);
  const serial = useRef(0);
  const refresh = useCallback(async () => {
    const sequence = ++serial.current;
    const sent = Date.now();
    try {
      const response = await businessFetch(`/api/trips/${tripId}/plans/${plan.versionNumber}/redlines`, { cache: "no-store", signal: AbortSignal.timeout(15_000) });
      const payload = await response.json();
      if (sequence !== serial.current) return;
      if (!response.ok) throw new Error(payload.error || "没能算出出门时间，稍后再试。");
      if (plan.isCurrent && !payload.isCurrent) { setResults(null); setError("行程刚有变动，正在重新计算出门时间…"); router.refresh(); return; }
      calibrate(payload.serverNow, sent);
      setResults(payload.redlines); setError("");
    } catch (e) {
      if (sequence !== serial.current) return;
      setResults(null); invalidate(true);
      setError(e instanceof Error ? e.message : "暂时算不出出门时间，点「重新计算」再试。");
    }
  }, [tripId, plan.versionNumber, plan.isCurrent, router, calibrate, invalidate]);
  useForegroundRefresh(refresh, invalidate);
  useEffect(() => {
    const requestSerial = serial;
    return () => { requestSerial.current++; };
  }, [refresh]);
  const visibleResults = results?.filter((result) => !onlyRisks || dirtyIds.includes(result.input.id) ||
    redlineNeedsAttention(result, now ?? Date.parse(result.calculatedAt), reliable));
  if (onlyRisks && !error && (!visibleResults || visibleResults.length === 0)) return null;
  return <section id="time-redlines" aria-label="出门时间" className={`rounded-xl border border-line-hairline bg-surface shadow-elev-1 ${onlyRisks ? "px-5 py-3" : ""}`}>
    {!onlyRisks ? <header className="flex flex-wrap items-start justify-between gap-2 px-5 pt-5 md:px-6 md:pt-6">
      <div><h3 className="flex items-center gap-2 font-serif text-h3 text-ink"><Clock3 className="size-5 text-ink-tertiary" aria-hidden="true" />出门时间</h3>
      <p className="mt-1 max-w-measure text-small text-ink-secondary">按车票时间倒推，告诉你最晚几点出门。</p></div><span className="text-caption text-ink-tertiary">{clockMessage}</span>
    </header> : null}
    <div className={onlyRisks ? "" : "space-y-8 px-5 pb-5 pt-4 md:px-6 md:pb-6"}>
    {!plan.isCurrent ? <p className="mt-2 text-small text-ink-secondary">历史版本只读，以下依据不代表当前出行安排。</p> : null}
    {error ? <div role="alert" className="flex items-start gap-3 rounded-lg border border-danger-line bg-danger-bg px-4 py-3 text-small text-danger"><p>{error}</p><button type="button" className={btnText} onClick={() => void refresh()}>重新计算</button></div> : null}
    {!onlyRisks && !results && !error ? <div data-review-loading aria-busy="true" className="space-y-3"><p role="status" className="text-small text-ink-secondary">正在计算出门时间…</p><div className="h-4 w-2/3 animate-pulse rounded-md bg-sunken" /><div className="h-4 w-1/2 animate-pulse rounded-md bg-sunken" /></div> : null}
    {!onlyRisks && results?.length === 0 ? <div className="rounded-lg bg-sunken px-4 py-6 text-center text-small text-ink-secondary">还没有可用的车票或机票。录入车次和出发地点后，这里会算出最晚几点出门。</div> : null}
    <div className="divide-y divide-line-hairline">{visibleResults?.slice(0, onlyRisks ? 2 : undefined).map((r) => {
      const ticket = plan.tickets?.find((t) => t.id === r.input.id);
      if (!ticket) return null;
      const dirty = dirtyIds.includes(ticket.id);
      const urgency = redlineUrgency(r.suggestedAt, now ?? Date.parse(r.calculatedAt));
      const current = liveRedlineCheck(r, now ?? Date.parse(r.calculatedAt), reliable);
      const color = dirty || !reliable ? "bg-sunken text-ink-secondary" : current.status === "infeasible" || urgency.color === "red" ? "bg-danger-bg text-danger" : current.status === "unknown" ? "bg-sunken text-ink-secondary" : urgency.color === "orange" ? "bg-warning-bg text-warning" : urgency.color === "green" ? "bg-success-bg text-success" : "bg-sunken text-ink-secondary";
      const hasTimedEstimate = r.input.route.kind === "timed" && !r.suggestedCheck?.routeApplicable;
      const StatusIcon = dirty || !reliable ? CircleDashed : current.status === "infeasible" || urgency.color === "red" ? TriangleAlert : current.status === "unknown" ? CircleDashed : urgency.color === "orange" ? CircleAlert : urgency.color === "green" ? BadgeCheck : CircleDashed;
      const check = r.suggestedCheck === null ? current : r.suggestedCheck;
      return <article key={ticket.id} aria-label={`${r.input.direction === "departure" ? "去程" : "返程"} ${ticket.serviceNumber ?? "车次待补"}`} className={`grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 ${onlyRisks ? "py-3" : "py-4"}`} data-urgency={urgency.color}>
        {ticket.mode === "flight" ? <Plane className="mt-1 size-5 text-ink-tertiary" aria-hidden /> : <TrainFront className="mt-1 size-5 text-ink-tertiary" aria-hidden />}
        <div className={onlyRisks ? "min-w-0 flex flex-wrap items-baseline gap-x-3" : "min-w-0"}>
          <h4 className="text-caption text-ink-tertiary">{r.input.direction === "departure" ? "去程" : "返程"} · {ticket.serviceNumber || "车次待补"}{!onlyRisks ? <> · {r.input.origin} → {r.input.destination}</> : null}</h4>
          <p className={`${onlyRisks ? "text-small" : "text-h3"} font-semibold tabular-nums text-ink`}>{dirty ? "条件改了，保存后重新计算" : `${hasTimedEstimate ? "估算最晚" : "最晚"} ${formatMoment(r.suggestedAt)} 出门`}</p>
          {!onlyRisks && !dirty && urgency.remainingSeconds !== null ? <p className="text-small tabular-nums text-ink-secondary">{urgency.remainingSeconds > 0 ? `还有 ${formatCountdown(urgency.remainingSeconds)}` : "该出门了"} · {formatMoment(r.input.departureAt)} 出发</p> : null}
          {!onlyRisks ? <span className="text-caption text-ink-tertiary">{precisionText[r.precision]}</span> : null}
        </div>
        <span className={`${chip} ${color}`}><StatusIcon className="size-3.5" aria-hidden />{dirty ? "待重新计算" : !reliable ? "时间没校准" : current.status === "infeasible" ? "赶不上" : urgency.color === "red" ? "该出门了" : current.status === "unknown" ? "待确认" : urgency.color === "orange" ? "时间很紧" : urgency.color === "green" ? "来得及" : "待确认"}</span>
        {!onlyRisks ? <div className="col-span-3 min-w-0">
        {!dirty ? <p className="mt-2 text-small font-medium text-ink-secondary">{statusText[current.status]}{r.conflicts.length ? "；和前后安排有冲突" : ""}</p> : null}
        {r.conflicts.length ? <ul className="mt-2 text-small text-danger">{r.conflicts.map((c) => <li key={c}>{c}</li>)}</ul> : null}
        <div className="mt-3 flex flex-wrap items-start gap-x-6">
        <details className="min-w-0 flex-1"><summary className={`${btnText} cursor-pointer`}>怎么算的</summary>
          <p className="text-small leading-6 text-ink-secondary">{r.reason} {r.necessarySeconds === null ? "路上要多久还不确定" : `本次候选参考必要耗时 ${r.necessarySeconds / 60} 分钟`}；机动缓冲 {r.bufferSeconds / 60} 分钟。</p>
          <ul className="mt-2 space-y-1 text-small">{r.input.buffers.map((b) => <li key={b.id}>{b.label} {b.seconds / 60} 分钟：{b.reason}</li>)}{r.input.assumptions.map((a) => <li key={a}>{a}</li>)}</ul>
          <p className="mt-3 break-words text-sm">路线依据：{r.input.route.source}。适用时刻：{formatRedlineTime(r.input.route.applicableAt)}；窗口 {formatRedlineTime(r.input.route.validFrom)} 至 {formatRedlineTime(r.input.route.validUntil)}。</p>
          <div className="mt-2 text-small text-ink-secondary"><h5 className="text-small font-medium text-ink">接驳分项（仅展开，不重复计入总耗时）</h5><p>总耗时已含：{r.input.route.includedTimes.join("、") || "范围待补"}</p>
          <ol className="divide-y divide-line-hairline text-small tabular-nums">{r.input.route.details.map((s, i) => <li key={i} className="py-2">{s.label} · {s.seconds === null ? "分项耗时未知" : `${s.seconds / 60} 分钟`}</li>)}
          {check ? <>{check.timeline.map((s) => <li key={s.id} className="py-2">{s.label}：{formatMoment(s.startAt)} → {formatMoment(s.endAt)}</li>)}{check.routeBreakdown.map((s, i) => <li key={`route-${i}`} className="py-2">{s.label}：{formatMoment(s.startAt)} → {formatMoment(s.endAt)}</li>)}</> : null}</ol>
          {!r.input.route.details.length ? <p>未提供分项，不能凭空拆分总耗时。</p> : null}</div>
          {check ? <><p className="mt-2 text-small text-ink-secondary">路线来自{check.route.source}，适用 {formatMoment(check.route.validFrom)}–{formatMoment(check.route.validUntil)}。</p>
          {!check.routeApplicable ? <p className="text-small text-warning">这条路线查的不是这个出发时间，候车时间可能不同。</p> : null}
          <ul className="mt-2 space-y-2 text-small">{check.deadlines.map((d) => <li key={d.id}>
            <strong>{d.label}：{formatMoment(d.at)}</strong> · {deadlineStatus[d.status]}{d.slackSeconds !== null ? `（还剩 ${Math.round(d.slackSeconds / 60)} 分钟）` : ""}
            <p className="text-ink-secondary">{d.nature === "confirmed" ? "截止时间已确认" : d.nature === "assumed" ? "截止时间是估的" : "截止时间不清楚"} · {d.source}</p>
          </li>)}</ul></> : null}
          <h5 className="mt-4 text-small font-medium text-ink">每一段的时间</h5>
          <table className="w-full text-left"><tbody><CheckDetails title="从建议出发时刻正向复核" check={r.suggestedCheck} /><CheckDetails title="从真实当前时间正向检查" check={current} /></tbody></table>
          {ticket.mode === "train" ? <a className="mt-2 inline-flex min-h-11 items-center text-sm text-sage underline" href="https://www.12306.cn/" target="_blank" rel="noreferrer">前往 12306 核对与处理</a> : <a className="mt-2 inline-flex min-h-11 items-center text-sm text-sage underline" href="https://www.umetrip.com/" target="_blank" rel="noreferrer">前往航旅纵横核对与处理</a>}
          <p className="mt-4 text-caption text-ink-tertiary">计算版本 {r.calculationVersion} · 复核于 {formatRedlineTime(r.calculatedAt)}</p>
        </details>
        <details className="min-w-0 flex-1"><summary className={`${btnText} cursor-pointer`}>调整缓冲时间</summary>
          <Preferences ticket={ticket} result={r} plan={plan} tripId={tripId} onSaved={onSaved} onDirty={(changed) => setDirtyIds((ids) => changed ? [...new Set([...ids, ticket.id])] : ids.filter((id) => id !== ticket.id))} />
        </details>
        </div></div> : null}
      </article>;
    })}</div>
    {onlyRisks && visibleResults && visibleResults.length > 2 ? <a href={`/trips/${tripId}?view=transport`} className={btnText}>另有 {visibleResults.length - 2} 张票需要留意</a> : null}
    </div>
  </section>;
}
