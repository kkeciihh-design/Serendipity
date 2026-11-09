import { attractionCatalog, type AttractionCatalogEntry, type AttractionFact, type AttractionSource } from "./attraction-catalog";
import { restaurantCatalog, type RestaurantCatalogEntry } from "./restaurant-catalog";
import { planEventDurationSeconds, type PlanEvent } from "./plan";
import { placeCandidateSchema, type PlaceCandidate } from "./places";
import type { PlanVersionRecord } from "./plan-service";
import { eventDestinationContext } from "./destination-context";
import { isAreaCandidate } from "./place-resolution";

export type CandidateKind = "attraction" | "restaurant";
export type CandidateSearchContext = { city: string; keywords: string; ambiguous: boolean };
export const sourceCandidateId = (candidate: PlaceCandidate) => `source:${candidate.provider}:${candidate.poiId}`;
export function sameCandidatePlace(left?: PlaceCandidate | null, right?: PlaceCandidate | null) {
  return Boolean(left && right && left.provider === right.provider && left.poiId === right.poiId);
}
function catalogSource(candidate: PlaceCandidate, kind: CandidateKind) {
  return (kind === "attraction" ? attractionCatalog : restaurantCatalog).find((entry) => sameCandidatePlace(entry.location, candidate));
}
function matchesCatalogIdentity(candidate: PlaceCandidate, entry: AttractionCatalogEntry | RestaurantCatalogEntry) {
  const prior = entry.location!;
  const normalize = (text: string) => text.normalize("NFKC").replace(/\s/g, "");
  return normalize(candidate.city).replace(/市$/, "") === normalize(entry.city).replace(/市$/, "") &&
    candidate.coordinateSystem === prior.coordinateSystem && Math.abs(candidate.longitude - prior.longitude) < 0.002 && Math.abs(candidate.latitude - prior.latitude) < 0.002 &&
    [entry.name, ...entry.aliases, prior.name].some((name) => normalize(name) === normalize(candidate.name)) &&
    (candidate.branchName ?? null) === (prior.branchName ?? null) && (candidate.entranceName ?? null) === (prior.entranceName ?? null);
}
export function candidateCatalogConflict(candidate: PlaceCandidate, kind: CandidateKind) {
  const known = catalogSource(candidate, kind);
  return Boolean(known && !matchesCatalogIdentity(candidate, known));
}

export function candidateSearchContext(plan: PlanVersionRecord, event: PlanEvent): CandidateSearchContext {
  const context = eventDestinationContext(plan, event);
  return { city: context.city ?? "", keywords: context.targetName || event.locationName || event.title, ambiguous: context.ambiguous };
}

export function candidateKindMatches(candidate: PlaceCandidate, kind: CandidateKind) {
  if (isAreaCandidate(candidate)) return false;
  return kind === "restaurant" ? /amenity:(?:restaurant|cafe|fast_food|food_court)|餐饮|餐厅|饭店|咖啡/.test(candidate.category)
    : /tourism:(?:attraction|museum|gallery|viewpoint|zoo|theme_park)|historic:|man_made:tower|leisure:(?:park|garden)|natural:|place:island|风景名胜|科教文化.*博物馆/.test(candidate.category);
}

function source(candidate: PlaceCandidate): AttractionSource {
  return { id: sourceCandidateId(candidate), title: `${candidate.name}地点来源`, kind: candidate.provider,
    publisher: candidate.provider === "osm" ? "OpenStreetMap contributors / Nominatim" : "高德地图地点搜索",
    url: candidate.provider === "osm" ? `https://www.openstreetmap.org/${candidate.poiId.replace(":", "/")}` : `https://www.amap.com/place/${candidate.poiId}`,
    retrievedAt: candidate.retrievedAt, quote: `${candidate.name}；${candidate.city} ${candidate.district}；${candidate.address}；${candidate.category}。${candidate.provider === "osm" ? "© OpenStreetMap contributors，ODbL 1.0。" : "© 高德地图。"}地点检索不证明营业、价格或预约情况。` };
}
const unknownFact = (text: string): AttractionFact => ({ status: "pending", text, sourceIds: [], notes: "地点来源仅用于识别实体；尚未取得适用出行日期的该项资料。" });
const minutes = (event: PlanEvent) => Math.max(1, Math.round(planEventDurationSeconds(event) / 60));

export function attractionFromPlace(candidate: PlaceCandidate, event: PlanEvent): AttractionCatalogEntry {
  const known = catalogSource(candidate, "attraction") as AttractionCatalogEntry | undefined;
  if (known && matchesCatalogIdentity(candidate, known)) return { ...structuredClone(known), id: sourceCandidateId(candidate),
    location: placeCandidateSchema.parse(candidate), images: [], sources: [...known.sources, source(candidate)] };
  return { id: sourceCandidateId(candidate), name: candidate.name, city: candidate.city, aliases: [],
    description: `${candidate.address || `${candidate.city} ${candidate.district}`}。来源地点候选，实际入口与开放条件需复核。`, interestTags: [],
    visitMinutes: { min: minutes(event), max: minutes(event), status: "estimated", notes: "暂沿用本活动的原时间窗口，实际游览所需时长未知。" },
    suggestedTime: "沿用原计划时段；开放和预约适用时间未知。",
    opening: { ...unknownFact("开放时间未知。"), closedWeekdays: [], closedDates: [], applicableFrom: null, applicableUntil: null },
    ticket: { ...unknownFact("门票及园内交通费用未知。"), minCents: null, maxCents: null, priceBasis: "per_person" },
    reservation: { ...unknownFact("预约要求未知，未确认预约成功。"), required: null },
    images: [], sources: [source(candidate)], location: placeCandidateSchema.parse(candidate) };
}
export function restaurantFromPlace(candidate: PlaceCandidate, event: PlanEvent): RestaurantCatalogEntry {
  const known = catalogSource(candidate, "restaurant") as RestaurantCatalogEntry | undefined;
  if (known && matchesCatalogIdentity(candidate, known)) return { ...structuredClone(known), id: sourceCandidateId(candidate),
    location: placeCandidateSchema.parse(candidate), images: [], sources: [...known.sources, source(candidate)] };
  return { id: sourceCandidateId(candidate), name: candidate.name, aliases: [], city: candidate.city, address: candidate.address,
    description: "来源记录的具体门店候选；门店名称、分店和来源ID独立保留，经营情况需复核。",
    dishes: unknownFact("菜单、配料和过敏原未知。"), price: { ...unknownFact("人均价格未知。"), minCents: null, maxCents: null },
    opening: { ...unknownFact("营业及停止点餐时间未知。"), periods: [], applicableFrom: null, applicableUntil: null },
    service: "unknown", diningMinutes: { min: minutes(event), max: minutes(event) },
    availability: { state: "unknown", sourceIds: [], applicableFrom: null, applicableUntil: null }, queue: null,
    images: [], sources: [source(candidate)], location: placeCandidateSchema.parse(candidate) };
}

