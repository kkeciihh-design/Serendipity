import type { PlanEvent } from "./plan";
import { placeIdentity, placeSchema, type Place, type PlaceCandidate } from "./places";

export type PlaceResolutionState = "unresolved" | "ambiguous" | "source_resolved" | "user_confirmed";
export function isAreaCandidate(candidate: PlaceCandidate) {
  return /地名地址|行政地名|boundary:|place:(city|town|village|hamlet|isolated_dwelling|suburb|neighbourhood|quarter|county|state|country)/.test(candidate.category);
}
export function resolvedPlace(candidate: PlaceCandidate, precision: Place["precision"] = "poi"): Place {
  if (isAreaCandidate(candidate) && precision !== "area_reference") throw new Error("区域来源只能作为区域参考点。");
  return placeSchema.parse({ ...candidate, id: placeIdentity(candidate, precision), precision,
    confirmation: "source_resolved", confirmedAt: null,
    source: candidate.provider === "amap" ? "高德地图地点搜索" : "OpenStreetMap / Nominatim" });
}
/** Shared consumer contract. Route/weather integration and revalidation belong to M3/M5. */
export function eventPlaceResolution(event: PlanEvent, places: Place[]) {
  const place = places.find((item) => item.id === event.placeId) ?? null;
  const state: PlaceResolutionState = place?.confirmation ?? event.placeResolution?.state ?? "unresolved";
  return { state, place, suitableForRouteEstimate: Boolean(place && place.precision === "poi"),
    suitableForRegionalWeather: Boolean(place),
    reason: place ? (place.precision === "area_reference" ? "仅区域参考，具体门店或入口未解析" : place.confirmation === "source_resolved" ? "来源地点，可作预估；尚未经用户核对入口" : "用户已核对地点") : (event.placeResolution?.reason ?? "尚无可复用的来源地点，AI 坐标仅为建议") };
}

/** Describes search ambiguity without promoting a close coordinate into identity. */
export function candidateResolution(candidates: PlaceCandidate[]) {
  const ids = new Set(candidates.map((candidate) => `${candidate.provider}:${candidate.poiId}`));
  return { state: ids.size > 1 ? "ambiguous" as const : "unresolved" as const,
    reason: ids.size > 1 ? "存在多个来源实体，请核对分店、入口与行政归属后选择" : ids.size === 1 ? "已有来源候选，选择后方可保存解析结果" : "没有来源候选，文字行程仍可使用" };
}
