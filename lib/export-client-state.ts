import type { ExportFileSummary } from "./export-snapshot";

export type ExportDraft = {
  date: string;
  includeMap?: boolean;
  includePrivateAddress: boolean;
  includeSeats: boolean;
  publicLandmark: string;
  format?: string;
  imageContent?: { includeMap: boolean; includePhotos: boolean };
  pdfContent?: { mode: string; includePhotos: boolean };
};

/** Compare the immutable preview with the next export's draft, including history changes. */
export function exportDraftMatches(file: ExportFileSummary, draft: ExportDraft) {
  return (!draft.format || file.format === draft.format)
    && (file.options.dates?.join(",") ?? "all") === draft.date
    && (file.options.includeMap ?? true) === (draft.includeMap ?? true)
    && file.options.includePrivateAddress === draft.includePrivateAddress
    && file.options.includeSeats === draft.includeSeats
    && (file.options.publicLandmark ?? "").trim() === draft.publicLandmark.trim()
    && (!draft.imageContent || (file.imageContent?.includeMap === draft.imageContent.includeMap
      && file.imageContent?.includePhotos === draft.imageContent.includePhotos))
    && (!draft.pdfContent || (file.pdfContent?.mode === draft.pdfContent.mode
      && file.pdfContent?.includePhotos === draft.pdfContent.includePhotos));
}

export function appendExportFile(files: ExportFileSummary[], file: ExportFileSummary) {
  return [file, ...files.filter((item) => item.id !== file.id)].slice(0, 20);
}

const exportDate = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", timeZone: "UTC" });

export function describeExportOptions(file: ExportFileSummary) {
  const { dates, includePrivateAddress, includeSeats, includeMap } = file.options;
  const details = [dates ? dates.map((date) => exportDate.format(new Date(`${date}T00:00:00Z`))).join("、") : "全部日期"];
  if (!includePrivateAddress && !includeSeats) {
    details.push("隐藏了私人地址和座位号");
  } else {
    details.push(includePrivateAddress ? "含私人地址" : "隐藏了私人地址", includeSeats ? "含座位" : "隐藏了座位号");
  }

  const maps = file.mapCapability;
  const requested = maps ? maps.requested : includeMap && (file.format === "mobile-html" ||
    (file.imageContent && file.imageContent.includeMap) || (file.pdfContent && file.pdfContent.mode === "complete"));
  if (requested) {
    const unavailable = maps ? maps.days.filter((day) => !day.available).length : 0;
    details.push(unavailable ? `其中 ${unavailable} 天没有地图` : "含位置示意图");
  }
  return details.join("，");
}

export function isExportOutdated(file: ExportFileSummary, plan: { versionNumber: number; editRevision: number } | null | undefined) {
  return !file.requirementUpToDate || plan?.versionNumber !== file.planVersion || plan?.editRevision !== (file.editRevision ?? 0);
}
