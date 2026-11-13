import { describe, expect, it } from "vitest";
import { formatCountdown } from "../lib/redlines";

describe("redline countdown display", () => {
  it.each([
    [0, "0 分钟"],
    [1, "1 分钟"],
    [59, "1 分钟"],
    [60, "1 分钟"],
    [61, "2 分钟"],
    [2520, "42 分钟"],
    [3599, "60 分钟"],
    [3600, "1 小时 0 分"],
    [4800, "1 小时 20 分"],
    [4859, "1 小时 20 分"],
    [12000, "3 小时 20 分"],
    [86400, "24 小时 0 分"],
  ])("formats %s seconds as %s", (seconds, text) => {
    expect(formatCountdown(seconds)).toBe(text);
  });
});
