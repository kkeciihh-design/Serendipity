import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// The runner creates fresh anonymous samples and reports/ocr-network.jsonl;
// the suite loads the deny-all guard in the service and real OCR descendants.
const checked = spawnSync(process.execPath, [path.join(projectRoot, "scripts/run-golden.mjs"), "tests/ticket-ocr-offline.test.ts"], {
  cwd: projectRoot, stdio: "inherit", windowsHide: true,
});
process.exit(checked.status ?? 1);
