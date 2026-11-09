import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { Gallery } from "../app/components/recommendation-ui";
import { validatePlan } from "../lib/plan";
import { planFixture, requestFixture } from "./helpers/plan-fixtures";
import { isolatedDatabase } from "./helpers/test-database";

// Synthetic Commons metadata/bitmap and OSM replies; service, image persistence,
// plan versions and rereads are real and restricted to the golden temporary root.
let database: ReturnType<typeof isolatedDatabase>;
let trips: typeof import("../lib/trips"), requests: typeof import("../lib/trip-request-service"), plans: typeof import("../lib/plan-service");
let attractions: typeof import("../lib/attraction-service"), restaurants: typeof import("../lib/restaurant-service"), gallery: typeof import("../lib/gallery-service");
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-06T04:00:00Z"));
  database = isolatedDatabase("m2-candidate-photos");
  trips = await import("../lib/trips"); requests = await import("../lib/trip-request-service"); plans = await import("../lib/plan-service");
  attractions = await import("../lib/attraction-service"); restaurants = await import("../lib/restaurant-service"); gallery = await import("../lib/gallery-service");
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
afterAll(async () => {
  const settings = await import("../lib/settings"), evidence = await import("../lib/evidence-service"), maps = await import("../lib/map-settings");
  await Promise.all([trips?.closeTripStore(), requests?.closeTripRequestStore(), plans?.closePlanStore(), settings.closeSettingsStore(), evidence.closeEvidenceStore(), maps.closeMapSettingsStore()]);
  database?.cleanup(); vi.useRealTimers();
});
async function fixture() {
  const trip = await trips.createTrip({ originalRequest: "合成图片候选：大同三日" });
  const draft = await requests.saveRequestDraft(trip.id, { expectedRequestRevision: 1, request: requestFixture(3, { destination: "大同", accommodation: "大同住宿" }) });
  await requests.confirmRequest(trip.id, { expectedRequestRevision: draft.requestRevision });
  const capture = await plans.getPlanGenerationContext(trip.id, draft.requestRevision), content = planFixture(capture.requestSnapshot);
  for (const event of content.events) event.destinationContext = { city: "大同", segmentId: `segment-${event.dayNumber}` };
  return plans.savePlanVersion({ capture, plan: content, validationResults: validatePlan(content, capture.requestSnapshot) });
}
async function savePhoto(name: string) {
  const fullName = `大同${name}`;
  const bitmap = await sharp({ create: { width: 1600, height: 900, channels: 3, background: "#5499b9" } }).webp().toBuffer();
  const source = vi.fn(async (raw: string | URL | Request) => {
    const url = new URL(String(raw));
    if (url.hostname === "commons.wikimedia.org") return Response.json({ query: { pages: { 1: {
      pageid: 1, index: 1, title: `File:${fullName} landscape.jpg`, imageinfo: [{
        url: `https://upload.wikimedia.org/wikipedia/commons/a/ab/${encodeURIComponent(fullName)}.jpg`, width: 1600, height: 900,
        descriptionurl: `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(fullName)}.jpg`, extmetadata: {
          Artist: { value: "Synthetic photographer" }, LicenseShortName: { value: "CC BY 4.0" }, LicenseUrl: { value: "https://creativecommons.org/licenses/by/4.0/" },
          ImageDescription: { value: `${fullName} 山水风景 湖水 landscape lake` },
        },
      }],
    } } } });
    if (url.hostname === "upload.wikimedia.org") return new Response(new Uint8Array(bitmap));
    throw new Error(`Unexpected photo source: ${url.hostname}`);
  });
  vi.stubGlobal("fetch", source);
  const saved = await gallery.generateDestination({ name: fullName, preference: "" });
  expect(saved.photoKind).toBe("commons");
  expect(source.mock.calls.every(([url]) => ["commons.wikimedia.org", "upload.wikimedia.org"].includes(new URL(String(url)).hostname))).toBe(true);
  return saved;
}

describe("M2 saved Commons photo reuse in candidate services", () => {
  it.each(["attraction", "restaurant"] as const)("shows a matching %s source photo in search, preview and reread without another photo request", async (kind) => {
    const name = kind === "attraction" ? "合成景区东入口" : "合成餐馆北店";
    const savedPhoto = await savePhoto(name), plan = await fixture(), eventId = kind === "attraction" ? "d1-activity" : "d1-lunch";
    const mapSource = vi.fn(async (raw: string | URL | Request) => {
      expect(new URL(String(raw)).hostname).toBe("nominatim.openstreetmap.org");
      return Response.json([{ osm_type: "node", osm_id: kind === "attraction" ? 711 : 722, name, display_name: `${name}, 大同市, 山西省, 中国`,
        lat: "40.1", lon: "113.3", class: kind === "attraction" ? "tourism" : "amenity", type: kind === "attraction" ? "attraction" : "restaurant",
        address: { city: "大同市", state: "山西省", country_code: "cn" } }]);
    });
    vi.stubGlobal("fetch", mapSource);
    const found = kind === "attraction" ? await attractions.searchPlanAttractions(plan.tripId, 1, eventId, { keywords: name }) : await restaurants.searchPlanRestaurants(plan.tripId, 1, eventId, { keywords: name });
    const card = found.candidates[0];
    expect(card.images).toEqual([]);
    expect(card.sourcePhoto).toMatchObject({ url: savedPhoto.photo.src, author: "Synthetic photographer", license: "CC BY 4.0", sourceIdentity: { poiId: kind === "attraction" ? "node:711" : "node:722" } });
    const preview = kind === "attraction" ? await attractions.previewAttractionReplacement(plan.tripId, 1, eventId, card.id, undefined, card.selectionToken)
      : await restaurants.previewRestaurantEdit(plan.tripId, 1, eventId, card.id, { dinerCount: 2, minCents: null, maxCents: null }, undefined, card.selectionToken);
    expect(preview.card?.sourcePhoto).toEqual(card.sourcePhoto); expect(preview.canApply).toBe(true);
    const saved = kind === "attraction" ? await attractions.applyAttractionReplacement(plan.tripId, 1, eventId, card.id, preview.previewToken)
      : await restaurants.applyRestaurantEdit(plan.tripId, 1, eventId, preview.previewToken);
    await plans.closePlanStore();
    const reread = kind === "attraction" ? await attractions.getPlanAttractions(plan.tripId, saved.versionNumber, eventId) : await restaurants.getPlanRestaurants(plan.tripId, saved.versionNumber, eventId);
    expect(reread.current?.sourcePhoto).toEqual(card.sourcePhoto);
    const html = renderToStaticMarkup(createElement(Gallery, { card: reread.current! }));
    expect(html).toContain(savedPhoto.photo.src); expect(html).toContain("Synthetic photographer"); expect(html).toContain("CC BY 4.0");
    const wrong = { ...reread.current!, location: { ...reread.current!.location!, poiId: "node:another-branch" } };
    expect(renderToStaticMarkup(createElement(Gallery, { card: wrong }))).not.toContain(savedPhoto.photo.src);
    expect(mapSource).toHaveBeenCalledTimes(1);
    await fs.writeFile(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, `m2-${kind}-local-photo.json`), JSON.stringify({ evidence: "synthetic metadata/bitmap; actual local save and service reread", card: reread.current }, null, 2));
  }, 15_000);
});
