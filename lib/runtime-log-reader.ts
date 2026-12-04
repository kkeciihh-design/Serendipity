import { open, readdir, lstat } from "node:fs/promises";
import { createInterface } from "node:readline";
import path from "node:path";
import { getDataDirectory } from "./data-directory";
import {
  runtimeLogLevels, RUNTIME_LOG_PAGE_SIZE, RUNTIME_LOG_MAX_LIMIT, RUNTIME_LOG_MAX_OFFSET,
  runtimeTripTitle, runtimeStageLabel, runtimeResultLabel, type RuntimeTripTitles,
  type RuntimeLogActor, type RuntimeLogEvent, type RuntimeLogLevel, type RuntimeLogResult,
} from "./runtime-log-types";

export class RuntimeLogQueryError extends Error {}
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
function validDate(date: string) {
  // Length also rejects the final newline accepted by JavaScript's $ anchor.
  return date.length === 10 && datePattern.test(date)
    && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
}
function isDate(date: string) {
  try { return validDate(date); } catch { return false; }
}
function integer(value: string | null, fallback: number, min: number, max: number, name: string) {
  if (value === null) return fallback;
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < min) {
    throw new RuntimeLogQueryError(`${name} 必须为不小于 ${min} 的整数。`);
  }
  return Math.min(Number(value), max);
}
function parseQuery(params: URLSearchParams) {
  const date = params.get("date");
  if (date !== null && !isDate(date)) throw new RuntimeLogQueryError("date 必须为有效日期，格式为 YYYY-MM-DD。");
  const level = params.get("level") ?? "all";
  const actor = params.get("actor") ?? "all";
  if (level !== "all" && !runtimeLogLevels.includes(level as RuntimeLogLevel)) throw new RuntimeLogQueryError("level 必须为 all、info、success、warn 或 error。");
  if (!["all", "user", "system"].includes(actor)) throw new RuntimeLogQueryError("actor 必须为 all、user 或 system。");
  const traceId = params.get("traceId") ?? "";
  const tripId = params.get("tripId") ?? "";
  const q = (params.get("q") ?? "").trim().toLowerCase();
  if ([traceId, tripId, q].some(value => value.length > 500)) throw new RuntimeLogQueryError("搜索条件最长为 500 个字符。");
  return { date, level: level as RuntimeLogLevel | "all", actor: actor as RuntimeLogActor | "all", traceId, tripId, q,
    limit: integer(params.get("limit"), RUNTIME_LOG_PAGE_SIZE, 1, RUNTIME_LOG_MAX_LIMIT, "limit"),
    offset: integer(params.get("offset"), 0, 0, RUNTIME_LOG_MAX_OFFSET, "offset") };
}
function isMissing(error: unknown) { return (error as NodeJS.ErrnoException)?.code === "ENOENT"; }
function parseEntry(line: string, tripTitles?: RuntimeTripTitles): RuntimeLogEvent | null {
  try {
    const value = JSON.parse(line);
    if (!value || typeof value !== "object" || Array.isArray(value)
      || typeof value.timestamp !== "string" || !Number.isFinite(Date.parse(value.timestamp))
      || !runtimeLogLevels.includes(value.level) || !["user", "system"].includes(value.actor)
      || ![value.stage, value.traceId, value.tripId].every(field => field == null || typeof field === "string")) return null;
    return { ...value, stage: value.stage ?? null, traceId: value.traceId ?? null, tripId: value.tripId ?? null,
      tripTitle: runtimeTripTitle(value.tripId ?? null, tripTitles), rawJson: JSON.stringify(value, null, 2) };
  } catch { return null; }
}

type RankedEntry = { event: RuntimeLogEvent; time: number; line: number };
const compare = (a: RankedEntry, b: RankedEntry) => a.time - b.time || a.line - b.line;
// Min-heap keeps only offset + limit records, even for an unsorted, large file.
function retainNewest(heap: RankedEntry[], item: RankedEntry, capacity: number) {
  if (heap.length < capacity) {
    heap.push(item);
    let index = heap.length - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (compare(heap[parent], heap[index]) <= 0) break;
      [heap[parent], heap[index]] = [heap[index], heap[parent]];
      index = parent;
    }
    return;
  }
  if (compare(item, heap[0]) <= 0) return;
  heap[0] = item;
  let index = 0;
  while (index * 2 + 1 < heap.length) {
    let child = index * 2 + 1;
    if (child + 1 < heap.length && compare(heap[child + 1], heap[child]) < 0) child++;
    if (compare(heap[index], heap[child]) <= 0) break;
    [heap[index], heap[child]] = [heap[child], heap[index]];
    index = child;
  }
}

export async function readRuntimeLogs(params = new URLSearchParams(), tripTitles?: RuntimeTripTitles): Promise<RuntimeLogResult> {
  const query = parseQuery(params); // Validate before touching the filesystem.
  const directory = path.join(getDataDirectory(), "logs");
  let dates: string[] = [];
  try {
    // Do not follow a redirected log directory or entries outside the log store.
    const stat = await lstat(directory);
    if (!stat.isSymbolicLink() && stat.isDirectory()) {
      dates = (await readdir(directory, { withFileTypes: true })).flatMap(entry => {
        const match = /^runtime-events-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(entry.name);
        return entry.isFile() && match && entry.name.length === 31 && isDate(match[1]) ? [match[1]] : [];
      }).sort().reverse();
    }
  } catch (error) { if (!isMissing(error)) throw error; }
  const date = query.date ?? dates[0] ?? null;
  const result: RuntimeLogResult = { dates, date, status: date && dates.includes(date) ? "ready" : query.date ? "date-missing" : "no-logs",
    entries: [], counts: { info: 0, success: 0, warn: 0, error: 0 }, total: 0, matched: 0, skippedLines: 0,
    limit: query.limit, offset: query.offset, hasMore: false };
  if (result.status !== "ready") return result;
  const file = path.join(directory, `runtime-events-${date}.jsonl`);
  let handle;
  try {
    if (!(await lstat(file)).isFile()) { result.status = "date-missing"; return result; }
    handle = await open(file, "r");
  } catch (error) {
    if (!isMissing(error)) throw error;
    result.status = "date-missing";
    return result;
  }
  const heap: RankedEntry[] = [];
  try {
    // Freeze the size for this request so an active writer cannot prolong a scan.
    const size = (await handle.stat()).size;
    if (size === 0) return result;
    const stream = handle.createReadStream({ encoding: "utf8", end: size - 1, autoClose: false });
    const lines = createInterface({ input: stream, crlfDelay: Infinity });
    let lineNumber = 0;
    try {
      for await (const line of lines) {
        lineNumber++;
        if (!line.trim()) continue;
        const event = parseEntry(line, tripTitles);
        if (!event) { result.skippedLines++; continue; }
        result.total++;
        result.counts[event.level]++;
        if (query.level !== "all" && event.level !== query.level
          || query.actor !== "all" && event.actor !== query.actor
          || query.traceId && event.traceId !== query.traceId
          || query.tripId && event.tripId !== query.tripId
          || query.q && ![line, event.tripTitle, runtimeStageLabel(event.stage), runtimeResultLabel(event)]
            .some(text => text.toLowerCase().includes(query.q))) continue;
        result.matched++;
        retainNewest(heap, { event, time: Date.parse(event.timestamp), line: lineNumber }, query.offset + query.limit);
      }
    } finally { lines.close(); stream.destroy(); }
  } finally { await handle.close(); }
  result.entries = heap.sort((a, b) => compare(b, a)).slice(query.offset).map(item => item.event);
  result.hasMore = result.matched > query.offset + result.entries.length;
  return result;
}
