/** Keep the legacy display list; only actionable findings affect trip status. */
export function planWarningLevel(message: string): "notice" | "review" {
  const notices = [
    /^房间尚未确认，按\s*\d+\s*人暂估\s*\d+\s*间房[。.]?$/,
    /^需求人数未知，数量暂按\s*1\s*人估算[。.]?$/,
    /^未单列入住覆盖日期，按该住宿事件跨夜范围计算；日内入住节点计一晚。$/,
    /^(?:「[^\n]+」)?(?:按当前主安排计费；)?寄存、饮食或备选交通等按需消费未完整计入[。.]?$/,
    /^(?:「[^\n]+」)?费用未定，按需自理(?:、未计入合计；请另留预算)?[。.]?$/,
    /^第 \d+ 天已补充返程途中外带晚餐安排，餐费未计入，需另留预算。$/,
  ];
  return notices.some(pattern => pattern.test(message.trim())) ? "notice" : "review";
}

export function planValidationStatus(errors: readonly string[], warnings: readonly string[]): "invalid" | "needs_review" | "valid" {
  return errors.length ? "invalid" : warnings.some(message => planWarningLevel(message) === "review") ? "needs_review" : "valid";
}
