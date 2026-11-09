import { expect, it } from "vitest";
import { placeSchema, type Place } from "../lib/places";
import { synchronizeConfirmedPlace } from "../lib/place-reference";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";
import { candidateMatchesEventContext, destinationParts, eventDestinationContext } from "../lib/destination-context";
import { resolvedPlace, eventPlaceResolution } from "../lib/place-resolution";

// Synthetic source response; no live geography is asserted by these fixtures.
const place: Place = { provider: "osm", poiId: "node:201", id: "osm:node:201:poi", name: "示例餐厅（古城店）", city: "大同市", district: "平城区", address: "大同市平城区", adcode: "", category: "amenity:restaurant", longitude: 113.3, latitude: 40.1, coordinateSystem: "WGS84", retrievedAt: "2026-11-05T04:00:00Z", precision: "poi", confirmation: "user_confirmed", confirmedAt: "2026-11-05T04:00:00Z", source: "OpenStreetMap / Nominatim" };

it("can read source-resolved POIs without inventing user confirmation", () => {
  const parsed = placeSchema.safeParse({ ...place, confirmation: "source_resolved", confirmedAt: null });
  expect(parsed.success).toBe(true);
  if (parsed.success) expect(parsed.data.confirmedAt).toBeNull();
});

it("does not merge branches or entrances merely because parenthesized names differ", () => {
  const event = { ...planFixture(requestFixture()).events[1], id: "selected", title: place.name, locationName: place.name };
  const other = { ...event, id: "other", title: "示例餐厅（车站店）", locationName: "示例餐厅（车站店）" };
  const entrance = { ...event, id: "entrance", title: "示例餐厅（古城店北门）", locationName: "示例餐厅（古城店北门）" };
  const result = synchronizeConfirmedPlace([event, other, entrance], event, place);
  expect(result[0].placeId).toBe(place.id);
  expect(result[1]).toEqual(other);
  expect(result[2]).toEqual(entrance);
});

it("preserves city names containing 和 and respects city versus district hierarchy", () => {
  for (const city of ["呼和浩特", "和田"]) {
    expect(destinationParts(city)).toEqual([city]);
    const event = { ...planFixture(requestFixture()).events[1], title: `${city}博物馆`, locationName: `${city}博物馆` };
    const plan = { events: [event], places: [], requestSnapshot: { destination: city } };
    expect(eventDestinationContext(plan, event)).toMatchObject({ city, ambiguous: false });
  }
  const event = { ...planFixture(requestFixture()).events[1], destinationContext: { city: "朝阳市" } };
  const plan = { events: [event], places: [], requestSnapshot: { destination: "朝阳＋北京" } };
  expect(candidateMatchesEventContext(plan, event, { ...place, city: "北京市", district: "朝阳区" })).toBe(false);
  expect(candidateMatchesEventContext(plan, event, { ...place, city: "朝阳市", district: "双塔区" })).toBe(true);
  const county = { ...event, destinationContext: { city: "河北省平山县" } };
  expect(candidateMatchesEventContext({ ...plan, events: [county] }, county, { ...place, city: "本溪市", district: "平山区", administrative: { province: "辽宁省", city: "本溪市" } })).toBe(false);
  expect(candidateMatchesEventContext({ ...plan, events: [county] }, county, { ...place, city: "石家庄市", district: "平山县", administrative: { province: "河北省", city: "石家庄市", county: "平山县" } })).toBe(true);
});

it("keeps area references unavailable for precise routes and keeps legacy confirmation intact", () => {
  const source = resolvedPlace({ ...place, category: "boundary:administrative" }, "area_reference");
  expect(source).toMatchObject({ confirmation: "source_resolved", precision: "area_reference", confirmedAt: null });
  expect(() => resolvedPlace({ ...place, category: "boundary:administrative" })).toThrow("区域");
  const event = { ...planFixture(requestFixture()).events[1], placeId: source.id };
  expect(eventPlaceResolution(event, [source])).toMatchObject({ suitableForRouteEstimate: false, suitableForRegionalWeather: true });
  expect(placeSchema.parse(place)).toEqual(place);
  expect(placeSchema.safeParse({ ...source, confirmedAt: place.confirmedAt }).success).toBe(false);
});
