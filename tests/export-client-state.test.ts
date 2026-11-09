import { describe, expect, it } from "vitest";
import { appendExportFile, exportDraftMatches } from "../lib/export-client-state";
import { mobileExportOptionsSchema, type ExportFileSummary } from "../lib/export-snapshot";

const file: ExportFileSummary = { id: "old", filename: "old.html", format: "mobile-html", planVersion: 1, requestRevision: 1, checklistRevision: 0, executionRevision: 0, requirementUpToDate: true, generatedAt: "2026-10-30T00:00:00.000Z", sha256: "test", options: mobileExportOptionsSchema.parse({}) };
const draft = { date: "all", includePrivateAddress: false, includeSeats: false, publicLandmark: "" };
describe("export draft and immutable history", () => {
  it("retains the mismatch when switching to older history, including private fields and dates", () => {
    expect(exportDraftMatches(file, draft)).toBe(true);
    for (const changed of [{ date: "2026-11-14" }, { includeMap: false }, { includeSeats: true }, { includePrivateAddress: true }, { publicLandmark: "市民中心" }]) {
      expect(exportDraftMatches(file, { ...draft, ...changed })).toBe(false);
    }
    expect(exportDraftMatches({ ...file, options: { ...file.options, publicLandmark: "市民中心" } }, { ...draft, publicLandmark: " 市民中心 " })).toBe(true);
    expect(file.options.includeSeats).toBe(false);
  });
  it("defaults legacy options to maps and keeps the new map choice in history matching", () => {
    expect(mobileExportOptionsSchema.parse({}).includeMap).toBe(true);
    const withoutMap = { ...file, options: { ...file.options, includeMap: false } };
    expect(exportDraftMatches(withoutMap, draft)).toBe(false);
    expect(exportDraftMatches(withoutMap, { ...draft, includeMap: false })).toBe(true);
    expect(file.options.includeMap).toBe(true);
  });
  it("compares format-specific content instead of only common privacy options", () => {
    expect(exportDraftMatches(file, { ...draft, format: "markdown" })).toBe(false);
    const imageContent = { includeMap: true, includePhotos: false };
    expect(exportDraftMatches({ ...file, imageContent }, { ...draft, imageContent })).toBe(true);
    expect(exportDraftMatches({ ...file, imageContent }, { ...draft, imageContent: { ...imageContent, includePhotos: true } })).toBe(false);
    expect(exportDraftMatches({ ...file, pdfContent: { mode: "complete", includePhotos: false } }, { ...draft, pdfContent: { mode: "simplified", includePhotos: false } })).toBe(false);
  });
  it("deduplicates saved responses while keeping the newest 20 records", () => {
    const files = Array.from({ length: 20 }, (_, i) => ({ ...file, id: String(i) }));
    const next = appendExportFile(files, { ...file, id: "10" });
    expect(next).toHaveLength(20); expect(next[0].id).toBe("10");
    expect(new Set(next.map(item => item.id)).size).toBe(20);
    expect(appendExportFile(files, { ...file, id: "new" }).at(-1)?.id).toBe("18");
  });
});
