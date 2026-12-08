import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { renderTextExport } from "../lib/text-export";
import { renderMobileHtml } from "../lib/mobile-export";
import { renderLongImageHtml } from "../lib/long-image-html";
import { renderPdfHtml } from "../lib/pdf-html";
import { printPdf } from "../lib/pdf-renderer";
import { screenshotLongImage } from "../lib/long-image-renderer";
import { verificationEvidenceDirectory } from "./helpers/evidence-directory";
import { mobileExportOptionsSchema } from "../lib/export-snapshot";
import { exportFixture } from "./helpers/export-fixtures";
import { budgetMatrix, budgetMatrixFixture, mountainBudgetFixture } from "./helpers/budget-fixtures";

const options = mobileExportOptionsSchema.parse({ includeMap: false });
const textContent = (value: string) => value.replace(/<[^>]*>/g, " ").replace(/\\([\\`*_[\]<>#!|~&])/g, "$1");

describe("new exports use shared budget semantics", () => {
  it.each(budgetMatrix)("all five formats agree for $name without mutating the snapshot", async (row) => {
    const snapshot = await exportFixture();
    Object.assign(snapshot.plan, budgetMatrixFixture(row));
    const before = JSON.stringify(snapshot);
    const outputs = [renderMobileHtml(snapshot, options), renderTextExport(snapshot, options, "plain-text"), renderTextExport(snapshot, options, "markdown"),
      await renderLongImageHtml(snapshot, options, { includeMap: false, includePhotos: false }),
      await renderPdfHtml(snapshot, options, { mode: "simplified", includePhotos: false })];
    for (const raw of outputs) {
      const text = textContent(raw);
      expect(text).toContain(`全程费用：${row.state === "partial" ? "已知小计 " : ""}${row.amount}`);
      if (row.state === "partial") expect(text).toContain(`另 ${row.unknown} 项未计入（金额待确认）`);
      if (row.status === "no_target") expect(text).toContain("未设置预算，暂无法比较");
      if (row.status === "confirmed") expect(text).toContain("已知费用已超预算");
      if (row.status === "possible") expect(text).toContain("可能超支");
      if (row.status !== "none") expect(text).not.toContain("未超预算");
    }
    expect(JSON.stringify(snapshot)).toBe(before);
  });

  it("mountain-trip HTML/TXT/MD/image/PDF all retain nine unknowns and all-unknown tickets for selected dates", async () => {
    const snapshot = await exportFixture();
    Object.assign(snapshot.plan, mountainBudgetFixture());
    const selected = { ...options, dates: [snapshot.plan.requestSnapshot.startDate!] };
    const before = JSON.stringify(snapshot);
    const outputs = [renderMobileHtml(snapshot, selected), renderTextExport(snapshot, selected, "plain-text"), renderTextExport(snapshot, selected, "markdown"),
      await renderLongImageHtml(snapshot, selected, { includeMap: false, includePhotos: false }),
      await renderPdfHtml(snapshot, selected, { mode: "simplified", includePhotos: false })];
    for (const raw of outputs) {
      const text = textContent(raw);
      expect(text).toContain("已知小计 560–800 元；另 9 项未计入（金额待确认）");
      expect(text).toContain("门票：金额待确认；3 项金额待确认");
      expect(text).toContain("未设置预算，暂无法比较");
      expect(text).toContain("不是所选日期小计");
      expect(text).not.toContain("门票：0 元");
    }
    expect(JSON.stringify(snapshot)).toBe(before);
  });

  it("PDF preserves explicit zero evidence and never describes unknown paid costs as zero", async () => {
    const snapshot = await exportFixture();
    Object.assign(snapshot.plan, budgetMatrixFixture(budgetMatrix[4]));
    snapshot.plan.costs[1].paymentStatus = "paid";
    const html = await renderPdfHtml(snapshot, options, { mode: "simplified", includePhotos: false });
    expect(html).toContain("用户确认的合成金额依据");
    expect(html).toContain("已支付：金额待确认；1 项金额待确认");
    expect(html).toContain("已知小计 0 元；另 1 项未计入");
  });

  it("renders the synthetic mountain trip into actual image and PDF files without losing text or events", async () => {
    const snapshot = await exportFixture();
    Object.assign(snapshot.plan, mountainBudgetFixture());
    const directory = verificationEvidenceDirectory("budget-semantics");
    fs.mkdirSync(directory, { recursive: true });
    const imageHtml = await renderLongImageHtml(snapshot, options, { includeMap: false, includePhotos: false });
    const pdfHtml = await renderPdfHtml(snapshot, options, { mode: "simplified", includePhotos: false });
    // Both renderers enforce retained text, event coverage and page/part bounds.
    const images = await screenshotLongImage(imageHtml, "synthetic-budget");
    const pdf = await printPdf(pdfHtml);
    expect(images.parts.length).toBeGreaterThan(0);
    expect(pdf.pages).toBeGreaterThan(0);
    expect(new Set(pdf.eventIds)).toEqual(new Set(snapshot.plan.events.map((event) => event.id)));
    const bytes = Buffer.from(pdf.base64, "base64");
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    fs.writeFileSync(path.join(directory, "synthetic-budget.pdf"), bytes);
    for (const part of images.parts) fs.writeFileSync(path.join(directory, part.filename), Buffer.from(part.base64, "base64"));
    fs.writeFileSync(path.join(directory, "synthetic-budget.html"), renderMobileHtml(snapshot, options));
    fs.writeFileSync(path.join(directory, "synthetic-budget.txt"), renderTextExport(snapshot, options, "plain-text"));
    fs.writeFileSync(path.join(directory, "synthetic-budget.md"), renderTextExport(snapshot, options, "markdown"));
  }, 90_000);
});
