import { describe, expect, it } from "vitest";
import { readPlanLocation, writePlanLocation } from "../lib/plan-view-state";

const days = [2, 4, 7] as const;
const events = [
  { id: "museum", dayNumber: 4 },
  { id: "dinner", dayNumber: 7 },
] as const;

describe("readPlanLocation", () => {
  it.each([
    "timeline", "map", "budget", "checklist",
  ])("accepts the %s view and a listed day", (view) => {
    expect(readPlanLocation(new URLSearchParams({ view, day: "4" }), days, events)).toEqual({
      view, dayNumber: 4, eventId: null,
    });
  });

  it("maps removed views to the nearest current view", () => {
    expect(readPlanLocation(new URLSearchParams({ view: "replan" }), days, events).view).toBe("timeline");
    expect(readPlanLocation(new URLSearchParams({ view: "accommodation" }), days, events).view).toBe("timeline");
    expect(readPlanLocation(new URLSearchParams({ view: "transport" }), days, events).view).toBe("timeline");
    expect(readPlanLocation(new URLSearchParams({ view: "advisories" }), days, events).view).toBe("checklist");
  });
  it.each(["", "unknown", "Timeline", " budget "])("defaults an invalid view %j to timeline", (view) => {
    expect(readPlanLocation(new URLSearchParams({ view, day: "7" }), days, events)).toEqual({
      view: "timeline", dayNumber: 7, eventId: null,
    });
  });

  it("defaults missing parameters to the first available day and timeline", () => {
    expect(readPlanLocation(new URLSearchParams(), [4, 2], events)).toEqual({
      view: "timeline", dayNumber: 4, eventId: null,
    });
  });

  it.each(["", "0", "-1", "3", "2.5", "NaN", "Infinity", "not-a-day"])("defaults an invalid day %j to the first listed day", (day) => {
    expect(readPlanLocation(new URLSearchParams({ view: "map", day }), days, events)).toEqual({
      view: "map", dayNumber: 2, eventId: null,
    });
  });

  it("uses day one when no days or matching event are available", () => {
    expect(readPlanLocation(new URLSearchParams({ day: "7", event: "missing" }), [], [])).toEqual({
      view: "timeline", dayNumber: 1, eventId: null,
    });
  });

  it.each(["2", "invalid"])("uses a matching event's day ahead of the requested day %j", (day) => {
    expect(readPlanLocation(new URLSearchParams({ view: "budget", day, event: "museum" }), days, events)).toEqual({
      view: "budget", dayNumber: 4, eventId: "museum",
    });
  });

  it("resolves an event even when the day parameter is missing", () => {
    expect(readPlanLocation(new URLSearchParams({ event: "dinner" }), days, events)).toEqual({
      view: "timeline", dayNumber: 7, eventId: "dinner",
    });
  });

  it.each(["", "missing", "Museum"])("ignores an unmatched event %j and keeps a valid day", (event) => {
    expect(readPlanLocation(new URLSearchParams({ view: "transport", day: "7", event }), days, events)).toEqual({
      view: "timeline", dayNumber: 7, eventId: null,
    });
  });

  it("falls back to the first day when both day and event are invalid", () => {
    expect(readPlanLocation(new URLSearchParams({ day: "99", event: "missing" }), days, events)).toEqual({
      view: "timeline", dayNumber: 2, eventId: null,
    });
  });
});

describe("writePlanLocation", () => {
  it("replaces navigation parameters while preserving planVersion, other parameters and hash", () => {
    const result = writePlanLocation(
      new URL("https://example.test/trips/demo?planVersion=version-2&source=shared&tag=one&tag=two&view=timeline&day=2&event=old#budget-details"),
      { view: "budget", dayNumber: 4, eventId: "museum" },
    );
    const written = new URL(result, "https://example.test");

    expect(result.startsWith("/trips/demo?")).toBe(true);
    expect(written.searchParams.get("planVersion")).toBe("version-2");
    expect(written.searchParams.get("source")).toBe("shared");
    expect(written.searchParams.getAll("tag")).toEqual(["one", "two"]);
    expect(written.searchParams.getAll("view")).toEqual(["budget"]);
    expect(written.searchParams.getAll("day")).toEqual(["4"]);
    expect(written.searchParams.getAll("event")).toEqual(["museum"]);
    expect(written.hash).toBe("#budget-details");
  });

  it("removes every event parameter when clearing the selected event", () => {
    const result = writePlanLocation(
      new URL("https://example.test/trips/demo?planVersion=version-2&event=museum&event=dinner#timeline"),
      { view: "timeline", dayNumber: 7, eventId: null },
    );
    const written = new URL(result, "https://example.test");

    expect(written.searchParams.has("event")).toBe(false);
    expect(written.searchParams.get("planVersion")).toBe("version-2");
    expect(written.hash).toBe("#timeline");
    expect(readPlanLocation(written.searchParams, days, events)).toEqual({
      view: "timeline", dayNumber: 7, eventId: null,
    });
  });

  it("round-trips event IDs containing spaces, Unicode and query delimiters", () => {
    const event = { id: "晚餐 & 茶=1#2", dayNumber: 7 };
    const location = { view: "map" as const, dayNumber: 7, eventId: event.id };
    const result = writePlanLocation(new URL("https://example.test/trips/demo"), location);

    expect(readPlanLocation(new URL(result, "https://example.test").searchParams, days, [event])).toEqual(location);
  });
});
