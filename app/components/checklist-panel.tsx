"use client";
import { businessFetch } from "@/lib/business-fetch";

import Link from "next/link";
import { CheckCheck, ExternalLink, Plus, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { checklistGroups, type ChecklistAction, type ChecklistFields, type ChecklistItem, type ChecklistView } from "@/lib/checklist";
import type { PlanVersionClient } from "./plan-overview";
import type { AdvisoryItem } from "@/lib/advisories";

const blank: ChecklistFields = { title: "", group: "essentials", note: "", date: null, eventId: null };
const displayTime = (time: string) => new Date(time).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
const groupAccent: Record<ChecklistItem["group"], string> = {
  transport: "border-l-4 border-l-[#9E6B28]",
  accommodation: "border-l-4 border-l-[#52588C]",
  reservation: "border-l-4 border-l-[#438D87]",
  essentials: "border-l-4 border-l-[#1B4332]",
};
const groupHeadingAccent: Record<ChecklistItem["group"], string> = {
  transport: "text-[#9E6B28]",
  accommodation: "text-[#52588C]",
  reservation: "text-[#34746F]",
  essentials: "text-[#1B4332]",
};

export function ChecklistPanel({ tripId, plan, onEvent, advisories = [], onAdvisories, focusId }: { tripId: string; plan: PlanVersionClient; onEvent: (eventId: string, target: "timeline" | "transport", dayNumber: number) => void; advisories?: AdvisoryItem[]; onAdvisories?: () => void; focusId?: string | null }) {
  const [view, setView] = useState<ChecklistView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState<ChecklistAction | null>(null);
  const [editing, setEditing] = useState<{ id: string; customId: string; fields: ChecklistFields } | null>(null);
  const [onlyPending, setOnlyPending] = useState(false);
  const lock = useRef(false), controller = useRef<AbortController | null>(null);
  const url = `/api/trips/${tripId}/checklist`;

  const load = useCallback(async () => {
    if (lock.current || !plan.isCurrent) return;
    lock.current = true; setBusy(true); setError("");
    const abort = new AbortController(); controller.current = abort;
    const timeout = window.setTimeout(() => abort.abort(), 30000);
    try {
      const response = await businessFetch(`${url}?planVersion=${plan.versionNumber}`, { cache: "no-store", signal: abort.signal });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "清单读取失败，请重试。");
      if (controller.current !== abort) return;
      setView(body.checklist); setFailed(null); setMessage("已读取当前清单；未提交的表单仍保留。");
    } catch (e) { if (controller.current === abort) setError(e instanceof Error && e.name !== "AbortError" ? e.message : "清单读取超时，请重试。"); }
    finally { window.clearTimeout(timeout); if (controller.current === abort) { lock.current = false; setBusy(false); } }
  }, [plan.isCurrent, plan.versionNumber, plan.editRevision, url]);

  useEffect(() => { void load(); return () => { const pending = controller.current; controller.current = null; pending?.abort(); lock.current = false; }; }, [load]);
  useEffect(() => { if (focusId && view) document.getElementById(`checklist-${focusId}`)?.scrollIntoView({ block: "center", behavior: "smooth" }); }, [focusId, view]);

  async function save(change: ChecklistAction) {
    if (lock.current || !view) return;
    lock.current = true; setBusy(true); setError(""); setFailed(null); setMessage("正在保存到本机…");
    const abort = new AbortController(); controller.current = abort;
    const timeout = window.setTimeout(() => abort.abort(), 30000);
    try {
      const response = await businessFetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, signal: abort.signal,
        body: JSON.stringify({ expectedPlanVersion: plan.versionNumber, expectedEditRevision: view.editRevision ?? 0, expectedRevision: view.revision, expectedBasis: view.basis, change }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "保存失败，请重新读取核对后重试。");
      if (controller.current !== abort) return;
      setView(body.checklist); setMessage(change.action === "sync" ? "已按当前计划更新；仍相关的勾选、自建和删除记录均保留。" : "已保存到本机。");
      window.dispatchEvent(new Event("serendipity:advisories-changed"));
      if (change.action === "add" || change.action === "edit") setEditing(null);
    } catch (e) {
      if (controller.current !== abort) return;
      setError(e instanceof Error && e.name !== "AbortError" ? `${e.message} 若结果不确定，请先重新读取核对。` : "未收到保存结果，可能尚未保存，也可能已写入。请重新读取清单核对。");
      setFailed(change); setMessage("保存未确认；页面保留原勾选和当前输入。");
    } finally { window.clearTimeout(timeout); if (controller.current === abort) { lock.current = false; setBusy(false); } }
  }

  if (!plan.isCurrent) return <div className="mt-4 rounded-md border border-sand bg-white p-5"><h3 className="font-semibold">清单属于当前旅行</h3><p className="mt-2 text-sm text-graphite">这里是历史计划，当前准备进度不作为历史勾选展示。</p><Link className="btn-secondary mt-3" href={`/trips/${tripId}?view=checklist`}>返回当前计划清单</Link></div>;
  const active = view?.items.filter((i) => !i.deleted && !i.orphaned) ?? [];
  const completed = active.filter((i) => i.completed).length;
  const archived = view?.items.filter((i) => i.deleted || i.orphaned) ?? [];

  function groupedRows(items: ChecklistItem[]) {
    const groups = new Map<string, { name: string; items: ChecklistItem[] }>();
    for (const item of items) {
      const event = plan.events.find((event) => item.eventIds.includes(event.id) && event.type === "accommodation");
      const stay = event?.accommodationSelection;
      const name = stay?.areaName ?? event?.locationName;
      const key = item.group === "accommodation" && name ? JSON.stringify([name, stay?.conditionNote, item.note]) : item.id;
      const group = groups.get(key) ?? { name: name ?? item.title, items: [] };
      group.items.push(item); groups.set(key, group);
    }
    return [...groups.entries()].map(([key, group]) => group.items.length === 1 ? row(group.items[0]) : <li key={key}>
      <details className="rounded-lg border border-sand bg-white p-3">
        <summary className="min-h-11 cursor-pointer font-semibold">{group.name} · {group.items.length} 项逐日核对（已确认 {group.items.filter(item => item.completed).length}）</summary>
        <p className="text-sm text-graphite">{group.items.map(item => item.date).filter(Boolean).join("、")}</p>
        <ul className="mt-3 space-y-3">{group.items.map(item => row(item))}</ul>
      </details></li>);
  }
  function row(item: ChecklistItem, archivedRow = false) {
    const linked = plan.events.filter((e) => item.eventIds.includes(e.id));
    return <li key={item.id} id={`checklist-${item.id}`} data-checklist-id={item.id} className={`rounded-lg border border-sand bg-white p-4 ${groupAccent[item.group]}`}>
      <div className="flex items-start gap-2">
        <label className="-ml-2 -mt-1 flex min-h-11 min-w-11 cursor-pointer items-center justify-center">
          <input type="checkbox" className="size-5 accent-sage" aria-label={item.title} checked={item.completed} disabled={busy || archivedRow}
            onChange={(e) => void save({ action: "complete", id: item.id, completed: e.target.checked })} />
        </label>
        <div className="min-w-0 flex-1">
          <p className={`break-words font-semibold ${item.completed ? "text-graphite" : "text-charcoal"}`}>{item.title}</p>
          <p className="mt-1 text-xs leading-5 text-graphite">{item.date ?? "未指定日期"} · {item.custom ? "自建事项" : "行程整理"}{item.completed ? " · 用户已确认" : " · 待准备"}</p>
          {item.note && <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-graphite">{item.note}</p>}
          {item.completedAt && <p className="mt-1 text-xs text-sage">确认于 {displayTime(item.completedAt)}（北京时间）</p>}
          {item.changeNote && <p className="mt-2 rounded bg-clay-soft p-2 text-sm leading-6 text-clay-ink">{item.changeNote}</p>}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
        {!archivedRow && advisories.some((a) => a.checklistItemId === item.id) && <button type="button" className="-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)" onClick={onAdvisories}>关联提醒</button>}
        {!archivedRow && linked.map((event) => <button key={event.id} type="button" className="-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)" onClick={() => onEvent(event.id, "timeline", event.dayNumber)}>相关活动{linked.length > 1 ? ` · 第${event.dayNumber}天` : ""}</button>)}
        {!archivedRow && item.group === "transport" && linked[0] && <button type="button" className="-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)" onClick={() => onEvent(linked[0].id, "transport", linked[0].dayNumber)}>关联票据</button>}
        {!archivedRow && item.officialUrl && <a href={item.officialUrl} target="_blank" rel="noopener noreferrer" className="-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)">官方入口<ExternalLink className="size-3" aria-hidden="true" /></a>}
        {!archivedRow && !item.officialUrl && (item.group === "reservation" || item.group === "accommodation") && <span className="self-center text-xs text-graphite">暂无已确认的官方办理入口，请向场馆或酒店核对。</span>}
        {!archivedRow && item.custom && <button type="button" disabled={busy} className="-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)" onClick={() => setEditing({ id: item.id, customId: "", fields: { title: item.title, group: item.group, note: item.note, date: item.date, eventId: item.eventId } })}>编辑</button>}
        {!item.deleted && <button type="button" disabled={busy} className="-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)" onClick={() => void save({ action: "delete", id: item.id })}>移出</button>}
        {item.deleted && <button type="button" disabled={busy} className="-mx-2 inline-flex min-h-(--touch-min) items-center gap-1 rounded-md px-2 text-label text-accent hover:bg-hover active:bg-pressed disabled:text-ink-disabled md:min-h-(--control-h-sm)" onClick={() => void save({ action: "restore", id: item.id })}>恢复</button>}
      </div>
    </li>;
  }

  return <section className="mt-4 grid min-w-0 items-start gap-6 lg:grid-cols-12" aria-label="出发前准备清单">
    <div className="min-w-0 space-y-4 lg:col-span-4 lg:sticky lg:top-5">
    <div className="plan-paper-panel rounded-2xl border border-sand bg-white p-5 shadow-sm">
      <p className="flex items-center gap-2 text-sm font-semibold text-sage"><CheckCheck className="size-4" aria-hidden="true" />一步步准备，安心出发</p>
      <h3 className="mt-2 text-2xl font-bold text-charcoal">出发前清单</h3>
      <p className="mt-2 text-sm leading-6 text-graphite">逐项核对行前准备，打勾记录你的确认进度；实际购票、订房与预约请以官方平台为准。</p>
      {view && <><p className="mt-4 text-lg font-semibold text-sage">已确认 {completed} / {active.length} 项</p><progress aria-label="准备进度" value={completed} max={Math.max(1, active.length)} className="mt-2 h-2 w-full accent-sage" /></>}
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" disabled={busy || !view} className="btn-secondary" onClick={() => { setEditing({ id: "", customId: crypto.randomUUID(), fields: { ...blank } }); }}><Plus className="size-4" aria-hidden="true" />添加自建事项</button>
        <button type="button" disabled={busy || !view} className="btn-secondary" onClick={() => void save({ action: "sync" })}><RotateCcw className="size-4" aria-hidden="true" />同步当前行程到清单</button>
        <button type="button" disabled={busy} className="btn-secondary" onClick={() => void load()}>{view ? "核对已保存结果" : "重试读取清单"}</button>
      </div>
      <p role="status" aria-live="polite" className="mt-3 text-sm leading-6 text-graphite">{busy ? "正在处理，请稍候…" : message}</p>
      {error && <div role="alert" className="mt-3 rounded-md bg-clay-soft p-3 text-sm leading-6 text-clay-ink"><p>{error}</p>{failed && <button className="btn-secondary mt-2" disabled={busy} onClick={() => void save(failed)}>重试刚才的保存</button>}</div>}
    </div>
    {editing && <form aria-label="自建事项表单" onSubmit={(e) => { e.preventDefault(); void save(editing.id ? { action: "edit", id: editing.id, fields: editing.fields } : { action: "add", id: editing.customId, fields: editing.fields }); }} className="rounded-lg border border-sage bg-sage-soft p-4">
      <fieldset disabled={busy} className="min-w-0 space-y-3">
        <legend className="mb-3 text-lg font-semibold">{editing.id ? "编辑自建事项" : "添加自建事项"}</legend>
        <label className="block text-sm">事项名称<input required maxLength={160} value={editing.fields.title} onChange={(e) => setEditing({ ...editing, fields: { ...editing.fields, title: e.target.value } })} className="field-control mt-1 min-w-0" /></label>
        <div className="grid gap-3 sm:grid-cols-2"><label className="block text-sm">分组<select aria-label="分组" value={editing.fields.group} onChange={(e) => setEditing({ ...editing, fields: { ...editing.fields, group: e.target.value as ChecklistFields["group"] } })} className="field-control mt-1 min-w-0">{Object.entries(checklistGroups).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
          <label className="block min-w-0 text-sm">关联日期<input type="date" value={editing.fields.date ?? ""} disabled={Boolean(editing.fields.eventId)} onChange={(e) => setEditing({ ...editing, fields: { ...editing.fields, date: e.target.value || null } })} className="field-control mt-1 min-w-0" /></label></div>
        <label className="block text-sm">关联活动<select aria-label="关联活动" value={editing.fields.eventId ?? ""} onChange={(e) => { const event = plan.events.find((v) => v.id === e.target.value); setEditing({ ...editing, fields: { ...editing.fields, eventId: event?.id ?? null, date: event?.date ?? editing.fields.date } }); }} className="field-control mt-1 min-w-0">
          <option value="">不关联活动</option>{editing.fields.eventId && !plan.events.some((e) => e.id === editing.fields.eventId) && <option value={editing.fields.eventId}>原活动已移除，请重选</option>}{plan.events.map((e) => <option key={e.id} value={e.id}>{e.date} {e.startTime} · {e.title}</option>)}
        </select></label>
        <label className="block text-sm">备注<textarea rows={3} maxLength={500} value={editing.fields.note} onChange={(e) => setEditing({ ...editing, fields: { ...editing.fields, note: e.target.value } })} className="mt-1 min-w-0 block min-h-24 w-full rounded-lg border border-line bg-surface px-3 py-2.5 text-body text-ink placeholder:text-ink-tertiary hover:border-line-strong focus-visible:border-accent disabled:bg-sunken disabled:text-ink-disabled" /></label>
        <div className="flex flex-wrap gap-2"><button type="submit" className="btn-secondary">保存事项</button><button type="button" className="btn-secondary" onClick={() => setEditing(null)}>取消编辑</button></div>
      </fieldset>
    </form>}
    {view && <label className="flex min-h-11 items-center gap-2 rounded-xl border border-sand bg-white px-4 py-3 text-sm text-graphite"><input type="checkbox" checked={onlyPending} onChange={(e) => setOnlyPending(e.target.checked)} className="size-5 accent-sage" />只看待准备</label>}
    </div>
    <div className="grid min-w-0 items-start gap-6 lg:col-span-8 xl:grid-cols-2">
    {view && Object.entries(checklistGroups).map(([group, label]) => {
      const groupKey = group as ChecklistItem["group"];
      const all = active.filter((i) => i.group === groupKey), visible = all.filter((i) => !onlyPending || !i.completed);
      return <section key={group} aria-label={`${label}清单`} className="min-w-0"><h4 className={`plan-checklist-group-title mb-3 text-lg font-semibold ${groupHeadingAccent[groupKey]}`}>{label}<span className="ml-2 text-sm font-normal text-graphite">{all.filter((i) => i.completed).length}/{all.length}</span></h4>
        {visible.length ? <ul className="space-y-3">{groupedRows(visible)}</ul> : <p className="rounded-md border border-dashed border-sand p-4 text-sm text-graphite">{all.length ? "本组事项均已确认。" : "当前没有相关事项，可按需添加。"}</p>}</section>;
    })}
    {archived.length > 0 && <details className="min-w-0 rounded-xl border border-sand bg-white p-4 xl:col-span-2"><summary className="min-h-11 cursor-pointer font-semibold text-graphite">已移出或关联已变化（{archived.length}）</summary><p className="mb-3 text-sm leading-6 text-graphite">这些事项不计入当前准备进度。移出的事项在重新生成时也不会自动恢复。</p><ul className="space-y-3">{archived.map((i) => row(i, true))}</ul></details>}
    </div>
  </section>;
}
