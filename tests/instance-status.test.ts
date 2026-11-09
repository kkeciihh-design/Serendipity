import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readInstanceState } from "../scripts/restore-core.mjs";
import { isolatedDatabase } from "./helpers/test-database";

const previousDirectory = process.env.SERENDIPITY_DATA_DIR;
let database: ReturnType<typeof isolatedDatabase>, filename: string;
let instanceStatus: typeof import("../lib/instance-status");

beforeAll(async () => {
  database = isolatedDatabase("unit-instance-status");
  filename = path.join(database.directory, "data", "serendipity.db");
  instanceStatus = await import("../lib/instance-status");
});

beforeEach(() => {
  const writer = new DatabaseSync(filename);
  try {
    writer.exec('DELETE FROM "RestoreOperation"; UPDATE "InstanceState" SET dataGeneration = \'initial-generation\', activeRestoreId = NULL WHERE id = \'singleton\';');
  } finally { writer.close(); }
});

afterAll(async () => {
  try { await instanceStatus?.closeInstanceStatusStore(); }
  finally {
    database?.cleanup();
    if (previousDirectory === undefined) delete process.env.SERENDIPITY_DATA_DIR;
    else process.env.SERENDIPITY_DATA_DIR = previousDirectory;
  }
});

describe("asynchronous instance status", () => {
  it("preserves the complete restore status, history ordering and ten-entry limit", async () => {
    const writer = new DatabaseSync(filename);
    try {
      writer.prepare('UPDATE "InstanceState" SET activeRestoreId = ? WHERE id = ?').run("active-restore", "singleton");
      const insert = writer.prepare('INSERT INTO "RestoreOperation" (id, phase, source, ownerPid, baselineHash, safetyPath, safetyHash, message, startedAt, finishedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      for (let index = 0; index < 13; index++) {
        const startedAt = new Date(Date.UTC(2026, 9, 20 + index % 3, 12)).toISOString();
        insert.run(`history-${index}`, "committed", index % 2 ? "technical" : "web", 123, "private-baseline", "private-path", "private-hash", `恢复记录 ${index}`, startedAt, index % 2 ? startedAt : null);
      }
    } finally { writer.close(); }

    const status = await instanceStatus.getInstanceStatus();
    expect(status).toEqual(readInstanceState(filename));
    expect(status.activeRestoreId).toBe("active-restore");
    expect(status.history.map((entry) => entry.id)).toEqual([11, 8, 5, 2, 10, 7, 4, 1, 12, 9].map((index) => `history-${index}`));
    expect(Object.keys(status.history[0]).sort()).toEqual(["finishedAt", "id", "message", "phase", "source", "startedAt"]);
  });

  it("allows the same-thread commit timer to release an exclusive writer before reading its generation", async () => {
    await instanceStatus.getInstanceStatus();
    const writer = new DatabaseSync(filename);
    let transactionOpen = false, committed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      writer.exec("BEGIN EXCLUSIVE"); transactionOpen = true;
      writer.prepare('UPDATE "InstanceState" SET dataGeneration = ? WHERE id = ?').run("committed-generation", "singleton");
      const reading = instanceStatus.getInstanceStatus();
      const release = new Promise<void>((resolve, reject) => {
        timer = setTimeout(() => {
          try {
            writer.exec("COMMIT"); transactionOpen = false; committed = true;
            resolve();
          } catch (error) { reject(error); }
        }, 30);
      });
      const [status] = await Promise.all([reading, release]);
      expect(committed).toBe(true);
      expect(status.dataGeneration).toBe("committed-generation");
    } finally {
      clearTimeout(timer);
      try { if (transactionOpen) writer.exec("ROLLBACK"); }
      finally { writer.close(); }
    }
  });

  it("passes authorized status polling through the proxy during a write and still rejects remote access", async () => {
    const { proxy } = await import("../proxy");
    const previousPort = process.env.SERENDIPITY_LOCAL_PORT;
    const writer = new DatabaseSync(filename);
    process.env.SERENDIPITY_LOCAL_PORT = "3003";
    try {
      writer.exec("BEGIN EXCLUSIVE");
      const response = proxy(new NextRequest("http://127.0.0.1:3003/api/data-management/status", { headers: { host: "127.0.0.1:3003" } }));
      expect(response.headers.get("x-middleware-next")).toBe("1");
      const denied = proxy(new NextRequest("http://remote.example/api/data-management/status", { headers: { host: "remote.example" } }));
      expect(denied.status).toBe(401);
    } finally {
      try { writer.exec("ROLLBACK"); }
      finally {
        writer.close();
        if (previousPort === undefined) delete process.env.SERENDIPITY_LOCAL_PORT;
        else process.env.SERENDIPITY_LOCAL_PORT = previousPort;
      }
    }
  });
});
