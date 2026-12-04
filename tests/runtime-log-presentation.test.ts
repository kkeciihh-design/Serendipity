import { describe, expect, it } from "vitest";
import { formatRuntimeDuration, formatRuntimeTime, runtimeLogSummary, runtimeResultLabel, runtimeStageLabel, runtimeTripTitle,
  type RuntimeLogEvent } from "../lib/runtime-log-types";

const entry: RuntimeLogEvent = { timestamp: "2026-12-02T13:46:57Z", actor: "user", level: "success", stage: "plan.generate.route",
  tripId: "trip", traceId: "trace", tripTitle: "长沙 3 日游", elapsedMs: 280553, rawJson: "{}" };

describe("readable runtime log presentation", () => {
  it("explains nonblocking core mismatches and schema failures in Chinese without exposing diagnostic codes", () => {
    const rows = runtimeLogSummary({ ...entry, stage: "plan.day.1.validate", level: "warn", terminationReason: null, retrying: false,
      validationIssues: [{ reason: "DAY_CORE_ANCHOR_SOFT_MISMATCH", code: "DAY_CORE_ANCHOR_SOFT_MISMATCH", path: "days.0.coreAnchors.0", matchedCount: 1, totalCount: 2 }] });
    expect(rows).toContainEqual({ label: "需要留意", value: "部分核心安排的文字未完全匹配，硬性检查已通过，继续合并行程（已匹配 1 / 共 2 项）" });
    expect(rows.some(row => row.label === "后续处理")).toBe(false);
    expect(rows.map(row => row.value).join(" ")).not.toMatch(/DAY_|coreAnchors|days\./);
    for (const reason of ["SKELETON_SCHEMA_INVALID", "DAY_SCHEMA_INVALID"]) {
      const summary = runtimeLogSummary({ ...entry, validationIssues: [{ reason }] });
      expect(summary.find(row => row.label === "需要留意")?.value).toMatch(/字段缺失或格式不符/);
    }
  });
  it.each([
    ["plan.skeleton.generate", "安排全程路线与住宿"], ["plan.skeleton.validate", "检查全程安排"],
    ["plan.skeleton.json_repair", "修复全程安排格式"], ["plan.skeleton.retry", "重新完善全程安排"],
    ["plan.merge", "合并每日行程"], ["plan.json_repair", "修复行程资料格式"],
    ["plan.day.1.generate", "细化第 1 天行程"], ["plan.day.12.json_repair", "修复第 12 天资料格式"],
    ["plan.day.3.retry", "重新完善第 3 天行程"], ["plan.day.10.validate", "检查第 10 天安排"],
  ])("labels split stage %s in Chinese", (stage, expected) => expect(runtimeStageLabel(stage)).toBe(expected));

  it.each(["", "plan.day.0.generate", "plan.day.-1.generate", "plan.day.01.generate", "plan.day.1.5.generate",
    "plan.day.+1.generate", "plan.day.1e2.generate", "plan.day.１.generate", "plan.day.1.repair", "plan.day.1.review",
    "plan.day.1.constructor", "plan.day.1.__proto__", "plan.day.1.generate.extra", "plan.day.1.generate\n",
    "plan.day.1.json_repair\r\n", " plan.day.1.retry", "plan.day.9007199254740992.validate", "plan.day.1.VALIDATE"])(
    "safely falls back for malformed or unknown day stage %j", stage => expect(runtimeStageLabel(stage)).toBe("其他操作"));

  it.each([[0, "0 毫秒"], [118, "118 毫秒"], [999, "999 毫秒"], [1000, "1 秒"], [12400, "12.4 秒"],
    [59999, "59.9 秒"], [60000, "1 分 0 秒"], [119999, "2 分 0 秒"], [280553, "4 分 41 秒"],
    [undefined, "未记录"], [null, "未记录"], [-1, "未记录"], [NaN, "未记录"], [Infinity, "未记录"], ["118", "未记录"]])(
    "formats duration %s as %s", (value, expected) => expect(formatRuntimeDuration(value)).toBe(expected));

  it("uses local time with a stable Chinese numeric layout", () => {
    const date = new Date(2026, 11, 2, 21, 46, 57);
    expect(formatRuntimeTime(date.toISOString())).toBe("2026/12/02 21:46:57");
    expect(formatRuntimeTime("invalid")).toBe("时间未记录");
  });
  it("never displays raw stages or termination reasons, including unknown keys", () => {
    for (const stage of [null, "future.stage", "constructor", "__proto__"]) expect(runtimeStageLabel(stage)).toBe("其他操作");
    for (const reason of ["completed", "timeout", "aborted", "error", "fallback", "future", "constructor"]) {
      expect(runtimeResultLabel({ ...entry, terminationReason: reason })).not.toMatch(/[a-z]/i);
    }
    // Abort logs do not distinguish a user stop from a disconnected request.
    expect(runtimeResultLabel({ ...entry, terminationReason: "aborted" })).toBe("已停止");
  });
  it("distinguishes missing titles, deleted trips and system operations without a database", () => {
    const titles = new Map([["trip", " 长沙 3 日游 "], ["empty", " "]]);
    expect(runtimeTripTitle("trip", titles)).toBe("长沙 3 日游");
    expect(runtimeTripTitle("empty", titles)).toBe("未命名旅程");
    expect(runtimeTripTitle("gone", titles)).toBe("已删除的旅程");
    expect(runtimeTripTitle("trip")).toBe("未命名旅程");
    expect(runtimeTripTitle(null, titles)).toBe("系统级操作");
  });
  it("distinguishes model receipt, business validation and linked cancellation in plain Chinese", () => {
    expect(runtimeResultLabel({ ...entry, level: "info", terminationReason: "response_received" })).toBe("模型已返回，待检查");
    expect(runtimeResultLabel({ ...entry, terminationReason: "aborted", abortSource: "sibling_failure" })).toBe("因其他日期失败而联动停止");
    const rows = runtimeLogSummary({ ...entry, level: "error", validationIssues: [
      { reason: "count_limit_exceeded", actual: 33, limit: 32 }, { reason: "schema_invalid_type", path: "events.3.generatedCosts.0.amount", code: "invalid_type" },
    ] });
    expect(rows).toContainEqual({ label: "需要留意", value: "安排数量超过安全上限（实际 33 / 允许上限 32）；部分字段缺失或类型不符" });
    expect(rows.map(row => row.value).join(" ")).not.toMatch(/invalid_type|generatedCosts/);
  });
  it("explains timings, repairs and failures while retaining technical details only in raw JSON", () => {
    const rows = runtimeLogSummary({ ...entry, level: "warn", model: "[REDACTED]", ttfbMs: 118, firstTextMs: 12400,
      lastTextMs: 280553, completionElapsedMs: 280553, category: "invalid_response", retrying: true,
      repairs: [{ reason: "event_date_corrected" }, { reason: "future_reason", field: "days[0]" }],
      validationIssues: [{ reason: "schedule_overlap" }, { reason: "unknown", field: "raw_field" }] });
    expect(rows).toEqual(expect.arrayContaining([
      { label: "使用模型", value: "已隐藏" }, { label: "等待模型响应时间", value: "118 毫秒" },
      { label: "最后输出完成时间", value: "模型请求开始后 4 分 41 秒" },
      { label: "自动修正", value: "已校正安排日期；已自动整理部分内容" },
      { label: "需要留意", value: "部分安排的时间有重叠；部分内容需要进一步核对" },
      { label: "情况说明", value: "模型回复无法读取" },
    ]));
    expect(rows.map(row => row.value).join(" ")).not.toMatch(/[a-z_]/i);
  });
});
