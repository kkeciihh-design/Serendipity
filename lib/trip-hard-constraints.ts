import type { PlanEvent } from "./plan";
import type { RequestSnapshot } from "./trip-request";
import { calendarDate, chineseNumber, datePlusDays, explicitClockMatches, isBookingClause, makeTimeFact, requestClauses, requestFactId, type RequestTimeFact } from "./request-time-facts";

export type TripHardTimeConstraint = {
  kind: "return_departure" | "outbound_departure" | "outbound_arrival" | "intermediate_departure" | "intermediate_arrival" | "station_deadline";
  date: string;
  time: string;
  label: string;
  id: string;
  role: RequestTimeFact["role"];
  precision: "exact" | "deadline";
  legId: string | null;
  eventId: string | null;
  origin: string | null;
  destination: string | null;
  quote: string;
};

const actionLabels = { return_departure: "返程发车", outbound_arrival: "去程到达", outbound_departure: "去程出发", intermediate_departure: "中途发车", intermediate_arrival: "中途到达", station_deadline: "到站截止" } as const;
const transportRoles = new Set(["transport_departure", "transport_arrival", "station_deadline"]);

function toConstraint(fact: RequestTimeFact): TripHardTimeConstraint | null {
  if (!fact.date || !fact.time || !transportRoles.has(fact.role) || !["exact", "deadline"].includes(fact.precision)) return null;
  const kind: TripHardTimeConstraint["kind"] = fact.role === "station_deadline" ? "station_deadline"
    : fact.direction === "return" ? "return_departure"
    : fact.direction === "intermediate" ? fact.role === "transport_arrival" ? "intermediate_arrival" : "intermediate_departure"
    : fact.role === "transport_arrival" ? "outbound_arrival" : "outbound_departure";
  return { kind, date: fact.date, time: fact.time, label: `${fact.time} ${actionLabels[kind]} · 硬时间`, id: fact.id, role: fact.role,
    precision: fact.precision as "exact" | "deadline", legId: fact.legId, eventId: fact.eventId, origin: fact.origin, destination: fact.destination, quote: fact.quote };
}

function explicitClauseDate(clause: string, snapshot: RequestSnapshot) {
  const parsedDate = snapshot.timeFacts?.find((fact) => fact.precision === "date" && fact.quote === clause && fact.role !== "booking")?.date;
  if (parsedDate) return parsedDate;
  const iso = clause.match(/\d{4}-\d{2}-\d{2}/)?.[0];
  if (iso) return calendarDate(iso) ? iso : null;
  const day = clause.match(/第\s*(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*天/)?.[1];
  if (day && snapshot.startDate) return datePlusDays(snapshot.startDate, chineseNumber(day) - 1);
  if (/最后一天|末日/.test(clause)) return snapshot.endDate;
  if (/首日|第一天/.test(clause)) return snapshot.startDate;
  const weekday = clause.match(/(?:周|星期)([一二三四五六日天])/)?.[1];
  if (weekday && snapshot.startDate && snapshot.endDate) {
    const target = "日一二三四五六".indexOf(weekday === "天" ? "日" : weekday);
    const matching: string[] = [];
    for (let date = snapshot.startDate; date <= snapshot.endDate; date = datePlusDays(date, 1)) {
      if (new Date(`${date}T00:00:00Z`).getUTCDay() === target) matching.push(date);
    }
    return matching.length === 1 ? matching[0] : null;
  }
  return undefined;
}

function endpoints(text: string) {
  const match = text.match(/从([\u4e00-\u9fff]{2,12}?)出发(?:到|去)([\u4e00-\u9fff]{2,12})/) ?? text.match(/([\u4e00-\u9fff]{2,12})→([\u4e00-\u9fff]{2,12})/);
  return match ? { origin: match[1], destination: match[2].replace(/(?:乘|游玩|参观|发车).*$/, "") } : { origin: null, destination: null };
}

/** Only original transport statements create facts. A quote is provenance, never model validation. */
export function parseTransportTimeFacts(snapshot: RequestSnapshot, source: string[]): RequestTimeFact[] {
  if (!snapshot.startDate || !snapshot.endDate) return [];
  const facts: RequestTimeFact[] = [];
  for (const text of source) {
    let carriedDate: string | null | undefined;
    let carriedDirection: RequestTimeFact["direction"] = "unknown";
    for (const clause of requestClauses(text)) {
      if (isBookingClause(clause)) continue;
      const specifiedDate = explicitClauseDate(clause, snapshot);
      if (specifiedDate !== undefined) carriedDate = specifiedDate;
      const clocks = explicitClockMatches(clause);
      for (const [index, clock] of clocks.entries()) {
        const before = clause.slice(index ? clocks[index - 1].index + clocks[index - 1].raw.length : 0, clock.index);
        const after = clause.slice(clock.index + clock.raw.length, clocks[index + 1]?.index);
        if (/(?:左右|前后|大约)/.test(after.slice(0, 5)) || /(?:大约|大概|预计|约)\s*$/.test(before) || specifiedDate === undefined && /希望|最好|尽量|可能|想在|想下午|想上午/.test(clause)) continue;
        const segment = before + after;
        const deadline = /^\s*(?:前|之前)/.test(after) && /到(?:达)?[^，。]{0,8}(?:站|机场|码头)|到站/.test(after) || /到站截止/.test(after);
        if (/^\s*(?:后|之后)/.test(after) || /^\s*(?:前|之前)/.test(after) && !deadline) continue;
        const returning = /返程|回程|返回(?!到)|回家|回[\u4e00-\u9fff]{1,6}|(?:高铁|火车|动车|飞机|航班).{0,3}(?:回|走)(?:$|\s)/.test(segment);
        const arrival = /到达|抵达|到站|回到|返回到|到[\u4e00-\u9fff]{1,12}(?:站|机场|码头)/.test(after) || !/出发|发车|起飞|返程|回程|返回|高铁走/.test(after) && /到达|抵达/.test(before);
        const departure = /出发|发车|起飞|去程|返程|回程|返回|回[\u4e00-\u9fff]{1,6}|(?:高铁|火车|动车|飞机|航班).{0,3}(?:回|走)(?:$|\s)/.test(segment);
        const destination = (snapshot.destination ?? "").replace(/市$/, "");
        const destinationNames = [destination, ...(destination.length >= 4 ? [destination.slice(-2)] : [])].filter(Boolean);
        const atDestination = destinationNames.some((name) => after.includes(`到${name}`) || after.includes(`到达${name}`) || after.includes(`抵达${name}`));
        if (!deadline && !arrival && !departure && !atDestination) continue;
        if (/回到|返回到/.test(after)) continue;
        if (arrival && !deadline && /酒店|寺|博物馆|景区/.test(after)) continue;
        if (!arrival && !deadline && /酒店|寺|博物馆|景区/.test(after) && !/高铁|火车|航班|飞机|动车/.test(segment)) continue;
        let direction: RequestTimeFact["direction"] = returning ? "return" : /去程/.test(segment) ? "outbound" : carriedDirection;
        let date = specifiedDate !== undefined ? specifiedDate : carriedDate;
        // An ambiguous weekday stays a fact with unresolved date/association.
        if (date === undefined && direction === "return") date = snapshot.endDate;
        if (date === undefined && direction === "outbound") date = snapshot.startDate;
        if (!date && deadline) continue;
        if (date === undefined && atDestination) { date = snapshot.startDate; direction = "outbound"; }
        if (date && direction !== "return") direction = date === snapshot.startDate ? "outbound" : "intermediate";
        if (arrival && !deadline && /站|机场|码头/.test(after) && date !== snapshot.startDate && (direction === "return" || /返程|回程/.test(clause))) continue;
        if (arrival && !deadline && direction === "return") continue;
        const role: RequestTimeFact["role"] = deadline ? "station_deadline" : arrival || atDestination ? "transport_arrival" : "transport_departure";
        const places = endpoints(segment);
        const precedingDeparture = facts.filter((fact) => fact.role === "transport_departure" && fact.date === date && fact.direction === direction).at(-1);
        const legId = role === "transport_arrival" && precedingDeparture ? precedingDeparture.legId
          : date ? `leg-${requestFactId([date, direction, places.origin, places.destination, role, clause]).slice(5)}` : null;
        facts.push(makeTimeFact({ role, date: date ?? null, time: clock.time, precision: deadline ? "deadline" : "exact", direction, legId, eventId: null, ...places, quote: clause.slice(0, 500) }));
        carriedDirection = direction;
        carriedDate = date;
      }
    }
  }
  return facts.filter((fact, index) => facts.findIndex((other) => other.role === fact.role && other.date === fact.date && other.time === fact.time && other.direction === fact.direction && other.origin === fact.origin && other.destination === fact.destination) === index);
}

export function getTripHardTimeConstraints(snapshot: RequestSnapshot | null | undefined, originalRequest?: string): TripHardTimeConstraint[] {
  if (!snapshot?.startDate || !snapshot.endDate) return [];
  if (originalRequest !== undefined) return parseTransportTimeFacts(snapshot, [originalRequest]).flatMap((fact) => toConstraint(fact) ?? []);
  if (snapshot.factVersion === 1 && snapshot.timeFacts) return snapshot.timeFacts.flatMap((fact) => toConstraint(fact) ?? []);
  // Explicit compatibility path for snapshots saved before structured facts.
  const canonical = snapshot.constraints.flatMap((text) => [...text.matchAll(/(\d{4}-\d{2}-\d{2})\s+([0-2]\d:[0-5]\d)\s+(返程发车|去程到达|去程出发)[，,]\s*硬时间不可推迟/g)].flatMap((match) => {
    if (!calendarDate(match[1]) || Number(match[2].slice(0, 2)) > 23) return [];
    return makeTimeFact({ role: match[3] === "去程到达" ? "transport_arrival" : "transport_departure", date: match[1], time: match[2], precision: "exact", direction: match[3] === "返程发车" ? "return" : match[1] === snapshot.startDate ? "outbound" : "intermediate", legId: null, eventId: null, origin: null, destination: null, quote: text.slice(0, 500) });
  }));
  const parsed = parseTransportTimeFacts(snapshot, snapshot.constraints);
  const facts = [...canonical, ...parsed.filter((fact) => !canonical.some((saved) => saved.direction === fact.direction && saved.role === fact.role))];
  return facts.flatMap((fact) => toConstraint(fact) ?? []);
}

export function preserveExplicitTransportTimes(snapshot: RequestSnapshot, originalRequest: string): RequestSnapshot {
  const facts = parseTransportTimeFacts(snapshot, [originalRequest]);
  const constraints = [...snapshot.constraints];
  for (const fact of facts) {
    const item = toConstraint(fact);
    if (!item) continue;
    const copy = `${item.date} ${item.time} ${actionLabels[item.kind]}，硬时间不可推迟`;
    if (!constraints.includes(copy)) constraints.unshift(copy);
  }
  const unresolved = facts.filter((fact) => !fact.date).map((fact) => ({ field: "constraints" as const, code: "unbound_transport" as const, message: `交通时刻 ${fact.time} 尚未确定日期或行程段，请核对。`, quote: fact.quote }));
  return { ...snapshot, factVersion: 1, timeFacts: [...(snapshot.timeFacts ?? []).filter((fact) => !transportRoles.has(fact.role)), ...facts], factDiagnostics: [...(snapshot.factDiagnostics ?? []).filter((item) => item.code !== "unbound_transport"), ...unresolved], constraints: constraints.slice(0, 12), fieldSources: { ...snapshot.fieldSources, ...(facts.length ? { constraints: "program_derived" as const } : {}) } };
}

export function validateTripHardTimes(events: PlanEvent[], snapshot: RequestSnapshot): string[] {
  return getTripHardTimeConstraints(snapshot).flatMap((constraint) => {
    const arrival = constraint.role === "transport_arrival" || constraint.role === "station_deadline";
    const candidates = events.filter((event) => {
      const expectedType = constraint.kind === "return_departure" ? "return_transport" : constraint.kind.startsWith("outbound") ? "departure_transport" : "local_transport";
      if (event.type !== expectedType) return false;
      if (constraint.eventId) return event.id === constraint.eventId;
      if (constraint.legId && "transportLegId" in event && event.transportLegId === constraint.legId) return true;
      if ((arrival ? event.endDate ?? event.date : event.date) !== constraint.date) return false;
      const text = `${event.title} ${event.locationName ?? ""} ${event.note}`;
      return (!constraint.origin || text.includes(constraint.origin)) && (!constraint.destination || text.includes(constraint.destination));
    });
    if (candidates.length !== 1) return [`${constraint.date} ${constraint.label}，尚未唯一关联对应交通段，请核对日期和起终点。`];
    const event = candidates[0];
    if (event.ticketTimingPending) return [];
    const time = arrival ? event.endTime : event.startTime;
    const date = arrival ? event.endDate ?? event.date : event.date;
    const matches = constraint.precision === "deadline" ? time <= constraint.time : time === constraint.time;
    return matches && date === constraint.date ? [] : [`${constraint.date} ${constraint.label}，交通节点 ${event.id} 必须保留明确时刻，当前为 ${date} ${time}。`];
  });
}

export function exactTransportTimeCopy(text: string, snapshot: RequestSnapshot) {
  return getTripHardTimeConstraints(snapshot).reduce((copy, item) => copy.replace(new RegExp(`${item.time}\\s*(?:左右|前后)`, "g"), item.time), text);
}
