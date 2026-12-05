import fs from "node:fs";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { closeAllPrismaClients, closePrismaClients, getPrismaClient } from "../lib/prisma";
import { isolatedDatabase } from "./helpers/test-database";

const databases: ReturnType<typeof isolatedDatabase>[] = [];
function database() { const db = isolatedDatabase("prisma-lifecycle"); databases.push(db); return db; }
afterEach(async () => {
  vi.restoreAllMocks();
  await closeAllPrismaClients();
  for (const db of databases.splice(0)) db.cleanup();
});

it("reuses one client for the resolved URL across callers and module resets", async () => {
  database();
  const [first, second] = await Promise.all([getPrismaClient(), getPrismaClient()]);
  expect(second).toBe(first);
  await first.$queryRaw`SELECT 1`;
  vi.resetModules();
  const reloaded = await import("../lib/prisma");
  expect(await reloaded.getPrismaClient()).toBe(first);
});

it("awaits old disconnect on a directory switch and reads only the new database", async () => {
  const previous = database();
  const first = await getPrismaClient();
  await first.trip.create({ data: { title: "隔离样本", originalRequest: "first database only" } });
  const disconnect = vi.spyOn(first, "$disconnect");
  const next = database();
  const second = await getPrismaClient();
  expect(second).not.toBe(first);
  expect(disconnect).toHaveBeenCalledTimes(1);
  expect(await second.trip.count()).toBe(0);
  fs.unlinkSync(path.join(previous.directory, "data/serendipity.db"));
  await closePrismaClients(previous.databaseUrl);
  expect(await getPrismaClient()).toBe(second);
  expect(process.env.DATABASE_URL).toBe(next.databaseUrl);
});

it("all 14 legacy close functions are idempotent and release the shared SQLite handle", async () => {
  const current = database();
  const first = await getPrismaClient();
  await first.$queryRaw`SELECT 1`;
  const disconnect = vi.spyOn(first, "$disconnect");
  const closers = [
    (await import("../lib/settings")).closeSettingsStore, (await import("../lib/trips")).closeTripStore,
    (await import("../lib/plan-service")).closePlanStore, (await import("../lib/replan-service")).closeReplanStore,
    (await import("../lib/trip-request-service")).closeTripRequestStore, (await import("../lib/evidence-service")).closeEvidenceStore,
    (await import("../lib/advisory-service")).closeAdvisoryStore, (await import("../lib/checklist-service")).closeChecklistStore,
    (await import("../lib/execution-service")).closeExecutionStore, (await import("../lib/export-service")).closeExportStore,
    (await import("../lib/budget-adoption-service")).closeBudgetAdoptionStore, (await import("../lib/instance-status")).closeInstanceStatusStore,
    (await import("../lib/map-settings")).closeMapSettingsStore, (await import("../lib/weather-settings")).closeWeatherSettingsStore,
  ];
  await Promise.all(closers.flatMap(close => [close(), close()]));
  expect(disconnect).toHaveBeenCalledTimes(1);
  fs.unlinkSync(path.join(current.directory, "data/serendipity.db"));
  expect(fs.existsSync(path.join(current.directory, "data/serendipity.db"))).toBe(false);
  expect(await getPrismaClient()).not.toBe(first);
});

it("services imported before a directory change acquire the new client at operation time", async () => {
  database();
  const settings = await import("../lib/settings");
  const record = await settings.getSettingsRecord();
  await (await getPrismaClient()).appSettings.update({ where: { id: record.id }, data: { model: "old-database" } });
  database();
  expect((await settings.getSettingsRecord()).model).not.toBe("old-database");
  await settings.closeSettingsStore();
  expect((await settings.getSettingsRecord()).id).toBe(record.id);
});

it("retains a failed disconnect for retry instead of losing the native handle", async () => {
  database();
  const client = await getPrismaClient();
  await client.$queryRaw`SELECT 1`;
  const disconnect = vi.spyOn(client, "$disconnect").mockRejectedValueOnce(new Error("disconnect failed"));
  await expect(closeAllPrismaClients()).rejects.toThrow("disconnect failed");
  await closeAllPrismaClients();
  expect(disconnect).toHaveBeenCalledTimes(2);
});
