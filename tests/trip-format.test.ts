import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { formatDayDate } from "../lib/trip-format";

describe("day calendar date formatting", () => {
  it.each([
    ["2026-11-07", "11月7日 周六"],
    ["2026-11-08", "11月8日 周日"],
    ["2026-11-09", "11月9日 周一"],
    ["2026-11-10", "11月10日 周二"],
    ["2026-11-11", "11月11日 周三"],
    ["2026-11-12", "11月12日 周四"],
    ["2026-11-13", "11月13日 周五"],
    ["2024-02-29", "2月29日 周四"],
    ["2026-12-31", "12月31日 周四"],
    ["2027-01-01", "1月1日 周五"],
  ])("formats %s as %s", (date, text) => {
    expect(formatDayDate(date)).toBe(text);
  });

  it.each(["UTC", "Asia/Shanghai", "America/Los_Angeles", "Pacific/Kiritimati"])(
    "keeps the calendar date and weekday stable in %s", (timezone) => {
      const moduleUrl = pathToFileURL(path.resolve("lib/trip-format.ts")).href;
      const script = `import { formatDayDate } from ${JSON.stringify(moduleUrl)}; process.stdout.write(formatDayDate("2026-11-07"));`;
      const output = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
        encoding: "utf8", windowsHide: true, env: { ...process.env, TZ: timezone },
      });
      expect(output).toBe("11月7日 周六");
    },
  );
});
