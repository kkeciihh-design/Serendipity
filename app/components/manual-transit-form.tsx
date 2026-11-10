"use client";
import { businessFetch } from "@/lib/business-fetch";

import { useState, type FormEvent } from "react";
import type { RouteLeg } from "@/lib/routes";
import { chinaDateTimeInput, safeReferenceUrl } from "@/lib/transit-reference";
import { parseTransitDraft, transitDraftFingerprint, transitDraftMismatch, type TransitDraft, type TransitDraftContext } from "@/lib/transit-draft";
import type { PlanVersionClient } from "./plan-overview";

export function ManualTransitForm({ tripId, plan, fromEventId, toEventId, date, departureTime, route, disabled, onSaved }: {
  tripId: string;
  plan: PlanVersionClient;
  fromEventId: string;
  toEventId: string;
  date: string;
  departureTime: string;
  route?: RouteLeg;
  disabled: boolean;
  onSaved: (plan: PlanVersionClient) => void;
}) {
  const reference = route?.manualReference;
  const [availability, setAvailability] = useState<"available" | "no_service" | "unknown">(reference?.availability ?? "available");
  const [instructions, setInstructions] = useState(reference?.instructions ?? "");
  const [duration, setDuration] = useState(reference?.durationMinutes?.toString() ?? "");
  const [fare, setFare] = useState(reference?.fareCents === null || reference?.fareCents === undefined ? "" : (reference.fareCents / 100).toFixed(2));
  const [fareBasis, setFareBasis] = useState<"per_person" | "total" | "unknown">(reference ? reference.fareBasis ?? "per_person" : "unknown");
  const [sourceName, setSourceName] = useState(reference?.sourceName ?? "");
  const [sourceUrl, setSourceUrl] = useState(reference?.sourceUrl ?? "");
  const [checkedAt, setCheckedAt] = useState(() => reference?.checkedAt ? chinaDateTimeInput(reference.checkedAt) : "");
  const endpoint = (eventId: string) => {
    const event = plan.events.find((item) => item.id === eventId);
    const place = plan.places?.find((item) => item.id === event?.placeId);
    return { name: place?.name ?? event?.locationName ?? event?.title,
      identity: JSON.stringify([event?.placeId ?? null, place?.provider, place?.poiId, place?.precision, place?.coordinateSystem, place?.longitude, place?.latitude]) };
  };
  const from = endpoint(fromEventId), to = endpoint(toEventId);
  const context: TransitDraftContext = { fromEventId, toEventId, date, departureTime, fromName: from.name, toName: to.name, fromIdentity: from.identity, toIdentity: to.identity };
  const contextKey = transitDraftFingerprint(context);
  const [shareText, setShareText] = useState(reference?.draftSource?.rawText ?? "");
  const [parsedDraft, setParsedDraft] = useState<TransitDraft | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [acknowledgedContext, setAcknowledgedContext] = useState(contextKey);
  const [contextChanged, setContextChanged] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState("");
  // Preserve the source draft, but never carry confirmation across an input change.
  if (acknowledgedContext !== contextKey) {
    setAcknowledgedContext(contextKey);
    setContextChanged(true);
    setAcknowledged(false);
  }
  const mismatches = parsedDraft ? transitDraftMismatch(parsedDraft, context) : [];
  const parseShare = () => {
    setAcknowledged(false);
    try {
      const draft = parseTransitDraft(shareText, context);
      setParsedDraft(draft);
      setAvailability(draft.availability); setInstructions(draft.instructions);
      setDuration(draft.durationMinutes?.toString() ?? "");
      setFare(draft.fareCents === null ? "" : (draft.fareCents / 100).toFixed(2)); setFareBasis(draft.fareBasis);
      // A newly pasted source cannot inherit the previous source's timestamp.
      setSourceName(draft.sourceName ?? reference?.sourceName ?? "");
      setSourceUrl(draft.sourceUrl ?? reference?.sourceUrl ?? "");
      setCheckedAt(draft.checkedAt ? chinaDateTimeInput(draft.checkedAt) : "");
      setFeedback("已生成可编辑草稿。请核对当前起终点、日期、时刻、总耗时和票价口径后保存。");
    } catch (error) { setFeedback(error instanceof Error ? error.message : "未能解析，请保留原文并手工填写。"); }
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (disabled || saving) return;
    if (!acknowledged) { setFeedback("请先在外部地图核对当前日期和出发时刻，并勾选确认。"); return; }
    if (sourceUrl.trim() && !safeReferenceUrl(sourceUrl.trim())) { setFeedback("来源链接需为不含账号密码的 http 或 https 网址。"); return; }
    const readTime = new Date(`${checkedAt}:00+08:00`);
    if (!Number.isFinite(readTime.getTime()) || readTime.getTime() > Date.now() + 5 * 60 * 1000) { setFeedback("请填写真实查阅时间，不能晚于现在。"); return; }
    const steps = instructions.trim().split(/\r?\n/).filter((line) => line.trim());
    if (!steps.length || steps.length > 40 || steps.some((line) => line.trim().length > 240)) { setFeedback("请填写查阅到的线路步骤或停运说明，最多 40 行，每行不超过 240 字。"); return; }
    if (availability === "available" && fare && !/^\d+(?:\.\d{1,2})?$/.test(fare)) { setFeedback("票价最多填写两位小数，未知时请留空。"); return; }
    if (availability === "available" && fare && fareBasis === "unknown") { setFeedback("请确认票价是每人价还是整组总价；不能确定时请清空票价，保留未知。"); return; }
    setSaving(true); setFeedback("正在保存人工参考…");
    try {
      const response = await businessFetch(`/api/trips/${tripId}/plans/${plan.versionNumber}/routes`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedEditRevision: plan.editRevision ?? 0,
          fromEventId, toEventId, departureTime,
          manualReference: {
            availability, instructions: instructions.trim(),
            durationMinutes: availability === "available" && duration !== "" ? Number(duration) : null,
            fareCents: availability === "available" && fare !== "" ? Math.round(Number(fare) * 100) : null,
            ...(fareBasis !== "unknown" ? { fareBasis } : {}),
            ...(shareText.trim() ? { draftSource: { version: 1, rawText: shareText, fieldEvidence: parsedDraft?.rawText === shareText ? parsedDraft.fieldEvidence : {} } } : {}),
            sourceName: sourceName.trim(), sourceUrl: sourceUrl.trim() || null,
            checkedAt: readTime.toISOString(), acknowledged: true,
          },
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "保存人工参考失败。");
      setFeedback(`人工参考已保存至版本 ${data.plan.versionNumber}，实际运营仍需确认。`);
      onSaved(data.plan);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "保存失败，原计划已保留。");
    } finally { setSaving(false); }
  };
  return <form data-review="manual-transit-form" className="mt-4 grid gap-4 border-t border-line-hairline pt-4" aria-label="公交人工参考" onSubmit={(event) => void save(event)}>
    <h6 className="text-label font-semibold text-ink">记录人工参考</h6>
    <p className="mt-1 text-caption text-ink-tertiary">适用日期与时刻：{date} {departureTime}（北京时间）。请记录线路、上下车站与换乘；总耗时包含步行、候车和换乘。未知项留空。</p>
    {reference ? <p className="mt-1 text-caption text-ink-tertiary">已带入原记录，保存前请重新查阅并确认当前时刻。原记录适用 {reference.date} {reference.departureTime}。</p> : null}
    {contextChanged || mismatches.length ? <p data-review="transit-draft-mismatch" className="mt-2 flex gap-2 rounded-lg border border-warning-line bg-warning-bg px-4 py-3 text-small text-warning" role="status">草稿与当前安排不匹配：{mismatches.join("；") || "起终点、日期或出发时刻已改变"}。原确认已撤销，请重新查阅并核对下方字段。</p> : null}
    <fieldset disabled={disabled || saving} className="mt-3 grid min-w-0 gap-3 sm:grid-cols-2">
      <label className="grid min-w-0 text-label text-ink-secondary sm:col-span-2">粘贴外部地图分享文字（可选）<textarea data-review="transit-share-text" maxLength={4000} rows={3} value={shareText} className="field-control mt-1 min-w-0 h-auto min-h-24 resize-y py-2.5" placeholder="例如：地铁2号线，约45分钟，票价6元。解析后仍需核对日期与票价口径。" onChange={(event) => { setShareText(event.target.value); setParsedDraft(null); setAcknowledged(false); }} /></label>
      <button data-review="parse-transit-draft" type="button" className="btn-secondary h-(--control-h-sm) gap-1.5 justify-self-start px-3 sm:col-span-2" disabled={!shareText.trim()} onClick={parseShare}>解析为草稿</button>
      <p className="text-caption text-ink-tertiary sm:col-span-2">仅解析粘贴文字，不打开链接。也可直接手填下方字段；来源权限不足或无法查询时，选择“信息不足”。</p>
      {parsedDraft ? <div data-review="transit-draft-result" className="grid gap-2 rounded-lg border border-line bg-sunken p-4 text-small text-ink sm:col-span-2"><p className="font-medium">解析结果尚未确认；原文日期：{parsedDraft.date ?? "未知"}，出发：{parsedDraft.departureTime ?? "未知"}。</p>{parsedDraft.warnings.map((warning) => <p key={warning} className="text-warning">{warning}</p>)}<details><summary className="cursor-pointer text-label text-accent">查看原文与字段出处</summary><p className="mt-3 whitespace-pre-wrap rounded-md bg-surface p-3 text-ink-secondary">{parsedDraft.rawText}</p><dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">{Object.entries(parsedDraft.fieldEvidence).map(([field, quote]) => <div key={field} className="contents"><dt className="text-ink-tertiary">{({ lines: "线路", boardingStop: "上车站", alightingStop: "下车站", transfers: "换乘", instructions: "线路与站点", availability: "查询结果", durationMinutes: "耗时", fareCents: "票价", fareBasis: "票价口径", date: "日期", departureTime: "出发", fromName: "起点", toName: "终点", sourceName: "来源", sourceUrl: "链接", checkedAt: "查阅时间" } as Record<string, string>)[field] ?? field}</dt><dd className="whitespace-pre-wrap text-ink">{quote}</dd></div>)}</dl></details></div> : null}
      <label className="grid min-w-0 text-label text-ink-secondary sm:col-span-2">查询结果<select className="field-control mt-1 min-w-0" value={availability} onChange={(event) => { setAvailability(event.target.value as typeof availability); setAcknowledged(false); }}><option value="available">可用路线参考</option><option value="no_service">无路线／停运</option><option value="unknown">信息不足／尚不能判断</option></select></label>
      <label className="grid min-w-0 text-label text-ink-secondary sm:col-span-2">{availability === "available" ? "线路、换乘与步骤" : availability === "no_service" ? "无路线或停运说明" : "待核对情况说明"}<textarea required maxLength={2000} rows={4} value={instructions} className="field-control mt-1 min-w-0 h-auto min-h-24 resize-y py-2.5" placeholder={availability === "available" ? "例如：步行至 A 站 → 乘地铁 1 号线 → B 站换乘 → C 站下车" : "记录查询时显示的情况；无法判断时请说明原因。"} onChange={(event) => { setInstructions(event.target.value); setAcknowledged(false); }} /></label>
      {availability === "available" ? <>
        <label className="grid min-w-0 text-label text-ink-secondary">总耗时（分钟，可留空）<input type="number" min={1} max={1440} step={1} value={duration} className="field-control mt-1 min-w-0" onChange={(event) => { setDuration(event.target.value); setAcknowledged(false); }} /></label>
        <label className="grid min-w-0 text-label text-ink-secondary">票价（元，可留空）<input type="number" min={0} max={10000} step="0.01" value={fare} className="field-control mt-1 min-w-0" onChange={(event) => { setFare(event.target.value); setAcknowledged(false); }} /></label>
        <label className="grid min-w-0 text-label text-ink-secondary sm:col-span-2">票价口径<select className="field-control mt-1 min-w-0" value={fareBasis} onChange={(event) => { setFareBasis(event.target.value as typeof fareBasis); setAcknowledged(false); }}><option value="unknown">未知（金额须留空或先核对）</option><option value="per_person">每人全程票价</option><option value="total">整组总价（含所有同行人）</option></select></label>
      </> : null}
      <label className="grid min-w-0 text-label text-ink-secondary sm:col-span-2">来源名称<input required maxLength={120} value={sourceName} className="field-control mt-1 min-w-0" onChange={(event) => { setSourceName(event.target.value); setAcknowledged(false); }} /></label>
      <label className="grid min-w-0 text-label text-ink-secondary sm:col-span-2">查阅时间（北京时间）<input required type="datetime-local" value={checkedAt} className="field-control mt-1 min-w-0" onChange={(event) => { setCheckedAt(event.target.value); setAcknowledged(false); }} /></label>
      <label className="grid min-w-0 text-label text-ink-secondary sm:col-span-2">来源链接（可选）<input type="url" maxLength={2000} value={sourceUrl} placeholder="https://…" className="field-control mt-1 min-w-0" onChange={(event) => { setSourceUrl(event.target.value); setAcknowledged(false); }} /></label>
      <label className="flex min-w-0 items-start gap-2.5 text-small text-ink-secondary sm:col-span-2"><input required type="checkbox" checked={acknowledged} className="mt-0.5 size-4 shrink-0 accent-(--accent)" onChange={(event) => setAcknowledged(event.target.checked)} /><span>我已在外部地图按当前起终点、{date} {departureTime} 重新核对下方记录与票价口径，并知晓这是人工参考，实际运营仍需确认。</span></label>
      <button type="submit" className="app-primary-cta inline-flex h-(--control-h-md) items-center justify-center gap-2 px-4 text-label justify-self-end sm:col-span-2" disabled={disabled || saving || !acknowledged}>{saving ? "保存中…" : reference ? "重新确认并保存" : "保存人工参考"}</button>
    </fieldset>
    {feedback ? <p className="mt-2 break-words text-sm leading-6 text-graphite" role="status">{feedback}</p> : null}
  </form>;
}
