export function formatDayDate(date: string) {
  const [, month, day] = date.split("-").map(Number);
  const weekday = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][new Date(`${date}T00:00:00Z`).getUTCDay()];
  return `${month}月${day}日 ${weekday}`;
}

export function formatMoment(at: string | null) {
  if (at === null) return "还不确定";
  const local = new Date(Date.parse(at) + 8 * 3600_000).toISOString();
  const [, month, day] = local.slice(0, 10).split("-").map(Number);
  return `${month}月${day}日 ${local.slice(11, 16)}`;
}

export function formatTripDateTime(date: Date) {
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

export function summarizeRequest(text: string) {
  const normalized = text.replace(/\s+/g, " ").trim();
  const characters = Array.from(normalized);

  return characters.length <= 72
    ? normalized
    : `${characters.slice(0, 72).join("")}…`;
}
