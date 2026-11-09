import { safeReferenceUrl } from "./transit-reference";

export type TransitDraftContext = {
  fromEventId: string; toEventId: string; date: string; departureTime: string;
  fromIdentity?: string; toIdentity?: string; fromName?: string; toName?: string;
};
export type TransitDraft = {
  version: 1; rawText: string; instructions: string;
  availability: "available" | "no_service" | "unknown";
  durationMinutes: number | null; fareCents: number | null;
  fareBasis: "per_person" | "total" | "unknown";
  date: string | null; departureTime: string | null; fromName: string | null; toName: string | null;
  lines: string[]; boardingStop: string | null; alightingStop: string | null; transfers: string[];
  sourceName: string | null; sourceUrl: string | null; checkedAt: string | null;
  fieldEvidence: Record<string, string>; warnings: string[];
  acknowledged: false; inputFingerprint: string | null;
};

/** Serialized input identity, not an authority token or a claim of user confirmation. */
export function transitDraftFingerprint(context: TransitDraftContext) {
  return JSON.stringify([context.fromEventId, context.toEventId, context.date, context.departureTime,
    context.fromIdentity ?? null, context.toIdentity ?? null, context.fromName ?? null, context.toName ?? null]);
}

function validDate(value: string) {
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/** Local extraction only: pasted links and acknowledgement claims are never executed. */
export function parseTransitDraft(rawText: string, context?: TransitDraftContext): TransitDraft {
  const fieldEvidence: Record<string, string> = {};
  const warnings: string[] = [];
  const text = rawText.slice(0, 4_000);
  if (rawText.length > 4_000) throw new Error("分享文字最多 4000 字；请分段核对，原表单仍可手填。");
  const evidence = (field: string, quote: string) => { fieldEvidence[field] = quote.slice(0, 1_000); };
  const checkedPattern = /(?:查阅|查询|核对)(?:于|时间)?\s*[:：]?\s*(20\d{2}-\d{2}-\d{2})[ T]([01]\d|2[0-3]):([0-5]\d)/g;
  const checkedMatches = [...text.matchAll(checkedPattern)];
  const dateText = text.replace(checkedPattern, "");
  const dates = [...dateText.matchAll(/\b(20\d{2})[-/年](\d{1,2})[-/月](\d{1,2})日?/g)];
  const usableDates = dates.map((match) => `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}`).filter(validDate);
  const uniqueDates = [...new Set(usableDates)];
  const date = uniqueDates.length === 1 ? uniqueDates[0] : null;
  if (date) evidence("date", dates.find((match) => `${match[1]}-${match[2].padStart(2, "0")}-${match[3].padStart(2, "0")}` === date)![0]);
  else warnings.push(uniqueDates.length > 1 ? "分享文字有多个日期，适用日期待核对。" : "未识别适用日期，请核对当前行程日期。");

  const departures = [...text.matchAll(/(?:出发(?:时刻|时间)?|发车(?:时间)?)\s*[:：]?\s*([01]?\d|2[0-3])[:：]([0-5]\d)/g)];
  const departureTimes = [...new Set(departures.map((match) => `${match[1].padStart(2, "0")}:${match[2]}`))];
  const departureTime = departureTimes.length === 1 ? departureTimes[0] : null;
  if (departureTime) evidence("departureTime", departures[0][0]);
  else warnings.push("未识别出发时刻，请按当前时刻重新查阅。");

  const durations = [...text.matchAll(/(?:(\d{1,2})\s*小时\s*)?(\d{1,4})\s*分钟|(?:(\d{1,2})\s*小时)(?!\s*\d)/g)];
  const totals = durations.map((match) => Number(match[1] ?? match[3] ?? 0) * 60 + Number(match[2] ?? 0));
  let durationMinutes = durations.length === 1 && totals[0] >= 1 && totals[0] <= 1440 ? totals[0] : null;
  if (durationMinutes !== null) evidence("durationMinutes", durations[0][0]);
  else if (durations.length) warnings.push("分享文字包含多段或矛盾耗时，未合并成总耗时。");

  const amounts = [...text.matchAll(/(?:票价|费用|总价|合计|每人|人均)?\s*[:：]?\s*(\d+(?:\.\d{1,2})?)\s*元(?:\s*[/／]\s*人)?/g)];
  const cents = amounts.map((match) => Math.round(Number(match[1]) * 100));
  const uniqueAmounts = [...new Set(cents)];
  const priceRange = /\d+(?:\.\d{1,2})?\s*[-–—~至到]\s*\d+(?:\.\d{1,2})?\s*元/.test(text);
  const invalidFare = /(?:^|[^\d])[-−]\s*\d+(?:\.\d+)?\s*元/.test(text) || /\d+\.\d{3,}\s*元/.test(text);
  let fareCents = !priceRange && !invalidFare && uniqueAmounts.length === 1 && cents[0] <= 1_000_000 ? cents[0] : null;
  const hasPerPerson = /每人|人均|元\s*[/／]\s*人/.test(text);
  const hasTotal = /(?:整组|全团|全组|\d+人)(?:总价|合计|共)|(?:总价|合计)\s*[:：]?\s*\d+(?:\.\d{1,2})?\s*元/.test(text);
  const fareBasis = hasPerPerson !== hasTotal ? hasPerPerson ? "per_person" : "total" : "unknown";
  if (fareCents !== null) evidence("fareCents", amounts[0][0]);
  if (fareBasis !== "unknown") evidence("fareBasis", (text.match(/每人|人均|元\s*[/／]\s*人|整组总价|总价|合计/) ?? [""])[0]);
  if (uniqueAmounts.length > 1 || priceRange) warnings.push("分享文字包含不同金额或区间，票价待人工核对。");
  if (fareBasis === "unknown" && amounts.length) warnings.push("票价口径未知，请选择每人价或整组总价；不要猜人数。");

  const noService = /无(?:可用)?(?:路线|方案|运营)|停运|末班车已过/.test(text);
  const insufficient = /(?:线路|路线|服务|班次)未知|信息不足|无法(?:查询|判断)|权限不足|请求超时/.test(text);
  const hasRoute = /(?:地铁|公交|巴士|乘坐|换乘)|\d+号线/.test(text) || durationMinutes !== null;
  const availability = insufficient ? "unknown" : noService ? "no_service" : hasRoute ? "available" : "unknown";
  if (availability !== "available") { durationMinutes = null; fareCents = null; }
  if (availability === "unknown") warnings.push("来源信息不足，不能据此认定停运或免费。");
  evidence("availability", text.slice(0, 240));

  const source = text.match(/(?:来源|平台)\s*[:：]\s*([^\n，,；;]{1,120})/);
  const sourceName = source?.[1].trim() ?? (text.includes("高德地图") ? "高德地图" : null);
  if (sourceName) evidence("sourceName", source?.[0] ?? "高德地图");
  const link = text.match(/https?:\/\/[^\s<>"'，；）)]+/);
  const sourceUrl = link ? safeReferenceUrl(link[0]) : null;
  if (sourceUrl) evidence("sourceUrl", link![0]);
  const checked = checkedMatches.length === 1 ? checkedMatches[0] : null;
  const checkedAt = checked && validDate(checked[1]) ? new Date(`${checked[1]}T${checked[2]}:${checked[3]}:00+08:00`).toISOString() : null;
  if (checkedAt) evidence("checkedAt", checked![0]);
  const from = text.match(/起点\s*[:：]\s*([^\n，,；;→]{1,160})/);
  const to = text.match(/终点\s*[:：]\s*([^\n，,；;→]{1,160})/);
  if (from) evidence("fromName", from[0]);
  if (to) evidence("toName", to[0]);
  const lines = [...new Set([...text.matchAll(/(?:地铁\s*\d+\s*号线|公交\s*[A-Za-z]?\d+\s*路|\b\d+\s*号线)/g)].map((match) => match[0]))];
  const boarding = text.match(/(?:上车站|上车地点)\s*[:：]\s*([^\n，,；;→]{1,100})/);
  const alighting = text.match(/(?:下车站|下车地点)\s*[:：]\s*([^\n，,；;→]{1,100})/);
  const transfers = [...text.matchAll(/换乘(?:站)?\s*[:：]\s*([^\n，,；;→]{1,100})/g)].map((match) => match[1].trim());
  if (lines.length) evidence("lines", lines.join("；"));
  if (boarding) evidence("boardingStop", boarding[0]);
  if (alighting) evidence("alightingStop", alighting[0]);
  if (transfers.length) evidence("transfers", transfers.join("；"));
  // Keep readable line/stop/transfer text as editable instructions and preserve
  // the complete source separately when long input exceeds the route field.
  const instructions = text.trim().slice(0, 2_000).split(/\r?\n/).flatMap((line) => line.match(/.{1,240}/g) ?? []).slice(0, 40).join("\n");
  evidence("instructions", text.slice(0, 1000));
  return { version: 1, rawText, instructions, availability, durationMinutes, fareCents, fareBasis,
    date, departureTime, fromName: from?.[1].trim() ?? null, toName: to?.[1].trim() ?? null,
    lines, boardingStop: boarding?.[1].trim() ?? null, alightingStop: alighting?.[1].trim() ?? null, transfers,
    sourceName, sourceUrl, checkedAt, fieldEvidence, warnings, acknowledged: false,
    inputFingerprint: context ? transitDraftFingerprint(context) : null };
}

export function transitDraftMismatch(draft: TransitDraft, context: TransitDraftContext) {
  const reasons: string[] = [];
  if (draft.inputFingerprint && draft.inputFingerprint !== transitDraftFingerprint(context)) reasons.push("当前起终点、日期或时刻已改变");
  if (draft.date && draft.date !== context.date) reasons.push(`原文日期 ${draft.date} 与当前日期不一致`);
  if (draft.departureTime && draft.departureTime !== context.departureTime) reasons.push(`原文出发 ${draft.departureTime} 与当前时刻不一致`);
  const normalize = (name: string) => name.replace(/\s+/g, "");
  if (draft.fromName && context.fromName && normalize(draft.fromName) !== normalize(context.fromName)) reasons.push("原文起点与当前起点不一致");
  if (draft.toName && context.toName && normalize(draft.toName) !== normalize(context.toName)) reasons.push("原文终点与当前终点不一致");
  return reasons;
}

/** Caller keeps the old source; rebinding requires a new explicit user check. */
export function reconcileTransitDraft(draft: TransitDraft, context: TransitDraftContext) {
  return { ...draft, acknowledged: false as const, mismatch: transitDraftMismatch(draft, context) };
}
