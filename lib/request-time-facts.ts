import { z } from "zod";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(calendarDate);
export const requestTimeFactSchema = z.object({
  id: z.string().min(1).max(100),
  role: z.enum(["trip_start", "trip_end", "intermediate_transport", "booking", "transport_departure", "transport_arrival", "station_deadline"]),
  date: date.nullable(),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(),
  precision: z.enum(["date", "exact", "deadline", "approximate"]),
  direction: z.enum(["outbound", "intermediate", "return", "unknown"]),
  legId: z.string().max(100).nullable(),
  eventId: z.string().max(80).nullable(),
  origin: z.string().max(160).nullable(),
  destination: z.string().max(160).nullable(),
  quote: z.string().min(1).max(500),
});
export type RequestTimeFact = z.infer<typeof requestTimeFactSchema>;

export const requestFactDiagnosticSchema = z.object({
  field: z.enum(["startDate", "endDate", "travelerCount", "constraints"]),
  code: z.enum(["model_conflict_resolved", "duration_conflict", "ambiguous_date", "group_count_assumption", "unbound_transport"]),
  message: z.string().min(1).max(400),
  quote: z.string().max(500),
});
export type RequestFactDiagnostic = z.infer<typeof requestFactDiagnosticSchema>;

export function calendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000-")) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
export function datePlusDays(value: string, days: number) {
  return new Date(Date.parse(`${value}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
}
export function chineseNumber(value: string): number {
  if (/^\d+$/.test(value)) return Number(value);
  const digits: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (value.includes("十")) {
    const [tens, ones] = value.split("十");
    return (tens ? digits[tens] : 1) * 10 + (ones ? digits[ones] : 0);
  }
  return digits[value] ?? Number.NaN;
}

/** Stable within a request revision, independent of model ordering or note wording. */
export function requestFactId(parts: (string | number | null)[]) {
  let hash = 2166136261;
  for (const character of parts.join("|").normalize("NFKC")) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return `fact-${(hash >>> 0).toString(16)}`;
}

export function makeTimeFact(input: Omit<RequestTimeFact, "id">): RequestTimeFact {
  return { id: requestFactId([input.role, input.date, input.time, input.direction, input.origin, input.destination, input.quote]), ...input };
}

export function requestClauses(text: string) { return text.split(/[。；;，,、\n]/).map((item) => item.trim()).filter(Boolean); }
export function isBookingClause(text: string) { return /(?:先|准备|计划|要)?(?:订|购买|买|预订)(?:车票|机票|火车票|高铁票|票|酒店)|预约|订房/.test(text); }

export function explicitTravelerCount(text: string): number | null {
  const counts = [...text.matchAll(/(?:共|总共|一共|总计|我们|一家)?\s*(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*(?:个?人|位成人|位游客)/g)]
    .map((match) => chineseNumber(match[1])).filter((count) => count >= 1 && count <= 20);
  return new Set(counts).size === 1 ? counts[0] : null;
}

function dateRole(clause: string): RequestTimeFact["role"] | null {
  if (isBookingClause(clause)) return "booking";
  if (/返程|回程|返回|回家|回(?!答|复|忆|顾)[\u4e00-\u9fff]{1,8}|高铁走|火车走|离开|(?:周|星期)[一二三四五六日天].{0,12}走/.test(clause)) return "trip_end";
  if (/夜车|夜间火车|中途|转车|转机|途中/.test(clause)) return "intermediate_transport";
  if (/出发|去程|到达|抵达|出游|旅行|游玩|玩|去|到/.test(clause)) return "trip_start";
  return null;
}

/** Date mentions are scoped to the action in their own clause; booking never sets travel dates. */
export function parseRequestDateFacts(text: string, today: string): RequestTimeFact[] {
  const facts: RequestTimeFact[] = [];
  let previousExplicit: string | null = null;
  let firstTravelDate: string | null = null;
  for (const clause of requestClauses(text)) {
    const dated = clause.replace(/(\d{1,2}月\d{1,2}日?\s*(?:到|至|[-—~～])\s*)(\d{1,2})日(?!游)/g,
      (_, prefix: string, day: string) => prefix + prefix.split("月")[0] + "月" + day + "日");
    const matches = [...dated.matchAll(/(?<!\d)(?:(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日?|(?:(\d{4})-)?(\d{1,2})-(\d{1,2})(?!\s*(?:天|日游|晚|夜)))(?!\d)|(?:(下下|下|本|这)周|星期|周)([一二三四五六日天])|明天|明日|后天/g)];
    for (const [index, match] of matches.entries()) {
      let value: string;
      const roleFromClause = dateRole(clause);
      let role = roleFromClause ?? (facts.some((item) => item.role !== "booking") ? "trip_end" : "trip_start");
      if (matches.length >= 2 && /到|至|[-—~～]/.test(dated.slice(matches[0].index! + matches[0][0].length, matches[1].index))) {
        role = roleFromClause === "booking" ? "booking" : index === 0 ? "trip_start" : "trip_end";
      }
      if (match[2] || match[5]) {
        const year = match[1] ?? match[4];
        const month = (match[2] ?? match[5]).padStart(2, "0");
        const day = (match[3] ?? match[6]).padStart(2, "0");
        const selectedYear = Number(year ?? (previousExplicit ?? today).slice(0, 4));
        value = `${selectedYear}-${month}-${day}`;
        if (!year && (previousExplicit ? month < previousExplicit.slice(5, 7) : value < today)) value = `${selectedYear + 1}-${month}-${day}`;
        if (!calendarDate(value)) throw new Error(`原话中的日期“${match[0]}”不是有效的日历日期，请核对。`);
        if (role !== "booking") previousExplicit = value;
      } else if (match[8]) {
        const weekday = "日一二三四五六".indexOf(match[8] === "天" ? "日" : match[8]);
        const todayWeekday = new Date(`${today}T00:00:00Z`).getUTCDay();
        if (match[7]) {
          const monday = datePlusDays(today, -((todayWeekday + 6) % 7));
          const week = match[7] === "下下" ? 2 : match[7] === "下" ? 1 : 0;
          value = datePlusDays(monday, week * 7 + ((weekday + 6) % 7));
        } else {
          const anchor = role === "trip_end" && firstTravelDate ? firstTravelDate : today;
          const anchorWeekday = new Date(`${anchor}T00:00:00Z`).getUTCDay();
          value = datePlusDays(anchor, (weekday - anchorWeekday + 7) % 7);
        }
      } else value = datePlusDays(today, match[0] === "后天" ? 2 : 1);
      if (!firstTravelDate && role === "trip_start") firstTravelDate = value;
      // A second departure inside an already-started trip is a leg, not another trip start.
      if (role === "trip_start" && facts.some((item) => item.role === "trip_start") && matches.length < 2) role = "intermediate_transport";
      facts.push(makeTimeFact({ role, date: value, time: null, precision: "date", direction: "unknown", legId: null, eventId: null, origin: null, destination: null, quote: clause.slice(0, 500) }));
    }
  }
  return facts;
}

export function explicitClockMatches(text: string) {
  return [...text.matchAll(/(?:上午|早上|早晨|凌晨|中午|下午|晚上|傍晚)?\s*(\d{1,2}|[零〇一二两三四五六七八九十]{1,3})(?:[:：](\d{2})|点(?:(\d{1,2}|[零〇一二两三四五六七八九十]{1,3})分?|半)?)/g)].flatMap((match) => {
    let hour = chineseNumber(match[1]);
    const minute = match[0].endsWith("半") ? 30 : match[2] ? Number(match[2]) : match[3] ? chineseNumber(match[3]) : 0;
    if (/下午|晚上|傍晚/.test(match[0]) && hour < 12) hour += 12;
    if (/中午/.test(match[0]) && hour < 11) hour += 12;
    if (/凌晨/.test(match[0]) && hour === 12) hour = 0;
    if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour > 23 || minute > 59) return [];
    return [{ index: match.index!, raw: match[0], time: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}` }];
  });
}
