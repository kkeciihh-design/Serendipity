import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assertTestDataTree, isolatedTestRoot } from "../scripts/test-data-safety.mjs";
import { NOMINATIM_TIMEOUT_MS, OSM_SEARCH_FALLBACK_MESSAGE, searchOsmPlaces } from "../lib/osm";

let dataDirectory: string;
const state = globalThis as typeof globalThis & { serendipityOsmQueue?: Promise<unknown>; serendipityOsmLastRequest?: number };
let previousQueue: Promise<unknown> | undefined;
let previousLastRequest: number | undefined;

beforeEach(async () => {
  await fs.mkdir(isolatedTestRoot(), { recursive: true });
  dataDirectory = await fs.mkdtemp(path.join(isolatedTestRoot(), "osm-search-"));
  vi.stubEnv("SERENDIPITY_DATA_DIR", dataDirectory);
  previousQueue = state.serendipityOsmQueue;
  previousLastRequest = state.serendipityOsmLastRequest;
  state.serendipityOsmQueue = Promise.resolve();
  state.serendipityOsmLastRequest = Date.now() - 1200;
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  state.serendipityOsmQueue = previousQueue;
  state.serendipityOsmLastRequest = previousLastRequest;
  await fs.rm(assertTestDataTree(dataDirectory), { recursive: true, force: true });
});

describe("OSM search fallback", () => {
  it("uses an eight-second Nominatim timeout", () => {
    expect(NOMINATIM_TIMEOUT_MS).toBe(8000);
  });

  it("keeps an empty candidate result while exposing the friendly fallback copy", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json([]));
    expect(await searchOsmPlaces("苏州", "合成测试店名")).toEqual([]);
    expect(OSM_SEARCH_FALLBACK_MESSAGE).toContain("免费地图目录覆盖有限");
    expect(JSON.stringify(await fs.readdir(dataDirectory))).not.toContain("map-search-cache");
  });

  it("gives a friendly AMap fallback for a slow connection", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => { throw new Error("synthetic offline network"); });
    await expect(searchOsmPlaces("苏州", "合成测试店名")).rejects.toThrow(OSM_SEARCH_FALLBACK_MESSAGE);
    expect(JSON.stringify(await fs.readdir(dataDirectory))).not.toContain("map-search-cache");
  });
});
