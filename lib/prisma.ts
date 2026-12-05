// Server runtime only. data-directory uses node:os/node:path; never import this
// module from a client component (use import type for service DTOs).
import { PrismaClient } from "@prisma/client";
import { getDatabaseUrl } from "./data-directory";

type PrismaRegistry = {
  clients: Map<string, PrismaClient>;
  lifecycle: Promise<void>;
};
const shared = globalThis as typeof globalThis & { serendipityPrismaRegistry?: PrismaRegistry };
const registry = shared.serendipityPrismaRegistry ??= { clients: new Map(), lifecycle: Promise.resolve() };

// HMR/resetModules and parallel cleanup callers share the same lifecycle queue.
// A failed disconnect remains in the map for retry; never lose a live handle.
function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const result = registry.lifecycle.then(operation);
  registry.lifecycle = result.then(() => {}, () => {});
  return result;
}

async function disconnect(url: string, client: PrismaClient) {
  await client.$disconnect();
  if (registry.clients.get(url) === client) registry.clients.delete(url);
}

export function getPrismaClient(): Promise<PrismaClient> {
  // Resolve at call time, never at service import time. DATABASE_URL alone does
  // not override the application's data directory; getDatabaseUrl is authority.
  const url = getDatabaseUrl();
  return serialize(async () => {
    for (const [previousUrl, client] of registry.clients) {
      if (previousUrl !== url) await disconnect(previousUrl, client);
    }
    let client = registry.clients.get(url);
    if (!client) {
      client = new PrismaClient({ datasources: { db: { url } } });
      registry.clients.set(url, client);
    }
    return client;
  });
}

export function closePrismaClients(url?: string): Promise<void> {
  return serialize(async () => {
    for (const [key, client] of registry.clients) {
      if (url === undefined || key === url) await disconnect(key, client);
    }
  });
}

export function closeAllPrismaClients(): Promise<void> { return closePrismaClients(); }
