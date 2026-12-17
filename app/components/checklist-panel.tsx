"use client";
import { businessFetch } from "@/lib/business-fetch";

import Link from "next/link";
import { CircleAlert, ChevronDown, CloudSun, ExternalLink, Plus, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { checklistGroups, type ChecklistAction, type ChecklistFields, type ChecklistItem, type ChecklistView } from "@/lib/checklist";
import type { PlanVersionClient } from "./plan-overview";
import type { AdvisoryItem } from "@/lib/advisories";
import { formatDayDate, formatMoment } from "@/lib/trip-format";

const blank: ChecklistFields = { title: "", group: "essentials", note: "", date: null, eventId: null };
const detailsSummary = "flex min-h-(--control-h-md) cursor-pointer list-none items-center gap-2 text-small font-medium text-ink-secondary hover:text-ink [&::-webkit-details-marker]:hidden";
const btnText = "-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)";
const chip = "inline-flex h-(--chip-h) items-center gap-1 rounded-full bg-sunken px-2.5 text-caption font-medium text-ink-secondary";
const groupDot: Record<ChecklistItem["group"], string> = { transport: "bg-cat-transit", accommodation: "bg-cat-stay", reservation: "bg-cat-ticket", essentials: "bg-cat-other" };

export function PreparationAdvisories({ advisories, checklistItems }: { advisories: AdvisoryItem[]; checklistItems: ChecklistItem[] }) {
  const now = new Date();
  const today = new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10);
  const checklistById = new Map(checklistItems.map((item) => [item.id, item]));
  const seen = new Set<string>();
  const current = advisories.filter((item) => {
    if (item.acknowledged || item.status === "known" || item.date < today) return false;
    if (item.validity === "stale" || item.validity === "failed" || item.validity === "out_of_range") return false;
    if (item.applicableUntil && Date.parse(item.applicableUntil) < now.getTime()) return false;
    const checklistItem = item.checklistItemId ? checklistById.get(item.checklistItemId) : undefined;
    return !checklistItem || !checklistItem.completed && !checklistItem.deleted && !checklistItem.orphaned;
  }).sort((a, b) => ({ action: 0, attention: 1, info: 2 }[a.severity] - { action: 0, attention: 1, info: 2 }[b.severity]) || a.date.localeCompare(b.date)).filter((item) => {
    const key = JSON.stringify([item.date, item.targetName, item.category, item.title, item.recommendation]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const weather = current.filter((item) => item.category === "weather").slice(0, 2);
  const actions = current.filter((item) => item.category !== "weather" && item.severity !== "info").slice(0, 3);

  return <section data-review="preparation-advisories" aria-label="天气与行前提示" className="mx-5 mt-4 rounded-lg border border-line-hairline bg-surface p-4 shadow-elev-0 md:mx-6">
    <h4 className="flex items-center gap-2 text-title text-ink"><CloudSun aria-hidden="true" className="size-4 text-ink-secondary" />天气与行前提示</h4>
    <div className="mt-3 grid gap-4 md:grid-cols-2">
      {[{ title: "天气简要", items: weather, empty: "临近出发前将自动同步目的地天气。" }, { title: "关键行动", items: actions, empty: "暂无待处理提醒。" }].map((group) => <div key={group.title} className="min-w-0">
        <h5 className="text-label font-medium text-ink-secondary">{group.title}</h5>
        {group.items.length ? <ul className="mt-2 space-y-3">{group.items.map((item) => <li key={item.id} className="min-w-0">
          <p className="break-words text-small font-medium text-ink">{item.category === "weather" ? item.reason.split("。")[0] || item.title : item.title}</p>
          <p className="text-caption text-ink-tertiary">{formatDayDate(item.date)} · {item.targetName}</p>
          <p className="mt-1 break-words text-small text-ink-secondary">{item.recommendation}</p>
        </li>)}</ul> : <p className="mt-2 rounded-lg bg-sunken px-3 py-2 text-small text-ink-tertiary">{group.empty}</p>}
      </div>)}
    </div>
  </section>;
}

export function ChecklistPanel({ tripId, plan, onEvent, advisories = [], onAdvisories, focusId }: { tripId: string; plan: PlanVersionClient; onEvent: (eventId: string, target: "timeline" | "transport", dayNumber: number) => void; advisories?: AdvisoryItem[]; onAdvisories?: () => void; focusId?: string | null }) {
  const [view, setView] = useState<ChecklistView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState<ChecklistAction | null>(null);
  const [editing, setEditing] = useState<{ id: string; customId: string; fields: ChecklistFields } | null>(null);
  const [onlyPending, setOnlyPending] = useState(false);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const lock = useRef(false), controller = useRef<AbortController | null>(null);
  const url = `/api/trips/${tripId}/checklist`;
  const editingOpen = editing !== null;

  useEffect(() => {
    if (editingOpen && titleInputRef.current) titleInputRef.current.focus();
  }, [editingOpen]);

  useEffect(() => {
    if (message === "已移到下方，需要时可以恢复。") {
      const timer = window.setTimeout(() => setMessage(""), 3000);
      return () => window.clearTimeout(timer);
    }
  }, [message]);

  const load = useCallback(async () => {
    if (lock.current || !plan.isCurrent) return;
    lock.current = true; setBusy(true); setError(""); setMessage("请稍候…");
    const abort = new AbortController(); controller.current = abort;
    const timeout = window.setTimeout(() => abort.abort(), 30000);
    try {
      const response = await businessFetch(`${url}?planVersion=${plan.versionNumber}`, { cache: "no-store", signal: abort.signal });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "没能读到清单，稍后再试。");
      if (controller.current !== abort) return;
      setView(body.checklist); setFailed(null); setMessage("");
    } catch (e) { if (controller.current === abort) setError(e instanceof Error && e.name !== "AbortError" ? e.message : "清单读得太久，稍后再试。"); }
    finally { window.clearTimeout(timeout); if (controller.current === abort) { lock.current = false; setBusy(false); setMessage(""); } }
  }, [plan.isCurrent, plan.versionNumber, url]);

  useEffect(() => { void load(); return () => { const pending = controller.current; controller.current = null; pending?.abort(); lock.current = false; }; }, [load]);
  useEffect(() => {
    if (focusId && view) {
      const target = document.getElementById(`checklist-${focusId}`);
      target?.scrollIntoView({ block: "center", behavior: "smooth" });
      if (target) {
        setFocusedId(focusId);
        const timer = window.setTimeout(() => setFocusedId(null), 2000);
        return () => window.clearTimeout(timer);
      }
    }
  }, [focusId, view]);

  async function save(change: ChecklistAction) {
    if (lock.current || !view) return;
    lock.current = true; setBusy(true); setError(""); setFailed(null); setMessage("正在保存…");
    const abort = new AbortController(); controller.current = abort;
    const timeout = window.setTimeout(() => abort.abort(), 30000);
    try {
      const response = await businessFetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, signal: abort.signal,
        body: JSON.stringify({ expectedPlanVersion: plan.versionNumber, expectedEditRevision: view.editRevision ?? 0, expectedRevision: view.revision, expectedBasis: view.basis, change }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "没能保存，点「刷新」看看现在的状态。");
      if (controller.current !== abort) return;
      setView(body.checklist); setMessage(change.action === "delete" ? "已移到下方，需要时可以恢复。" : change.action === "sync" ? "已按行程更新，你的勾选和自己加的事项都还在。" : "已保存");
      window.dispatchEvent(new Event("serendipity:advisories-changed"));
      if (change.action === "add" || change.action === "edit") setEditing(null);
    } catch (e) {
      if (controller.current !== abort) return;
      setError(e instanceof Error && e.name !== "AbortError" ? `${e.message} 请刷新后再试。` : "没收到结果，不确定有没有保存。点「刷新」看看。");
      setFailed(change); setMessage("");
    } finally { window.clearTimeout(timeout); if (controller.current === abort) { lock.current = false; setBusy(false); } }
  }

  if (!plan.isCurrent) return <div className="mt-4 rounded-lg bg-sunken px-4 py-6 text-center text-small text-ink-secondary"><h3 className="font-serif text-h3 text-ink">这是旧版本</h3><p className="mt-2">这是旧版本，只能查看。</p><p className="mt-1">勾选进度只记在当前计划上。</p><Link className="btn-secondary mt-3" href={`/trips/${tripId}?view=checklist`}>回到当前计划</Link></div>;
  const active = view?.items.filter((i) => !i.deleted && !i.orphaned) ?? [];
  const completed = active.filter((i) => i.completed).length;
  const archived = view?.items.filter((i) => i.deleted || i.orphaned) ?? [];

  function groupedRows(items: ChecklistItem[]) {
    const groups = new Map<string, { name: string; items: ChecklistItem[] }>();
    for (const item of items) {
      const event = plan.events.find((event) => item.eventIds.includes(event.id) && event.type === "accommodation");
      const stay = event?.accommodationSelection;
      const name = stay?.areaName ?? event?.locationName;
      const key = !item.custom && item.group === "accommodation" && name ? JSON.stringify([name, stay?.conditionNote, item.note]) : item.id;
      const group = groups.get(key) ?? { name: name ?? item.title, items: [] };
      group.items.push(item); groups.set(key, group);
    }
    return [...groups.entries()].map(([key, group]) => group.items.length === 1 ? row(group.items[0]) : <li key={key} className="py-3"><div className="min-w-0"><p className="text-body font-medium text-ink">{group.name}：逐日确认（{group.items.filter(item => item.completed).length}/{group.items.length}）</p><details className="group"><summary className={detailsSummary}>{group.name}<ChevronDown aria-hidden="true" className="size-4 transition-transform duration-(--dur-fast) group-open:rotate-180" /></summary><ul className="divide-y divide-line-hairline">{group.items.map((item) => <li key={item.id} id={`checklist-${item.id}`} data-checklist-id={item.id} data-focused={focusedId === item.id ? "" : undefined} className={`py-2 transition-colors duration-(--dur-slow) ${focusedId === item.id ? "bg-selected" : ""}`}><div className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3"><label className="flex min-h-(--touch-min) min-w-(--touch-min) items-start justify-center pt-0.5"><input type="checkbox" className="size-5 accent-accent" aria-label={item.title} checked={item.completed} disabled={busy} onChange={(event) => void save({ action: "complete", id: item.id, completed: event.target.checked })} /></label><div className="min-w-0 text-small text-ink">{item.date ? formatDayDate(item.date) : "不限日期"}{item.note && <p className="text-small text-ink-secondary">{item.note}</p>}</div></div></li>)}</ul></details></div></li>);
  }
  function row(item: ChecklistItem, archivedRow = false) {
    const linked = plan.events.filter((event) => item.eventIds.includes(event.id));
    const visible = !onlyPending || !item.completed || archivedRow;
    return visible && <li key={item.id} id={`checklist-${item.id}`} data-checklist-id={item.id}
      data-focused={focusedId === item.id ? "" : undefined}
      className={`grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 py-3 transition-colors duration-(--dur-slow) ${focusedId === item.id ? "bg-selected" : ""}`}>
      <label className="flex min-h-(--touch-min) min-w-(--touch-min) items-start justify-center pt-0.5"><input type="checkbox" className="size-5 accent-accent" aria-label={item.title} checked={item.completed} disabled={busy || archivedRow} onChange={(event) => void save({ action: "complete", id: item.id, completed: event.target.checked })} /></label>
      <div className="min-w-0 space-y-1"><p className={item.completed ? "break-words text-body font-medium text-ink-tertiary line-through decoration-line-strong" : archivedRow ? "break-words text-body font-medium text-ink-tertiary" : "break-words text-body font-medium text-ink"}>{item.title}</p>
        <p className="flex flex-wrap items-center gap-1 text-caption text-ink-tertiary">{item.date ? formatDayDate(item.date) : "不限日期"}{item.custom && <span className={chip}>我加的</span>}</p>
        {!archivedRow && item.note && <p className="whitespace-pre-wrap break-words text-small text-ink-secondary">{item.note}</p>}
        {item.completedAt && <p className="text-caption text-ink-tertiary">{formatMoment(item.completedAt)} 勾选</p>}
        {!archivedRow && item.changeNote && <p className="flex items-start gap-1.5 text-small text-warning"><CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />{item.changeNote}</p>}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {!archivedRow && advisories.some((advisory) => advisory.checklistItemId === item.id) && <button type="button" className={btnText} onClick={onAdvisories}>看提醒</button>}
          {!archivedRow && linked.map((event) => <button key={event.id} type="button" className={btnText} onClick={() => onEvent(event.id, "timeline", event.dayNumber)}>看安排{linked.length > 1 ? `（第 ${event.dayNumber} 天）` : ""}</button>)}
          {!archivedRow && item.officialUrl && <a href={item.officialUrl} target="_blank" rel="noopener noreferrer" className={btnText}>官网<ExternalLink className="size-3.5" aria-hidden="true" /></a>}
          {!archivedRow && item.custom && <button type="button" disabled={busy} className={btnText} onClick={() => setEditing({ id: item.id, customId: "", fields: { title: item.title, group: item.group, note: item.note, date: item.date, eventId: item.eventId } })}>编辑</button>}
          {!archivedRow && !item.deleted && <button type="button" disabled={busy} className={btnText + " text-danger"} onClick={() => void save({ action: "delete", id: item.id })}>不需要了</button>}
          {!archivedRow && item.deleted && <button type="button" disabled={busy} className={btnText} onClick={() => void save({ action: "restore", id: item.id })}>恢复</button>}
          {archivedRow && item.deleted && <button type="button" disabled={busy} className={btnText} onClick={() => void save({ action: "restore", id: item.id })}>恢复</button>}
          {archivedRow && item.orphaned && <button type="button" disabled={busy} className={btnText + " text-danger"} onClick={() => void save({ action: "delete", id: item.id })}>不需要了</button>}
        </div>
      </div>
    </li>;
  }
  return <section className="mt-4 min-w-0" aria-labelledby="checklist-panel-title">
    <header className="grid grid-cols-1 items-start gap-x-6 gap-y-3 sm:grid-cols-[minmax(0,1fr)_auto] px-5 pt-5 md:px-6 md:pt-6">
      <div className="min-w-0"><h3 id="checklist-panel-title" className="font-serif text-h3 text-ink">出发前清单</h3><p className="mt-1 max-w-measure text-small text-ink-secondary">出发前要准备的事，勾掉一项少一件。</p>
        {view && <div className="mt-3 flex flex-wrap items-center gap-3"><progress aria-label="准备进度" value={completed} max={Math.max(1, active.length)} className="h-1.5 w-40 appearance-none overflow-hidden rounded-full bg-sunken [&::-webkit-progress-bar]:bg-sunken [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-accent [&::-moz-progress-bar]:bg-accent" /><span className="whitespace-nowrap text-small tabular-nums text-ink-secondary">已准备 {completed} / {active.length}</span></div>}
      </div>
      <div className="flex flex-wrap justify-start gap-2 sm:justify-end"><button type="button" disabled={busy || !view} className="btn-secondary" onClick={() => { setEditing({ id: "", customId: crypto.randomUUID(), fields: { ...blank } }); }}><Plus className="size-4" aria-hidden="true" />添加事项</button><button type="button" disabled={busy || !view} className="btn-ghost" onClick={() => void save({ action: "sync" })}><RefreshCw className={busy ? "size-4 animate-spin" : "size-4"} aria-hidden="true" />按行程更新</button></div>
    </header>
    <PreparationAdvisories advisories={advisories} checklistItems={view?.items ?? []} />
    {(busy || message) && <p role="status" aria-live="polite" className="mt-3 px-5 text-small text-ink-secondary md:px-6">{message}</p>}
    {error && <div role="alert" className="mx-5 mt-3 flex items-start gap-3 rounded-lg border border-danger-line bg-danger-bg px-4 py-3 text-small text-danger md:mx-6"><p className="min-w-0 flex-1">{error}</p><button type="button" className={btnText + " shrink-0 text-danger"} disabled={busy} onClick={() => void load()}>刷新</button>{failed && <button type="button" className={btnText + " shrink-0 text-danger"} disabled={busy} onClick={() => void save(failed)}>再试一次</button>}</div>}
    {editing && <form aria-labelledby="checklist-form-title" onSubmit={(event) => { event.preventDefault(); void save(editing.id ? { action: "edit", id: editing.id, fields: editing.fields } : { action: "add", id: editing.customId, fields: editing.fields }); }} className="mx-5 mb-5 rounded-lg bg-sunken p-4 md:mx-6">
      <fieldset disabled={busy} className="grid min-w-0 gap-4 sm:grid-cols-2"><legend id="checklist-form-title" className="mb-1 text-label font-semibold text-ink">{editing.id ? "编辑事项" : "添加事项"}</legend>
        <label className="block text-label text-ink sm:col-span-2">要准备什么<input ref={titleInputRef} required maxLength={160} value={editing.fields.title} onChange={(event) => setEditing({ ...editing, fields: { ...editing.fields, title: event.target.value } })} className="field-control mt-2 min-w-0" /></label>
        <label className="block min-w-0 text-label text-ink">分组<select name="group" value={editing.fields.group} onChange={(event) => setEditing({ ...editing, fields: { ...editing.fields, group: event.target.value as ChecklistFields["group"] } })} className="field-control min-w-0 w-full">{Object.entries(checklistGroups).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
        <label className="block min-w-0 text-label text-ink">哪一天<input type="date" value={editing.fields.date ?? ""} disabled={Boolean(editing.fields.eventId)} onChange={(event) => setEditing({ ...editing, fields: { ...editing.fields, date: event.target.value || null } })} className="field-control mt-2 min-w-0" /></label>
        <label className="block min-w-0 text-label text-ink">对应的安排<select value={editing.fields.eventId ?? ""} onChange={(event) => { const planEvent = plan.events.find((item) => item.id === event.target.value); setEditing({ ...editing, fields: { ...editing.fields, eventId: planEvent?.id ?? null, date: planEvent?.date ?? editing.fields.date } }); }} className="field-control mt-2 min-w-0 w-full">
          <option value="">不对应具体安排</option>{editing.fields.eventId && !plan.events.some((event) => event.id === editing.fields.eventId) && <option value={editing.fields.eventId}>原来的安排已删除，请重新选</option>}{plan.events.map((event) => <option key={event.id} value={event.id}>{formatDayDate(event.date)} {event.startTime} {event.title}</option>)}
        </select></label>
        <label className="block text-label text-ink sm:col-span-2">备注<textarea rows={3} maxLength={500} value={editing.fields.note} onChange={(event) => setEditing({ ...editing, fields: { ...editing.fields, note: event.target.value } })} className="mt-2 min-w-0 block min-h-24 w-full rounded-lg border border-line bg-surface px-3 py-2.5 text-body text-ink placeholder:text-ink-tertiary hover:border-line-strong focus-visible:border-accent disabled:bg-sunken disabled:text-ink-disabled" /></label>
        <div className="flex flex-wrap justify-end gap-2 sm:col-span-2"><button type="submit" className="app-primary-cta inline-flex h-(--control-h-md) items-center justify-center gap-2 px-4 text-label max-md:h-(--touch-min)">保存</button><button type="button" className="btn-ghost" onClick={() => setEditing(null)}>取消</button></div>
      </fieldset>
    </form>}
    <div className="space-y-8 px-5 pb-5 pt-4 md:px-6 md:pb-6">
      {!view && !error && <div data-review-loading aria-hidden="true" className="space-y-3 transition-opacity duration-(--dur-base) delay-(--delay-loading) starting:opacity-0 motion-reduce:transition-none"><div className="h-4 rounded-sm bg-sunken animate-pulse" /><div className="h-4 rounded-sm bg-sunken animate-pulse" /><div className="h-4 rounded-sm bg-sunken animate-pulse" /></div>}
      {view && active.length > 0 && <div className="flex items-center justify-end"><label className="inline-flex min-h-(--touch-min) items-center gap-2 text-small text-ink-secondary"><input type="checkbox" checked={onlyPending} onChange={(event) => setOnlyPending(event.target.checked)} className="size-5 accent-accent" />只看没准备的</label></div>}
      {view && active.length === 0 && <div className="rounded-lg bg-sunken px-4 py-6 text-center text-small text-ink-secondary"><p>还没有要准备的事。</p><button type="button" disabled={busy} className="btn-secondary mt-3" onClick={() => void save({ action: "sync" })}>按行程生成清单</button></div>}
      {view && active.length > 0 && <div className="xl:columns-2 xl:gap-8">
        {Object.entries(checklistGroups).map(([group, label]) => {
          const groupKey = group as ChecklistItem["group"];
          const all = active.filter((item) => item.group === groupKey), visible = all.filter((item) => !onlyPending || !item.completed);
          return <section key={group} aria-label={`${label}清单`} className="mb-8 break-inside-avoid"><h4 className="mb-3 flex items-baseline gap-2 text-title text-ink"><span aria-hidden="true" className={"size-2 shrink-0 rounded-full " + groupDot[groupKey]} />{label}<span className="text-small font-normal text-ink-tertiary tabular-nums">{all.filter((item) => item.completed).length}/{all.length}</span></h4>
            {visible.length ? <ul className="divide-y divide-line-hairline">{groupedRows(visible)}</ul> : <p className="text-small text-ink-tertiary">{all.length ? "这一组都准备好了。" : "这一组还没有事项。"}</p>}
          </section>;
        })}
      </div>}
      {view && archived.length > 0 && <details className="group mt-8 break-inside-avoid"><summary className={detailsSummary}>不需要的和已失效的（{archived.length}）<ChevronDown aria-hidden="true" className="size-4 transition-transform duration-(--dur-fast) group-open:rotate-180" /></summary><ul className="divide-y divide-line-hairline">{archived.map((item) => row(item, true))}</ul></details>}
    </div>
  </section>;
}
