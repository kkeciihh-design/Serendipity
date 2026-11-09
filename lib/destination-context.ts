import { z } from "zod";
import type { PlanEvent } from "./plan";
import type { Place, PlaceCandidate } from "./places";

/** A retrieval hint, never evidence that a model supplied a real POI. */
export const eventDestinationSchema = z.object({
  segmentId: z.string().trim().min(1).max(100).optional(),
  city: z.string().trim().min(1).max(100),
  province: z.string().trim().max(100).optional(),
  district: z.string().trim().max(100).optional(),
  targetName: z.string().trim().max(160).optional(),
});
type ContextPlan = { events: PlanEvent[]; places: Place[]; requestSnapshot: { destination: string | null } };
export type EventDestinationContext = {
  segmentId: string; city: string | null; district: string | null; targetName: string;
  province?: string;
  basis: "source" | "event" | "same_day" | "trip" | "unknown"; ambiguous: boolean;
};

function administrativeParts(value: string) {
  const compact = value.trim().replace(/\s+/g, "");
  const province = compact.match(/^(河北|山西|辽宁|吉林|黑龙江|江苏|浙江|安徽|福建|江西|山东|河南|湖北|湖南|广东|海南|四川|贵州|云南|陕西|甘肃|青海|内蒙古|广西|宁夏|新疆|西藏)(?:省|壮族自治区|回族自治区|维吾尔自治区|自治区)?(?=.{2})/);
  const locality = province ? compact.slice(province[0].length) : compact;
  return { province: province?.[1], locality, level: locality.match(/[市县区]$/)?.[0] };
}
export function normalizeAdministrativeName(value: string) {
  return administrativeParts(value).locality.replace(/(?:特别行政区|自治州|地区|市|县|区)$/, "");
}
export function destinationParts(value: string | null | undefined) {
  return [...new Set((value ?? "").split(/\s*(?:\+|＋|→|->|—|–|、|，|,|；|;)\s*|\s+(?:与|和|及)\s+/).map((part) => part.trim()).filter(Boolean))];
}
function ownContext(plan: ContextPlan, event: PlanEvent): EventDestinationContext | null {
  const place = plan.places.find((item) => item.id === event.placeId);
  const hint = event.destinationContext;
  const segmentId = hint?.segmentId ?? event.transportLegId ?? `day:${event.date}`;
  const targetName = hint?.targetName || event.locationName || event.title;
  if (place) return { segmentId, city: place.city, district: place.district || null, province: place.administrative?.province, targetName: place.name, basis: "source", ambiguous: false };
  if (hint) return { segmentId, city: hint.city, district: hint.district || null, province: hint.province, targetName, basis: "event", ambiguous: false };
  // Only a named endpoint assigns a multi-city event; incidental note text is excluded.
  const endpoint = (event.locationName || event.title).split(/→|->|至|前往|返回|回到/).at(-1) ?? "";
  const matches = destinationParts(plan.requestSnapshot.destination).filter((part) => endpoint.includes(normalizeAdministrativeName(part)));
  if (matches.length === 1) return { segmentId, city: matches[0], district: null, targetName, basis: "event", ambiguous: false };
  if (matches.length > 1) return { segmentId, city: null, district: null, targetName, basis: "unknown", ambiguous: true };
  return null;
}

export function eventDestinationContext(plan: ContextPlan, eventOrId: PlanEvent | string): EventDestinationContext {
  const event = typeof eventOrId === "string" ? plan.events.find((item) => item.id === eventOrId) : eventOrId;
  if (!event) return { segmentId: "unknown", city: null, district: null, targetName: "", basis: "unknown", ambiguous: true };
  const own = ownContext(plan, event);
  if (own) return own;
  const segmentId = event.destinationContext?.segmentId ?? event.transportLegId ?? `day:${event.date}`;
  const targetName = event.locationName || event.title;
  const neighbors = plan.events.filter((item) => item.date === event.date && item.id !== event.id &&
    !["departure_transport", "return_transport", "local_transport"].includes(item.type)).map((item) => ownContext(plan, item))
    .filter((item): item is EventDestinationContext => Boolean(item?.city));
  const cities = [...new Set(neighbors.map((item) => normalizeAdministrativeName(item.city!)))];
  if (cities.length === 1) return { segmentId, city: neighbors[0].city, district: null, targetName, basis: "same_day", ambiguous: false };
  const parts = destinationParts(plan.requestSnapshot.destination);
  if (!cities.length && parts.length === 1) return { segmentId, city: parts[0], district: null, targetName, basis: "trip", ambiguous: false };
  return { segmentId, city: null, district: null, targetName, basis: "unknown", ambiguous: cities.length > 1 || parts.length > 1 };
}

export function candidateMatchesEventContext(plan: ContextPlan, eventOrId: PlanEvent | string, candidate: PlaceCandidate) {
  const context = eventDestinationContext(plan, eventOrId);
  if (!context.city || context.ambiguous) return false;
  const expected = normalizeAdministrativeName(context.city);
  const expectedParts = administrativeParts(context.city);
  const expectedProvince = context.province || expectedParts.province;
  const plainProvince = (value: string) => value.replace(/(?:省|壮族自治区|回族自治区|维吾尔自治区|自治区)$/, "");
  if (expectedProvince && candidate.administrative?.province && plainProvince(expectedProvince) !== plainProvince(candidate.administrative.province)) return false;
  const sourceCity = normalizeAdministrativeName(candidate.city);
  if (candidate.administrative?.city && normalizeAdministrativeName(candidate.administrative.city) !== sourceCity) return false;
  const regions = [candidate.district, candidate.administrative?.district, candidate.administrative?.county];
  // Source hierarchy is explicit; no geographic proximity or generic substring grants membership.
  const compatibleLevel = (part: string) => !expectedParts.level || !administrativeParts(part).level || expectedParts.level === administrativeParts(part).level;
  const cityMatches = (sourceCity === expected && compatibleLevel(candidate.city)) || (context.basis !== "source" && expectedParts.level !== "市" &&
    regions.some((part) => part && (/[县区]$/.test(context.city!) || /县$/.test(part)) && compatibleLevel(part) && normalizeAdministrativeName(part) === expected));
  if (!cityMatches) return false;
  const event = typeof eventOrId === "string" ? plan.events.find((item) => item.id === eventOrId) : eventOrId;
  const requiredDistrict = event?.destinationContext?.district;
  return !requiredDistrict || regions.some((part) => part && normalizeAdministrativeName(part) === normalizeAdministrativeName(requiredDistrict));
}
