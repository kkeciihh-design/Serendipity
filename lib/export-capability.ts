import { exportPrivacy } from "./export-privacy";
import { projectExportDays } from "./export-projection";
import type { ExportSnapshot, MobileExportOptions } from "./export-snapshot";

export type ExportMapCapabilityReason = "disabled" | "available" | "unconfirmed_provider" | "invalid_coordinates" | "no_public_points";
export type ExportMapDayCapability = { date: string; available: boolean; reason: ExportMapCapabilityReason; message: string; affectedPlaces: { eventId: string; placeId: string | null; provider: string; name: string }[] };
export type ExportMapCapability = { version: 1; requested: boolean; days: ExportMapDayCapability[] };

export function projectExportMapCapability(snapshot: ExportSnapshot, options: MobileExportOptions, requested = options.includeMap !== false): ExportMapCapability {
  const { privateIds, clean } = exportPrivacy(snapshot, options);
  const days = projectExportDays(snapshot.plan, options.dates).days.map(({ date, visits }): ExportMapDayCapability => {
    const affectedPlaces: ExportMapDayCapability["affectedPlaces"] = [];
    let reason: ExportMapCapabilityReason = "available";
    let visible = 0;
    for (const { event } of visits) {
      if (privateIds.has(event.id)) continue;
      visible++;
      const place = snapshot.plan.places.find((item) => item.id === event.placeId);
      if (!place) continue;
      if (place.provider !== "osm") reason = "unconfirmed_provider";
      else if (reason !== "unconfirmed_provider" && (!Number.isFinite(place.latitude) || !Number.isFinite(place.longitude) || Math.abs(place.latitude) > 90 || Math.abs(place.longitude) > 180)) reason = "invalid_coordinates";
      else continue;
      affectedPlaces.push({ eventId: event.id, placeId: place.id, provider: place.provider, name: clean(place.name) });
    }
    if (!requested) reason = "disabled";
    else if (!visible) reason = "no_public_points";
    const names = [...new Set(affectedPlaces.map((place) => place.name))].join("、");
    const message = reason === "disabled" ? "已选择不含地图；行程、票据、预算与准备资料仍保留。"
      : reason === "unconfirmed_provider" ? `${date} 的地图来源离线许可尚未确认（${names}），本日不生成地图；请阅读完整时间轴。`
      : reason === "invalid_coordinates" ? `${date} 的保存坐标不可用（${names}），本日不生成地图；请核对地点后重试。`
      : reason === "no_public_points" ? "本日没有可公开展示的地点，保留文字资料。"
      : "按保存的公开坐标绘图；无坐标安排保留在访问顺序中。";
    return { date, available: reason === "available", reason, message, affectedPlaces: requested ? affectedPlaces : [] };
  });
  return { version: 1, requested, days };
}

export function exportMapDayCapability(snapshot: ExportSnapshot, options: MobileExportOptions, date: string, requested = options.includeMap !== false) {
  return projectExportMapCapability(snapshot, { ...options, dates: [date] }, requested).days[0];
}

export function mapCapabilityMessage(capability: ExportMapCapability) {
  return capability.days.filter((day) => !day.available).map((day) => day.message).join(" ");
}
