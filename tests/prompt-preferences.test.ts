import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_BASE_PROMPT, DEFAULT_SYSTEM_PROMPT, LEGACY_DEFAULT_BASE_PROMPT } from "../lib/prompt-defaults";
import { isolatedDatabase } from "./helpers/test-database";

let fixture: ReturnType<typeof isolatedDatabase>;
let settings: typeof import("../lib/settings");
let database: PrismaClient;

beforeAll(async () => {
  fixture = isolatedDatabase("prompt-preferences");
  settings = await import("../lib/settings");
  database = new PrismaClient({ datasources: { db: { url: fixture.databaseUrl } } });
});

afterAll(async () => {
  await settings?.closeSettingsStore();
  await database?.$disconnect();
  fixture?.cleanup();
});

describe("personal travel preferences", () => {
  it("starts empty and keeps the built-in planning rules", async () => {
    expect(DEFAULT_BASE_PROMPT).toBe("");
    expect((await settings.getSafeSettings()).prompts).toMatchObject({
      basePrompt: "", systemPrompt: DEFAULT_SYSTEM_PROMPT,
    });
  });

  it("allows personal preferences to be cleared and saved", async () => {
    await settings.savePrompts({ basePrompt: "喜欢清淡口味，每天不超过一万步", systemPrompt: DEFAULT_SYSTEM_PROMPT });
    const cleared = await settings.savePrompts({ basePrompt: "   ", systemPrompt: DEFAULT_SYSTEM_PROMPT });
    expect(cleared.prompts.basePrompt).toBe("");
    expect((await settings.getSettingsRecord()).basePrompt).toBe("");
    await expect(settings.savePrompts({ basePrompt: "", systemPrompt: " " })).rejects.toThrow("系统 Prompt 不能为空");
  });

  it("hides only the legacy default and preserves custom preferences and stored data", async () => {
    await database.appSettings.update({ where: { id: "singleton" }, data: { basePrompt: LEGACY_DEFAULT_BASE_PROMPT } });
    expect((await settings.getSafeSettings()).prompts.basePrompt).toBe("");
    expect((await settings.getSettingsRecord()).basePrompt).toBe(LEGACY_DEFAULT_BASE_PROMPT);
    const custom = "偏好老字号，每天八千步，午后休息";
    await settings.savePrompts({ basePrompt: custom, systemPrompt: DEFAULT_SYSTEM_PROMPT });
    expect((await settings.getSafeSettings()).prompts.basePrompt).toBe(custom);
  });
});
