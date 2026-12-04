import fs from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Golden runs already use one worker. Preserve the offline OCR wrapper's
// explicit spelling without reopening the old, unguarded Vitest fallback.
const selectedFiles = process.argv.slice(2).filter((arg) => arg !== "--maxWorkers=1");
function unitFiles(directory = "tests") {
  return fs.readdirSync(path.join(projectRoot, directory), { withFileTypes: true }).flatMap((entry) => {
    const file = `${directory}/${entry.name}`;
    if (entry.isDirectory()) return ["tests/e2e", "tests/golden"].includes(file) ? [] : unitFiles(file);
    return entry.isFile() && entry.name.endsWith(".test.ts") ? [file] : [];
  }).sort();
}

// Both entry points allocate a receipt-verified temporary root, artifact/cache
// directories, and the same filesystem/network guards. Golden-only suites
// retain their explicit opt-in entry point.
const files = selectedFiles.length ? selectedFiles : unitFiles();
let child;
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child?.kill(signal));
async function run(args) {
  return new Promise((resolve) => {
    child = spawn(process.execPath, args, { cwd: projectRoot, stdio: "inherit", windowsHide: true });
    child.on("error", (error) => { console.error(error.message); resolve(1); });
    child.on("exit", (code) => resolve(code ?? 1));
  });
}
process.exitCode = await run([path.join(projectRoot, "scripts/run-golden.mjs"), ...files]);
if (process.exitCode === 0 && !selectedFiles.length) {
  process.exitCode = await run(["--test", path.join(projectRoot, "scripts/export-review-core.test.mjs")]);
}
