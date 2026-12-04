// Explicit live acceptance: an empty database, copied AI settings only, one
// configured 5-day generation, then a local replay through the same HTTP route.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright";
import { requireExternalVerification } from "./verification-safety.mjs";
import { assertTestDataPath } from "./test-data-safety.mjs";
import { createGoldenDatabase } from "./golden-database.mjs";

requireExternalVerification();
const fixturePath = process.env.SERENDIPITY_LIVE_FIXTURE_FILE ? path.resolve(process.env.SERENDIPITY_LIVE_FIXTURE_FILE) : null;
const liveFixture = fixturePath ? JSON.parse(fs.readFileSync(assertTestDataPath(fixturePath), "utf8")) : null;
function fixtureDayCount(snapshot) {
  if (!snapshot?.startDate || !snapshot?.endDate) throw new Error("Live fixture requires confirmed startDate and endDate.");
  return Math.round((Date.parse(snapshot.endDate + "T00:00:00Z") - Date.parse(snapshot.startDate + "T00:00:00Z")) / 86_400_000) + 1;
}
const autoPlanning = liveFixture?.autoPlanning === true;
const days = liveFixture ? (liveFixture.snapshot ? fixtureDayCount(liveFixture.snapshot) : Number(liveFixture.days)) : Number(process.env.SERENDIPITY_LIVE_DAYS ?? 5);
if (![2, 3, 4, 5].includes(days)) throw new Error("Live verification supports 2, 3, 4 or 5 days.");
const sourceRoot = path.resolve(process.env.SERENDIPITY_LIVE_SOURCE_DIR ?? path.join(os.homedir(), "SerendipityData"));
const sourceDatabase = path.join(sourceRoot, "data/serendipity.db");
const root = assertTestDataPath(path.resolve("test-data", `ai-stream-live-${Date.now()}`));
fs.mkdirSync(root);
const appRoot = path.join(root, "app");
const recording = path.join(root, "recording");
fs.mkdirSync(recording);
const databasePath = path.join(appRoot, "data/serendipity.db");
const databaseUrl = createGoldenDatabase(databasePath);
const sha = (file) => fs.existsSync(file) ? createHash("sha256").update(fs.readFileSync(file)).digest("hex") : null;
function sourceState() {
  const db = new DatabaseSync(sourceDatabase, { readOnly: true });
  try {
    return { database: sha(sourceDatabase), wal: sha(`${sourceDatabase}-wal`), securityKey: sha(path.join(sourceRoot, "security.key")),
      trips: db.prepare("SELECT count(*) AS n FROM Trip").get().n, plans: db.prepare("SELECT count(*) AS n FROM PlanVersion").get().n,
      exports: db.prepare("SELECT count(*) AS n FROM ExportFile").get().n };
  } finally { db.close(); }
}
const before = sourceState();
const source = new DatabaseSync(sourceDatabase, { readOnly: true });
let settings;
try {
  settings = source.prepare("SELECT id, provider, baseUrl, model, apiKeyCiphertext, apiKeyLast4, basePrompt, systemPrompt, promptVersion, connectionStatus, createdAt, updatedAt FROM AppSettings WHERE id='singleton'").get();
} finally { source.close(); }
if (settings?.provider !== "openai-responses" || !settings.apiKeyCiphertext) throw new Error("Live verification requires a saved Responses configuration.");
const target = new DatabaseSync(databasePath);
const columns = Object.keys(settings);
target.prepare(`INSERT INTO AppSettings (${columns.map((key) => `"${key}"`).join(",")}) VALUES (${columns.map(() => "?").join(",")})`).run(...Object.values(settings));
target.close();
fs.copyFileSync(path.join(sourceRoot, "security.key"), path.join(appRoot, "security.key"));

const buildDir = process.env.SERENDIPITY_LIVE_BUILD_DIR ?? ".next-ai-stream-verification";
if (!/^\.next-ai-live-[a-zA-Z0-9-]+$/.test(buildDir) && buildDir !== ".next-ai-stream-verification") throw new Error("Live verification build directory must be an isolated .next-ai-live-* folder.");
fs.mkdirSync(path.join(buildDir, "cache"), { recursive: true });
fs.writeFileSync(path.join(buildDir, "cache/tsconfig.json"), JSON.stringify({ extends: "../../tsconfig.json",
  include: ["../../next-env.d.ts", "../../app/**/*.ts", "../../app/**/*.tsx", "../../lib/**/*.ts", "../../types/**/*.ts", "../types/**/*.ts"],
  exclude: ["../../node_modules", "../../test-data"] }));
const env = { ...process.env, SERENDIPITY_DATA_DIR: appRoot, DATABASE_URL: databaseUrl,
  SERENDIPITY_BUILD_DIR: buildDir, SERENDIPITY_DESKTOP_BUILD: "1" };
for (const key of ["SERENDIPITY_PUBLIC_ORIGIN", "SERENDIPITY_TRUST_PROXY", "SERENDIPITY_LOCAL_PORT", "NODE_OPTIONS"]) delete env[key];
const report = { provider: settings.provider, model: settings.model, days, root, before, after: null, productionUnchanged: false };
let server, replayServer, browser;
const log = fs.openSync(path.join(root, "server.log"), "a");
async function stop(child) {
  if (!child || child.exitCode !== null) return;
  const ended = new Promise((resolve) => child.once("exit", resolve));
  child.kill(); await ended;
}
async function freePort() {
  const socket = http.createServer();
  await new Promise((resolve) => socket.listen(0, "127.0.0.1", resolve));
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  return port;
}
function publish() { fs.writeFileSync(path.join(root, "report.json"), JSON.stringify(report, null, 2)); }
function timingForStage(stage, apiStages, recordings) {
  const api = apiStages.find((entry) => entry.stage === stage);
  const ai = recordings.filter((entry) => entry.stage === stage);
  return { apiTtfbMs: api?.headersAt == null ? null : api.headersAt - api.startedAt, apiElapsedMs: api?.finishedAt == null ? null : api.finishedAt - api.startedAt,
    aiTtfbMs: ai.map((entry) => entry.ttfbMs), aiFirstTextMs: ai.map((entry) => entry.firstTextMs), aiElapsedMs: ai.map((entry) => entry.elapsedMs) };
}
try {
  console.log(`Isolated live verification: ${root}`);
  console.log("Building the current source in an isolated build directory.");
  const build = spawn(process.execPath, [path.resolve("node_modules/next/dist/bin/next"), "build", "--webpack"], { env, windowsHide: true, stdio: ["ignore", log, log] });
  const buildCode = await new Promise((resolve) => { build.on("exit", resolve); build.on("error", () => resolve(1)); });
  if (buildCode !== 0) throw new Error("Isolated build failed; inspect server.log.");
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, [path.resolve("node_modules/next/dist/bin/next"), "start", "-H", "127.0.0.1", "-p", String(port)],
    { env: { ...env, SERENDIPITY_LOCAL_PORT: String(port), SERENDIPITY_STREAM_VERIFICATION_DIR: recording,
      NODE_OPTIONS: `--import=${pathToFileURL(path.resolve("scripts/verify-ai-streaming-preload.mjs")).href}` }, windowsHide: true, stdio: ["ignore", log, log] });
  let generation;
  for (let attempt = 0; attempt < 90; attempt++) {
    if (server.exitCode !== null) throw new Error("Isolated server exited.");
    try {
      const ready = await fetch(`${origin}/api/trips`);
      if (ready.ok) { generation = ready.headers.get("x-data-generation"); break; }
    } catch { /* The isolated server may still be starting. */ }
    await delay(1000);
  }
  if (!generation) throw new Error("Isolated server did not become ready.");
  async function api(route, method = "GET", body) {
    // Node fetch has its own 300-second headers deadline; an AbortSignal alone
    // cannot extend it. Use an explicit HTTP client budget for this long route.
    return new Promise((resolve, reject) => {
      const request = http.request(`${origin}${route}`, { method,
        headers: { "content-type": "application/json", origin, "x-data-generation": generation }, signal: AbortSignal.timeout(675_000) }, (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("error", reject);
        response.on("end", () => {
          try {
            const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
            if (response.statusCode < 200 || response.statusCode >= 300) throw new Error(`${method} ${route} failed (${response.statusCode}): ${payload.category ?? payload.error}`);
            resolve(payload);
          } catch (error) { reject(error); }
        });
      });
      request.on("error", reject);
      request.end(body ? JSON.stringify(body) : undefined);
    });
  }
  const start = new Date(); start.setDate(start.getDate() + 30);
  const end = new Date(start); end.setDate(end.getDate() + days - 1);
  const snapshot = liveFixture?.snapshot ?? (autoPlanning ? null : { destination: "苏州", startDate: start.toISOString().slice(0, 10), endDate: end.toISOString().slice(0, 10),
    travelerCount: 2, budgetAmountCents: 1200000, budgetScope: "total", pace: "balanced", interests: ["园林", "博物馆", "美食"],
    accommodation: "观前街附近双床房", constraints: ["从上海乘高铁往返，不自驾"], fieldSources: {} });
  if (!liveFixture && snapshot) for (const key of Object.keys(snapshot)) if (key !== "fieldSources") snapshot.fieldSources[key] = "user_confirmed";
  const originalRequest = liveFixture?.originalRequest ?? ("隔离验收：两人从上海去苏州玩" + days + "天，不自驾，均衡节奏，预算12000元，详细说明高铁和市内交通、园林游览、预约、美食和住宿。");
  if (typeof originalRequest !== "string" || !originalRequest.trim()) throw new Error("Live fixture requires originalRequest.");
  async function createConfirmed(snapshotToConfirm = snapshot) {
    if (!snapshotToConfirm) throw new Error("Live confirmation requires a request snapshot.");
    const { trip } = await api("/api/trips", "POST", { originalRequest });
    const draft = await api(`/api/trips/${trip.id}/request`, "PATCH", { expectedRequestRevision: 1, request: snapshotToConfirm });
    const confirmed = await api(`/api/trips/${trip.id}/request/confirm`, "POST", { expectedRequestRevision: draft.request.requestRevision });
    return { id: trip.id, revision: confirmed.request.requestRevision };
  }
  fs.writeFileSync(path.join(root, "fixture.json"), JSON.stringify({ originalRequest, snapshot, autoPlanning }, null, 2));
  const trip = autoPlanning
    ? { id: (await api("/api/trips", "POST", { originalRequest })).trip.id, revision: 1 }
    : await createConfirmed();
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: "msedge" }) });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const apiStages = [];
  const inFlightStages = new Map();
  page.on("request", (request) => {
    const url = new URL(request.url());
    const prefix = `/api/trips/${trip.id}`;
    let stage = null;
    if (request.method() === "POST" && url.pathname === `${prefix}/request/extract`) stage = "request.extract";
    else if (request.method() === "PATCH" && url.pathname === `${prefix}/request`) stage = "request.save";
    else if (request.method() === "POST" && url.pathname === `${prefix}/request/confirm`) stage = "request.confirm";
    else if (request.method() === "POST" && url.pathname === `${prefix}/plans/generate`) stage = "plan.generate";
    if (stage) { const entry = { stage, method: request.method(), pathname: url.pathname, startedAt: Date.now(), headersAt: null, finishedAt: null, status: null }; apiStages.push(entry); inFlightStages.set(request, entry); }
  });
  page.on("response", (response) => { const entry = inFlightStages.get(response.request()); if (entry) { entry.headersAt = Date.now(); entry.status = response.status(); } });
  page.on("requestfinished", (request) => { const entry = inFlightStages.get(request); if (entry) entry.finishedAt = Date.now(); });
  page.on("requestfailed", (request) => { const entry = inFlightStages.get(request); if (entry) entry.finishedAt = Date.now(); });
  await page.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const retryNotice = "AI 需求提取暂时中断，旅行想法已保留。";
  await page.goto(origin + "/trips/" + trip.id + (autoPlanning ? `?planningNotice=${encodeURIComponent(retryNotice)}` : ""), { waitUntil: "domcontentloaded" });
  const header = page.getByTestId("compact-trip-header");
  const generateButton = page.getByRole("button", { name: autoPlanning ? "重新显影 →" : "生成行程", exact: true });
  await generateButton.waitFor({ state: "visible", timeout: 30_000 });
  if (autoPlanning) {
    const headerText = await header.innerText();
    if (!headerText.includes("目的地待补充") || !headerText.includes("日期待安排")) throw new Error("Retry fixture did not render the unextracted destination/date state.");
  }
  console.log("Clicking the actual " + (autoPlanning ? "retry extraction→confirmation→" : "") + days + "-day generation UI in an isolated local app.");
  const extractionResponsePromise = autoPlanning ? page.waitForResponse((response) => response.request().method() === "POST" && response.url().includes("/api/trips/" + trip.id + "/request/extract"), { timeout: 675_000 }) : null;
  const generationResponsePromise = page.waitForResponse((response) => response.request().method() === "POST" && response.status() >= 200 && response.status() < 300 && response.url().includes("/api/trips/" + trip.id + "/plans/generate"), { timeout: 675_000 });
  const startedAt = Date.now();
  await generateButton.click();
  const extractionResponse = extractionResponsePromise ? await extractionResponsePromise : null;
  const generationResponse = await generationResponsePromise;
  const generationPayload = await generationResponse.json();
  if (!generationResponse.ok() || !generationPayload.plan) throw new Error("UI generation failed: " + (generationPayload.category ?? generationPayload.error ?? generationResponse.status()));
  const plan = generationPayload.plan;
  const dates = [...new Set(plan.events.map((event) => event.date))].sort();
  if (dates.length !== days || (!autoPlanning && (dates[0] !== snapshot.startDate || dates[days - 1] !== snapshot.endDate)) || plan.validationResults.errors.length) throw new Error("Live plan failed complete-date or validation checks.");
  fs.writeFileSync(path.join(root, "live-plan.json"), JSON.stringify(plan, null, 2));
  const stored = new DatabaseSync(databasePath, { readOnly: true });
  let requestRow, savedPlanCount;
  try {
    requestRow = stored.prepare("SELECT originalRequest, extractedRequest, confirmedRequest, confirmedRevision, requestRevision FROM TripRequest WHERE tripId=?").get(trip.id);
    savedPlanCount = stored.prepare("SELECT count(*) AS n FROM PlanVersion WHERE tripId=?").get(trip.id).n;
  } finally { stored.close(); }
  if (!requestRow || !requestRow.confirmedRequest || requestRow.confirmedRevision !== requestRow.requestRevision || savedPlanCount < 1 || (autoPlanning && !requestRow.extractedRequest)) throw new Error("The extraction, confirmation, or saved plan did not persist in the isolated database.");
  const extractedSnapshot = requestRow.extractedRequest ? JSON.parse(requestRow.extractedRequest) : null;
  const confirmedSnapshot = JSON.parse(requestRow.confirmedRequest);
  if (autoPlanning) {
    if (liveFixture.expectedDestination && !String(confirmedSnapshot.destination).includes(liveFixture.expectedDestination)) throw new Error("Extracted destination differs from the live fixture expectation.");
    if (liveFixture.expectedTravelerCount && confirmedSnapshot.travelerCount !== liveFixture.expectedTravelerCount) throw new Error("Extracted traveler count differs from the live fixture expectation.");
    if (liveFixture.expectedDates && JSON.stringify(dates) !== JSON.stringify(liveFixture.expectedDates)) throw new Error("Resolved weekend dates differ from the live fixture expectation.");
    const stageOrder = ["request.extract", "request.save", "request.confirm", "plan.generate"].map((stage) => apiStages.findIndex((entry) => entry.stage === stage));
    if (stageOrder.some((index) => index < 0) || stageOrder.some((index, position) => position > 0 && index <= stageOrder[position - 1])) throw new Error("Retry did not run extraction→save→confirmation→generation in order.");
    const extractedPayload = await extractionResponse.json();
    if (!extractedPayload.request?.extractedRequest) throw new Error("The extraction endpoint returned no extracted request.");
  }
  const recordings = fs.readdirSync(recording).filter((file) => file.endsWith(".json")).map((file) => JSON.parse(fs.readFileSync(path.join(recording, file), "utf8"))).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const recordingsByStage = recordings.map((entry) => {
    const at = Date.parse(entry.startedAt);
    const interval = apiStages.find((candidate) => at >= candidate.startedAt && (!candidate.finishedAt || at <= candidate.finishedAt));
    return { ...entry, stage: interval?.stage ?? null };
  });
  const successfulStreams = recordingsByStage.filter((entry) => entry.upstreamStatus >= 200 && entry.upstreamStatus < 300);
  if (!successfulStreams.length || successfulStreams.some((entry) => !entry.streamed || !entry.completed)) throw new Error("A successful live model call did not finish through SSE.");
  Object.assign(report, { live: recordingsByStage, events: plan.events.length, dates, parseable: true, validationErrors: plan.validationResults.errors,
    extractedRequest: extractedSnapshot, confirmedRequest: confirmedSnapshot, savedPlanCount,
    sourceTripId: liveFixture?.sourceTripId ?? null, uiClickedGeneration: true });
  publish();
  console.log(JSON.stringify({ liveComplete: true, events: plan.events.length, calls: recordingsByStage.map(({ stage, upstreamStatus, ttfbMs, firstTextMs, elapsedMs, rawBytes }) => ({ stage, upstreamStatus, ttfbMs, firstTextMs, elapsedMs, rawBytes })) }));

  const dayButtons = page.locator('[data-review="plan-days"] button');
  await dayButtons.first().waitFor({ timeout: 30_000 });
  if (await dayButtons.count() !== days) throw new Error("Browser did not display every day.");
  const firstRenderedContent = await page.locator('[data-review="plan-day-content"]').innerText();
  if (firstRenderedContent.length < 100) throw new Error("First saved itinerary day did not render complete content.");
  report.totalMs = Date.now() - startedAt;
  report.stepTimings = {
    extraction: timingForStage("request.extract", apiStages, recordingsByStage),
    saveDraft: timingForStage("request.save", apiStages, recordingsByStage),
    confirmation: timingForStage("request.confirm", apiStages, recordingsByStage),
    generation: timingForStage("plan.generate", apiStages, recordingsByStage),
    retryToRenderedPlanMs: report.totalMs,
  };
  const dayContent = [];
  for (let day = 0; day < days; day += 1) {
    await dayButtons.nth(day).click();
    const text = await page.locator('[data-review="plan-day-content"]').innerText();
    if (text.length < 100) throw new Error("Day " + (day + 1) + " rendered incomplete itinerary content.");
    dayContent.push({ day: day + 1, characters: text.length });
  }
  await page.reload({ waitUntil: "domcontentloaded" });
  await dayButtons.nth(days - 1).waitFor();
  if (await dayButtons.nth(days - 1).getAttribute("aria-pressed") !== "true") throw new Error("Saved itinerary did not survive reload.");
  const screenshotPath = path.join(root, autoPlanning ? "shenzhen-changsha-weekend-1440x900.png" : "hangzhou-three-day-plan-1440x900.png");
  await page.screenshot({ path: screenshotPath, fullPage: false });
  const viewport = await page.evaluate(() => ({ width: globalThis.innerWidth, height: globalThis.innerHeight, deviceScaleFactor: globalThis.devicePixelRatio }));
  if (viewport.width !== 1440 || viewport.height !== 900 || viewport.deviceScaleFactor !== 1) throw new Error("Browser viewport differs from the requested 1440×900 screenshot.");
  report.browser = { dayCount: days, visited: dayContent, lastDaySelectedAfterReload: true, verifiedThroughUi: true,
    screenshot: path.basename(screenshotPath), screenshotViewport: { width: viewport.width, height: viewport.height } };
  await browser.close();
  browser = null;
  await delay(500);

  // Replay the same completed SSE through an independent empty trip over the real route.
  let replayCalls = 0;
  replayServer = http.createServer(async (request, response) => {
    for await (const chunk of request) void chunk;
    const entry = recordings[Math.min(replayCalls++, recordings.length - 1)];
    response.writeHead(200, { "content-type": "text/event-stream" });
    const raw = fs.readFileSync(path.join(recording, "transport-" + entry.id + ".sse"));
    for (let offset = 0; offset < raw.length; offset += 137) response.write(raw.subarray(offset, offset + 137));
    response.end();
  });
  await new Promise((resolve) => replayServer.listen(0, "127.0.0.1", resolve));
  const replayDb = new DatabaseSync(databasePath);
  replayDb.exec("PRAGMA busy_timeout=15000");
  replayDb.prepare("UPDATE AppSettings SET baseUrl=? WHERE id='singleton'").run("http://127.0.0.1:" + replayServer.address().port + "/v1");
  replayDb.close();
  const replayTrip = await createConfirmed(plan.requestSnapshot ?? snapshot);
  const replay = await api("/api/trips/" + replayTrip.id + "/plans/generate", "POST", { expectedRequestRevision: replayTrip.revision, expectedPlanVersion: null, expectedEditRevision: 0 });
  if (JSON.stringify(replay.plan.events) !== JSON.stringify(plan.events)) throw new Error("Recorded SSE replay changed the saved itinerary.");
  report.replay = { calls: replayCalls, identicalEvents: true, validationErrors: replay.plan.validationResults.errors };
} catch (error) {
  report.error = error instanceof Error ? error.message : "Live verification failed";
  process.exitCode = 1;
} finally {
  await browser?.close();
  await stop(server);
  if (replayServer) { replayServer.closeAllConnections(); await new Promise((resolve) => replayServer.close(resolve)); }
  fs.closeSync(log);
  // Retain synthetic itinerary and timing evidence, remove copied credentials.
  const cleanup = new DatabaseSync(databasePath);
  cleanup.prepare("DELETE FROM AppSettings").run(); cleanup.exec("VACUUM"); cleanup.close();
  fs.rmSync(path.join(appRoot, "security.key"), { force: true });
  report.after = sourceState();
  report.transport = fs.readdirSync(recording).filter((file) => file.endsWith(".json")).map((file) => JSON.parse(fs.readFileSync(path.join(recording, file), "utf8"))).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  report.productionUnchanged = JSON.stringify(before) === JSON.stringify(report.after);
  if (!report.productionUnchanged) process.exitCode = 1;
  publish();
  console.log(JSON.stringify({ report: path.join(root, "report.json"), productionUnchanged: report.productionUnchanged, error: report.error ?? null }));
}
