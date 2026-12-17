import { afterAll, beforeAll, expect, it } from "vitest";
import { isolatedDatabase } from "./helpers/test-database";
import { requestFixture } from "./helpers/plan-fixtures";

let db: ReturnType<typeof isolatedDatabase>;
let trips: typeof import("../lib/trips");
let service: typeof import("../lib/trip-request-service");
beforeAll(async () => {
  db = isolatedDatabase("unit-reconciliation");
  trips = await import("../lib/trips");
  service = await import("../lib/trip-request-service");
});
afterAll(async () => {
  await service.closeTripRequestStore();
  await trips.closeTripStore();
  db.cleanup();
});

async function change(text = "上海旅游，3人") {
  const { id } = await trips.createTrip({ originalRequest: "长沙旅游，2人" });
  const initial = await service.saveRequestDraft(id, { expectedRequestRevision: 1, request: requestFixture(2) });
  const old = initial.extractedRequest!;
  const draft = await service.saveRequestDraft(id, {
    expectedRequestRevision: 2, originalRequest: text,
    request: { ...old, travelerCount: 3, fieldSources: { ...old.fieldSources, travelerCount: "user_confirmed" } },
  });
  expect(draft.requestRevision).toBe(3);
  expect(draft.extractedRequest).toBeNull();
  expect((await service.getTripRequestRecord(id)).pendingDraft).toMatchObject({ travelerCount: 3, destination: null });
  await expect(service.confirmRequest(id, { expectedRequestRevision: 3 })).rejects.toThrow();
  return { tripId: id, expectedRequestRevision: 3, expectedOriginalRequest: text,
    snapshot: requestFixture(2, { destination: "上海", travelerCount: 3 }), questions: [], assumptions: [] };
}

it("重试整理只保留本次手填字段，按新原话确认", async () => {
  const data = await change();
  const saved = await service.saveExtractionResult(data);
  expect(saved.requestRevision).toBe(4);
  expect(saved.pendingQuestions).toEqual([]);
  const result = await service.confirmRequest(data.tripId, { expectedRequestRevision: 4 });
  expect(result.confirmedRequest).toMatchObject({ destination: "上海", travelerCount: 3, fieldSources: { travelerCount: "user_confirmed" } });
});

it("取消与另一页抢先保存使晚到响应无效", async () => {
  const data = await change();
  await expect(service.saveExtractionResult({ ...data, signal: AbortSignal.abort() })).rejects.toThrow();
  const changed = await service.saveRequestDraft(data.tripId, { expectedRequestRevision: 3, originalRequest: "杭州旅游，3人" });
  await expect(service.saveExtractionResult(data)).rejects.toThrow(service.TripRequestConflictError);
  await expect(service.confirmRequest(data.tripId, { expectedRequestRevision: 3 })).rejects.toThrow(service.TripRequestConflictError);
  expect(await service.getTripRequestRecord(data.tripId)).toEqual(changed);
});

it("明确冲突刷新后仍需核对，普通保存不能跳过", async () => {
  const data = await change("上海旅游，4人");
  const saved = await service.saveExtractionResult({ ...data, snapshot: { ...data.snapshot, travelerCount: 4 } });
  expect(saved.pendingQuestions?.map(item => item.field)).toEqual(["travelerCount"]);
  const again = await service.saveRequestDraft(data.tripId, { expectedRequestRevision: 4, request: saved.extractedRequest });
  await expect(service.confirmRequest(data.tripId, { expectedRequestRevision: again.requestRevision })).rejects.toThrow();
  const checked = await service.saveRequestDraft(data.tripId, { expectedRequestRevision: again.requestRevision,
    request: saved.extractedRequest, reviewedFields: [saved.pendingQuestions![0].id] });
  expect((await service.confirmRequest(data.tripId, { expectedRequestRevision: checked.requestRevision })).confirmedRequest?.travelerCount).toBe(3);
});

it("原话也更改硬上限时仍需核对", async () => {
  const { id } = await trips.createTrip({ originalRequest: "总预算不超过3000元" });
  const original = requestFixture(2, { constraints: ["总预算不超过3000元"], budgetAmountCents: 300000 });
  await service.saveRequestDraft(id, { expectedRequestRevision: 1, request: original });
  const text = "总预算不超过4000元";
  await service.saveRequestDraft(id, { expectedRequestRevision: 2, originalRequest: text });
  const saved = await service.saveExtractionResult({ tripId: id, expectedRequestRevision: 3, expectedOriginalRequest: text,
    snapshot: requestFixture(2, { constraints: [text], budgetAmountCents: 400000 }), assumptions: [], questions: [] });
  expect(saved.extractedRequest?.budgetPolicy?.hardLimit?.amountCents).toBe(300000);
  expect(saved.pendingQuestions?.some(item => item.id === "review-edit-cap")).toBe(true);
  await expect(service.confirmRequest(id, { expectedRequestRevision: 4 })).rejects.toThrow();
});
