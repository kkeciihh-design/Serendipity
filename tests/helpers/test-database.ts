import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { assertTestDataPath, assertTestDataTree, isolatedTestRoot, verifiedGoldenRoot } from "../../scripts/test-data-safety.mjs";
import { createGoldenDatabase } from "../../scripts/golden-database.mjs";

export function isolatedDatabase(name: string) {
  const root = isolatedTestRoot();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9-]*$/.test(name)) throw new Error("Invalid isolated database name.");
  assertTestDataPath(path.join(root, `${name}-`));
  fs.mkdirSync(root, { recursive: true });
  const directory = fs.mkdtempSync(path.join(root, `${name}-`));
  fs.mkdirSync(path.join(directory, "data"));
  const databaseUrl = `file:${path.join(directory, "data", "serendipity.db").replaceAll("\\", "/")}`;
  process.env.SERENDIPITY_DATA_DIR = directory;
  if (verifiedGoldenRoot()) {
    createGoldenDatabase(path.join(directory, "data", "serendipity.db"));
  } else {
    const result = spawnSync(process.execPath, [
    path.resolve("node_modules/prisma/build/index.js"), "migrate", "deploy",
  ], { env: { ...process.env, DATABASE_URL: databaseUrl, RUST_LOG: "info" }, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`Isolated migrations failed: ${result.stderr}`);
  }
  process.env.DATABASE_URL = databaseUrl;
  return { directory, databaseUrl, cleanup() {
    assertTestDataTree(directory);
    fs.rmSync(directory, { recursive: true, force: true });
  } };
}
