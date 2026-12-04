import { PrismaClient } from "@prisma/client";
import path from "node:path";
import { assertTestDataPath, verifiedGoldenRoot } from "../../scripts/test-data-safety.mjs";

const goldenRoot = verifiedGoldenRoot();
const directory = assertTestDataPath(goldenRoot
  ? process.env.SERENDIPITY_DATA_DIR ?? path.join(goldenRoot, "app")
  : path.resolve(process.env.SERENDIPITY_DATA_DIR ?? "test-data/e2e"));
process.env.SERENDIPITY_DATA_DIR = directory;

// One client per Playwright worker. Suite cleanup must delete its own records;
// the worker fixture owns the native engine's connection and final teardown.
export const database = new PrismaClient({ datasources: { db: { url: `file:${path.join(directory, "data/serendipity.db").replaceAll("\\", "/")}` } } });
