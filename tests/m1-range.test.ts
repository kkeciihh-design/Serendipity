import { describe, expect, it } from "vitest";
import { stayInputSchema } from "../lib/accommodations";
import { mobileExportOptionsSchema } from "../lib/export-snapshot";
import { dateAtDay, isValidTripDate, parseTripDayNumber, tripDayCount, tripRangeDates } from "../lib/trip-range";

const stay = { areaId: "today", kind: "area", hotelToken: null, routeMode: "public_transit", checkIn: "2026-11-07", checkOut: "2026-11-12", roomCount: 2,
  minCents: 20000, maxCents: 25000, morningDepartureTime: "07:00", checkInFrom: "14:00", checkOutBy: "12:00", luggageStorage: "unknown", conditionNote: "合成输入", acknowledged: true };

describe("M1 shared range contracts", () => {
  it("accepts five-night stay input and ten explicit export dates without trimming", () => {
    expect(stayInputSchema.safeParse(stay).success).toBe(true);
    const dates = Array.from({ length: 10 }, (_, i) => dateAtDay("2026-11-07", i + 1));
    expect(mobileExportOptionsSchema.parse({ dates }).dates).toEqual(dates);
  });
  it("rejects impossible/reversed dates and resource overflow", () => {
    expect(isValidTripDate("2026-02-29")).toBe(false);
    expect(Number.isNaN(tripDayCount("2026-11-16", "2026-11-07"))).toBe(true);
    expect(tripRangeDates("2026-11-07", "2026-12-07")).toEqual([]);
    expect(stayInputSchema.safeParse({ ...stay, checkOut: "2026-11-06" }).success).toBe(false);
    expect(mobileExportOptionsSchema.safeParse({ dates: ["2026-02-30"] }).success).toBe(false);
  });
  it("retains long day ordinals and calendar boundaries", () => {
    expect(tripDayCount("2026-12-30", "2027-01-08")).toBe(10);
    expect(dateAtDay("2026-12-30", 10)).toBe("2027-01-08");
    expect(parseTripDayNumber("十")).toBe(10);
    expect(parseTripDayNumber("二十一")).toBe(21);
    expect(parseTripDayNumber("99")).toBeNull();
  });
});
