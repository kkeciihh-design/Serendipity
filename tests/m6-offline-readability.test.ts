import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { launchExportBrowser } from "../lib/export-browser";
import { renderMobileHtml } from "../lib/mobile-export";
import { renderPdfHtml } from "../lib/pdf-html";
import { printPdf } from "../lib/pdf-renderer";
import { mobileExportOptionsSchema } from "../lib/export-snapshot";
import { longImageFixture } from "./helpers/long-image-fixtures";
import { PRIVATE_ADDRESS } from "./helpers/export-fixtures";

describe("M6 offline document readability", () => {
  it("reads mixed-provider HTML with scripts disabled and no network at phone and desktop widths", async () => {
    const snapshot = await longImageFixture();
    snapshot.plan.places[0].provider = "amap";
    const html = renderMobileHtml(snapshot, mobileExportOptionsSchema.parse({}));
    const root = process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!;
    await fs.writeFile(path.join(root, "m6-mixed-provider-offline.html"), html);
    const browser = await launchExportBrowser();
    try {
      for (const width of [390, 1280]) {
        const context = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: "block", viewport: { width, height: 900 } });
        const requests: string[] = [];
        context.on("request", (request) => requests.push(request.url()));
        await context.route("**/*", (route) => route.abort());
        const page = await context.newPage();
        await page.setContent(html, { waitUntil: "load" });
        const text = await page.locator("body").innerText();
        expect(text).toContain("离线许可尚未确认");
        expect(text).toContain("行前核对与准备清单");
        expect(text).not.toContain(PRIVATE_ADDRESS);
        expect(await page.locator("[data-event]").count()).toBe(snapshot.plan.events.length);
        expect(await page.locator("script").count()).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        expect(requests).toEqual([]);
        await page.screenshot({ path: path.join(root, `m6-offline-${width}.png`), fullPage: true });
        await context.close();
      }
    } finally { await browser.close(); }
  }, 60_000);

  it("prints an explicit provider downgrade in complete PDF mode", async () => {
    const snapshot = await longImageFixture();
    snapshot.plan.places.forEach((place) => { place.provider = "amap"; });
    const html = await renderPdfHtml(snapshot, mobileExportOptionsSchema.parse({}), { mode: "complete", includePhotos: false });
    expect(html).not.toContain("<svg");
    expect(html).not.toContain("OpenStreetMap contributors");
    expect(html).toContain("离线许可尚未确认");
    const manifest = await printPdf(html);
    expect(manifest.eventIds.sort()).toEqual(snapshot.plan.events.map((event) => event.id).sort());
    const root = process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!;
    await fs.writeFile(path.join(root, "m6-provider-downgrade.pdf"), Buffer.from(manifest.base64, "base64"));
    const { base64, ...metadata } = manifest; void base64;
    await fs.writeFile(path.join(root, "m6-provider-downgrade.json"), JSON.stringify(metadata, null, 2));
  }, 60_000);
});
