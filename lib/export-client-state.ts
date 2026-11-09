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
