import path from "node:path";
import { database as prisma } from "./database";
import type { APIRequestContext } from "@playwright/test";
import { expect, test } from "./fixtures";
import { planFixture, requestFixture } from "../helpers/plan-fixtures";
import { calculateBudgetSummary, derivePlanCosts, type PlanCostItem } from "../../lib/budget";
import type { RouteLeg } from "../../lib/routes";
import { formatDayDate } from "../../lib/trip-format";
import { selectPlanView } from "./workspace-helpers";

process.env.SERENDIPITY_DATA_DIR = path.resolve("test-data/e2e");

const routeSteps = "步行至深圳站\n乘坐地铁 1 号线至会展中心\n换乘地铁 4 号线至深圳北站\n步行到达博物馆";

async function seed(request: APIRequestContext, transportEvent = false, withThirdPlace = false, days = 2) {
  const response = await request.post("/api/trips", { data: { originalRequest: "人工公交浏览器测试：公共地标路线" } });
  expect(response.status()).toBe(201);
  const { trip } = await response.json();
  const snapshot = requestFixture(days, { destination: "深圳", travelerCount: 2 });
  const content = planFixture(snapshot);
  const breakfast = content.events.find((event) => event.id === "d1-breakfast")!;
  const activity = content.events.find((event) => event.id === "d1-activity")!;
  breakfast.placeId = "station";
  activity.placeId = "museum";
  for (let day = 2; day <= days; day++) {
    content.events.find((event) => event.id === `d${day}-breakfast`)!.placeId = "station";
    content.events.find((event) => event.id === `d${day}-activity`)!.placeId = "museum";
  }
  if (withThirdPlace) content.events.find((event) => event.id === "d1-lunch")!.placeId = "station";
  if (transportEvent) {
    activity.type = "local_transport";
    content.events.push({
      ...activity, id: "d1-extra-activity", type: "activity", startTime: "15:00", endTime: "16:00",
      title: "免费公共活动", placeId: undefined, suggestedDurationSeconds: 3600, costDraftCents: 0,
    });
  }
  const checkedAt = new Date(Date.now() - 60_000).toISOString();
  const places = [
    { id: "station", name: "深圳站 & 早餐", latitude: 22.534487, longitude: 114.112111, district: "罗湖区" },
    { id: "museum", name: "深圳北站 / 博物馆", latitude: 22.609, longitude: 114.023, district: "龙华区" },
  ].map((place) => ({
    ...place, provider: "osm", poiId: `node:${place.id}`, city: "深圳市", address: `深圳市${place.district}${place.name}`,
    adcode: "", category: "railway:station", coordinateSystem: "WGS84", precision: "poi",
    confirmation: "user_confirmed", confirmedAt: checkedAt, retrievedAt: checkedAt, source: "OpenStreetMap / Nominatim",
  }));
  const costs = derivePlanCosts(content.events);
  const row = await prisma.planVersion.create({ data: {
    tripId: trip.id, versionNumber: 1, requestRevision: 1, requestSnapshot: JSON.stringify(snapshot),
    events: JSON.stringify(content.events), costs: JSON.stringify(costs), pendingItems: JSON.stringify(content.pendingItems),
    places: JSON.stringify(places), validationResults: JSON.stringify({ status: "valid", errors: [], warnings: [] }),
  } });
  await prisma.trip.update({ where: { id: trip.id }, data: { currentPlanVersionId: row.id, status: "planned" } });
  return { id: trip.id as string, snapshot, initialBudget: calculateBudgetSummary(costs, snapshot).totalMinCents };
}

async function savedVersion(tripId: string, versionNumber: number) {
  const row = await prisma.planVersion.findUniqueOrThrow({ where: { tripId_versionNumber: { tripId, versionNumber } } });
  return { row, routes: JSON.parse(row.routeLegs) as RouteLeg[], costs: JSON.parse(row.costs) as PlanCostItem[] };
}

function manualBody(overrides: Record<string, unknown> = {}) {
  return {
    fromEventId: "d1-breakfast", toEventId: "d1-activity", departureTime: "08:30",
    manualReference: {
      availability: "available", instructions: routeSteps, durationMinutes: 45, fareCents: 600, fareBasis: "per_person",
      sourceName: "高德地图人工查阅（测试）", sourceUrl: "https://uri.amap.com/navigation?from=test&to=example",
      checkedAt: new Date(Date.now() - 60_000).toISOString(), acknowledged: true,
      ...overrides,
    },
  };
}

test("opens a safe public-transit link without a key or a plan write", async ({ page, request }) => {
  const trip = await seed(request);
  await page.route("https://tile.openstreetmap.org/**", (route) => route.fulfill({
    contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64"),
  }));
  await page.goto(`/trips/${trip.id}`);
  await selectPlanView(page, "map");
  const card = page.getByRole("region", { name: "当天路线", exact: true }).getByRole("article").filter({ hasText: /早餐 → .*Example Museum/ });
  await card.getByRole("combobox", { name: /^交通方式/ }).selectOption("public_transit");
  expect(await (await request.get("/api/map/config")).json()).toEqual({ provider: "osm" });
  const link = card.getByRole("link", { name: "去高德查公交", exact: true });
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", /noreferrer/);
  const url = new URL((await link.getAttribute("href"))!);
  expect(url.protocol).toBe("https:");
  expect(url.hostname).toBe("uri.amap.com");
  expect(url.pathname).toBe("/navigation");
  expect(url.username).toBe("");
  expect(url.password).toBe("");
  expect(url.searchParams.get("mode")).toBe("bus");
  expect(url.searchParams.get("from")).toMatch(/^\d+\.\d+,\d+\.\d+,深圳站 & 早餐$/);
  expect(url.searchParams.get("to")).toMatch(/^\d+\.\d+,\d+\.\d+,深圳北站 \/ 博物馆$/);
  expect(url.searchParams.has("key")).toBe(false);
  expect(url.searchParams.has("securityJsCode")).toBe(false);
  expect(url.searchParams.has("planVersion")).toBe(false);
  expect(url.searchParams.has("date")).toBe(false);
  expect(url.searchParams.has("time")).toBe(false);
  expect(url.href).not.toContain(trip.id);
  await expect(card.getByText(`打开后选 ${formatDayDate(trip.snapshot.startDate!)} 08:30 出发，高德不会自动带上时间。`, { exact: true })).toBeVisible();
  await page.context().route("https://uri.amap.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>External route test</title>" }));
  const popupPromise = page.waitForEvent("popup");
  await link.click();
  const popup = await popupPromise;
  await popup.waitForLoadState("domcontentloaded");
  expect(popup.url()).toBe(url.href);
  expect(await popup.evaluate(() => window.opener === null)).toBe(true);
  await popup.close();
  expect(await prisma.planVersion.count({ where: { tripId: trip.id } })).toBe(1);
});

test("rejects malformed references, cross-origin writes, and stale plan versions atomically", async ({ request }) => {
  const trip = await seed(request);
  const endpoint = `/api/trips/${trip.id}/plans/1/routes`;
  for (const override of [
    { acknowledged: false }, { instructions: " " }, { sourceName: " " },
    { durationMinutes: -1 }, { durationMinutes: 0 }, { durationMinutes: 1.5 }, { durationMinutes: 1441 },
    { fareCents: -1 }, { fareCents: 1.5 },
    { sourceUrl: "javascript:alert(1)" }, { sourceUrl: "https://user:password@example.com/path" },
    { checkedAt: "not-a-date" }, { checkedAt: new Date(Date.now() + 3_600_000).toISOString() },
    { availability: "no_service", durationMinutes: 45, fareCents: 600 },
  ]) {
    const response = await request.patch(endpoint, { data: manualBody(override) });
    expect(response.status(), JSON.stringify(override)).toBe(400);
  }
  for (const replacement of [
    { departureTime: "24:00" }, { departureTime: "08:00" },
    { fromEventId: "missing" }, { toEventId: "d1-breakfast" },
  ]) {
    expect((await request.patch(endpoint, { data: { ...manualBody(), ...replacement } })).status()).toBe(400);
  }
  expect((await request.patch(endpoint, { headers: { Origin: "https://outside.example" }, data: manualBody() })).status()).toBe(403);
  expect(await prisma.planVersion.count({ where: { tripId: trip.id } })).toBe(1);
  expect((await request.patch(endpoint, { data: manualBody() })).status()).toBe(200);
  expect((await request.patch(endpoint, { data: manualBody({ fareCents: 900 }) })).status()).toBe(409);
  expect(await prisma.planVersion.count({ where: { tripId: trip.id } })).toBe(2);
  expect((await savedVersion(trip.id, 2)).routes[0].cost.minCents).toBe(600);
});

test("replaces an unconfirmed transport estimate with the whole route fare once", async ({ request }) => {
  const trip = await seed(request, true);
  const response = await request.patch(`/api/trips/${trip.id}/plans/1/routes`, { data: manualBody() });
  expect(response.status(), await response.text()).toBe(200);
  const saved = await savedVersion(trip.id, 2);
  expect(saved.routes[0].cost.minCents).toBe(600);
  expect(saved.costs.filter((cost) => cost.id.startsWith("route-"))).toHaveLength(1);
  expect(saved.costs.some((cost) => cost.linkedEventId === "d1-activity" && !cost.id.startsWith("route-"))).toBe(false);
  expect(calculateBudgetSummary(saved.costs, trip.snapshot).totalMinCents).toBe(trip.initialBudget - 1800 + 1200);
});

test("can save the new adjacent route after event reordering without an obsolete fare", async ({ request }) => {
  const trip = await seed(request, false, true);
  expect((await request.patch(`/api/trips/${trip.id}/plans/1/routes`, { data: manualBody() })).status()).toBe(200);
  const edited = await request.patch(`/api/trips/${trip.id}/plans/2`, { data: {
    type: "event", eventId: "d1-activity", startTime: "13:30", durationMinutes: 30, timeEdit: "start_duration",
    note: null, locked: false, status: "suggested", remove: false,
  } });
  expect(edited.status()).toBe(200);
  const newPair = await request.patch(`/api/trips/${trip.id}/plans/3/routes`, { data: {
    ...manualBody({ fareCents: 700 }), fromEventId: "d1-lunch", departureTime: "13:30",
  } });
  expect(newPair.status()).toBe(200);
  const saved = await savedVersion(trip.id, 4);
  const routeCosts = saved.costs.filter((cost) => cost.id.startsWith("route-")).sort((a, b) => a.linkedEventId.localeCompare(b.linkedEventId));
  expect(routeCosts).toHaveLength(3);
  expect(routeCosts).toMatchObject([
    { linkedEventId: "d1-activity", category: "local_transport", unit: "per_person", unitAmountCents: 700, unitAmountMaxCents: 700, certainty: "pending_confirmation" },
    { linkedEventId: "d1-lunch", category: "local_transport", unit: "one_time", unitAmountCents: null, unitAmountMaxCents: null, certainty: "pending_confirmation" },
    { linkedEventId: "d2-activity", category: "local_transport", unit: "one_time", unitAmountCents: null, unitAmountMaxCents: null, certainty: "pending_confirmation" },
  ]);
  expect(calculateBudgetSummary(saved.costs, trip.snapshot).totalMinCents).toBe(trip.initialBudget + 1400);
});
