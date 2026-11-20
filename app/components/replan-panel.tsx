"use client";
import { businessFetch } from "@/lib/business-fetch";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { BadgeCheck, CircleDashed, ChevronDown, Info, LoaderCircle, Sparkles, RotateCcw, ShieldCheck } from "lucide-react";
import { formatMoneyRange } from "@/lib/budget";
import { sanitizeTravelerText } from "@/lib/content-sanitizer";
import { formatDayDate, formatMoment } from "@/lib/trip-format";
import { getTripHardTimeConstraints } from "@/lib/trip-hard-constraints";
import type { ReplanCandidateView } from "@/lib/replan-service";
import { reasonRequestsIndoor, type ReplanGoal } from "@/lib/replan-goal";
import type { PlanRequestState, PlanVersionClient } from "./plan-overview";

const btnText = "-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)";
const detailsSummary = "flex min-h-(--control-h-md) cursor-pointer list-none items-center gap-2 text-small font-medium text-ink-secondary hover:text-ink [&::-webkit-details-marker]:hidden";
const chip = "inline-flex h-(--chip-h) items-center gap-1 rounded-full px-2.5 text-caption font-medium";

export function ReplanPanel({ tripId, plan, requestState, onSaved, onOpenRequirements, initialGoal }: { tripId: string; plan: PlanVersionClient; requestState: PlanRequestState; onSaved: (plan: PlanVersionClient) => void; onOpenRequirements?: () => void; initialGoal?: ReplanGoal | null }) {
  const [reason, setReason] = useState("");
  const [goal, setGoal] = useState<ReplanGoal | null>(initialGoal ?? null);
  const [exposureConfirmations, setExposureConfirmations] = useState<string[]>([]);
  const [candidate, setCandidate] = useState<ReplanCandidateView | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "success" | "info"; text: string } | null>(null);
  const [error, setError] = useState("");
  const [needsRequest, setNeedsRequest] = useState(false);
  const controller = useRef<AbortController | null>(null), lock = useRef(false), sequence = useRef(0);
  const endpoint = `/api/trips/${tripId}/replan`;
  useEffect(() => {
    if (!initialGoal) return;
    setGoal(initialGoal); setReason(initialGoal.quote); setCandidate(null); setExposureConfirmations([]);
  }, [initialGoal]);
  const read = useCallback(async () => {
    const run = ++sequence.current;
    try {
      const response = await businessFetch(endpoint, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      if (run !== sequence.current) return;
      setCandidate(initialGoal && JSON.stringify(body.candidate?.goal) !== JSON.stringify(initialGoal) ? null : body.candidate); setCanUndo(body.canUndo); setExposureConfirmations([]); setError("");
    } catch (error) { if (run === sequence.current) setError(error instanceof Error ? error.message : "读取失败，请重试。"); }
  }, [endpoint, initialGoal]);
  useEffect(() => { const requestSequence = sequence; void read(); return () => { requestSequence.current++; controller.current?.abort(); }; }, [read, plan.id, plan.editRevision]);
  useEffect(() => {
    if (message?.tone === "success") {
      const timer = window.setTimeout(() => setMessage(null), 3000);
      return () => window.clearTimeout(timer);
    }
  }, [message]);
  async function submit(action: "preview" | "apply" | "cancel" | "undo") {
    if (lock.current) return;
    lock.current = true; setBusy(action); setMessage(null); setError(""); setNeedsRequest(false);
    const requestController = new AbortController(); controller.current = requestController;
    const run = ++sequence.current;
    const timer = window.setTimeout(() => requestController.abort(), 110_000);
    try {
      const payload = action === "preview" ? { action, reason, goal, expectedPlanVersion: plan.versionNumber, expectedEditRevision: plan.editRevision ?? 0, expectedRequestRevision: requestState.requestRevision }
        : action === "undo" ? { action, expectedPlanVersion: plan.versionNumber, expectedEditRevision: plan.editRevision ?? 0, expectedRequestRevision: requestState.requestRevision }
        : { action, candidateId: candidate?.id, expectedCandidateRevision: candidate?.revision, ...(action === "apply" ? { exposureConfirmations } : {}) };
      const response = await businessFetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: requestController.signal });
      const body = await response.json();
      if (run !== sequence.current) return;
      if (!response.ok) { setNeedsRequest(Boolean(body.requirementChange)); throw new Error(body.error); }
      if (body.outcome === "applied") { setCandidate(null); setCanUndo(true); setMessage({ tone: "success", text: `已应用到版本 ${body.plan.versionNumber}，日程、地图、预算和清单已同步。` }); onSaved(body.plan); }
      else if (body.cancelled) { setCandidate(null); setMessage({ tone: "success", text: "已取消候选，当前行程保持不变。" }); }
      else { setCandidate(body.candidate); setExposureConfirmations([]); setMessage({ tone: "info", text: body.outcome === "review_required" ? "复核发现方案或关联状态有变化。已更新下方预览，请再次核对后应用。" : "候选已生成，当前行程尚未改变。" }); }
    } catch (error) {
      if (run === sequence.current) setError(requestController.signal.aborted ? "等待已取消或超时，请重新读取核对；未收到响应不代表一定未保存。" : error instanceof Error ? error.message : "保存失败，请重新读取核对。");
    } finally { window.clearTimeout(timer); if (run === sequence.current) { setBusy(null); lock.current = false; } }
  }
  const ready = requestState.confirmed && !requestState.hasUnsavedEdits;
  const hardTimes = getTripHardTimeConstraints(plan.requestSnapshot);
  const lockedEvents = plan.events.filter((event) => event.locked);
  const activeTickets = (plan.tickets ?? []).filter((ticket) => ticket.status === "active");
  const paidCosts = plan.costs.filter((cost) => cost.paymentStatus === "paid");
  const n = lockedEvents.length - 5;
  if (!plan.isCurrent) return <div className="rounded-lg bg-sunken px-4 py-6 text-center text-small text-ink-secondary"><p>这是旧版本，只能查看。</p><p className="mt-1">这是旧版本，回到当前计划后才能调整行程。</p><Link href={`/trips/${tripId}?view=replan`} className="btn-secondary mt-3">回到当前计划</Link></div>;
  return <>
  <section className="rounded-xl border border-line-hairline bg-surface shadow-elev-1" aria-labelledby="replan-panel-title">
    <header className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-6 gap-y-2 px-5 pt-5 md:px-6 md:pt-6"><div><h3 id="replan-panel-title" className="flex items-center gap-2 font-serif text-h3 text-ink"><Sparkles className="size-5 text-accent" aria-hidden="true" />调整剩余旅行</h3><p className="mt-1 max-w-measure text-small text-ink-secondary">说说发生了什么，先比较变化，再决定是否应用。已确定安排、有效票据和费用会受到保护。</p></div>
      <button type="button" disabled={!!busy} onClick={() => { void read(); }} className="btn-ghost">重新读取</button></header>
    {message && <p role="status" aria-live="polite" className={message.tone === "success" ? "mt-3 px-5 text-small text-success md:px-6" : "mt-3 px-5 text-small text-ink-secondary md:px-6"}>{message.text}</p>}
    {error && <div role="alert" className="mx-5 mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-danger-line bg-danger-bg px-4 py-3 text-small text-danger md:mx-6"><p className="min-w-0 flex-1">{error}</p><button type="button" className={btnText + " shrink-0 text-danger"} onClick={() => { void read(); }}>重新读取</button>{needsRequest && <a href="#request-workspace" onClick={(event) => { if (onOpenRequirements) { event.preventDefault(); onOpenRequirements(); } }} className={btnText + " shrink-0"}>修改并确认旅行需求</a>}</div>}
    <div className="space-y-8 px-5 pb-5 pt-4 md:px-6 md:pb-6">
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_var(--w-aside)]" data-testid="replan-workbench">
    <div className="min-w-0">
    
    {!ready && <p className="mt-4 rounded-lg border border-warning-line bg-warning-bg px-4 py-3 text-small text-warning">请先保存并确认旅行需求。 <a href="#request-workspace" onClick={(event) => { if (onOpenRequirements) { event.preventDefault(); onOpenRequirements(); } }} className={btnText}>前往旅行需求</a></p>}
    <label htmlFor="replan-reason" className="mt-5 block text-label text-ink">这次想怎么调整？</label>
    <textarea id="replan-reason" maxLength={600} rows={3} value={reason} disabled={!!busy} onChange={(e) => { setReason(e.target.value); if (!reasonRequestsIndoor(e.target.value)) setGoal(null); setCandidate(null); setExposureConfirmations([]); }} placeholder="例如：下雨了，把下午的户外游览改为室内；晚起一小时；不去某个景点" className="mt-2 block min-h-24 w-full rounded-lg border border-line bg-surface px-3 py-2.5 text-body text-ink placeholder:text-ink-tertiary hover:border-line-strong focus-visible:border-accent disabled:bg-sunken disabled:text-ink-disabled" />
    <p className="mt-3 text-caption text-ink-tertiary">常见情况</p>
    <div className="mt-2 flex flex-wrap gap-2">{[{ label: "下雨了，把户外活动换成室内场馆", text: "下雨了，把户外活动换成室内场馆" }, { label: "节奏慢一点，每天晚起一小时", text: "节奏慢一点，每天晚起一小时" }, { label: "多安排地道老字号小吃与夜宵", text: "多安排地道老字号小吃与夜宵" }, { label: "压缩整体花销，换更高性价比方案", text: "压缩整体花销，换更高性价比方案" }, { label: "减少步行爬坡，优化省力交通接驳", text: "减少步行爬坡，优化省力交通接驳" }, { label: "提前返程衔接，留足去车站买特产时间", text: "提前返程衔接，留足去车站买特产时间" }].map((preset) => <button type="button" disabled={!!busy} onClick={() => { setReason(preset.text); setGoal(null); setCandidate(null); setExposureConfirmations([]); }} key={preset.label} className="inline-flex h-(--chip-h) items-center rounded-full border border-line px-3 text-caption text-ink-secondary hover:bg-hover active:bg-pressed disabled:text-ink-disabled">{preset.label}</button>)}</div>
    <div data-review="replan-goal">{!(goal || reasonRequestsIndoor(reason)) && <p className="mt-3 text-caption text-ink-tertiary">室内替换尚未选择目标；输入调整原因或从天气提醒进入后，可核对日期与活动。</p>}
    {(goal || reasonRequestsIndoor(reason)) && <fieldset className="mt-3 rounded-lg bg-sunken p-4" disabled={!!busy} aria-label="室内替换目标">
      <legend className="flex flex-wrap items-center justify-between gap-3 text-label font-semibold text-ink"><span>核对替换日期与活动</span>{goal && <button type="button" disabled={!!busy} className={btnText} onClick={() => { setGoal(null); setCandidate(null); }}>清除已选目标，按原话重新识别</button>}</legend>
      <p className="mb-2 text-sm text-graphite">只替换选中的具体参观活动。天气预报不代表场所关闭；未知环境仍需核对。</p>
      <label className="block text-label text-ink">日期<select value={goal?.targetDate ?? ""} onChange={(event) => { setGoal({ version: 1, kind: "indoor_replacement", targetDate: event.target.value || null, eventIds: [], quote: reason || "改为室内活动" }); setCandidate(null); }} className="field-control mt-2 block w-full">
        <option value="">按你写的日期</option>{[...new Set(plan.events.filter((event) => event.type === "activity").map((event) => event.date))].map((date) => <option key={date} value={date}>{date}</option>)}
      </select></label>
      <div className="mt-2 space-y-2">{plan.events.filter((event) => event.type === "activity" && (!goal?.targetDate || event.date === goal.targetDate)).map((event) => <label key={event.id} className="flex items-start gap-2 text-sm"><input type="checkbox" className="size-5 accent-accent" checked={goal?.eventIds.includes(event.id) ?? false} onChange={(input) => { setGoal({ version: 1, kind: "indoor_replacement", targetDate: goal?.targetDate ?? null, quote: reason || "改为室内活动", eventIds: input.target.checked ? [...(goal?.eventIds ?? []), event.id] : (goal?.eventIds ?? []).filter((id) => id !== event.id), ...(goal?.weatherBasis ? { weatherBasis: goal.weatherBasis } : {}) }); setCandidate(null); }} />{formatDayDate(event.date)} {event.startTime} {event.title}</label>)}</div>
      {goal?.weatherBasis && <p className="mt-2 text-xs text-graphite">来自天气提醒；生成和应用时都会重新检查日期、位置和预报时效。</p>}
    </fieldset>}</div>

    <footer className="mt-4 flex flex-wrap items-center justify-end gap-3">
      {!ready && <p className="mr-auto text-caption text-ink-tertiary">请先保存并确认旅行需求。 <a href="#request-workspace" onClick={(event) => { if (onOpenRequirements) { event.preventDefault(); onOpenRequirements(); } }} className={btnText}>前往旅行需求</a></p>}
      {ready && reason.trim().length < 2 && <p className="mr-auto text-caption text-ink-tertiary">先写一句想怎么调整。</p>}
      {busy && busy !== "cancel" && <button type="button" onClick={() => controller.current?.abort()} className="btn-ghost">停止等待</button>}
      {canUndo && <button type="button" disabled={!!busy || !ready} onClick={() => { void submit("undo"); }} className="btn-secondary"><RotateCcw className="size-4" aria-hidden="true" />预览撤销上次调整</button>}
      <button type="button" aria-busy={busy === "preview"} onClick={() => { void submit("preview"); }} disabled={!!busy || !ready || reason.trim().length < 2} className="app-primary-cta inline-flex h-(--control-h-md) items-center justify-center gap-2 px-4 text-label max-md:h-(--touch-min)">{busy === "preview" && <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" aria-hidden="true" />}{busy === "preview" ? "正在规划…" : "生成调整预览"}</button>
    </footer>
    </div>
    <aside className="min-w-0 lg:border-l lg:border-line-hairline lg:pl-8" aria-label="这些不会被改动">
      <h4 className="flex items-baseline gap-2 text-title text-ink"><ShieldCheck className="size-4 text-ink-tertiary" aria-hidden="true" />这些不会被改动</h4>
      <dl className="mt-5 space-y-5 text-sm leading-6">
        <div><dt className="font-semibold text-ink">不能改的时间</dt><dd className="mt-2 flex flex-wrap gap-2">{hardTimes.length ? hardTimes.map((constraint) => <span key={`${constraint.kind}-${constraint.date}`} className="inline-flex h-(--chip-h) items-center gap-1 rounded-full bg-warning-bg px-2.5 text-caption font-medium text-warning">{formatDayDate(constraint.date)} {constraint.label}</span>) : <span className="text-graphite">没有定死的出发或返程时间</span>}</dd></div>
        <div><dt className="font-semibold text-ink">锁定的安排</dt><dd><p className="mt-2 text-graphite">{lockedEvents.length ? `这 ${lockedEvents.length} 项安排不会挪动。` : "还没有锁定的安排。在时间轴里锁定后，调整时不会动它。"}</p>{lockedEvents.length > 0 && <ul className="mt-2 space-y-1 text-small text-ink-secondary">{lockedEvents.slice(0, 5).map((event) => <li key={event.id}>{formatDayDate(event.date)} {event.startTime} {event.title}</li>)}</ul>}{lockedEvents.length > 5 && <p className="mt-2 text-caption text-ink-tertiary">还有 {n} 项</p>}</dd></div>
        <div><dt className="font-semibold text-ink">车票和已付费用</dt><dd className="mt-2 text-graphite">{activeTickets.length} 张票、{paidCosts.length} 笔已付费用不会被改动。取消安排不会自动退款。</dd></div>
      </dl>
    </aside>
    </div>
    </div>
  </section>
  {candidate && <section className="mt-8 rounded-xl border border-line-hairline bg-surface shadow-elev-1" data-testid="replan-preview">
    <header className="px-5 pt-5 md:px-6 md:pt-6"><h4 className="font-serif text-h3 text-ink">{candidate.kind === "undo" ? "撤销预览" : "方案对比"}</h4><p className="mt-1 max-w-measure text-small text-ink-secondary">共 {candidate.changes.length} 处变化</p></header>
    <div className="space-y-8 px-5 pb-5 pt-4 md:px-6 md:pb-6">
      {candidate.goal && <div className="rounded-lg bg-sunken p-4 text-small" aria-label="替换目标核对"><p>目标：{candidate.goal.targetDate ?? "所选日期"} · {candidate.goal.eventIds.map((id) => plan.events.find((event) => event.id === id)?.title ?? id).join("、")} → 具体室内活动</p>
        <p className="mt-1">{candidate.goalReview?.status === "satisfied" ? "活动环境已有对应依据；开放与预约仍按各自来源判断。" : "室内环境仍是建议，请逐项核对。"}</p>
        {candidate.goalReview?.confirmationEventIds.map((id) => <label key={id} className="mt-3 flex gap-2"><input type="checkbox" className="size-5 accent-accent" checked={exposureConfirmations.includes(id)} disabled={!!busy} onChange={(event) => setExposureConfirmations((items) => event.target.checked ? [...items, id] : items.filter((item) => item !== id))} /><span>我已核对“{candidate.plan.events.find((event) => event.id === id)?.title}”本次活动为室内（不代表营业、预约或运营条件已核验）</span></label>)}
      </div>}
      <dl className="mt-4 grid gap-4 sm:grid-cols-3">
        <div><dt className="text-caption text-ink-tertiary">去掉</dt><dd className="text-body text-ink">{candidate.summary.removed.join("、") || "无"}</dd></div>
        <div><dt className="text-caption text-ink-tertiary">换成</dt><dd className="text-body text-ink">{candidate.summary.added.join("、") || "仅调整时间或备注"}</dd></div>
        <div><dt className="text-caption text-ink-tertiary">预算</dt><dd className="text-body text-ink tabular-nums">{formatMoneyRange(candidate.budget.before.totalMinCents, candidate.budget.before.totalMaxCents)} → {formatMoneyRange(candidate.budget.after.totalMinCents, candidate.budget.after.totalMaxCents)}</dd></div>
      </dl>
      <ul className="mt-4 divide-y divide-line-hairline">{candidate.changes.map((change) => {
        const status = !change.after ? { label: "移除", tone: "bg-sunken text-ink-secondary", icon: CircleDashed }
          : !change.before ? { label: candidate.kind === "undo" ? "恢复" : "新增", tone: "bg-success-bg text-success", icon: BadgeCheck }
            : change.before.title !== change.after.title ? { label: "替换", tone: "bg-info-bg text-info", icon: Info }
              : { label: "调整", tone: "bg-sunken text-ink-secondary", icon: CircleDashed };
        const StatusIcon = status.icon;
        const title = change.before?.title ?? change.after?.title;
        const changed = !change.after || Boolean(change.before && change.before.title !== change.after.title);
        return <li key={change.eventId} className="py-4">
          <p className="flex flex-wrap items-center text-body font-medium text-ink"><span className={chip + " " + status.tone}><StatusIcon className="size-3.5" aria-hidden="true" />{status.label}</span><span className="ml-2">{title}</span></p>
          <div className="mt-2 grid gap-3 text-sm leading-6 sm:grid-cols-2"><div className={changed ? "text-ink-tertiary line-through decoration-line-strong" : undefined}><span className="text-caption text-ink-tertiary">原安排</span><p>{change.before ? formatDayDate(change.before.date) + " " + change.before.startTime + "–" + change.before.endTime + " " + change.before.title : "无"}</p></div><div><span className="text-caption text-ink-tertiary">新安排</span><p>{change.after ? formatDayDate(change.after.date) + " " + change.after.startTime + "–" + change.after.endTime + " " + change.after.title : "取消这项活动"}</p><p className="text-graphite">{change.after?.locationName} {change.after?.note ? sanitizeTravelerText(change.after.note) : ""}</p></div></div>
        </li>;
      })}</ul>
      <details className="group mt-4 text-sm"><summary className={detailsSummary}>路线、红线与清单影响<ChevronDown aria-hidden="true" className="size-4 transition-transform duration-(--dur-fast) group-open:rotate-180" /></summary><p className="leading-6">{candidate.plan.routeLegs.length} 段路线 · {candidate.checklist.filter((i) => !i.deleted && !i.orphaned).length} 项准备事项</p>{candidate.redlines.map((r) => <p key={r.input.id} className="mt-2 leading-6">{r.input.direction === "return" ? "返程" : "出发"}：建议 {formatMoment(r.suggestedAt)}；{r.precision === "verified" ? "按所列来源核验" : "估算 / 待确认"}。{r.reason}</p>)}<ul className="mt-2 list-disc space-y-2 pl-5">{candidate.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul></details>
      <footer className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line-hairline px-5 py-4 md:px-6"><p className="text-caption text-ink-tertiary">最近核验：{formatMoment(candidate.verifiedAt)}。应用时会重新检查当前时钟；已经赶不上会拒绝，实质变化会重新展示预览。</p><div className="flex flex-wrap items-center justify-end gap-3"><button type="button" disabled={!!busy} onClick={() => { void submit("cancel"); }} className="btn-secondary">取消这份候选</button><button type="button" aria-busy={busy === "apply"} disabled={!!busy || !ready} onClick={() => { void submit("apply"); }} className="app-primary-cta inline-flex h-(--control-h-md) items-center justify-center gap-2 px-4 text-label max-md:h-(--touch-min)">{busy === "apply" ? "正在复核…" : "确认应用这份方案"}</button></div></footer>
    </div>
  </section>}
  </>;
}
