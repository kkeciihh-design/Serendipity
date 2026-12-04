import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { verifiedGoldenRoot, assertTestDataPath } from "./test-data-safety.mjs";
import { createGoldenDatabase } from "./golden-database.mjs";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
if (!args.length || args.some((arg) => !/^tests[\\/].+\.test\.ts$/.test(arg) || !fs.existsSync(path.resolve(projectRoot, arg)))) {
  throw new Error("Supply only explicit test files: node scripts/run-golden.mjs tests/example.test.ts. No full-suite, build, or shell arguments are accepted.");
}
for (const file of args) {
  const selected = path.resolve(projectRoot, file);
  const relative = path.relative(path.join(projectRoot, "tests"), selected);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) || path.relative(selected, fs.realpathSync(selected)) !== "") {
    throw new Error("Golden test selections must remain in the repository tests directory without links.");
  }
  if (/node_modules[\\/]prisma|prisma[^\n]*migrate/.test(fs.readFileSync(selected, "utf8"))) {
    throw new Error(`Migrate ${file} to tests/helpers/test-database before running it: direct Prisma CLI may load inherited .env configuration.`);
  }
}
const tempBase = fs.realpathSync(os.tmpdir());
const root = fs.mkdtempSync(path.join(tempBase, "serendipity-golden-"));
const token = randomUUID();
fs.writeFileSync(path.join(root, ".golden-root.json"), JSON.stringify({ root, token, projectRoot }));
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/SERENDIPITY|DATABASE_URL|API.?KEY|SECRET|TOKEN|PASSWORD|PROXY|OPENAI|ANTHROPIC|AMAP|LLM|WEATHER|NODE_OPTIONS/i.test(key)) delete env[key];
}
Object.assign(env, {
  SERENDIPITY_GOLDEN_ROOT: root, SERENDIPITY_GOLDEN_TOKEN: token, SERENDIPITY_GOLDEN_TEMP_BASE: tempBase,
  SERENDIPITY_DATA_DIR: path.join(root, "app"),
  SERENDIPITY_GOLDEN_REPORT_DIR: path.join(root, "reports"),
  SERENDIPITY_GOLDEN_ARTIFACT_DIR: path.join(root, "artifacts"),
  SERENDIPITY_GOLDEN_BROWSER_DIR: path.join(root, "browser"),
  XDG_CACHE_HOME: path.join(root, "cache"), npm_config_cache: path.join(root, "cache", "npm"),
  LOCALAPPDATA: path.join(root, "cache"), XDG_DATA_HOME: path.join(root, "cache"),
  TEMP: path.join(root, "tmp"), TMP: path.join(root, "tmp"),
  PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1", NODE_ENV: "test",
  NODE_OPTIONS: `--import=${pathToFileURL(path.join(projectRoot, "scripts", "golden-network-guard.mjs")).href}`,
});
for (const name of ["app", "reports", "artifacts", "browser", "cache", "tmp"]) fs.mkdirSync(path.join(root, name));
Object.assign(process.env, {
  SERENDIPITY_GOLDEN_ROOT: root, SERENDIPITY_GOLDEN_TOKEN: token, SERENDIPITY_GOLDEN_TEMP_BASE: tempBase,
});
verifiedGoldenRoot();
env.DATABASE_URL = createGoldenDatabase(path.join(root, "app", "data", "serendipity.db"), projectRoot);
const startedAt = new Date().toISOString();
const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: projectRoot, encoding: "utf8", windowsHide: true }).stdout.trim();
const fixtures = args.map((file) => ({ file, sha256: createHash("sha256").update(fs.readFileSync(path.join(projectRoot, file))).digest("hex") }));
const scenarioRoot = path.join(projectRoot, "tests", "golden", "scenarios");
const scenarios = fs.existsSync(scenarioRoot) ? fs.readdirSync(scenarioRoot).filter((file) => file.endsWith(".json")).map((file) => ({ file: `tests/golden/scenarios/${file}`, sha256: createHash("sha256").update(fs.readFileSync(path.join(scenarioRoot, file))).digest("hex") })) : [];
const diff = spawnSync("git", ["diff", "--binary"], { cwd: projectRoot, encoding: "buffer", windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
const workingDiffSha256 = diff.status === 0 ? createHash("sha256").update(diff.stdout).digest("hex") : null;
const manifest = { root, head, workingDiffSha256, startedAt, command: ["node", "scripts/run-golden.mjs", ...args], fixtures, scenarios, source: "synthetic fixtures; external network blocked", paths: { database: env.DATABASE_URL, data: env.SERENDIPITY_DATA_DIR, cache: env.XDG_CACHE_HOME, artifacts: env.SERENDIPITY_GOLDEN_ARTIFACT_DIR, browser: env.SERENDIPITY_GOLDEN_BROWSER_DIR, reports: env.SERENDIPITY_GOLDEN_REPORT_DIR }, exitCode: null };
fs.writeFileSync(path.join(root, "reports", "run.json"), JSON.stringify(manifest, null, 2));
console.log(`Golden isolation root: ${root}`);
const log = fs.createWriteStream(path.join(root, "reports", "console.log"));
// The complete unit suite includes real local OCR and its network-denial
// control. Recreate anonymous samples inside this run, never reuse user data.
const ocrFiles = args.map((file) => file.replaceAll("\\", "/"));
if (ocrFiles.some((file) => /^tests\/ticket-ocr-(real|offline)\.test\.ts$/.test(file))) {
  const samples = spawnSync(process.execPath, [path.join(projectRoot, "scripts/create-phase16-samples.mjs")], {
    cwd: projectRoot, env, encoding: "utf8", windowsHide: true, timeout: 60_000,
  });
  for (const output of [samples.stdout, samples.stderr]) if (output) { process.stdout.write(output); log.write(output); }
  if (samples.status !== 0) throw new Error("Could not create isolated anonymous OCR samples.");
  env.SERENDIPITY_VERIFY_OCR = "1";
  env.SERENDIPITY_VERIFY_OCR_OFFLINE = "1";
  env.SERENDIPITY_OCR_NETWORK_LOG = path.join(root, "reports", "ocr-network.jsonl");
}
const child = spawn(process.execPath, [path.join(projectRoot, "node_modules", "vitest", "vitest.mjs"), "run", "--configLoader", "runner", "--config", path.join(projectRoot, "vitest.golden.config.mts"), ...args], { cwd: projectRoot, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
for (const [stream, output] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) stream.on("data", (chunk) => { output.write(chunk); log.write(chunk); });
const exitCode = await new Promise((resolve) => { child.on("error", (error) => { console.error(error.message); resolve(1); }); child.on("exit", (code) => resolve(code ?? 1)); });
log.end();
function files(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = assertTestDataPath(path.join(directory, entry.name));
    if (entry.isDirectory()) return files(target);
    return [path.relative(root, target)];
  });
}
fs.writeFileSync(path.join(root, "reports", "run.json"), JSON.stringify({ ...manifest, exitCode, finishedAt: new Date().toISOString(), writtenFiles: files(root), observationLimit: "This is an inventory of the allocated root, not a full-system filesystem trace." }, null, 2));
console.log(`Golden report: ${path.join(root, "reports", "run.json")}`);
process.exitCode = exitCode;
