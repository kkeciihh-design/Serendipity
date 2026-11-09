/** Shared domestic travel range. Payload/event limits are separate resources. */
export const MIN_TRIP_DAYS = 2;
export const MAX_TRIP_DAYS = 30;
export const MAX_PLAN_EVENTS = 240;
export const MAX_TRIP_NIGHTS = MAX_TRIP_DAYS - 1;

export function isValidTripDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000-")) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Inclusive days; invalid or reversed intervals return NaN, never a default. */
export function tripDayCount(startDate: string, endDate: string): number {
  if (!isValidTripDate(startDate) || !isValidTripDate(endDate) || endDate < startDate) return Number.NaN;
  return (Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86_400_000 + 1;
}

export function dateAtDay(startDate: string, dayNumber: number): string {
  if (!isValidTripDate(startDate) || !Number.isInteger(dayNumber) || dayNumber < 1 || dayNumber > MAX_TRIP_DAYS) {
    throw new Error("旅行日期或日序无效。");
  }
  return new Date(Date.parse(`${startDate}T00:00:00Z`) + (dayNumber - 1) * 86_400_000).toISOString().slice(0, 10);
}

export function tripRangeDates(startDate: string, endDate: string): string[] {
  const days = tripDayCount(startDate, endDate);
  if (!Number.isInteger(days) || days < MIN_TRIP_DAYS || days > MAX_TRIP_DAYS) return [];
  return Array.from({ length: days }, (_, index) => dateAtDay(startDate, index + 1));
}

export function tripNightCount(startDate: string | null, endDate: string | null): number {
  if (!startDate || !endDate) return 0;
  const days = tripDayCount(startDate, endDate);
  return Number.isInteger(days) && days <= MAX_TRIP_DAYS ? Math.max(0, days - 1) : 0;
}

export function parseTripDayNumber(value: string): number | null {
  const digits: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const parts = value.split("十");
  const parsed = /^\d+$/.test(value) ? Number(value)
    : parts.length === 2 ? (parts[0] ? digits[parts[0]] : 1) * 10 + (parts[1] ? digits[parts[1]] : 0)
      : digits[value];
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= MAX_TRIP_DAYS ? parsed : null;
}
