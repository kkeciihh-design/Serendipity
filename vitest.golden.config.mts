import path from "node:path";
import { defineConfig } from "vitest/config";
import { verifiedGoldenRoot } from "./scripts/test-data-safety.mjs";

const root = verifiedGoldenRoot();
if (!root) throw new Error("Run targeted golden tests through scripts/run-golden.mjs.");
export default defineConfig({
  resolve: { alias: { "@": path.resolve(".") } },
  cacheDir: path.join(root, "cache", "vite"),
  test: {
    maxWorkers: 1,
    include: ["tests/**/*.test.ts"],
    exclude: ["tests/e2e/**", "node_modules/**"],
    setupFiles: [path.resolve("tests/golden/helpers/setup.ts")],
    reporters: ["default", "json"],
    outputFile: path.join(root, "reports", "vitest.json"),
  },
});
