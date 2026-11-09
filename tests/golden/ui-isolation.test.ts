import http from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { PrismaClient } from "@prisma/client";
import { chromium, type BrowserContext, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { isolatedDatabase } from "../helpers/test-database";
import { guardGoldenBrowserWrites } from "./helpers/ui";

describe("M1-18 actual browser write gate against synthetic local server", () => {
  let first: ReturnType<typeof isolatedDatabase>;
  let second: ReturnType<typeof isolatedDatabase>;
  let firstClient: PrismaClient;
  let secondClient: PrismaClient;
  let active: PrismaClient;
  let server: http.Server;
  let base: string;
  let context: BrowserContext;
  let page: Page;
  let guard: Awaited<ReturnType<typeof guardGoldenBrowserWrites>>;
  let writes = 0;
  let wrongMarker = false;

  beforeAll(async () => {
    first = isolatedDatabase("golden-browser-a");
    second = isolatedDatabase("golden-browser-b");
    firstClient = new PrismaClient({ datasources: { db: { url: first.databaseUrl } } });
    secondClient = new PrismaClient({ datasources: { db: { url: second.databaseUrl } } });
    server = http.createServer(async (request, response) => {
      if (request.url?.startsWith("/api/trips/")) {
        const trip = await active.trip.findUnique({ where: { id: request.url.split("/").at(-1)! } });
        response.writeHead(trip ? 200 : 404, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ trip: wrongMarker && trip ? { ...trip, originalRequest: "incorrect synthetic marker" } : trip }));
      } else if (request.method === "POST") {
        writes++;
        response.end("saved");
      } else {
        response.setHeader("Content-Type", "text/html; charset=utf-8");
        response.end('<button id="save" onclick="fetch(\'/mutation\',{method:\'POST\'}).then(()=>document.getElementById(\'status\').textContent=\'saved\').catch(()=>document.getElementById(\'status\').textContent=\'blocked\')">Save synthetic fixture</button><p id="status">idle</p>');
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    context = await chromium.launchPersistentContext(path.join(process.env.SERENDIPITY_GOLDEN_BROWSER_DIR!, "marker-test"), { headless: true, serviceWorkers: "block" });
  }, 30_000);

  beforeEach(async () => {
    writes = 0; wrongMarker = false; active = firstClient;
    page = await context.newPage();
    guard = await guardGoldenBrowserWrites(context, base, first.directory);
    await page.goto(base);
  });
  afterEach(async () => {
    await guard.dispose();
    await page.close();
    expect(await firstClient.trip.count()).toBe(0);
    expect(await secondClient.trip.count()).toBe(0);
  });
  afterAll(async () => {
    await context?.close();
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    await Promise.all([firstClient?.$disconnect(), secondClient?.$disconnect()]);
    first?.cleanup(); second?.cleanup();
  });

  async function click(expected: string) {
    await page.locator("#status").evaluate((element) => { element.textContent = "idle"; });
    await page.locator("#save").click();
    await page.waitForFunction((value) => document.getElementById("status")?.textContent === value, expected);
  }
  it("allows a browser mutation only after the matching fresh marker", async () => {
    await click("saved");
    expect(writes).toBe(1);
    guard.assertNoRejectedWrites();
  });
  it("blocks a browser mutation with the wrong original-request marker", async () => {
    wrongMarker = true;
    await click("blocked");
    expect(writes).toBe(0);
    expect(() => guard.assertNoRejectedWrites()).toThrow("do not match");
  });
  it("blocks the next click after the same URL restarts against another database", async () => {
    await click("saved");
    expect(writes).toBe(1);
    const port = (server.address() as AddressInfo).port;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    active = secondClient;
    await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
    await click("blocked");
    expect(writes).toBe(1);
    expect(() => guard.assertNoRejectedWrites()).toThrow("does not expose");
  });
});
