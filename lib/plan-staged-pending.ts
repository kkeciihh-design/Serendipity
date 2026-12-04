import type { PlanPendingItem } from "./plan";
import { planningCountError, planningValidationError } from "./plan-generation-contract";

type Pending = Omit<PlanPendingItem, "id">;
type Topic = { bucket: string; entity: string; mode?: string };
const normalized = (value: string) => value.normalize("NFKC").replace(/[\p{P}\p{Z}\s]/gu, "").toLowerCase();
const action = /^(?:(?:出行|出发|旅行)前|查询并购买|查询并安排|查询|查看|确认|核对|核实|复核|预订|购买|预约|了解)+/;
const cleanTitle = (value: string) => normalized(value).replace(action, "");

function venue(value: string) {
  return cleanTitle(value).replace(/^(?:雨天|下雨时?|室内|备选|替代|场馆)+/, "")
    .replace(/(?:景区|景点)?(?:当天|当日)?(?:开放|游览|入园|门票|预约|接驳|交通|购票|是否|的开放).*$/, "")
    .replace(/(?:雨天|室内|备选).*$/, "")
    .replace(/(?:景区|景点)$/, "");
}

function indoorVenue(item: Pending) {
  const title = venue(item.title);
  if (title) return title;
  // Generic fallback headings often name the actual venue only in the reason.
  const names = item.reason.normalize("NFKC").split(/[，。；、\s]/u).flatMap(part => {
    const candidate = part.replace(/^.*?(?:如选择|可选择|可改为|改为|前往|备选为|备选|选择)/, "");
    const match = candidate.match(/^([\p{L}]{2,24}?(?:博物院|博物馆|美术馆|科技馆|展览馆|图书馆))/u);
    return match ? [normalized(match[1])] : [];
  });
  return [...new Set(names)].sort().join("、");
}

function topic(item: Pending): Topic {
  const title = cleanTitle(item.title);
  if (/预算|总费用|总花费/.test(title)) return { bucket: "budget", entity: "" };
  if (item.category === "weather" || /天气|气象|降雨|风力预报/.test(title)) {
    const weatherTitle = title.replace(/(?:\d{4}年)?\d{1,2}月\d{1,2}日?/g, "");
    return { bucket: "weather", entity: weatherTitle.replace(/(?:出行|出发|旅行|首日|次日|当日|当天|今日|明日|周末|第?[一二三四五六七八九十\d]+[天日]|天气|气象|降雨|风力).*$/, "") };
  }
  if (/(?:雨天|下雨).*?(?:室内|备选|替代)|室内(?:备选|替代)/.test(title) || /(?:雨天|室内)(?:备选|替代)/.test(item.reason)) {
    return { bucket: "indoor", entity: indoorVenue(item) };
  }
  if (item.category === "transport_ticket" || /车票|机票|往返大交通/.test(title)) {
    const route = cleanTitle(item.title.replace(/[—–→-]+/g, "至")).match(/^(.+?)(?:至|到|往返)(.+?)(?:往返|单程|方向|铁路|高铁|火车|车次|车票|机票|航班|去程|返程|$)/);
    const ends = route?.slice(1).map(part => {
      const place = part.replace(/(?:高铁|火车)?站$/, "");
      return place.length > 2 ? place.replace(/[南北东西]$/, "") : place;
    });
    const mode = /飞机|航班|机票/.test(title) ? "flight" : /铁路|高铁|火车|车次/.test(title) ? "rail" : "unknown";
    // Only genuinely generic ticket tasks can inherit a sole route. Preserve
    // unparsed names (e.g. a named rail corridor) as distinct entities.
    const unnamed = title.replace(/往返|单程|去程|返程|大交通|铁路|高铁|火车|车次|车票|机票|航班|安排|信息|预订|购买|及|与|和/g, "");
    return { bucket: "transport", entity: ends ? /往返|来回/.test(title) ? ends.sort().join("↔") : ends.join("→") : unnamed, mode };
  }
  if (item.category === "accommodation" || /住宿|酒店|退房|入住|行李寄存|寄存行李/.test(title)) {
    return { bucket: "lodging", entity: title.replace(/(?:地铁站)?(?:周边|附近)?(?:住宿|酒店|退房|入住|行李寄存|寄存行李).*$/, "") };
  }
  if (["opening_hours", "reservation", "price", "route"].includes(item.category)) {
    const entity = venue(title);
    if (entity) return { bucket: "venue", entity };
  }
  // Unclassified tasks retain exact identity; never merge unrelated tasks just
  // to satisfy the count limit.
  return { bucket: item.category, entity: normalized(item.title) };
}

function resolvedTopics(items: Pending[]) {
  const topics = items.map(topic);
  return topics.map(current => {
    if (current.bucket === "venue" && topics.some(other => other.bucket === "indoor" && other.entity === current.entity)) {
      return { ...current, bucket: "indoor" };
    }
    if (current.bucket === "transport") {
      // A stated round trip may subsume its directional reminders. Without
      // that umbrella, opposite one-way bookings remain separate tasks.
      const roundTrip = current.entity.includes("→") ? current.entity.split("→").sort().join("↔") : current.entity;
      const covered = topics.some(other => other.bucket === "transport" && other.entity === roundTrip
        && (current.mode === "unknown" || other.mode === "unknown" || other.mode === current.mode));
      if (covered && current.entity.includes("→")) current = { ...current, entity: roundTrip };
      const routes = [...new Set(topics.filter(other => other.bucket === "transport" && other.entity
        && (current.mode === "unknown" || other.mode === "unknown" || other.mode === current.mode)).map(other => other.entity))];
      const entity = current.entity || (routes.length === 1 ? routes[0] : "");
      const modes = [...new Set(topics.filter(other => other.bucket === "transport" && other.entity === entity
        && other.mode !== "unknown").map(other => other.mode))];
      return { ...current, entity, mode: current.mode === "unknown" && modes.length === 1 ? modes[0] : current.mode };
    }
    if (current.entity || !["lodging", "weather", "indoor"].includes(current.bucket)) return current;
    const named = [...new Set(topics.filter(other => other.bucket === current.bucket && other.entity).map(other => other.entity))];
    return { ...current, entity: named.length === 1 ? named[0] : "" };
  });
}

export function mergeStagedPending(items: Pending[], prefix: string): PlanPendingItem[] {
  const topics = resolvedTopics(items);
  const groups = new Map<string, { item: PlanPendingItem; reasons: Set<string> }>();
  for (const [index, item] of items.entries()) {
    const { bucket, entity, mode } = topics[index];
    const key = JSON.stringify([bucket, entity, mode]);
    let group = groups.get(key);
    if (!group) {
      const labels: Record<string, string> = { transport: `${entity.replace("↔", "—")}${entity.includes("→") ? "单程" : "往返"}${mode === "flight" ? "航班与机票" : mode === "rail" ? "铁路车次与车票" : "大交通与车票"}`, lodging: `${entity}住宿与行李寄存`,
        weather: `${entity}天气`, indoor: `${entity}雨天室内备选`, budget: "预算复核", venue: `${entity}开放、预约与游览安排` };
      const title = labels[bucket] || item.title;
      group = { item: { ...item, title: title.length <= 160 ? title : item.title, id: `${prefix}.p${String(groups.size + 1).padStart(2, "0")}` }, reasons: new Set() };
      groups.set(key, group);
    }
    if (item.requiredBefore && (!group.item.requiredBefore || item.requiredBefore < group.item.requiredBefore)) group.item.requiredBefore = item.requiredBefore;
    group.reasons.add(item.reason.trim());
    group.item.reason = [...group.reasons].join("；");
    if (group.item.reason.length > 240) throw planningValidationError("MERGE_PENDING_REASON_TOO_LONG", "合并待办说明超过契约长度，不能截断。", "pendingItems.reason", undefined, { actual: group.item.reason.length, limit: 240 });
  }
  if (groups.size > 24) throw planningCountError("全程待办不能截尾保存", "pendingItems", groups.size, 24);
  return [...groups.values()].map(group => group.item);
}
