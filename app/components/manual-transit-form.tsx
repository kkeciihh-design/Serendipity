"use client";
import { businessFetch } from "@/lib/business-fetch";

import { ChevronDown, TriangleAlert } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import type { RouteLeg } from "@/lib/routes";
import { formatDayDate } from "@/lib/trip-format";
import { chinaDateTimeInput, safeReferenceUrl } from "@/lib/transit-reference";
import { parseTransitDraft, transitDraftFingerprint, transitDraftMismatch, type TransitDraft, type TransitDraftContext } from "@/lib/transit-draft";
import type { PlanVersionClient } from "./plan-overview";

export function ManualTransitForm({ tripId, plan, fromEventId, toEventId, date, departureTime, route, disabled, disabledReason, onSaved }: {
  tripId: string;
  plan: PlanVersionClient;
  fromEventId: string;
  toEventId: string;
  date: string;
  departureTime: string;
  route?: RouteLeg;
  disabled: boolean;
  disabledReason?: string;
  onSaved: (plan: PlanVersionClient) => void;
}) {
  const uid = useId();
  const hintId = `${uid}-share-hint`;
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
  const [parseFeedback, setParseFeedback] = useState("");
  const [parseTone, setParseTone] = useState<"success" | "warning">("success");
  type FieldErrorKey = "instructions" | "fare" | "fareBasis" | "checkedAt" | "sourceUrl" | "acknowledged";
  const [errors, setErrors] = useState<Partial<Record<FieldErrorKey, string>>>({});
  // Preserve the source draft, but never carry confirmation across an input change.
  if (acknowledgedContext !== contextKey) {
    setAcknowledgedContext(contextKey);
    setContextChanged(true);
    setAcknowledged(false);
  }
  const mismatches = parsedDraft ? transitDraftMismatch(parsedDraft, context) : [];
  const basisMissing = availability === "available" && fare !== "" && fareBasis === "unknown";
  const groups = parsedDraft ? Object.entries(parsedDraft.fieldEvidence).reduce<{ quote: string; fields: string[] }[]>((result, [field, quote]) => {
    const labels: Record<string, string> = { lines: "线路", boardingStop: "上车站", alightingStop: "下车站", transfers: "换乘", instructions: "线路、换乘与步骤", availability: "查到的情况", durationMinutes: "总耗时", fareCents: "票价", fareBasis: "每人还是整组", date: "日期", departureTime: "出发时间", fromName: "起点", toName: "终点", sourceName: "在哪查的", sourceUrl: "链接", checkedAt: "什么时候查的" };
    const label = Object.hasOwn(labels, field) ? labels[field] : "其他";
    const group = result.find((item) => item.quote === quote);
    if (group) group.fields.push(label);
    else result.push({ quote, fields: [label] });
    return result;
  }, []) : [];
  const showFieldError = (firstKey: FieldErrorKey, message: string) => {
    setErrors({ [firstKey]: message });
    document.getElementById(`${uid}-${firstKey}`)?.focus();
  };
  const parseShare = () => {
    setAcknowledged(false);
    setErrors({});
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
      setParseTone("success");
      setParseFeedback("已填好下面几项。核对起终点、时间、耗时和票价后再保存。");
    } catch (error) { setParseTone("warning"); setParseFeedback(error instanceof Error ? error.message : "没能从这段文字里认出路线。原文还在，下面几项可以直接手填。"); }
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (disabled || saving) return;
    setErrors({}); setFeedback("");
    if (!acknowledged) { showFieldError("acknowledged", "在地图上按这次的时间查过后，勾选这一项才能保存。"); return; }
    if (sourceUrl.trim() && !safeReferenceUrl(sourceUrl.trim())) { showFieldError("sourceUrl", "换一个以 https:// 开头的网址，不要带账号密码。"); return; }
    const readTime = new Date(`${checkedAt}:00+08:00`);
    if (!Number.isFinite(readTime.getTime()) || readTime.getTime() > Date.now() + 5 * 60 * 1000) { showFieldError("checkedAt", "填一下实际查的时间，不能晚于现在。"); return; }
    const steps = instructions.trim().split(/\r?\n/).filter((line) => line.trim());
    if (!steps.length || steps.length > 40 || steps.some((line) => line.trim().length > 240)) { showFieldError("instructions", "写下查到的路线或停运情况，最多 40 行、每行 240 字以内。"); return; }
    if (availability === "available" && fare && !/^\d+(?:\.\d{1,2})?$/.test(fare)) { showFieldError("fare", "票价最多到分（两位小数），不知道就留空。"); return; }
    if (availability === "available" && fare && fareBasis === "unknown") { showFieldError("fareBasis", "选一下这是每人的票价还是整组总价；拿不准就把票价清空。"); return; }
    setSaving(true);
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
      if (!response.ok) throw new Error(data.error ?? "没能保存这段路线，行程没有改动。稍后再试一次。");
      onSaved(data.plan);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : "没能保存，行程没有改动。稍后再试一次。");
    } finally { setSaving(false); }
  };
  return <form data-review="manual-transit-form" className="mt-4 grid gap-4 border-t border-line-hairline pt-4" aria-label="手动记录公交路线" onSubmit={(event) => void save(event)}>
    <header className="grid gap-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h6 className="text-label font-semibold text-ink">手动记下这段公交</h6>
        <time dateTime={`${date}T${departureTime}`} className="text-caption text-ink-tertiary">{formatDayDate(date)} {departureTime} 出发</time>
      </div>
      <p className="text-small text-ink-secondary">总耗时算上步行和等车，不知道的留空。</p>
      {reference ? <p className="text-caption text-ink-tertiary">已带入上次的记录（按 {formatDayDate(reference.date)} {reference.departureTime} 出发查的），改动后重新勾选确认。</p> : null}
      {disabledReason ? <p className="text-small text-ink-tertiary">{disabledReason}</p> : null}
    </header>
    {contextChanged || mismatches.length ? <p data-review="transit-draft-mismatch" className="flex gap-2 rounded-lg border border-warning-line bg-warning-bg px-4 py-3 text-small text-warning" role="status"><TriangleAlert aria-hidden="true" className="size-(--icon-sm) shrink-0" /><span>和现在的安排对不上：{mismatches.join("；") || "起终点、日期或出发时间变了"}。按新安排再查一遍，核对下面几项后重新勾选。</span></p> : null}
    <fieldset disabled={disabled || saving} className="grid min-w-0 gap-4">
      <div className="grid gap-2">
        <label htmlFor={`${uid}-share`} className="grid min-w-0 text-label text-ink-secondary">粘贴地图分享的路线文字（可选）</label>
        <textarea id={`${uid}-share`} data-review="transit-share-text" aria-describedby={hintId} maxLength={4000} rows={3} value={shareText} className="field-control min-w-0 h-auto min-h-24 resize-y py-2.5 focus-visible:shadow-ring-focus aria-[invalid=true]:border-danger" placeholder="例如：地铁 2 号线，约 45 分钟，票价 6 元" onChange={(event) => { setShareText(event.target.value); setParsedDraft(null); setAcknowledged(false); setParseFeedback(""); }} />
        <p id={hintId} className="text-caption text-ink-tertiary">把地图分享的路线文字粘贴进来，会自动填好下面几项，也可以直接手填。查不到的项选「信息不足」。</p>
        <div className="flex flex-wrap items-center gap-3">
          <button data-review="parse-transit-draft" type="button" className="btn-secondary h-(--control-h-sm) gap-1.5 justify-self-start px-3 hover:border-line-strong focus-visible:shadow-ring-focus disabled:border-transparent disabled:bg-sunken" disabled={!shareText.trim()} onClick={parseShare}>识别并填入</button>
          <p aria-live="polite" className={`text-small ${parseTone === "success" ? "text-success" : "text-warning"}`}>{parseFeedback}</p>
        </div>
      </div>
      {parsedDraft ? <div data-review="transit-draft-result" className="grid gap-2 rounded-lg border border-line bg-sunken p-4 text-small text-ink">
        <p className="font-medium">已按原文填好，还没确认。原文写的出发时间：{parsedDraft.date ? formatDayDate(parsedDraft.date) : "没写日期"} {parsedDraft.departureTime ?? "没写时刻"}。</p>
        <ul className="grid list-disc gap-1 pl-5 text-warning">{parsedDraft.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
        <details className="group">
          <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-label text-accent [&::-webkit-details-marker]:hidden"><ChevronDown aria-hidden="true" className="size-(--icon-sm) transition-transform group-open:rotate-180" />看原文和每项的出处</summary>
          <p className="mt-3 whitespace-pre-wrap rounded-md bg-surface p-3 text-ink-secondary">{parsedDraft.rawText}</p>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">{groups.map((group) => <div key={group.quote} className="contents"><dt className="text-ink-tertiary">{group.fields.join("、")}</dt><dd className="whitespace-pre-wrap text-ink">{group.quote}</dd></div>)}</dl>
        </details>
      </div> : null}
      <label className="grid min-w-0 text-label text-ink-secondary">查到的情况<select className="field-control mt-1 min-w-0 focus-visible:shadow-ring-focus aria-[invalid=true]:border-danger" value={availability} onChange={(event) => { setAvailability(event.target.value as typeof availability); setAcknowledged(false); setErrors({}); }}><option value="available">查到了路线</option><option value="no_service">没有路线 / 停运</option><option value="unknown">信息不足，还判断不了</option></select></label>
      <div>
        <label htmlFor={`${uid}-instructions`} className="grid min-w-0 text-label text-ink-secondary">{availability === "available" ? "线路、换乘与步骤" : availability === "no_service" ? "停运或没有路线的情况" : "查到了什么，为什么判断不了"}</label>
        <textarea id={`${uid}-instructions`} aria-invalid={Boolean(errors.instructions)} aria-describedby={errors.instructions ? `${uid}-instructions-error` : undefined} required maxLength={2000} rows={4} value={instructions} className="field-control mt-1 min-w-0 h-auto min-h-24 resize-y py-2.5 focus-visible:shadow-ring-focus aria-[invalid=true]:border-danger" placeholder={availability === "available" ? "例如：步行至 A 站 → 乘地铁 1 号线 → B 站换乘 → C 站下车" : "例如：地图显示这个时段没有班次"} onChange={(event) => { setInstructions(event.target.value); setAcknowledged(false); setErrors({}); }} />
        {errors.instructions ? <p id={`${uid}-instructions-error`} className="mt-1 text-caption text-danger">{errors.instructions}</p> : null}
      </div>
      {availability === "available" ? <>
        <div className="grid grid-cols-2 gap-3">
          <label className="grid min-w-0 text-label text-ink-secondary">总耗时（分钟）<input type="number" min={1} max={1440} step={1} value={duration} className="field-control mt-1 min-w-0 focus-visible:shadow-ring-focus aria-[invalid=true]:border-danger" onChange={(event) => { setDuration(event.target.value); setAcknowledged(false); }} /></label>
          <div>
            <label htmlFor={`${uid}-fare`} className="grid min-w-0 text-label text-ink-secondary">票价（元）</label>
            <input id={`${uid}-fare`} aria-invalid={Boolean(errors.fare)} aria-describedby={errors.fare ? `${uid}-fare-error` : undefined} type="number" min={0} max={10000} step="0.01" value={fare} className="field-control mt-1 min-w-0 focus-visible:shadow-ring-focus aria-[invalid=true]:border-danger" onChange={(event) => { setFare(event.target.value); setAcknowledged(false); setErrors({}); }} />
            {errors.fare ? <p id={`${uid}-fare-error`} className="mt-1 text-caption text-danger">{errors.fare}</p> : null}
          </div>
        </div>
        <div>
          <label htmlFor={`${uid}-fareBasis`} className="grid min-w-0 text-label text-ink-secondary">这个票价是</label>
          <select id={`${uid}-fareBasis`} aria-invalid={Boolean(errors.fareBasis) || basisMissing} aria-describedby={errors.fareBasis || basisMissing ? `${uid}-fareBasis-error` : undefined} className="field-control mt-1 min-w-0 focus-visible:shadow-ring-focus aria-[invalid=true]:border-danger" value={fareBasis} onChange={(event) => { setFareBasis(event.target.value as typeof fareBasis); setAcknowledged(false); setErrors({}); }}><option value="unknown">还不确定（票价先留空）</option><option value="per_person">每人的票价</option><option value="total">整组总价（所有同行人）</option></select>
          {errors.fareBasis ? <p id={`${uid}-fareBasis-error`} className="mt-1 text-caption text-danger">{errors.fareBasis}</p> : basisMissing ? <p id={`${uid}-fareBasis-error`} className="mt-1 text-caption text-warning">选一下这是每人的票价还是整组总价</p> : null}
        </div>
      </> : null}
      <fieldset className="grid gap-3 border-0 p-0">
        <legend className="mb-1 text-label font-semibold text-ink">在哪查的</legend>
        <label className="grid min-w-0 text-label text-ink-secondary">在哪查的<input required maxLength={120} value={sourceName} placeholder="例如：高德地图" className="field-control mt-1 min-w-0 focus-visible:shadow-ring-focus aria-[invalid=true]:border-danger" onChange={(event) => { setSourceName(event.target.value); setAcknowledged(false); }} /></label>
        <div>
          <div className="flex items-baseline justify-between gap-3">
            <label htmlFor={`${uid}-checkedAt`} className="text-label text-ink-secondary">什么时候查的</label>
            <button type="button" className="text-label text-accent hover:underline" onClick={() => { setCheckedAt(chinaDateTimeInput(new Date().toISOString())); setAcknowledged(false); setErrors({}); }}>刚刚查的</button>
          </div>
          <input id={`${uid}-checkedAt`} aria-invalid={Boolean(errors.checkedAt)} aria-describedby={errors.checkedAt ? `${uid}-checkedAt-error` : undefined} required type="datetime-local" value={checkedAt} className="field-control mt-1 min-w-0 focus-visible:shadow-ring-focus aria-[invalid=true]:border-danger" onChange={(event) => { setCheckedAt(event.target.value); setAcknowledged(false); setErrors({}); }} />
          {errors.checkedAt ? <p id={`${uid}-checkedAt-error`} className="mt-1 text-caption text-danger">{errors.checkedAt}</p> : null}
        </div>
        <div>
          <label htmlFor={`${uid}-sourceUrl`} className="grid min-w-0 text-label text-ink-secondary">链接（可选）</label>
          <input id={`${uid}-sourceUrl`} aria-invalid={Boolean(errors.sourceUrl)} aria-describedby={errors.sourceUrl ? `${uid}-sourceUrl-error` : undefined} type="url" maxLength={2000} value={sourceUrl} placeholder="https://…" className="field-control mt-1 min-w-0 focus-visible:shadow-ring-focus aria-[invalid=true]:border-danger" onChange={(event) => { setSourceUrl(event.target.value); setAcknowledged(false); setErrors({}); }} />
          {errors.sourceUrl ? <p id={`${uid}-sourceUrl-error`} className="mt-1 text-caption text-danger">{errors.sourceUrl}</p> : null}
        </div>
      </fieldset>
      <div className="grid gap-3 border-t border-line-hairline pt-4">
        <div>
          <label className="flex items-start gap-2.5 text-small text-ink-secondary"><input id={`${uid}-acknowledged`} aria-invalid={Boolean(errors.acknowledged)} aria-describedby={errors.acknowledged ? `${uid}-acknowledged-error` : undefined} required type="checkbox" checked={acknowledged} className="mt-0.5 size-4 shrink-0 accent-(--accent)" onChange={(event) => { setAcknowledged(event.target.checked); setErrors({}); }} /><span>我已按 {formatDayDate(date)} {departureTime} 出发在地图上查过，以上内容无误；这是手动记的参考，以实际运营为准。</span></label>
          {errors.acknowledged ? <p id={`${uid}-acknowledged-error`} className="mt-1 text-caption text-danger">{errors.acknowledged}</p> : null}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-3">
          <p aria-live="polite" className="mr-auto text-small text-danger">{feedback}</p>
          <button type="submit" aria-busy={saving} className="app-primary-cta inline-flex h-(--control-h-md) items-center justify-center gap-2 px-4 text-label justify-self-end disabled:bg-sunken disabled:text-ink-disabled" disabled={disabled || saving || !acknowledged}>{saving ? "正在保存…" : reference ? "更新路线" : "保存路线"}</button>
        </div>
      </div>
    </fieldset>
  </form>;
}
