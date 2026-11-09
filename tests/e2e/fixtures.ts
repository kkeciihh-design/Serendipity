import { test as base, expect } from "@playwright/test";
import { database } from "./database";

// Controlled API setup requests declare their origin explicitly. Browser
// requests keep the browser's own Origin/Fetch Metadata (no global bypass).
export const test = base.extend<object, { _databaseLifetime: void }>({
  // Reuse the native engine across files. Recreating it after a suite's
  // disconnect can terminate Windows workers on their next database write.
  // Playwright parses this argument to resolve fixture dependencies.
  // eslint-disable-next-line no-empty-pattern
  _databaseLifetime: [async ({}, use) => {
    await database.$connect();
    try { await use(); }
    finally {
      const shared = globalThis as typeof globalThis & { serendipitySettingsPrisma?: typeof database };
      try { await shared.serendipitySettingsPrisma?.$disconnect(); }
      finally { await database.$disconnect(); }
    }
  }, { scope: "worker", auto: true }],
  page: async ({ page }, use) => {
    const state = await (await page.request.get("/api/data-management/status")).json();
    await page.context().setExtraHTTPHeaders({ "x-data-generation": state.dataGeneration });
    await use(page);
  },
  request: async ({ playwright, baseURL }, use) => {
    const probe = await playwright.request.newContext({ baseURL });
    const state = await (await probe.get("/api/data-management/status")).json();
    await probe.dispose();
    const request = await playwright.request.newContext({
      baseURL, extraHTTPHeaders: { Origin: baseURL!, "x-data-generation": state.dataGeneration },
    });
    await use(request);
    await request.dispose();
  },
});
export { expect };
