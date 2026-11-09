import { createHash } from "node:crypto";
import type { WeatherRecord } from "./weather";

/** A forecast's facts, independent of when an identical response was fetched. */
export function weatherFactSignature(record: WeatherRecord) {
  return createHash("sha256").update(JSON.stringify([
    record.provider, record.id, record.date, record.latitude, record.longitude,
    record.applicableFrom, record.applicableUntil, record.precipitationSumMm,
    record.precipitationProbabilityMax, record.weatherCode, record.temperatureMinC,
    record.temperatureMaxC, record.windSpeedMaxKph,
  ])).digest("hex");
}
