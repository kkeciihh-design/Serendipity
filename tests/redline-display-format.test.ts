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
    [86_399, "23 小时 59 分"],
    [86_400, "1 天 0 小时"],
    [90_000, "1 天 1 小时"],
    [1_166_400, "13 天 12 小时"],
    [1_209_600, "14 天 0 小时"],
    [1_209_599, "13 天 23 小时"],
  ])("formats %s seconds as %s", (seconds, text) => {
    expect(formatCountdown(seconds)).toBe(text);
  });
});
