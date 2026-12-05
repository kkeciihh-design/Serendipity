import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { test, expect } from "./fixtures";
import { controlledBasemap, expectCompanionBasemap } from "./basemap-helpers";
import { assertTestDataPath } from "../../scripts/test-data-safety.mjs";
import { verificationEvidenceDirectory } from "../helpers/evidence-directory";
import { syntheticStagedRecording, type StagedRecording } from "../helpers/staged-recording-fixture";
import type { PlanVersionRecord } from "../../lib/plan-service";

// Default runs use a labelled synthetic recording. Neither mode reads credentials.
test.use({ deviceScaleFactor: 2 });
process.env.SERENDIPITY_DATA_DIR = assertTestDataPath(path.resolve(process.env.SERENDIPITY_DATA_DIR ?? "test-data/e2e"));

test("staged recording preserves each day's itinerary and map through generation and reload", async ({ page, request }, testInfo) => {
  const supplied = process.env.SERENDIPITY_LIVE_AI_RECORDING;
  const recording: StagedRecording = supplied
    ? JSON.parse(await fs.readFile(path.join(assertTestDataPath(path.resolve(supplied)), "staged-recording.json"), "utf8"))
    : syntheticStagedRecording();
  expect(recording).toMatchObject({ formatVersion: 1, protocol: "staged" });
  expect(["synthetic", "live-model"]).toContain(recording.provenance);
  expect(recording.raw.days.length).toBeGreaterThan(1);
  expect(recording.expected.dayTitles).toHaveLength(recording.raw.days.length);
  testInfo.annotations.push({ type: "recording-provenance", description: recording.provenance });
  const evidence = verificationEvidenceDirectory("staged-replay");
  await fs.mkdir(evidence, { recursive: true });
  await fs.writeFile(path.join(evidence, "staged-recording.json"), JSON.stringify(recording, null, 2));
  const stages: string[] = [], errors: string[] = [];
  const server = http.createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const prompt: string = body.input ?? body.messages?.at(-1)?.content ?? "";
      let content: string;
      if (prompt.includes("已确认需求及字段来源是规划依据：")) {
        const day = Number(prompt.match(/仅细化第 (\d+) 天/)?.[1]);
        if (day) { stages.push(`day.${day}`); content = recording.raw.days[day - 1]; }
        else if (prompt.includes("先规划全程骨架")) { stages.push("skeleton"); content = recording.raw.skeleton; }
        else throw new Error("Unknown staged planning prompt");
      } else if (prompt.includes(recording.originalRequest)) { stages.push("extraction"); content = recording.raw.extraction; }
      else throw new Error("Unknown replay prompt; do not silently return extraction");
      if (!content) throw new Error("Recording missing requested day");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ output: [{ type: "message", content: [{ type: "output_text", text: content }] }] }));
    } catch (error) {
      errors.push(error instanceof Error ? error.message : "Replay failed");
      res.writeHead(400, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: { message: errors.at(-1) } }));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Replay server failed");
  const settings = await import("../../lib/settings");
  try {
    const config = { provider: "openai-responses", baseUrl: `http://127.0.0.1:${address.port}/v1`, model: `${recording.model}-recorded`, apiKey: "isolated-recording-key" };
    await settings.saveAIConfiguration(config, settings.createTestToken(config));
    await page.setViewportSize({ width: 1440, height: 1000 });
    await controlledBasemap(page);
    await page.goto("/");
    await page.getByTestId("trip-request-input").fill(recording.originalRequest);
    await page.getByTestId("create-trip-submit").click();
    await expect(page.getByTestId("plan-version-select")).toHaveText("第 1 版", { timeout: 30000 });
    expect(errors).toEqual([]);
    expect(stages.slice(0, 2)).toEqual(["extraction", "skeleton"]);
    expect(stages.slice(2).sort()).toEqual(recording.raw.days.map((_, index) => `day.${index + 1}`).sort());
    const timeline = page.getByRole("list", { name: "当天的行程" });
    const companion = page.getByRole("complementary", { name: "当天概览", exact: true });
    for (const [index, titles] of recording.expected.dayTitles.entries()) {
      await page.getByRole("button", { name: new RegExp(`^第 ${index + 1} 天 `) }).click();
      for (const title of titles) await expect(timeline).toContainText(title);
      await expectCompanionBasemap(companion);
    }
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(evidence, "staged-desktop.png"), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await expectCompanionBasemap(companion);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: path.join(evidence, "staged-mobile.png"), fullPage: true });
    const tripId = new URL(page.url()).pathname.split("/").at(-1)!;
    const result = await request.get(`/api/trips/${tripId}/plans`);
    expect(result.ok()).toBe(true);
    const { plans } = await result.json() as { plans: PlanVersionRecord[] };
    expect(plans).toHaveLength(1);
    expect(plans[0].validationResults.errors).toEqual([]);
    for (const [index, titles] of recording.expected.dayTitles.entries()) {
      for (const title of titles) expect(plans[0].events.filter(event => event.dayNumber === index + 1).map(event => event.title)).toContain(title);
    }
    await fs.writeFile(path.join(evidence, "saved-plan.json"), JSON.stringify(plans[0], null, 2));
    await page.reload();
    await expect(page.getByTestId("plan-version-select")).toHaveText("第 1 版");
    await expect(page.getByRole("button", { name: new RegExp(`^第 ${recording.raw.days.length} 天 `) })).toHaveAttribute("aria-pressed", "true");
    for (const title of recording.expected.dayTitles.at(-1)!) await expect(timeline).toContainText(title);
    await expectCompanionBasemap(companion);
  } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
});
