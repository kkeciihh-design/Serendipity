// Offline acceptance for the runtime log UI. Uses only a newly allocated
// synthetic store; never starts the desktop service or uses its configuration.
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import process from "node:process";
import console from "node:console";
import { setTimeout } from "node:timers";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { createGoldenDatabase } from "../scripts/golden-database.mjs";
import { assertTestDataPath } from "../scripts/test-data-safety.mjs";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
fs.mkdirSync(path.join(project, "test-data"), { recursive: true });
const root = fs.mkdtempSync(assertTestDataPath(path.join(project, "test-data", "runtime-readable-")));
const data = path.join(root, "app");
const build = `.next-runtime-readable-${randomUUID().slice(0, 8)}`;
const env = { ...process.env };
for (const key of Object.keys(env)) if (/SERENDIPITY|DATABASE_URL|API.?KEY|SECRET|TOKEN|PASSWORD|PROXY|OPENAI|ANTHROPIC|AMAP|LLM|WEATHER|NODE_OPTIONS/i.test(key)) delete env[key];
Object.assign(env, { SERENDIPITY_DATA_DIR: data, DATABASE_URL: createGoldenDatabase(path.join(data, "data", "serendipity.db")),
  SERENDIPITY_BUILD_DIR: build, SERENDIPITY_DESKTOP_BUILD: "1", NEXT_TELEMETRY_DISABLED: "1",
  NODE_OPTIONS: `--import=${pathToFileURL(path.join(project, "scripts/golden-network-guard.mjs")).href}` });
// The existing page shell uses Google Fonts. Next's test hook keeps the
// acceptance build offline, using a local serif font for that heading only.
const fontMock = path.join(root, "fonts.cjs");
fs.writeFileSync(fontMock, `module.exports = { "https://fonts.googleapis.com/css2?family=Noto+Serif+SC:wght@600&display=swap": "@font-face { font-family: 'Noto Serif SC'; font-style: normal; font-weight: 600; src: local('SimSun'); }" };`);
env.NEXT_FONT_GOOGLE_MOCKED_RESPONSES = fontMock;
const syntheticTrip = "11111111-1111-4111-8111-111111111111";
const trace = "22222222-2222-4222-8222-222222222222";
const base = { timestamp: "2026-12-02T13:46:57Z", level: "success", actor: "user", stage: "plan.generate.route",
  tripId: syntheticTrip, traceId: trace, operationId: "33333333-3333-4333-8333-333333333333", elapsedMs: 280553,
  completionElapsedMs: 280000, ttfbMs: 118, firstTextMs: 12400, lastTextMs: 279800,
  model: "synthetic-model", terminationReason: "completed", extension: { secret: "[REDACTED]" } };
const rows = [base, { ...base, timestamp: "2026-12-02T13:40:00Z", level: "warn", actor: "system", stage: "plan.normalize",
  terminationReason: "fallback", repairs: [{ field: "events[0].date", reason: "event_date_corrected" }] },
{ ...base, timestamp: "2026-12-02T13:39:00Z", tripId: "deleted-trip", traceId: "another-trace", level: "error", terminationReason: "timeout", elapsedMs: 12400 },
{ ...base, timestamp: "2026-12-02T13:38:00Z", tripId: null, traceId: null, stage: "connection_test", elapsedMs: 118 }];
fs.mkdirSync(path.join(data, "logs"));
const logFile = path.join(data, "logs/runtime-events-2026-12-02.jsonl");
const originalLogs = rows.map(row => JSON.stringify(row)).join("\n") + "\n";
fs.writeFileSync(logFile, originalLogs);
fs.writeFileSync(path.join(data, "logs/runtime-events-2026-12-01.jsonl"), "");
const snapshot = { destination: "长沙", startDate: "2026-12-15", endDate: "2026-12-17", travelerCount: 2,
  budgetAmountCents: 150000, budgetScope: "total", pace: "balanced", interests: ["博物馆"], accommodation: "市中心", constraints: [],
  fieldSources: Object.fromEntries(["destination", "startDate", "endDate", "travelerCount", "budgetAmountCents", "budgetScope", "pace", "interests", "accommodation", "constraints"].map(key => [key, "user_confirmed"])) };
const events = Array.from({ length: 3 }, (_, index) => [
  { id: `museum-${index}`, type: "activity", title: "合成测试博物馆", locationName: "长沙博物馆", startTime: "09:00", endTime: "11:00", latitude: 28.2, longitude: 112.97 },
  { id: `meal-${index}`, type: "meal", title: "合成测试午餐", locationName: "长沙餐厅", startTime: "12:00", endTime: "13:00", latitude: 28.2, longitude: 112.97 },
].map(event => ({ ...event, dayNumber: index + 1, date: `2026-12-${15 + index}`, costDraftCents: 3000,
  costStatus: "estimated", status: "suggested", locked: false, note: null, suggestedDurationSeconds: 3600 }))).flat();
const database = new DatabaseSync(path.join(data, "data/serendipity.db"));
database.prepare('INSERT INTO Trip (id,title,originalRequest,status,createdAt,updatedAt) VALUES (?,?,?,?,?,?)')
  .run(syntheticTrip, "长沙 3 日游", "合成测试：长沙三日游", "planned", Date.now(), Date.now());
database.prepare('INSERT INTO TripRequest (id,tripId,originalRequest,requestRevision,confirmedRevision,confirmedRequest,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?,?)')
  .run("synthetic-request", syntheticTrip, "合成测试：长沙三日游", 1, 1, JSON.stringify(snapshot), Date.now(), Date.now());
database.prepare('INSERT INTO PlanVersion (id,tripId,versionNumber,requestRevision,requestSnapshot,events,pendingItems,validationResults,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?)')
  .run("synthetic-plan", syntheticTrip, 1, 1, JSON.stringify(snapshot), JSON.stringify(events), "[]", '{"status":"valid","errors":[],"warnings":[]}', Date.now(), Date.now());
database.prepare('UPDATE Trip SET currentPlanVersionId=? WHERE id=?').run("synthetic-plan", syntheticTrip);
database.close();
const cache = path.join(project, build, "cache");
fs.mkdirSync(cache, { recursive: true });
fs.writeFileSync(path.join(cache, "tsconfig.json"), JSON.stringify({ extends: "../../tsconfig.json", include: ["../../next-env.d.ts", "../../app/**/*.ts", "../../app/**/*.tsx", "../../lib/**/*.ts", "../../types/**/*.ts", "../types/**/*.ts"] }));
async function run(args, name) {
  console.log(`${name}: ${root}`);
  const log = fs.openSync(path.join(root, `${name}.log`), "w");
  const child = spawn(process.execPath, args, { cwd: project, env, windowsHide: true, stdio: ["ignore", log, log] });
  const code = await new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", resolve); });
  fs.closeSync(log);
  if (code) throw new Error(`${name} failed (${code}): ${path.join(root, `${name}.log`)}`);
}
const next = path.join(project, "node_modules/next/dist/bin/next");
try { await run([next, "build", "--webpack"], "build"); }
catch (error) {
  if (!/upgrade|update reminder|升级/i.test(fs.readFileSync(path.join(root, "build.log"), "utf8"))) throw error;
  await run([next, "build", "--webpack"], "build-retry");
}
const listener = net.createServer();
await new Promise(resolve => listener.listen(0, "127.0.0.1", resolve));
const port = listener.address().port;
await new Promise(resolve => listener.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const serverLog = fs.openSync(path.join(root, "server.log"), "w");
const server = spawn(process.execPath, [path.join(project, "scripts/serve.mjs"), "start", "--hostname", "127.0.0.1", "--port", String(port)], { cwd: project, env, windowsHide: true, stdio: ["ignore", serverLog, serverLog] });
try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await globalThis.fetch(`${origin}/api/trips`)).ok) { ready = true; break; } } catch { /* starting */ }
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  if (!ready) throw new Error("Isolated server did not become ready");
  const config = path.join(root, "playwright.config.mjs");
  fs.writeFileSync(config, `export default ${JSON.stringify({ testDir: path.join(project, "tests"), testMatch: "runtime-logs.browser.spec.ts", timeout: 45000, workers: 1,
    reporter: [["list"]], outputDir: path.join(root, "browser"), use: { baseURL: origin, channel: "msedge", locale: "en-US", timezoneId: "Asia/Shanghai", screenshot: "only-on-failure" } })};`);
  await run([path.join(project, "node_modules/@playwright/test/cli.js"), "test", "--config", config], "browser");
  await run([path.join(project, "scripts/export-for-review.mjs"), "--check-ui", "--url", origin, "--output", path.join(root, "review-check")], "export-check");
  await run([path.join(project, "scripts/export-for-review.mjs"), "--url", origin, "--output", path.join(root, "review-full")], "export-review");
  if (fs.readFileSync(logFile, "utf8") !== originalLogs) throw new Error("The synthetic log changed during read-only checks");
  fs.writeFileSync(path.join(root, "verification.json"), JSON.stringify({ status: "passed", root, build, origin, syntheticOnly: true, logUnchanged: true }, null, 2));
  console.log(`Runtime log acceptance passed: ${root}`);
} finally {
  if (process.platform === "win32" && server.pid) spawnSync("taskkill", ["/pid", String(server.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" });
  else server.kill();
  await new Promise(resolve => server.exitCode !== null ? resolve() : server.once("exit", resolve));
  fs.closeSync(serverLog);
}
