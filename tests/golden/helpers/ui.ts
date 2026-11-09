import type { BrowserContext, Route } from "@playwright/test";
import { assertTestDataPath, verifiedGoldenRoot } from "../../../scripts/test-data-safety.mjs";
import { withVerifiedIsolatedServer } from "../../../scripts/verify-isolated-server.mjs";

// Golden browser scenarios must install this before navigation. Every mutating
// browser request gets a fresh same-DB handshake, including after a restart.
export async function guardGoldenBrowserWrites(context: BrowserContext, base: string, dataDirectory: string) {
  if (!verifiedGoldenRoot()) throw new Error("Golden UI requires the runner allocation receipt.");
  assertTestDataPath(dataDirectory);
  const failures: string[] = [];
  const handler = async (route: Route) => {
    const request = route.request();
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) {
      try {
        if (new URL(request.url()).origin !== base) throw new Error("UI write escaped the verified origin.");
        await withVerifiedIsolatedServer(base, dataDirectory, () => route.continue());
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error));
        await route.abort("blockedbyclient");
      }
      return;
    }
    const host = new URL(request.url()).hostname;
    if (!["127.0.0.1", "localhost", "[::1]"].includes(host)) {
      await route.abort("blockedbyclient");
      return;
    }
    await route.continue();
  };
  await context.route("**/*", handler);
  return {
    assertNoRejectedWrites() { if (failures.length) throw new Error(failures.join("\n")); },
    async dispose() { await context.unroute("**/*", handler); },
  };
}
