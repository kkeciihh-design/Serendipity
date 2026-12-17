import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearPlanningProgress, readPlanningProgress, writePlanningProgress } from "../lib/planning-progress";

const TTL = 5 * 60 * 1000;

describe("in-memory planning progress", () => {
  let tripId: string;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T04:00:00.000Z"));
    tripId = `planning-progress-test-${Math.random()}`;
  });
  afterEach(() => {
    clearPlanningProgress(tripId);
    vi.useRealTimers();
  });

  it("writes and reads progress by trip ID with a five-minute expiry", () => {
    writePlanningProgress(tripId, { phase: "days", label: "已完成 1/3 天细节，正在继续…", completedDays: 1, totalDays: 3, destination: "苏州" });
    expect(readPlanningProgress(tripId)).toMatchObject({ phase: "days", completedDays: 1, totalDays: 3, destination: "苏州", expiresAt: new Date(Date.now() + TTL).toISOString() });
    expect(readPlanningProgress(`${tripId}-missing`)).toBeNull();
  });

  it("refreshes the TTL on updates and automatically removes terminal progress", async () => {
    writePlanningProgress(tripId, { phase: "completed", label: "行程规划完成。", completedDays: 3, totalDays: 3 });
    await vi.advanceTimersByTimeAsync(TTL - 30_000);
    writePlanningProgress(tripId, { phase: "failed", label: "规划暂时中断，可以重试。", completedDays: 2, totalDays: 3 });
    await vi.advanceTimersByTimeAsync(TTL - 1);
    expect(readPlanningProgress(tripId)?.phase).toBe("failed");
    await vi.advanceTimersByTimeAsync(1);
    expect(readPlanningProgress(tripId)).toBeNull();
  });
});
