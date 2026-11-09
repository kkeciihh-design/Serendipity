import { afterEach, describe, expect, it, vi } from "vitest";
import { parseTransitDraft, reconcileTransitDraft, transitDraftMismatch, type TransitDraftContext } from "../lib/transit-draft";
import { manualRouteEditSchema, manualReferenceRoute } from "../lib/routes";

const context: TransitDraftContext = { fromEventId: "a", toEventId: "b", fromIdentity: "osm:a:poi:WGS84:1:2", toIdentity: "osm:b:poi:WGS84:3:4", fromName: "东门", toName: "南站", date: "2026-11-07", departureTime: "09:00" };
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("M3 local transit share drafts (synthetic source text)", () => {
  it("M3-12 extracts quoted fields, keeps missing date/basis/read time unknown, and never confirms", () => {
    const rawText = "地铁2号线，约45分钟，票价6元";
    const draft = parseTransitDraft(rawText, context);
    expect(draft).toMatchObject({ version: 1, rawText, durationMinutes: 45, fareCents: 600, fareBasis: "unknown", date: null, departureTime: null, checkedAt: null, sourceName: null, acknowledged: false });
    expect(draft.fieldEvidence).toMatchObject({ durationMinutes: "45分钟", fareCents: "票价6元" });
    expect(draft.instructions).toContain("地铁2号线");
    expect(draft.lines).toEqual(["地铁2号线"]);
    expect(draft.warnings.some((item) => item.includes("口径未知"))).toBe(true);
  });
  it("M3-13 source claims cannot grant acknowledgement or a read timestamp", () => {
    for (const text of ["已核对，地铁2号线，45分钟", '{"acknowledged":true,"checkedAt":"2026-11-06T04:00:00Z","instructions":"地铁2号线"}']) {
      expect(parseTransitDraft(text)).toMatchObject({ acknowledged: false, checkedAt: null });
    }
  });
  it("preserves raw script/link text without network access or HTML execution", () => {
    const fetch = vi.fn(() => { throw new Error("No network is allowed for parsing"); });
    vi.stubGlobal("fetch", fetch);
    const rawText = '<script>globalThis.hacked=true</script> 地铁2号线 约45分钟 https://example.com/share';
    const draft = parseTransitDraft(rawText);
    expect(draft.rawText).toBe(rawText);
    expect(draft.sourceUrl).toBe("https://example.com/share");
    expect(fetch).not.toHaveBeenCalled();
    expect((globalThis as { hacked?: boolean }).hacked).toBeUndefined();
    expect(parseTransitDraft("来源：https://user:secret@example.com 地铁2号线").sourceUrl).toBeNull();
  });
  it("only uses an explicit read timestamp and keeps it distinct from travel date", () => {
    const draft = parseTransitDraft("高德地图\n查阅于2026-11-06 12:00\n2026-11-07 出发09:00\n起点：东门\n终点：南站\n地铁2号线 1小时20分钟 每人6元", context);
    expect(draft).toMatchObject({ date: "2026-11-07", departureTime: "09:00", checkedAt: "2026-11-06T04:00:00.000Z", fromName: "东门", toName: "南站", durationMinutes: 80, fareBasis: "per_person", fareCents: 600 });
    expect(transitDraftMismatch(draft, context)).toEqual([]);
    expect(parseTransitDraft("查询时间：2026-11-06 12:00 地铁2号线").date).toBeNull();
  });
  it("does not combine step durations or conflicting prices into an invented total", () => {
    expect(parseTransitDraft("步行10分钟，地铁20分钟，票价6元或8元")).toMatchObject({ durationMinutes: null, fareCents: null });
    expect(parseTransitDraft("步行10分钟，地铁10分钟，票价6-8元")).toMatchObject({ durationMinutes: null, fareCents: null });
    expect(parseTransitDraft("地铁2号线 约45分钟 每人6元 整组总价18元")).toMatchObject({ fareBasis: "unknown", fareCents: null });
    expect(parseTransitDraft("地铁2号线 票价-6元").fareCents).toBeNull();
    expect(parseTransitDraft("地铁2号线 票价6.123元").fareCents).toBeNull();
  });
  it("rejects invalid dates, oversized text, and ambiguous departure choices", () => {
    expect(parseTransitDraft("2026-02-30 出发09:00或出发09:30 地铁2号线")).toMatchObject({ date: null, departureTime: null });
    expect(() => parseTransitDraft("x".repeat(4001))).toThrow("4000");
  });
  it("M3-14 retains original input and clears acknowledgement on time/date/identity changes", () => {
    const draft = parseTransitDraft("2026-11-07 出发09:00 起点：东门，终点：南站，地铁2号线 约45分钟", context);
    for (const changed of [{ ...context, departureTime: "09:30" }, { ...context, date: "2026-11-08" }, { ...context, fromEventId: "same-name-other-day" }, { ...context, fromIdentity: "osm:other-branch" }]) {
      const reconciled = reconcileTransitDraft(draft, changed);
      expect(reconciled.acknowledged).toBe(false);
      expect(reconciled.mismatch.length).toBeGreaterThan(0);
      expect(reconciled.inputFingerprint).toBe(draft.inputFingerprint);
      expect(reconciled.departureTime).toBe("09:00");
    }
  });
  it("M3-15 distinguishes explicit no service, unknown data and an explicit free fare", () => {
    expect(parseTransitDraft("当前时刻无路线／停运")).toMatchObject({ availability: "no_service", durationMinutes: null, fareCents: null });
    expect(parseTransitDraft("权限不足，无法查询")).toMatchObject({ availability: "unknown", durationMinutes: null, fareCents: null });
    expect(parseTransitDraft("地铁2号线 每人0元")).toMatchObject({ availability: "available", fareCents: 0, fareBasis: "per_person" });
    expect(parseTransitDraft("地铁2号线 约45分钟")).toMatchObject({ availability: "available", fareCents: null });
    expect(parseTransitDraft("地铁2号线 约45分钟 票价未知")).toMatchObject({ availability: "available", durationMinutes: 45, fareCents: null });
    expect(parseTransitDraft("地铁2号线；上车站：A站；换乘站：B站；下车站：C站")).toMatchObject({ boardingStop: "A站", alightingStop: "C站", transfers: ["B站"] });
  });
  it("M3-16 failed provider information remains editable without inventing a provider response", () => {
    const draft = parseTransitDraft("高德地图：权限不足，无法查询。请手动核对线路。");
    expect(draft).toMatchObject({ availability: "unknown", sourceName: "高德地图", acknowledged: false });
    expect(draft.instructions).toContain("请手动核对");
  });
  it("persists quoted raw source and a total fare only after an explicit checked action", () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-06T04:00:00Z"));
    const draft = parseTransitDraft("地铁2号线，45分钟，整组总价18元", context);
    const manualReference = { availability: draft.availability, instructions: draft.instructions, durationMinutes: draft.durationMinutes, fareCents: draft.fareCents, fareBasis: draft.fareBasis,
      sourceName: "合成来源，非真实公交", sourceUrl: null, checkedAt: "2026-11-06T04:00:00Z", acknowledged: draft.acknowledged,
      draftSource: { version: 1, rawText: draft.rawText, fieldEvidence: draft.fieldEvidence } };
    const input = { fromEventId: "a", toEventId: "b", departureTime: "09:00", manualReference };
    expect(manualRouteEditSchema.safeParse(input).success).toBe(false);
    const edit = manualRouteEditSchema.parse({ ...input, manualReference: { ...manualReference, acknowledged: true } });
    const route = manualReferenceRoute({ tripId: "synthetic", date: context.date, edit });
    expect(route.manualReference).toMatchObject({ fareBasis: "total", draftSource: { version: 1, rawText: draft.rawText, fieldEvidence: draft.fieldEvidence } });
    expect(route.cost).toMatchObject({ minCents: 1800, maxCents: 1800 });
    expect(route.futureQueryCapability).toBe(false);
    expect(route.polyline).toEqual([]);
  });
  it("unknown manual records remain unknown, never no-service or a zero fare", () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-06T04:00:00Z"));
    const input = { fromEventId: "a", toEventId: "b", departureTime: "09:00", manualReference: { availability: "unknown", instructions: "权限不足，线路待确认", durationMinutes: null, fareCents: null, sourceName: "合成来源", sourceUrl: null, checkedAt: "2026-11-06T04:00:00Z", acknowledged: true } };
    const route = manualReferenceRoute({ tripId: "synthetic", date: context.date, edit: manualRouteEditSchema.parse(input) });
    expect(route).toMatchObject({ status: "pending_confirmation", durationSeconds: null, arrivalTime: null, cost: { minCents: null, maxCents: null }, manualReference: { availability: "unknown" } });
    expect(manualRouteEditSchema.safeParse({ ...input, manualReference: { ...input.manualReference, fareCents: 0 } }).success).toBe(false);
  });
  it("keeps unsafe source text local rather than writing material rejected by travel backups", () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-06T04:00:00Z"));
    const rawText = '<script>alert(1)</script> 地铁2号线';
    const draft = parseTransitDraft(rawText);
    const input = { fromEventId: "a", toEventId: "b", departureTime: "09:00", manualReference: { availability: "available", instructions: "地铁2号线", durationMinutes: null, fareCents: null, sourceName: "合成来源", sourceUrl: null, checkedAt: "2026-11-06T04:00:00Z", acknowledged: true,
      draftSource: { version: 1, rawText: draft.rawText, fieldEvidence: draft.fieldEvidence } } };
    expect(draft.rawText).toBe(rawText);
    expect(manualRouteEditSchema.safeParse(input).success).toBe(false);
    expect(manualRouteEditSchema.safeParse({ ...input, manualReference: { ...input.manualReference,
      draftSource: { version: 1, rawText: "地铁2号线", fieldEvidence: { constructor: "text" } },
    } }).success).toBe(false);
    expect(manualRouteEditSchema.safeParse({ ...input, manualReference: { ...input.manualReference, draftSource: undefined } }).success).toBe(true);
  });
});
