import { it, expect, beforeAll, afterAll } from "vitest";
import { isolatedDatabase } from "./helpers/test-database";
import { emptyRequestSnapshot, resolveRelativeDates, validateRequestSnapshot } from "../lib/trip-request";
import { completeAutoPlanningRequest } from "../lib/trip-auto-planning";

let db: ReturnType<typeof isolatedDatabase>;
let trips: typeof import("../lib/trips");
let service: typeof import("../lib/trip-request-service");
const sun = new Date("2026-12-20T04:00:00Z");
const base = { ...emptyRequestSnapshot(), destination: "杭州", travelerCount: 2 };

beforeAll(async () => {
  db = isolatedDatabase("unit-review-request");
  trips = await import("../lib/trips");
  service = await import("../lib/trip-request-service");
});
afterAll(async () => {
  await service?.closeTripRequestStore();
  await trips?.closeTripStore();
  db?.cleanup();
});

it("同一周日的下周末与下周六出发两天一致", () => {
  const weekend = completeAutoPlanningRequest("下周末去杭州", base, sun);
  const saturday = completeAutoPlanningRequest("下周六去杭州玩两天", base, sun);
  expect([saturday.startDate, saturday.endDate]).toEqual(["2026-12-26", "2026-12-27"]);
  expect([weekend.startDate, weekend.endDate]).toEqual([saturday.startDate, saturday.endDate]);
});
it("用户只修改日期控件，能改期并确认，无交通票务约束", async () => {
  const original = "2099年3月1日出发去杭州玩三天";
  const trip = await trips.createTrip({ originalRequest:original });
  const request = completeAutoPlanningRequest(original, base, sun);
  const draft = await service.saveRequestDraft(trip.id,{expectedRequestRevision:1, request});
  const old = draft.extractedRequest!;
  const replacement = {...old,startDate:"2099-03-08",endDate:"2099-03-10",
    fieldSources:{...old.fieldSources,startDate:"user_confirmed",endDate:"user_confirmed"}};
  const saved = await service.saveRequestDraft(trip.id,{expectedRequestRevision:draft.requestRevision,originalRequest:original,request:replacement});
  const confirmed = await service.confirmRequest(trip.id,{expectedRequestRevision:saved.requestRevision});
  expect(confirmed.confirmedRequest?.startDate).toBe("2099-03-08");
});
it("仅替换过期需求原话时，已作废的旧日期不应阻止重新整理", async () => {
  const original = "杭州两日游";
  const trip = await trips.createTrip({originalRequest:original});
  const s = completeAutoPlanningRequest(original,base,sun);
  const {vi}=await import("vitest");
  vi.useFakeTimers({toFake:["Date"]});
  try {
    vi.setSystemTime(sun);
    const a=await service.saveRequestDraft(trip.id,{expectedRequestRevision:1,request:s});
    vi.setSystemTime(new Date("2027-03-01T04:00:00Z"));
    const b=await service.saveRequestDraft(trip.id,{expectedRequestRevision:a.requestRevision,originalRequest:"2027年5月1日出发去上海玩三天",request:a.extractedRequest});
    expect(b.extractedRequest).toBeNull();
  } finally { vi.useRealTimers(); }
});
it("不得把仅限本月的周末行程排到下个月并自动确认", () => {
  const date=new Date("2026-12-28T04:00:00Z");
  const s=completeAutoPlanningRequest("只能本月周末去杭州",base,date);
  expect({start:s.startDate,blocked:validateRequestSnapshot(s,date,"confirmation").length>0}).toMatchObject({blocked:true});
});
it("明示 3 至 4 天是范围，不能当成 3 月 4 日出发",()=>{
  const s=resolveRelativeDates("杭州玩3-4天", base,sun);
  expect(s.startDate).toBeNull();
});
it("同月简写的结束日期不应被覆盖成默认两天",()=>{
  const s=completeAutoPlanningRequest("2099年5月1日到5日去杭州", {...base,startDate:"2099-05-01",endDate:"2099-05-05"},sun);
  expect(s.endDate).toBe("2099-05-05");
});

it.each([
  ["下下周末去杭州", "2027-01-02", "2027-01-03"],
  ["周末去杭州", "2026-12-26", "2026-12-27"],
  ["3-4去杭州", "2027-03-04", "2027-03-05"],
  ["2027年12月31日到1月2日去杭州", "2027-12-31", "2028-01-02"],
  ["2028年2月28日到29日去杭州", "2028-02-28", "2028-02-29"],
  ["明天订车票，2099年5月1日去杭州，5月4日返程", "2099-05-01", "2099-05-04"],
])("出发与返程 %s", (text, startDate, endDate) => {
  expect(completeAutoPlanningRequest(text, base, sun)).toMatchObject({ startDate, endDate });
});

it.each(["下周六或下周日去杭州", "5月1日或5月3日去杭州", "杭州玩3-4天"])("有歧义时阻止自动补齐 %s", text => {
  const draft = completeAutoPlanningRequest(text, base, sun);
  expect(draft.endDate).toBeNull();
  expect(validateRequestSnapshot(draft, sun, "confirmation").length).toBeGreaterThan(0);
});

it("再次整理、首页续跑不能覆盖手动改期", async () => {
  const originalRequest = "2099年5月1日到5日去杭州";
  const { id } = await trips.createTrip({ originalRequest });
  const snapshot = completeAutoPlanningRequest(originalRequest, base, sun);
  const manual = { ...snapshot, startDate: "2099-05-10", endDate: "2099-05-14",
    fieldSources: { ...snapshot.fieldSources, startDate: "user_confirmed", endDate: "user_confirmed" } };
  await service.saveRequestDraft(id, { expectedRequestRevision: 1, request: manual });
  const saved = await service.saveExtractionResult({ tripId: id, expectedRequestRevision: 2,
    expectedOriginalRequest: originalRequest, snapshot, assumptions: [], questions: [] });
  const resumed = completeAutoPlanningRequest(originalRequest, saved.extractedRequest!, sun);
  expect(resumed).toMatchObject({ startDate: manual.startDate, endDate: manual.endDate });
  expect(saved.pendingQuestions?.map(item => item.field)).toEqual(["startDate", "endDate"]);
});

it("跨夜到达与返程车票超出范围时拒绝，范围内保留", async () => {
  const originalRequest = "2099-05-01出发去杭州，2099-05-02凌晨01:30到达杭州，2099-05-05下午4点高铁返程";
  const { id } = await trips.createTrip({ originalRequest });
  const snapshot = completeAutoPlanningRequest(originalRequest, base, sun);
  const saved = await service.saveRequestDraft(id, { expectedRequestRevision: 1, request: snapshot });
  const change = (endDate: string) => service.saveRequestDraft(id, { expectedRequestRevision: saved.requestRevision,
    request: { ...snapshot, endDate, fieldSources: { ...snapshot.fieldSources, endDate: "user_confirmed" } } });
  await expect(change("2099-05-04")).rejects.toThrow(/2099-05-05/);
  const later = await change("2099-05-06");
  expect(later.extractedRequest?.timeFacts).toEqual(expect.arrayContaining([
    expect.objectContaining({ date: "2099-05-02", time: "01:30" }), expect.objectContaining({ date: "2099-05-05", time: "16:00" }),
  ]));
});

it("本地午夜按同一时刻的上海日期校验，仍拒绝过期行程", async () => {
  const { requestToday } = await import("../lib/trip-request");
  const midnight = new Date(2026, 9, 29);
  expect(requestToday(midnight)).toBe(new Date(midnight.getTime() + 8 * 3600000).toISOString().slice(0, 10));
  expect(requestToday(new Date("2026-10-28T16:00:00Z"))).toBe("2026-10-29");
  expect(validateRequestSnapshot({ ...base, startDate: "2026-12-19", endDate: "2026-12-21" }, sun, "draft").join("")).toContain("过去");
});
