import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { verifiedGoldenRoot, assertTestDataTree } from "../scripts/test-data-safety.mjs";

vi.mock("../scripts/restore-core.mjs", () => ({ readInstanceState: () => ({ dataGeneration: "test-generation" }) }));

const testDataDirectory = assertTestDataTree(path.join(verifiedGoldenRoot() ?? path.resolve("test-data"), "unit-security"));
let security: typeof import("../lib/security");

beforeAll(async () => {
  fs.rmSync(testDataDirectory, { recursive: true, force: true });
  fs.mkdirSync(testDataDirectory, { recursive: true });
  process.env.SERENDIPITY_DATA_DIR = testDataDirectory;
  security = await import("../lib/security");
});

afterAll(() => {
  fs.rmSync(testDataDirectory, { recursive: true, force: true });
});

describe("settings security", () => {
  it("round-trips an API key without storing plaintext", () => {
    const secret = "sk-test-secret-value";
    const encrypted = security.encryptSecret(secret);

    expect(encrypted).not.toContain(secret);
    expect(security.decryptSecret(encrypted)).toBe(secret);
  });

  it("hashes and verifies the personal password", () => {
    const { hash, salt } = security.hashPassword("correct horse battery");

    expect(security.verifyPassword("correct horse battery", salt, hash)).toBe(true);
    expect(security.verifyPassword("wrong password", salt, hash)).toBe(false);
  });

  it("accepts a signed session and rejects tampering or expiry", () => {
    const token = security.createSessionToken(60 * 1000);
    expect(security.verifySessionToken(token)).toBe(true);
    expect(security.verifySessionToken(`${token}x`)).toBe(false);
    expect(security.verifySessionToken(security.createSessionToken(-1))).toBe(false);
  });

  it("initializes a local settings session and CSRF token, while retaining explicit locking and remote protection", async () => {
    const { proxy } = await import("../proxy");
    const previousPort = process.env.SERENDIPITY_LOCAL_PORT;
    process.env.SERENDIPITY_LOCAL_PORT = "3003";
    try {
      const response = proxy(new NextRequest("http://127.0.0.1:3003/settings", { headers: { host: "127.0.0.1:3003" } }));
      const session = response.cookies.get("serendipity_session")!;
      const csrf = response.cookies.get("serendipity_csrf")!;
      expect(security.verifySessionToken(session.value)).toBe(true);
      expect(session.httpOnly).toBe(true);
      expect(csrf.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
      // The server-rendered workspace receives the same tokens as the browser.
      expect(response.headers.get("x-middleware-request-cookie")).toContain(csrf.value);
      expect(response.headers.get("x-middleware-request-cookie")).toContain(session.value);

      for (const url of ["http://127.0.0.1:3003/settings?locked=1", "http://remote.example/settings"]) {
        const locked = proxy(new NextRequest(url, { headers: { host: new URL(url).host } }));
        expect(locked.cookies.get("serendipity_session")).toBeUndefined();
        expect(locked.cookies.get("serendipity_csrf")).toBeUndefined();
      }
      const otherPage = proxy(new NextRequest("http://127.0.0.1:3003/", { headers: { host: "127.0.0.1:3003" } }));
      expect(otherPage.cookies.get("serendipity_session")).toBeUndefined();
    } finally {
      if (previousPort === undefined) delete process.env.SERENDIPITY_LOCAL_PORT;
      else process.env.SERENDIPITY_LOCAL_PORT = previousPort;
    }
  });
});
