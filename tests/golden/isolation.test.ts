import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assertTestDataPath, verifiedGoldenRoot } from "../../scripts/test-data-safety.mjs";
import { isolatedDatabase } from "../helpers/test-database";

describe("M1 external golden runner", () => {
  it("keeps Vitest's persistent token and suite artifacts inside the allocated root", () => {
    const root = verifiedGoldenRoot()!;
    expect(process.env.LOCALAPPDATA).toBe(path.join(root, "cache"));
    expect(process.env.XDG_DATA_HOME).toBe(path.join(root, "cache"));
    expect(fs.statSync(assertTestDataPath(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!)).isDirectory()).toBe(true);
    if (process.platform === "win32" || process.platform === "linux") {
      expect(fs.readFileSync(path.join(root, "cache", "vitest", ".vitest-secret-token"), "utf8").trim()).not.toBe("");
    }
  });

  it("requires the random allocation receipt and prevents paths escaping it", () => {
    const root = verifiedGoldenRoot()!;
    expect(root).toMatch(/serendipity-golden-/);
    expect(() => verifiedGoldenRoot({ ...process.env, SERENDIPITY_GOLDEN_TOKEN: "incorrect" })).toThrow("receipt");
    expect(() => verifiedGoldenRoot({ ...process.env, SERENDIPITY_GOLDEN_ROOT: process.cwd() })).toThrow("runner-allocated");
    expect(() => assertTestDataPath(path.join(root, "..", "outside.txt"))).toThrow();
    expect(() => fs.writeFileSync(path.resolve("test-data/golden-must-not-write.txt"), "blocked")).toThrow();
    expect(fs.existsSync(path.resolve("test-data/golden-must-not-write.txt"))).toBe(false);
  });

  it("blocks direct network APIs before any external connection", async () => {
    expect(() => fetch("https://example.com/")).toThrow("block external");
    expect(() => http.get("http://example.com/")).toThrow("block external");
    const socket = new net.Socket();
    try { expect(() => socket.connect(80, "example.com")).toThrow("block external"); }
    finally { socket.destroy(); }
  });

  it("allocates helper databases and data paths inside the runner root", () => {
    const fixture = isolatedDatabase("golden-helper");
    try {
      expect(fixture.directory.startsWith(`${verifiedGoldenRoot()}${path.sep}`)).toBe(true);
      expect(process.env.DATABASE_URL).toBe(fixture.databaseUrl);
      expect(process.env.SERENDIPITY_DATA_DIR).toBe(fixture.directory);
      expect(fs.existsSync(path.join(fixture.directory, "data", "serendipity.db"))).toBe(true);
    } finally { fixture.cleanup(); }
  });
});
