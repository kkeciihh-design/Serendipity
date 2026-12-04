// Recheck a saved isolated live result without making another AI request.
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { assertTestDataTree } from "./test-data-safety.mjs";

if (process.argv.length !== 3) throw new Error("Supply the isolated verification report directory.");
const root = assertTestDataTree(path.resolve(process.argv[2]));
const reportFile = path.join(root, "report.json");
const report = JSON.parse(fs.readFileSync(reportFile, "utf8"));
const plan = JSON.parse(fs.readFileSync(path.join(root, "live-plan.json"), "utf8"));
if (!report.parseable || !report.replay?.identicalEvents || !report.productionUnchanged) throw new Error("A completed isolated live generation and replay is required.");
const buildDir = ".next-ai-stream-final";
fs.mkdirSync(path.join(buildDir, "cache"), { recursive: true });
fs.writeFileSync(path.join(buildDir, "cache/tsconfig.json"), JSON.stringify({ extends: "../../tsconfig.json",
  include: ["../../next-env.d.ts", "../../app/**/*.ts", "../../app/**/*.tsx", "../../lib/**/*.ts", "../../types/**/*.ts", "../types/**/*.ts"],
  exclude: ["../../node_modules", "../../test-data"] }));
const env = { ...process.env, SERENDIPITY_DATA_DIR: path.join(root, "app"), DATABASE_URL: `file:${path.join(root, "app/data/serendipity.db").replaceAll("\\", "/")}`,
  SERENDIPITY_BUILD_DIR: buildDir, SERENDIPITY_DESKTOP_BUILD: "1" };
for (const key of ["SERENDIPITY_PUBLIC_ORIGIN", "SERENDIPITY_TRUST_PROXY", "SERENDIPITY_LOCAL_PORT", "NODE_OPTIONS", "SERENDIPITY_STREAM_VERIFICATION_DIR"]) delete env[key];
const log = fs.openSync(path.join(root, "browser-recheck.log"), "w");
let server, browser;
try {
  console.log("Building final source for the isolated browser check.");
  const build = spawn(process.execPath, [path.resolve("node_modules/next/dist/bin/next"), "build", "--webpack"], { env, windowsHide: true, stdio: ["ignore", log, log] });
  const code = await new Promise((resolve) => { build.on("exit", resolve); build.on("error", () => resolve(1)); });
  if (code !== 0) throw new Error("Final isolated build failed.");
  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [path.resolve("node_modules/next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)],
    { env: { ...env, SERENDIPITY_LOCAL_PORT: String(port) }, windowsHide: true, stdio: ["ignore", log, log] });
  for (let attempt = 0; attempt < 90; attempt++) {
    try { if ((await fetch(`${origin}/api/trips`)).ok) break; } catch { /* Server startup. */ }
    await delay(1000);
  }
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: "msedge" }) });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.goto(`${origin}/trips/${plan.tripId}`, { waitUntil: "domcontentloaded" });
  const buttons = page.locator('[data-review="plan-days"] button');
  await buttons.first().waitFor({ timeout: 30_000 });
  if (await buttons.count() !== report.days) throw new Error("Missing itinerary dates in browser.");
  const visited = [];
  for (let day = 0; day < report.days; day++) {
    await buttons.nth(day).click();
    const content = await page.locator('[data-review="plan-day-content"]').innerText();
    if (content.length < 100) throw new Error("Day content is incomplete.");
    visited.push({ day: day + 1, characters: content.length });
  }
  await page.reload({ waitUntil: "domcontentloaded" });
  await buttons.nth(report.days - 1).waitFor();
  if (await buttons.nth(report.days - 1).getAttribute("aria-pressed") !== "true") throw new Error("Last selected day did not survive reload.");
  await page.screenshot({ path: path.join(root, "browser-last-day.png"), fullPage: true });
  report.browser = { dayCount: report.days, visited, lastDaySelectedAfterReload: true, checkedAt: new Date().toISOString(), buildDirectory: buildDir };
  report.finalSourceHashes = Object.fromEntries(["lib/ai-adapter.ts", "lib/ai-transport.ts", "lib/ai-diagnostics.ts", "lib/planning-deadline.ts", "lib/planning-timeouts.ts"].map((file) => [file, createHash("sha256").update(fs.readFileSync(file)).digest("hex")]));
  report.resolvedVerificationIssue = report.error;
  delete report.error;
  report.status = "passed";
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ browser: report.browser, report: reportFile, status: report.status }));
} finally {
  await browser?.close();
  if (server && server.exitCode === null) {
    const ended = new Promise((resolve) => server.once("exit", resolve)); server.kill(); await ended;
  }
  fs.closeSync(log);
}
