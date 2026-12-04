import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { expect, test } from "./fixtures";

process.env.SERENDIPITY_DATA_DIR = path.resolve("test-data/e2e");
const samples = path.resolve("test-data/phase16-samples");
test.beforeAll(async () => {
  try { await fs.access(path.join(samples, "normal.png")); }
  catch { execFileSync(process.execPath, ["scripts/create-phase16-samples.mjs"], { windowsHide: true }); }
});

test("HTTP rejects untrusted, wrong MIME, broken and oversized images, serves real JPEG/WebP without caching", async ({ request, playwright, baseURL }) => {
  test.setTimeout(120_000);
  const anonymous = await playwright.request.newContext({ baseURL });
  expect((await anonymous.post("/api/ticket-import", { data: {} })).status()).toBe(403); await anonymous.dispose();
  for (const image of ["data:image/png;base64,PHN2Zy8+", "data:image/gif;base64,R0lG", "not an image"]) expect((await request.post("/api/ticket-import", { data: { image } })).status()).toBe(400);
  expect((await request.post("/api/ticket-import", { data: { image: `data:image/png;base64,${Buffer.alloc(10 * 1024 * 1024 + 1).toString("base64")}` } })).status()).toBe(413);
  for (const format of ["jpg", "webp"]) {
    const response = await request.post("/api/ticket-import", { data: { image: `data:image/${format === "jpg" ? "jpeg" : format};base64,${(await fs.readFile(path.join(samples, `normal.${format}`))).toString("base64")}` } });
    expect(response.status(), await response.text()).toBe(200); expect(response.headers()["cache-control"]).toBe("no-store");
    expect((await response.json()).draft.segments[0].fields.serviceNumber).toBe("G6012");
  }
});
