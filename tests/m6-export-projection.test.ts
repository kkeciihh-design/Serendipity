import { describe, expect, it } from "vitest";
import { projectExportDays } from "../lib/export-projection";
import { mobileExportOptionsSchema } from "../lib/export-snapshot";
import { renderTextExport } from "../lib/text-export";
import { renderMobileHtml } from "../lib/mobile-export";
import { renderLongImageHtml } from "../lib/long-image-html";
import { renderPdfHtml } from "../lib/pdf-html";
import { exportFixture } from "./helpers/export-fixtures";
import { nextPlanDate, type PlanEvent } from "../lib/plan";

const options = mobileExportOptionsSchema.parse({});
const readable = (value: string) => value.replace(/\\([\\`*_{}[\]<>()#+.!|~&-])/g, "$1");

describe("M6 shared Beijing day projection", () => {
  it("keeps a private overnight stay hidden on its start, end and combined date projections in all five formats", async () => {
    const snapshot = await exportFixture(2), first = snapshot.plan.requestSnapshot.startDate!, second = snapshot.plan.requestSnapshot.endDate!;
    const hotel = snapshot.plan.events.find((event) => event.type === "accommodation")!;
    Object.assign(hotel, { title: "合成私宅住宿", locationName: "合成星河小区3栋1201室", startTime: "20:00", endTime: "00:00", endDate: second, note: "11:00 退房；行李寄存至17:30。" });
    const before = JSON.stringify(snapshot);
    expect(projectExportDays(snapshot.plan, [second]).days[0].visits.find((visit) => visit.event.id === hotel.id)?.role).toBe("checkout");
    for (const dates of [[first], [second], [first, second]]) {
      const choices = { ...options, dates };
      for (const document of [
        renderMobileHtml(snapshot, choices), renderTextExport(snapshot, choices, "plain-text"), renderTextExport(snapshot, choices, "markdown"),
        await renderLongImageHtml(snapshot, choices, { includeMap: true, includePhotos: false }),
        await renderPdfHtml(snapshot, choices, { mode: "complete", includePhotos: false }),
      ]) {
        expect(document).not.toContain(hotel.locationName);
        expect(document).toContain("私人地点已隐藏");
        expect(document).toContain("11:00"); expect(document).toContain("17:30");
      }
    }
    expect(JSON.stringify(snapshot)).toBe(before);
  });
  it("includes a legacy overnight event on its end day with stable identity and original event reference", async () => {
    const snapshot = await exportFixture(2);
    const event = snapshot.plan.events.find((value) => value.id === "d1-activity")!;
    event.title = "跨夜合成活动"; event.startTime = "23:30"; event.endTime = "01:30"; delete event.endDate;
    const date = nextPlanDate(event.date), before = JSON.stringify(snapshot);
    const projection = projectExportDays(snapshot.plan, [date]);
    const visit = projection.days[0].visits.find((value) => value.event.id === event.id)!;
    expect(visit.role).toBe("end");
    expect(visit.label).toBe(projectExportDays(snapshot.plan, [event.date]).days[0].visits.find((value) => value.event.id === event.id)!.label);
    expect(visit.event).toBe(event); expect(projection.days[0].dayNumber).toBe(2);
    expect(visit.timeLabel).toContain("01:30");
    expect(projection.selectedEvents).toContain(event);
    expect(JSON.stringify(snapshot)).toBe(before);
  });

  it("uses a half-open interval at midnight and keeps an independent transport arrival summary", async () => {
    const snapshot = await exportFixture(2), first = snapshot.plan.events[0].date, second = nextPlanDate(first);
    const event = snapshot.plan.events.find((value) => value.id === "d1-activity")!;
    Object.assign(event, { startTime: "23:30", endTime: "00:00", endDate: second });
    let projection = projectExportDays(snapshot.plan, [second]);
    expect(projection.days[0].visits.some((value) => value.event.id === event.id)).toBe(false);
    event.type = "local_transport";
    projection = projectExportDays(snapshot.plan, [second]);
    expect(projection.days[0].visits.find((value) => value.event.id === event.id)).toMatchObject({ role: "arrival", timeLabel: "00:00 抵达摘要" });
  });

  it("projects a shared stay once on checkout day and retains the original nightly cost identity", async () => {
    const snapshot = await exportFixture(3), first = snapshot.plan.requestSnapshot.startDate!, third = snapshot.plan.requestSnapshot.endDate!;
    const hotels = snapshot.plan.events.filter((event) => event.type === "accommodation");
    const stay: NonNullable<PlanEvent["accommodationSelection"]> = { stayId: "shared-stay", areaId: "test-area", areaName: "合成街区", kind: "hotel", checkIn: first, checkOut: third, roomCount: 1, nightCount: 2, morningDepartureTime: "07:00", checkInFrom: "14:00", checkOutBy: "11:00", luggageStorage: "available", conditionNote: "寄存到 17:30，需保留行李牌", selectedAt: "2026-11-06T04:00:00Z" };
    for (const hotel of hotels) hotel.accommodationSelection = { ...stay };
    const before = JSON.stringify(snapshot.plan.costs);
    const projection = projectExportDays(snapshot.plan, [third]);
    expect(projection.days[0].dayNumber).toBe(3);
    expect(projection.days[0].visits.filter((value) => value.role === "checkout")).toHaveLength(1);
    expect(projection.days[0].visits.find((value) => value.role === "checkout")!.event).toBe(hotels[hotels.length - 1]);
    expect(JSON.stringify(snapshot.plan.costs)).toBe(before);
  });

  it.each(["plain-text", "markdown"] as const)("%s retains checkout details on a selected end day without changing budget", async (format) => {
    const snapshot = await exportFixture(2), first = snapshot.plan.requestSnapshot.startDate!, second = snapshot.plan.requestSnapshot.endDate!;
    const hotel = snapshot.plan.events.find((event) => event.type === "accommodation")!;
    hotel.locationName = "合成保留酒店"; hotel.note = "11:00 退房；行李可寄存到 17:30，需保留行李牌。";
    hotel.startTime = "21:00"; hotel.endTime = "07:00"; hotel.endDate = second;
    const before = JSON.stringify(snapshot);
    const text = readable(renderTextExport(snapshot, { ...options, dates: [second] }, format));
    for (const detail of ["合成保留酒店", "11:00", "17:30", "行李牌", "不是所选日期小计", "第 2 天"]) expect(text).toContain(detail);
    expect(text).toContain(`原始安排：${first}`);
    expect(JSON.stringify(snapshot)).toBe(before);
  });
});
