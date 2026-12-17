import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildCleanupPlan, cleanWorkspace } from "./clean-workspace.mjs";

function createWorkspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "serendipity-clean-test-"));
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "serendipity" }));
  fs.mkdirSync(path.join(root, "test-data", "phase16-samples"), { recursive: true });
  fs.writeFileSync(path.join(root, "test-data", "phase16-samples", "fixture.bin"), "protected sample");
  fs.mkdirSync(path.join(root, "test-data", "old-run", "nested"), { recursive: true });
  fs.writeFileSync(path.join(root, "test-data", "old-run", "nested", "result.json"), "{}");
  fs.mkdirSync(path.join(root, ".next-phase5", "cache"), { recursive: true });
  fs.writeFileSync(path.join(root, ".next-phase5", "cache", "data"), "cache");
  fs.mkdirSync(path.join(root, "output", "batch"), { recursive: true });
  fs.mkdirSync(path.join(root, "test-results", "browser"), { recursive: true });
  fs.mkdirSync(path.join(root, "playwright-report"), { recursive: true });
  fs.writeFileSync(path.join(root, "tsconfig.tsbuildinfo"), "cache");
  fs.writeFileSync(path.join(root, ".env.production.local"), "keep private");
  fs.mkdirSync(path.join(root, "Serendipity 日常使用", ".next-auto-protected"), { recursive: true });
  fs.writeFileSync(path.join(root, "Serendipity 日常使用", "启动旅行助手.lnk"), "shortcut");
  fs.writeFileSync(path.join(root, "Serendipity 日常使用", "使用说明.txt"), "keep notes");
  return root;
}

function removeFixture(root) {
  if (fs.existsSync(root)) fs.rmSync(root, { recursive: true, force: true });
}

test("dry run lists cleanup targets and preserves protected paths", (t) => {
  const root = createWorkspace();
  t.after(() => removeFixture(root));

  const expected = [
    ".next-phase5",
    "output",
    "playwright-report",
    path.join("test-data", "old-run"),
    "test-results",
    "tsconfig.tsbuildinfo",
  ].sort();
  const plan = buildCleanupPlan(root).map((entry) => path.relative(root, entry));
  assert.deepEqual(plan, expected);

  const result = cleanWorkspace({ rootPath: root, dryRun: true });
  assert.equal(result.dryRun, true);
  assert.equal(fs.existsSync(path.join(root, ".next-phase5")), true);
  assert.equal(fs.readFileSync(path.join(root, ".env.production.local"), "utf8"), "keep private");
  assert.equal(fs.readFileSync(path.join(root, "Serendipity 日常使用", "启动旅行助手.lnk"), "utf8"), "shortcut");
  assert.equal(fs.readFileSync(path.join(root, "Serendipity 日常使用", "使用说明.txt"), "utf8"), "keep notes");
  assert.equal(fs.existsSync(path.join(root, "Serendipity 日常使用", ".next-auto-protected")), true);
});

test("cleanup removes approved outputs and keeps every phase16 sample", (t) => {
  const root = createWorkspace();
  t.after(() => removeFixture(root));

  const samplePath = path.join(root, "test-data", "phase16-samples", "fixture.bin");
  const before = fs.readFileSync(samplePath);
  const result = cleanWorkspace({ rootPath: root });

  assert.equal(result.dryRun, false);
  for (const relative of [".next-phase5", "output", "playwright-report", "test-data/old-run", "test-results", "tsconfig.tsbuildinfo"]) {
    assert.equal(fs.existsSync(path.join(root, relative)), false, `${relative} should be removed`);
  }
  assert.deepEqual(fs.readFileSync(samplePath), before);
  assert.equal(fs.existsSync(path.join(root, ".env.production.local")), true);
  assert.equal(fs.existsSync(path.join(root, "Serendipity 日常使用", "启动旅行助手.lnk")), true);
  assert.equal(fs.existsSync(path.join(root, "Serendipity 日常使用", "使用说明.txt")), true);
  assert.equal(fs.existsSync(path.join(root, "Serendipity 日常使用", ".next-auto-protected")), true);
});

test("removes a test-data junction without touching its target", (t) => {
  const root = createWorkspace();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "serendipity-clean-target-"));
  t.after(() => {
    removeFixture(root);
    removeFixture(outside);
  });

  const sentinel = path.join(outside, "must-survive.txt");
  fs.writeFileSync(sentinel, "outside target survives");
  const junction = path.join(root, "test-data", "old-run", "node_modules");
  try {
    fs.symlinkSync(outside, junction, "junction");
  } catch (error) {
    t.skip(`Windows junction creation is unavailable: ${error.message}`);
    return;
  }

  cleanWorkspace({ rootPath: root });
  assert.equal(fs.existsSync(junction), false);
  assert.equal(fs.readFileSync(sentinel, "utf8"), "outside target survives");
});
