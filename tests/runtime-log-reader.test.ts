import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertTestDataTree, isolatedTestRoot } from "../scripts/test-data-safety.mjs";
import { readRuntimeLogs, RuntimeLogQueryError } from "../lib/runtime-log-reader";
import { runtimeStageLabel } from "../lib/runtime-log-types";

let root: string;
beforeEach(() => {
  const base = isolatedTestRoot();
  fs.mkdirSync(base, { recursive: true });
  root = fs.mkdtempSync(path.join(base, "runtime-logs-"));
  vi.stubEnv("SERENDIPITY_DATA_DIR", root);
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(assertTestDataTree(root), { recursive: true, force: true });
});
const entry = (overrides: Record<string, unknown> = {}) => ({ timestamp: "2026-12-02T02:00:00.000Z", level: "info", actor: "system",
  stage: "plan.generate", traceId: "trace-one", tripId: "trip-one", elapsedMs: 42, ...overrides });
function write(date: string, rows: unknown[]) {
  fs.mkdirSync(path.join(root, "logs"), { recursive: true });
  fs.writeFileSync(path.join(root, "logs", `runtime-events-${date}.jsonl`), rows.map(row => JSON.stringify(row)).join("\n") + "\n");
}
const read = (query = "") => readRuntimeLogs(new URLSearchParams(query));

describe("read-only runtime log queries", () => {
  it("returns an empty result without creating a missing log directory", async () => {
    expect(await read()).toMatchObject({ dates: [], date: null, status: "no-logs", entries: [], total: 0 });
    expect(fs.existsSync(path.join(root, "logs"))).toBe(false);
  });
  it("lists only regular dated JSONL files newest first and defaults to the latest date", async () => {
    write("2026-12-01", [entry()]); write("2026-12-02", [entry({ model: "latest" })]);
    for (const filename of ["unrelated.jsonl", "runtime-events-2026-02-30.jsonl", "runtime-events-2026-12-03.jsonl.bak"]) fs.writeFileSync(path.join(root, "logs", filename), "{}");
    fs.mkdirSync(path.join(root, "logs", "runtime-events-2026-12-04.jsonl"));
    const result = await read();
    expect(result.dates).toEqual(["2026-12-02", "2026-12-01"]);
    expect(result.date).toBe("2026-12-02"); expect(result.entries[0].model).toBe("latest");
    expect((await read("date=2026-12-01")).entries[0].model).toBeUndefined();
  });
  it.each(["../2026-12-02", "2026-12-02/../secret", "..\\secret", "%2e%2e%2fsecret", "2026-12-02\n", "2026-12-02\0", "2026-1-2", "2026-02-30", "2026-13-01", "", "２０２６-１２-０２"])("rejects invalid date %j before filesystem access", async date => {
    await expect(readRuntimeLogs(new URLSearchParams({ date }))).rejects.toBeInstanceOf(RuntimeLogQueryError);
    expect(fs.readdirSync(root)).toEqual([]);
  });
  it("accepts a leap day and handles missing dates and empty files", async () => {
    write("2024-02-29", []);
    expect(await read("date=2024-02-29")).toMatchObject({ status: "ready", total: 0, entries: [] });
    expect(await read("date=2026-12-01")).toMatchObject({ status: "date-missing", date: "2026-12-01", entries: [] });
  });
  it("skips malformed JSON and invalid records including an unfinished final line", async () => {
    write("2026-12-02", [entry(), null, [], entry({ timestamp: "invalid" }), entry({ level: "fatal" }), entry({ actor: {} }), entry({ traceId: {} })]);
    fs.appendFileSync(path.join(root, "logs/runtime-events-2026-12-02.jsonl"), '\n{broken}\r\n' + JSON.stringify(entry({ level: "error" })) + '\r\n{"unfinished":');
    const result = await read();
    expect(result.total).toBe(2); expect(result.skippedLines).toBe(8);
    expect(result.counts).toEqual({ info: 1, success: 0, warn: 0, error: 1 });
  });
  it("combines level, actor, exact IDs and case-insensitive structured keywords", async () => {
    write("2026-12-02", [
      entry({ level: "error", actor: "user", stage: "plan.validate", model: "Demo-Model", validationIssues: [{ reason: "invalid_cost" }] }),
      entry({ level: "error", actor: "system" }), entry({ level: "success", actor: "user" }),
      entry({ level: "error", actor: "user", traceId: "trace-one-extra" }), entry({ level: "error", actor: "user", tripId: "trip-one-extra" }),
    ]);
    const result = await read("level=error&actor=user&traceId=trace-one&tripId=trip-one&q=INVALID_COST");
    expect(result.entries).toHaveLength(1); expect(result.entries[0].stage).toBe("plan.validate");
    expect(result.total).toBe(5); expect(result.matched).toBe(1); expect(result.counts.error).toBe(4);
    for (const q of ["trip-one", "trace-one", "plan.validate", "demo-model"]) expect((await read(`q=${q}`)).matched).toBeGreaterThan(0);
    expect((await read("q=no-such-keyword")).matched).toBe(0);
    expect((await read("traceId=trace-on")).matched).toBe(0);
  });
  it("preserves sanitized fields and never writes the file", async () => {
    const event = entry({ provider: "openai-responses", model: "[REDACTED]", ttfbMs: 1, firstTextMs: 2, lastTextMs: 3,
      completionElapsedMs: 4, rawBytes: 500, textBytes: 400, repairs: [{ field: "days[0]", reason: "fixed" }], extension: { future: true } });
    write("2026-12-02", [event]);
    const file = path.join(root, "logs/runtime-events-2026-12-02.jsonl");
    const before = fs.readFileSync(file);
    const result = await read();
    expect(result.entries).toEqual([{ ...event, tripTitle: "未命名旅程", rawJson: JSON.stringify(event, null, 2) }]);
    expect(JSON.parse(result.entries[0].rawJson)).toEqual(event); expect(fs.readFileSync(file)).toEqual(before);
    expect(fs.readdirSync(root)).toEqual(["logs"]);
  });
  it("returns newest 200 by time, paginates, caps limit and orders ties by latest line", async () => {
    const rows = Array.from({ length: 1205 }, (_, i) => entry({ timestamp: new Date(Date.UTC(2026, 11, 2) + i * 1000).toISOString(), sequence: i }));
    write("2026-12-02", [...rows.filter((_, i) => i % 2 === 0), ...rows.filter((_, i) => i % 2 !== 0)]);
    const first = await read();
    expect(first.entries).toHaveLength(200); expect(first.entries[0].sequence).toBe(1204);
    expect(first.entries.at(-1)?.sequence).toBe(1005); expect(first.hasMore).toBe(true);
    const second = await read("offset=200&limit=200");
    expect(second.entries[0].sequence).toBe(1004); expect(second.entries.at(-1)?.sequence).toBe(805);
    expect((await read("limit=99999")).entries).toHaveLength(1000);
    expect(await read("offset=1200&limit=200")).toMatchObject({ hasMore: false, matched: 1205 });
    expect((await read("offset=1205")).entries).toEqual([]);
    write("2026-12-02", [entry({ sequence: 1 }), entry({ sequence: 2 }), entry({ sequence: 3 })]);
    expect((await read("limit=2")).entries.map(row => row.sequence)).toEqual([3, 2]);
  });
  it.each(["level=fatal", "actor=bot", "limit=0", "limit=-1", "limit=1.5", "limit=abc", "offset=-1", "offset=1e3", "limit=9007199254740992", `q=${"a".repeat(501)}`])("rejects bad query %s", async query => {
    await expect(read(query)).rejects.toBeInstanceOf(RuntimeLogQueryError);
  });
  it("does not follow a redirected log directory", async () => {
    const target = path.join(root, "synthetic-other");
    fs.mkdirSync(target); fs.writeFileSync(path.join(target, "runtime-events-2026-12-02.jsonl"), JSON.stringify(entry()));
    const link = path.join(root, "logs"); fs.symlinkSync(target, link, "junction");
    try { expect((await read()).status).toBe("no-logs"); } finally { fs.unlinkSync(link); }
  });
  it("labels known and unknown stages", () => {
    expect(runtimeStageLabel("plan.persist")).toBe("保存行程方案"); expect(runtimeStageLabel("future.stage")).toBe("其他操作");
  });
  it("enriches titles before search and pagination, including deleted and system operations", async () => {
    const titles = new Map([["trip-one", "长沙 3 日游"], ["untitled", "  "]]);
    write("2026-12-02", [entry({ stage: "plan.generate.route" }), entry({ tripId: "deleted" }),
      entry({ tripId: null }), entry({ tripId: "untitled" })]);
    const query = (q = "") => readRuntimeLogs(new URLSearchParams({ q, limit: "1" }), titles);
    expect(await query("长沙")).toMatchObject({ matched: 1, entries: [{ tripTitle: "长沙 3 日游" }] });
    expect(await query("生成旅行路书")).toMatchObject({ matched: 4 });
    expect(await query("已删除的旅程")).toMatchObject({ matched: 1, entries: [{ tripId: "deleted" }] });
    expect(await query("系统级操作")).toMatchObject({ matched: 1, entries: [{ tripId: null }] });
    expect(await query("未命名旅程")).toMatchObject({ matched: 1, entries: [{ tripId: "untitled" }] });
    expect(await query("trip-one")).toMatchObject({ matched: 1 });
    expect(titles).toEqual(new Map([["trip-one", "长沙 3 日游"], ["untitled", "  "]]));
  });
  it("keeps absent fields absent and preserves future fields in copied raw JSON", async () => {
    const event = { timestamp: "2026-12-02T00:00:00Z", level: "success", actor: "user", extension: { token: "[REDACTED]" } };
    write("2026-12-02", [event]);
    expect(JSON.parse((await read("q=已完成")).entries[0].rawJson)).toEqual(event);
  });
});
