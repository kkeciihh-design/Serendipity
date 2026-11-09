import { spawn } from "node:child_process";
import path from "node:path";
import { assertSafeTestWorkspace } from "./verification-safety.mjs";

// Explicit suites use the externally allocated runner. Keep the historical
// no-argument entry point intact; M1 never invokes that full-suite path.
const selectedFiles = process.argv.slice(2);
if (selectedFiles.length && selectedFiles.every((value) => /^tests[\\/].+\.test\.ts$/.test(value))) {
  const selected = spawn(process.execPath, [path.resolve("scripts/run-golden.mjs"), ...selectedFiles], { stdio: "inherit", windowsHide: true });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => selected.kill(signal));
  const result = await new Promise((resolve) => { selected.on("error", () => resolve(1)); selected.on("exit", (code) => resolve(code ?? 1)); });
  process.exit(result);
}

assertSafeTestWorkspace();
// Every current database suite selects its own guarded test directory. Drop
// inherited application configuration so an accidental import cannot use it.
const env = { ...process.env };
env.SERENDIPITY_DATA_DIR = path.resolve("test-data", "unconfigured-test-store");
env.DATABASE_URL = `file:${path.resolve("test-data", "unconfigured-test-store", "data", "serendipity.db").replaceAll("\\", "/")}`;
delete env.SERENDIPITY_PUBLIC_ORIGIN;
delete env.SERENDIPITY_TRUST_PROXY;
delete env.SERENDIPITY_LOCAL_PORT;
let child;
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child?.kill(signal));
async function run(args) {
  return new Promise((resolve) => {
    child = spawn(process.execPath, args, { env, stdio: "inherit", windowsHide: true });
    child.on("error", (error) => { console.error(error.message); resolve(1); });
    child.on("exit", (code) => resolve(code ?? 1));
  });
}
process.exitCode = await run([path.resolve("node_modules/vitest/vitest.mjs"), "run", ...process.argv.slice(2)]);
if (process.exitCode === 0) {
  process.exitCode = await run(["--test", path.resolve("scripts/export-review-core.test.mjs")]);
}
