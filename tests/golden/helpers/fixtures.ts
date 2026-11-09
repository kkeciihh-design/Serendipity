import { test as base, expect } from "@playwright/test";
import { withVerifiedIsolatedServer } from "../../../scripts/verify-isolated-server.mjs";
import { guardGoldenBrowserWrites } from "./ui";

// Deliberately separate from the historical fixed test-data/e2e fixture.
// This fixture never starts/builds an app: caller supplies an isolated server.
export const test = base.extend({
  page: async ({ page, baseURL }, use) => {
    const directory = process.env.SERENDIPITY_DATA_DIR;
    if (!baseURL || !directory) throw new Error("Golden UI needs an explicit baseURL and allocated data directory.");
    await withVerifiedIsolatedServer(baseURL, directory, () => undefined);
    const guard = await guardGoldenBrowserWrites(page.context(), baseURL, directory);
    try { await use(page); guard.assertNoRejectedWrites(); }
    finally { await guard.dispose(); }
  },
});
export { expect };
