import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(".") } },
  test: {
    // Database/OCR suites and real-clock deadline tests compete for CPU and
    // disk on desktop machines. Bound concurrency instead of relaxing timeouts.
    maxWorkers: 1,
    include: ["tests/**/*.test.ts"],
    // Golden infrastructure/browser checks require its allocation receipt and
    // are run explicitly through run-golden.mjs, never an unguarded suite glob.
    exclude: ["tests/e2e/**", "tests/golden/**", "node_modules/**"],
  },
});
