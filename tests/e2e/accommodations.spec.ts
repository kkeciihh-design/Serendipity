import path from "node:path";
import { database as db } from "./database";
import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "./fixtures";
import { assertTestDataPath } from "../../scripts/test-data-safety.mjs";
import { derivePlanCosts } from "../../lib/budget";
import { preparePlanForStorage, validatePlan } from "../../lib/plan";
import { planFixture, requestFixture } from "../helpers/plan-fixtures";

process.env.SERENDIPITY_DATA_DIR = assertTestDataPath(path.resolve("test-data/e2e"));
async function seed(request: APIRequestContext, days = 3) {
  const response = await request.post("/api/trips", { data: { originalRequest: "阶段19住宿隔离演练：长沙旅行，费用和时间为合成数据。" } }); expect(response.status()).toBe(201);
  const { trip } = await response.json(), snapshot = requestFixture(days);
  await request.patch(`/api/trips/${trip.id}/request`, { data: { expectedRequestRevision: 1, request: snapshot } });
  await request.post(`/api/trips/${trip.id}/request/confirm`, { data: { expectedRequestRevision: 2 } });
  const content = preparePlanForStorage(planFixture(snapshot));
  content.events.find((e) => e.id === "d2-activity")!.locationName = "次日公园";
  const costs = derivePlanCosts(content.events);
  const data = { versionNumber: 1, requestRevision: 2, requestSnapshot: JSON.stringify(snapshot), events: JSON.stringify(content.events), costs: JSON.stringify(costs), places: "[]", routeLegs: "[]", pendingItems: JSON.stringify(content.pendingItems), validationResults: JSON.stringify(validatePlan(content, snapshot, costs)) };
  const row = await db.planVersion.create({ data: { tripId: trip.id, ...data } }); await db.trip.update({ where: { id: trip.id }, data: { currentPlanVersionId: row.id, status: "planned" } });
  return { id: trip.id as string, snapshot, data };
}
test("cross-origin accommodation writes cannot create a new version", async ({ request }) => {
  const trip = await seed(request, 2);
  expect((await request.post(`/api/trips/${trip.id}/plans/1/accommodations`, { headers: { Origin: "https://outside.example" }, data: {} })).status()).toBe(403);
  expect(await db.planVersion.count({ where: { tripId: trip.id } })).toBe(1);
});
