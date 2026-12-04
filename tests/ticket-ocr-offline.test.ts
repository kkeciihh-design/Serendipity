import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { recognizeTicketImage } from "../lib/ticket-ocr-service";
import { assertTestDataPath, isolatedTestRoot } from "../scripts/test-data-safety.mjs";

type NetworkRecord = { pid: number; threadId: number; isMainThread: boolean; event: string; checkedApis?: number; entrypoint?: string };

// The isolated runner opts in and allocates samples/logs. This checks Node networking
// APIs across the actual service, fork and Tesseract worker; it is not a packet
// capture or proof about native code outside those APIs.
it.skipIf(process.env.SERENDIPITY_VERIFY_OCR_OFFLINE !== "1")("recognizes a real image with outbound Node networking denied in the service, fork and OCR worker", async () => {
  // Scope the stronger deny-all guard to this worker and its OCR descendants;
  // other suites still need the golden guard's loopback fixture servers.
  const guard = pathToFileURL(path.resolve("scripts/verification/deny-ocr-network.mjs")).href;
  const nodeOptions = process.env.NODE_OPTIONS;
  const bytes = await fs.readFile(assertTestDataPath(path.join(isolatedTestRoot(), "phase16-samples/normal.png")));
  let result: Awaited<ReturnType<typeof recognizeTicketImage>>;
  try {
    process.env.NODE_OPTIONS = `${nodeOptions ?? ""} --import=${guard}`;
    await import("../scripts/verification/deny-ocr-network.mjs");
    result = await recognizeTicketImage(bytes, "image/png");
  } finally {
    if (nodeOptions === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = nodeOptions;
  }
  expect(result.segments[0].fields).toMatchObject({ serviceNumber: "G6012", fromName: "深圳北", toName: "长沙南", fareCents: 24300 });
  const records: NetworkRecord[] = (await fs.readFile(assertTestDataPath(process.env.SERENDIPITY_OCR_NETWORK_LOG ?? ""), "utf8"))
    .trim().split("\n").map((line) => JSON.parse(line));
  const ready = records.filter((entry) => entry.event === "ready");
  expect(ready.some((entry) => entry.pid === process.pid)).toBe(true);
  const child = ready.find((entry) => entry.pid !== process.pid && entry.isMainThread && entry.entrypoint === "ticket-ocr-worker.mjs" &&
    ready.some((worker) => worker.pid === entry.pid && !worker.isMainThread));
  expect(child, "actual OCR child and its worker both loaded the guard").toBeDefined();
  expect(ready.every((entry) => (entry.checkedApis ?? 0) >= 20)).toBe(true);
  expect(records.filter((entry) => entry.event === "blocked")).toEqual([]);
}, 90_000);
