// Read-side contract only. The Step 1A writer and its redaction stay independent.
export const runtimeLogLevels = ["info", "success", "warn", "error"] as const;
export type RuntimeLogLevel = (typeof runtimeLogLevels)[number];
export type RuntimeLogActor = "user" | "system";
export type RuntimeLogEvent = Record<string, unknown> & {
  timestamp: string;
  level: RuntimeLogLevel;
  actor: RuntimeLogActor;
  stage: string | null;
  traceId: string | null;
  tripId: string | null;
  tripTitle: string;
  // Exact fields from the already-redacted JSONL record, without read-side additions.
  rawJson: string;
};
export type RuntimeTripTitles = ReadonlyMap<string, string>;
export const RUNTIME_LOG_PAGE_SIZE = 200;
export const RUNTIME_LOG_MAX_LIMIT = 1000;
export const RUNTIME_LOG_MAX_OFFSET = 10_000;
export type RuntimeLogResult = {
  dates: string[];
  date: string | null;
  status: "ready" | "no-logs" | "date-missing";
  entries: RuntimeLogEvent[];
  counts: Record<RuntimeLogLevel, number>;
  total: number;
  matched: number;
  skippedLines: number;
  limit: number;
  offset: number;
  hasMore: boolean;
};

const stageLabels: Record<string, string> = {
  "trip.create": "创建旅程", "trip.create.save": "保存新旅程",
  "request.lookup": "读取旅行需求", "request.draft": "编辑需求草稿",
  "request.draft.save": "保存需求草稿", "request.confirm": "确认旅行需求",
  "request.confirm.save": "保存已确认需求", "request.extract.route": "理解旅行需求",
  "request.extract": "理解旅行需求", "request.repair": "自动完善旅行需求",
  "request.validate": "检查旅行需求", "request.repair.validate": "检查完善后的需求",
  "request.extract.save": "保存提取结果", "plan.lookup": "读取行程方案",
  "plan.generate.route": "生成旅行路书", "plan.generate": "生成旅行路书",
  "plan.skeleton.generate": "安排全程路线与住宿", "plan.skeleton.validate": "检查全程安排",
  "plan.skeleton.json_repair": "修复全程安排格式", "plan.skeleton.retry": "重新完善全程安排",
  "plan.merge": "合并每日行程", "plan.json_repair": "修复行程资料格式",
  "plan.repair": "自动完善行程", "plan.normalize": "整理行程安排",
  "plan.validate": "检查行程方案", "plan.repair.validate": "检查完善后的行程",
  "plan.persist.validate": "保存前检查", "plan.costs.normalize": "整理费用明细",
  "plan.persist": "保存行程方案", connection_test: "测试模型连接", completion: "获取模型回复",
};
const dayActionLabels: Record<string, (day: string) => string> = {
  generate: day => `细化第 ${day} 天行程`, json_repair: day => `修复第 ${day} 天资料格式`,
  retry: day => `重新完善第 ${day} 天行程`, validate: day => `检查第 ${day} 天安排`,
};
export function runtimeStageLabel(stage: string | null) {
  if (stage && Object.hasOwn(stageLabels, stage)) return stageLabels[stage];
  const day = stage?.match(/^plan\.day\.([1-9]\d*)\.(generate|json_repair|retry|validate)$/);
  if (day && day[0] === stage && Number.isSafeInteger(Number(day[1]))) return dayActionLabels[day[2]](day[1]);
  return "其他操作";
}

export function runtimeTripTitle(tripId: string | null, titles?: RuntimeTripTitles) {
  if (!tripId) return "系统级操作";
  if (titles && !titles.has(tripId)) return "已删除的旅程";
  return titles?.get(tripId)?.trim() || "未命名旅程";
}

export function formatRuntimeDuration(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "未记录";
  if (value < 1000) return `${Math.round(value)} 毫秒`;
  if (value < 60_000) return `${Math.min(59.9, Math.round(value / 100) / 10)} 秒`;
  const seconds = Math.round(value / 1000);
  return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

export function formatRuntimeTime(timestamp: string) {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "时间未记录";
  return date.toLocaleString("zh-CN", {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  });
}

const reasonLabels: Record<string, string> = {
  completed: "已完成", response_received: "模型已返回，待检查", timeout: "已超时", aborted: "已停止", error: "出现异常", fallback: "已启用自动调整",
};
export function runtimeResultLabel(entry: RuntimeLogEvent) {
  const reason = entry.terminationReason;
  if (reason === "aborted" && entry.abortSource === "sibling_failure") return "因其他日期失败而联动停止";
  if (typeof reason === "string" && Object.hasOwn(reasonLabels, reason)) return reasonLabels[reason];
  return { success: "已完成", warn: "需要留意", error: "出现异常", info: "过程记录" }[entry.level];
}

const issueLabels: Record<string, string> = {
  SKELETON_SCHEMA_INVALID: "全程安排的字段缺失或格式不符", DAY_SCHEMA_INVALID: "当天安排的字段缺失或格式不符",
  DAY_CORE_ANCHOR_SOFT_MISMATCH: "部分核心安排的文字未完全匹配，硬性检查已通过，继续合并行程",
  DAY_EMPTY_ITINERARY: "当天缺少实质安排", DAY_MISSING_SUBSTANCE: "当天缺少有效的游览、餐饮或接驳安排",
  count_limit_exceeded: "安排数量超过安全上限", empty_itinerary: "当天缺少实质安排",
  schema_invalid_type: "部分字段缺失或类型不符", schema_invalid_value: "部分字段选项不符",
  schema_unrecognized_keys: "部分字段不符合资料格式", schema_too_big: "部分内容超过允许范围",
  schema_too_small: "部分必要内容不足", schema_invalid_format: "部分字段格式不符",
  schema_custom: "部分内容不符合规划契约",
  schedule_overlap: "部分安排的时间有重叠", budget_limit_exceeded: "预计花费超过预算",
  cost_coverage_invalid: "部分费用信息不完整", cost_validation_failed: "部分费用需要核对",
  location_missing: "部分安排缺少地点", time_validation_failed: "部分时间安排需要核对",
  date_range_mismatch: "安排日期与旅行日期不一致", business_rule_failed: "部分安排需要进一步核对",
  invalid_output: "返回的内容不够完整", invalid_cost: "费用信息需要核对",
  empty_uncovered_costs_filled_free: "已补充免费项目的费用说明",
  empty_uncovered_costs_filled_unknown: "缺少的费用已标记为待确认",
  empty_uncovered_costs_preserved_legacy_amount: "已保留原有费用估算",
  numeric_string_coerced: "已整理费用数字", quantity_numeric_string_coerced: "已整理费用数量",
  invalid_cost_entry_removed: "已移除无法识别的费用项", event_date_corrected: "已校正安排日期",
  event_time_inferred: "已补全安排时间", invalid_end_date_removed: "已移除不合理的结束日期",
  invalid_cost_amount_unknown: "不确定的费用已标记为待确认",
  invalid_generated_cost_container_cleared: "已清理无法识别的费用信息",
  event_day_number_corrected: "已校正旅行天数", event_day_number_inferred: "已补全旅行天数",
  event_schedule_overlap_nudged: "已调整重叠的时间安排",
};
const categoryLabels: Record<string, string> = {
  configuration: "模型连接尚未配置完整", invalid_url: "模型服务地址需要检查",
  auth: "模型服务的连接凭据未通过验证", model: "所选模型暂时无法使用",
  rate_limit: "模型服务较忙，请稍后再试", timeout: "等待时间过长，本次操作已结束",
  network: "暂时无法连接模型服务", service: "模型服务暂时不可用",
  invalid_response: "模型回复无法读取", invalid_output: "模型回复还不能用于行程",
  aborted: "本次操作已停止", step_failed: "此步骤未能完成",
  deterministic_plan_normalization: "已自动整理行程中的不完整信息",
};
function issueSummary(value: unknown, fallback: string) {
  if (!Array.isArray(value) || !value.length) return null;
  const labels = value.map(item => {
    const reason = item && typeof item === "object" ? item.reason : null;
    if (reason === "DAY_CORE_ANCHOR_SOFT_MISMATCH" && Number.isSafeInteger(item.matchedCount) && item.matchedCount >= 0 && Number.isSafeInteger(item.totalCount) && item.totalCount >= item.matchedCount) {
      return `${issueLabels[reason]}（已匹配 ${item.matchedCount} / 共 ${item.totalCount} 项）`;
    }
    if ((reason === "count_limit_exceeded" || reason === "empty_itinerary") && Number.isSafeInteger(item.actual) && item.actual >= 0 && Number.isSafeInteger(item.limit) && item.limit >= 0) {
      return `${issueLabels[reason]}（实际 ${item.actual} / 允许上限 ${item.limit}）`;
    }
    return typeof reason === "string" && Object.hasOwn(issueLabels, reason) ? issueLabels[reason] : fallback;
  });
  return [...new Set(labels)].join("；");
}

// Only allowlisted Chinese explanations reach the readable layer. Unknown fields
// and error summaries remain available, unchanged, in the technical disclosure.
export function runtimeLogSummary(entry: RuntimeLogEvent): { label: string; value: string }[] {
  const rows = [
    { label: "关联旅程", value: entry.tripTitle },
    { label: "执行结果", value: runtimeResultLabel(entry) },
    { label: "使用模型", value: typeof entry.model === "string" && entry.model ? entry.model.replaceAll("[REDACTED]", "已隐藏") : "未记录" },
    { label: "总耗时", value: formatRuntimeDuration(entry.elapsedMs) },
  ];
  for (const [field, label] of [["completionElapsedMs", "模型处理耗时"], ["ttfbMs", "等待模型响应时间"],
    ["firstTextMs", "等待首段内容时间"], ["lastTextMs", "最后输出完成时间"]]) {
    if (typeof entry[field] === "number" && Number.isFinite(entry[field]) && entry[field] >= 0) {
      const duration = formatRuntimeDuration(entry[field]);
      rows.push({ label, value: field === "lastTextMs" ? `模型请求开始后 ${duration}` : duration });
    }
  }
  const repairs = issueSummary(entry.repairs, "已自动整理部分内容");
  const issues = issueSummary(entry.validationIssues, "部分内容需要进一步核对");
  if (repairs) rows.push({ label: "自动修正", value: repairs });
  if (issues) rows.push({ label: "需要留意", value: issues });
  if (entry.retrying === true) rows.push({ label: "后续处理", value: "系统已尝试自动调整后重试" });
  const category = typeof entry.category === "string" && Object.hasOwn(categoryLabels, entry.category) ? categoryLabels[entry.category] : null;
  if (category || entry.level === "error" || entry.level === "warn") rows.push({ label: "情况说明",
    value: category ?? (entry.level === "error" ? "本次操作遇到异常，可复制排查信息以便进一步检查" : "本次操作有需要留意的情况，可查看技术明细了解记录") });
  return rows;
}
