import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { verifiedGoldenRoot, assertTestDataTree } from "../scripts/test-data-safety.mjs";

vi.mock("../scripts/restore-core.mjs", () => ({ readInstanceState: () => ({ dataGeneration: "test-generation" }) }));

const testDataDirectory = assertTestDataTree(path.join(verifiedGoldenRoot() ?? path.resolve("test-data"), "unit-security"));
const previousDataDirectory = process.env.SERENDIPITY_DATA_DIR;
let security: typeof import("../lib/security");

beforeAll(async () => {
  fs.rmSync(testDataDirectory, { recursive: true, force: true });
  fs.mkdirSync(testDataDirectory, { recursive: true });
  process.env.SERENDIPITY_DATA_DIR = testDataDirectory;
  security = await import("../lib/security");
});

afterAll(() => {
  fs.rmSync(testDataDirectory, { recursive: true, force: true });
  if (previousDataDirectory === undefined) delete process.env.SERENDIPITY_DATA_DIR;
  else process.env.SERENDIPITY_DATA_DIR = previousDataDirectory;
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

  it("rejects tampered signatures and signatures with a different length", () => {
    const sessionToken = security.createSessionToken(60 * 1000);
    const [sessionPayload, sessionSignature] = sessionToken.split(".");
    const alteredSessionSignature = `${sessionSignature[0] === "A" ? "B" : "A"}${sessionSignature.slice(1)}`;

    expect(security.verifySessionToken(`${sessionPayload}.${alteredSessionSignature}`)).toBe(false);
    expect(security.verifySessionToken(`${sessionPayload}.${sessionSignature.slice(1)}`)).toBe(false);

    const signedPayload = security.createSignedPayload({ purpose: "test" });
    const [encodedPayload, payloadSignature] = signedPayload.split(".");
    const alteredPayloadSignature = `${payloadSignature[0] === "A" ? "B" : "A"}${payloadSignature.slice(1)}`;

    expect(security.verifySignedPayload(`${encodedPayload}.${alteredPayloadSignature}`)).toBeNull();
    expect(security.verifySignedPayload(`${encodedPayload}.${payloadSignature.slice(1)}`)).toBeNull();
  });

  it("keeps signing keys isolated when the data directory changes in-process", () => {
    const firstDirectory = path.join(testDataDirectory, "key-scope-a");
    const secondDirectory = path.join(testDataDirectory, "key-scope-b");

    try {
      process.env.SERENDIPITY_DATA_DIR = firstDirectory;
      const firstToken = security.createSignedPayload({ directory: "a" });

      process.env.SERENDIPITY_DATA_DIR = secondDirectory;
      const secondToken = security.createSignedPayload({ directory: "b" });
      expect(security.verifySignedPayload(secondToken)).toEqual({ directory: "b" });
      expect(security.verifySignedPayload(firstToken)).toBeNull();

      process.env.SERENDIPITY_DATA_DIR = firstDirectory;
      expect(security.verifySignedPayload(firstToken)).toEqual({ directory: "a" });
      expect(security.verifySignedPayload(secondToken)).toBeNull();
    } finally {
      process.env.SERENDIPITY_DATA_DIR = testDataDirectory;
    }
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
