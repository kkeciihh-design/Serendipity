// Offline browser acceptance for generation/recovery. All data and logs belong
// to a fresh synthetic store; the desktop instance is never started or touched.
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import process from "node:process";
import console from "node:console";
import { setTimeout } from "node:timers";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createGoldenDatabase } from "../scripts/golden-database.mjs";
import { assertTestDataPath } from "../scripts/test-data-safety.mjs";

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
fs.mkdirSync(path.join(project, "test-data"), { recursive: true });
const root = fs.mkdtempSync(assertTestDataPath(path.join(project, "test-data", "planning-recovery-")));
const data = path.join(root, "app");
const build = ".next-planning-recovery";
const env = { ...process.env };
for (const key of Object.keys(env)) if (/SERENDIPITY|DATABASE_URL|API.?KEY|SECRET|TOKEN|PASSWORD|PROXY|OPENAI|ANTHROPIC|AMAP|LLM|WEATHER|NODE_OPTIONS/i.test(key)) delete env[key];
Object.assign(env, {
  SERENDIPITY_DATA_DIR: data, DATABASE_URL: createGoldenDatabase(path.join(data, "data", "serendipity.db")),
  SERENDIPITY_BUILD_DIR: build, SERENDIPITY_DESKTOP_BUILD: "1", NEXT_TELEMETRY_DISABLED: "1",
  NODE_OPTIONS: `--import=${pathToFileURL(path.join(project, "scripts/golden-network-guard.mjs")).href}`,
});
const fontMock = path.join(root, "fonts.cjs");
fs.writeFileSync(fontMock, `module.exports = { "https://fonts.googleapis.com/css2?family=Noto+Serif+SC:wght@600&display=swap": "@font-face { font-family: 'Noto Serif SC'; font-style: normal; font-weight: 600; src: local('SimSun'); }" };`);
env.NEXT_FONT_GOOGLE_MOCKED_RESPONSES = fontMock;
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
if (!process.argv.includes("--skip-build")) await run([path.join(project, "node_modules/next/dist/bin/next"), "build", "--webpack"], "build");
else if (!fs.existsSync(path.join(project, build, "BUILD_ID"))) throw new Error("Build the isolated application first.");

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
  fs.writeFileSync(config, `export default ${JSON.stringify({ testDir: path.join(project, "tests/e2e"), testMatch: "auto-planning.spec.ts", timeout: 60000, workers: 1,
    reporter: [["list"]], outputDir: path.join(root, "browser"), use: { baseURL: origin, channel: "msedge", timezoneId: "Asia/Shanghai", screenshot: "only-on-failure", trace: "retain-on-failure" } })};`);
  await run([path.join(project, "node_modules/@playwright/test/cli.js"), "test", "--config", config], "browser");
  fs.writeFileSync(path.join(root, "verification.json"), JSON.stringify({ status: "passed", root, build, origin, syntheticOnly: true }, null, 2));
  console.log(`Planning recovery acceptance passed: ${root}`);
} finally {
  if (process.platform === "win32" && server.pid) spawnSync("taskkill", ["/pid", String(server.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" });
  else server.kill();
  await new Promise(resolve => server.exitCode !== null ? resolve() : server.once("exit", resolve));
  fs.closeSync(serverLog);
}
