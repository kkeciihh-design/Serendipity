import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { assertTestDataPath, verifiedGoldenRoot } from "./test-data-safety.mjs";

// Apply checked-in SQL to a newly allocated empty DB. No Prisma CLI, .env
// loading, downloads, application startup, restore, or user-database migration.
export function createGoldenDatabase(databasePath, projectRoot = process.cwd()) {
  const target = assertTestDataPath(databasePath);
  if (fs.existsSync(target)) throw new Error("Golden migrations require a new database.");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const database = new DatabaseSync(target);
  try {
    const migrations = path.resolve(projectRoot, "prisma", "migrations");
    for (const name of fs.readdirSync(migrations).sort()) {
      const sql = path.join(migrations, name, "migration.sql");
      if (fs.existsSync(sql)) database.exec(fs.readFileSync(sql, "utf8"));
    }
  } finally { database.close(); }
  const goldenRoot = verifiedGoldenRoot();
  if (goldenRoot) fs.appendFileSync(assertTestDataPath(path.join(goldenRoot, "reports", "databases.jsonl")), `${JSON.stringify({ databasePath: target, migrationSource: path.resolve(projectRoot, "prisma", "migrations"), createdAt: new Date().toISOString() })}\n`);
  return `file:${target.replaceAll("\\", "/")}`;
}
