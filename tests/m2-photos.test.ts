import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { coverDestination } from "../lib/cover-destination";
import { inferDestination, resolveDestination } from "../lib/destination-inference";
import { findStrictCommonsPhotos, generateDestination, getSavedPlacePhotos, listSavedDestinationCovers, readGalleryPhoto, updateDestination } from "../lib/gallery-service";
import { photoIdentityMatches, photoIdentityNamesPlace, savedPlacePhotoMatches, sourceTextNamesPhotoTarget } from "../lib/destination-photo";
import type { PlaceCandidate } from "../lib/places";
vi.mock("../lib/settings", () => ({ storedAIConfiguration: vi.fn(async () => null) }));
vi.mock("../lib/ai-adapter", () => ({ completeText: vi.fn() }));

beforeEach(async () => {
  vi.stubEnv("SERENDIPITY_DATA_DIR", await mkdtemp(path.join(os.tmpdir(), "m2-photos-")));
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-06T04:00:00Z"));
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); });

function sourcePage(name: string, index = 10) {
  return { index, pageid: index, title: `File:${name} landscape.jpg`, imageinfo: [{
    url: `https://upload.wikimedia.org/wikipedia/commons/a/ab/${encodeURIComponent(name)}.jpg`, width: 2400, height: 1400,
    descriptionurl: `https://commons.wikimedia.org/wiki/File:${encodeURIComponent(name)}.jpg`, extmetadata: {
      Artist: { value: "Synthetic photographer" }, LicenseShortName: { value: "CC BY 4.0" },
      LicenseUrl: { value: "https://creativecommons.org/licenses/by/4.0/" }, ImageDescription: { value: `${name} 山水风景 湖水 landscape lake` },
    },
  }] };
}

async function mockSource(name: string) {
  const bitmap = await sharp({ create: { width: 1600, height: 900, channels: 3, background: "#5499b9" } }).webp().toBuffer();
  const fetcher = vi.fn(async (raw: string | URL | Request) => {
    const url = new URL(String(raw));
    if (url.hostname === "commons.wikimedia.org") return Response.json({ query: { pages: { 10: sourcePage(name) } } });
    if (url.hostname === "upload.wikimedia.org") return new Response(new Uint8Array(bitmap));
    throw new Error(`Unexpected source: ${url.hostname}`);
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

describe("M2 cover identity regressions (synthetic sources)", () => {
  it("does not borrow departure or neighbouring city photography for an unknown destination", () => {
    for (const name of ["大同", "泉州", "厦门", "福州", "惠州西湖", "福州西湖公园", "扬州瘦西湖", "丽江", "喀纳斯"]) {
      expect(coverDestination(name, "从杭州出发去大同").photoKind, name).toBe("atmosphere");
    }
    expect(coverDestination(null, "从杭州出发去大同玩三天").photoKind).toBe("atmosphere");
    expect(coverDestination("杭州", "从北京出发").id).toBe("west-lake");
  });
  it("preserves explicit targets without joining an unrelated province to the first city", () => {
    expect(inferDestination("从杭州出发去大同玩三天")?.label).toBe("大同");
    expect(inferDestination("从北京出发去大同")?.label).toBe("大同");
    expect(inferDestination("西安→敦煌→张掖，沿途游览甘肃")?.label).toBe("西安→敦煌→张掖");
    expect(inferDestination("山西大同+应县")?.label).toBe("山西大同+应县");
    expect(inferDestination("从广东深圳出发去山西大同和应县三天")?.label).toBe("山西大同和应县");
    expect(resolveDestination("大同", "从杭州出发去大同")).toBe("大同");
    expect(inferDestination("从杭州出发，目的地还没定")).toBeNull();
  });
  it("does not call Openverse while generating a destination", async () => {
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-11-06T04:00:00Z"));
    const fetcher = vi.fn(async (_url: string | URL | Request) => Response.json({ query: { pages: {} } }));
    vi.stubGlobal("fetch", fetcher);
    const result = await generateDestination({ name: "大同", preference: "" });
    expect(result.photoKind).toBe("atmosphere");
    expect(fetcher.mock.calls.every(([url]) => new URL(String(url)).hostname === "commons.wikimedia.org")).toBe(true);
  });
  it("does not accept Hangzhou West Lake metadata for Huizhou West Lake", async () => {
    const fetcher = vi.fn(async (_url: string | URL | Request) => Response.json({ query: { pages: { 10: {
      index: 1, pageid: 10, title: "File:West Lake Hangzhou landscape.jpg", imageinfo: [{
        url: "https://upload.wikimedia.org/wikipedia/commons/a/ab/West_Lake.jpg", width: 2400, height: 1400,
        descriptionurl: "https://commons.wikimedia.org/wiki/File:West_Lake.jpg", extmetadata: {
          Artist: { value: "Synthetic photographer" }, LicenseShortName: { value: "CC BY 4.0" },
          LicenseUrl: { value: "https://creativecommons.org/licenses/by/4.0/" }, ImageDescription: { value: "West Lake Hangzhou landscape" },
        },
      }],
    } } } }));
    vi.stubGlobal("fetch", fetcher);
    expect(await findStrictCommonsPhotos("惠州西湖", { remainingQueries: 0 })).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(new URL(String(fetcher.mock.calls[0][0])).searchParams.get("gsrsearch")).toContain("惠州西湖");
  });

  it.each(["大同", "景德镇", "篁岭", "三清山", "惠州西湖", "福州西湖公园", "扬州瘦西湖"])("persists and reuses source-bound Commons photography for %s", async name => {
    const fetcher = await mockSource(name);
    const created = await generateDestination({ name, preference: "" });
    expect(created.photoKind).toBe("commons");
    expect(created.photo.identity).toMatchObject({ targetName: name, provider: "wikimedia_commons", sourceId: "10", retrievedAt: "2026-11-06T04:00:00.000Z", basis: "source_metadata" });
    expect(created.photo).toMatchObject({ author: "Synthetic photographer", license: "CC BY 4.0", licenseUrl: "https://creativecommons.org/licenses/by/4.0/" });
    const calls = fetcher.mock.calls.length;
    const saved = await listSavedDestinationCovers();
    expect(coverDestination(name, "从杭州出发", saved).photo).toEqual(created.photo);
    expect(fetcher).toHaveBeenCalledTimes(calls);
    expect((await sharp((await readGalleryPhoto(created.id))!).metadata()).format).toBe("webp");
    expect(fetcher.mock.calls.every(([raw]) => ["commons.wikimedia.org", "upload.wikimedia.org"].includes(new URL(String(raw)).hostname))).toBe(true);
    await writeFile(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, `m2-photo-${encodeURIComponent(name)}.json`), JSON.stringify({ source: "synthetic Commons metadata and bitmap; not live quality evidence", created }, null, 2));
  });

  it("rejects forged identity and source fields, while retaining issued provenance after selection", async () => {
    await mockSource("大同");
    const created = await generateDestination({ name: "大同", preference: "" });
    const candidate = { ...created.photoCandidates![0], thumb: undefined };
    await expect(updateDestination(created.id, { photoCandidate: { ...candidate, identity: { ...candidate.identity!, targetName: "杭州" } } })).rejects.toThrow("凭据");
    await expect(updateDestination(created.id, { photoCandidate: { ...candidate, license: "CC0" } })).rejects.toThrow("凭据");
    const selected = await updateDestination(created.id, { photoCandidate: candidate });
    expect(selected.photo.identity).toEqual(created.photo.identity);
    expect((await listSavedDestinationCovers())[0].photo.identity).toEqual(created.photo.identity);
    const other = await generateDestination({ name: "景德镇", preference: "" });
    await expect(updateDestination(other.id, { photoCandidate: { ...candidate, identity: undefined } })).rejects.toThrow("凭据");
    const persisted = JSON.parse(await readFile(path.join(process.env.SERENDIPITY_DATA_DIR!, "gallery", `${created.id}.json`), "utf8"));
    persisted.photo.identity.targetName = "杭州";
    await writeFile(path.join(process.env.SERENDIPITY_DATA_DIR!, "gallery", `${created.id}.json`), JSON.stringify(persisted));
    expect(await listSavedDestinationCovers()).toEqual([]);
  });

  it("never treats brand or a nearby entrance as the same photo entity", () => {
    const identity = { version: 1 as const, targetName: "示例餐厅", branchName: "南门店", entranceName: "东入口", provider: "wikimedia_commons" as const, sourceId: "10", sourceTitle: "Example", matchedText: "Example", retrievedAt: "2026-11-06T04:00:00.000Z", basis: "source_metadata" as const };
    expect(photoIdentityMatches(identity, { name: "示例餐厅", branchName: "北门店", entranceName: "东入口" })).toBe(false);
    expect(photoIdentityMatches(identity, { name: "示例餐厅", branchName: "南门店", entranceName: "西入口" })).toBe(false);
    expect(photoIdentityMatches(identity, { name: "示例餐厅", branchName: "南门店", entranceName: "东入口" })).toBe(true);
    expect(sourceTextNamesPhotoTarget("File:大同区 landscape 哈尔滨.jpg", "大同")).toBe(false);
    expect(sourceTextNamesPhotoTarget("File:惠州西湖 landscape.jpg", "西湖")).toBe(false);
    expect(sourceTextNamesPhotoTarget("File:示例餐厅南门店.jpg", "示例餐厅北门店")).toBe(false);
    expect(sourceTextNamesPhotoTarget("File:东入口 landscape.jpg", "西入口")).toBe(false);
    expect(sourceTextNamesPhotoTarget("File:大同市 landscape.jpg", "大同")).toBe(true);
    const namedCity = { ...identity, targetName: "惠州西湖", branchName: undefined, entranceName: undefined, matchedText: "File:惠州西湖 landscape.jpg" };
    const candidate: PlaceCandidate = { provider: "osm", poiId: "node:4100", name: "惠州西湖", city: "惠州市", district: "惠城区", address: "合成地址",
      adcode: "", category: "leisure:park", longitude: 114.4, latitude: 23.1, coordinateSystem: "WGS84", retrievedAt: new Date().toISOString() };
    expect(photoIdentityNamesPlace(namedCity, candidate)).toBe(true);
    expect(photoIdentityNamesPlace(namedCity, { ...candidate, city: "杭州市" })).toBe(false);
    expect(photoIdentityNamesPlace(namedCity, { ...candidate, entranceName: "东入口" })).toBe(false);
  });

  it("bridges only exact local Commons city, full place, branch and entrance identities to candidate cards", async () => {
    const name = "大同市 · 示例餐厅 · 北门店 · 东入口";
    const fetcher = await mockSource(name);
    const created = await generateDestination({ name, preference: "" });
    expect(created.photoKind).toBe("commons");
    const candidate: PlaceCandidate = { provider: "osm", poiId: "node:4101", name: "示例餐厅", city: "大同市", district: "平城区", address: "合成地址",
      adcode: "", category: "amenity:restaurant", longitude: 113.3, latitude: 40.1, coordinateSystem: "WGS84", retrievedAt: new Date().toISOString(),
      branchName: "北门店", entranceName: "东入口" };
    const calls = fetcher.mock.calls.length;
    const [photo, otherCity, otherBranch, otherEntrance, brandOnly] = await getSavedPlacePhotos([
      candidate, { ...candidate, city: "北京市" }, { ...candidate, branchName: "南门店" }, { ...candidate, entranceName: "西入口" },
      { ...candidate, branchName: undefined, entranceName: undefined },
    ]);
    expect(photo).toMatchObject({ url: created.photo.src, entityName: candidate.name, city: candidate.city,
      author: "Synthetic photographer", license: "CC BY 4.0", width: 1600, height: 900,
      sourceIdentity: { provider: "osm", poiId: "node:4101", name: "示例餐厅", city: "大同市", branchName: "北门店", entranceName: "东入口" } });
    expect([otherCity, otherBranch, otherEntrance, brandOnly]).toEqual([null, null, null, null]);
    expect(savedPlacePhotoMatches(photo, candidate)).toBe(true);
    expect(savedPlacePhotoMatches(photo, { ...candidate, poiId: "node:4102" })).toBe(false);
    expect(savedPlacePhotoMatches({ ...photo!, url: "https://example.com/other.webp" }, candidate)).toBe(false);
    expect(savedPlacePhotoMatches({ ...photo!, license: "CC0" }, candidate)).toBe(false);
    expect(savedPlacePhotoMatches({ ...photo!, author: undefined } as unknown as typeof photo, candidate)).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(calls);
    await writeFile(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, "m2-candidate-local-photo.json"), JSON.stringify({ source: "synthetic Commons metadata and bitmap; local bridge only, not live entity quality", candidate, photo }, null, 2));
    await rm(path.join(process.env.SERENDIPITY_DATA_DIR!, "gallery", `${created.id}.webp`));
    expect(await getSavedPlacePhotos([candidate])).toEqual([null]);
    expect(fetcher).toHaveBeenCalledTimes(calls);
  });

  it("does not accept an AI translation or failed source as entity proof", async () => {
    await mockSource("杭州西湖");
    expect((await generateDestination({ name: "大同", preference: "" })).photoKind).toBe("atmosphere");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("synthetic timeout")));
    expect((await generateDestination({ name: "应县木塔", preference: "" })).photoKind).toBe("atmosphere");
    expect(await listSavedDestinationCovers()).toEqual([]);
  });

  it("requires an actual author and a license URL matching the claimed license", async () => {
    const bitmap = await sharp({ create: { width: 1600, height: 900, channels: 3, background: "#5499b9" } }).webp().toBuffer();
    for (const mode of ["author", "license"] as const) {
      const page = sourcePage("大同");
      if (mode === "author") page.imageinfo[0].extmetadata.Artist.value = "";
      else page.imageinfo[0].extmetadata.LicenseUrl.value = "https://creativecommons.org/publicdomain/mark/1.0/";
      vi.stubGlobal("fetch", vi.fn(async (raw: string | URL | Request) => new URL(String(raw)).hostname === "commons.wikimedia.org" ? Response.json({ query: { pages: { 10: page } } }) : new Response(new Uint8Array(bitmap))));
      expect((await generateDestination({ name: "大同", preference: "" })).photoKind).toBe("atmosphere");
    }
  });

  it("discards cancelled late source results without saving a destination", async () => {
    const controller = new AbortController();
    vi.stubGlobal("fetch", vi.fn(async () => { controller.abort(); return Response.json({ query: { pages: { 10: sourcePage("大同") } } }); }));
    await expect(generateDestination({ name: "大同", preference: "" }, controller.signal)).rejects.toThrow();
    expect(await listSavedDestinationCovers()).toEqual([]);
  });

  it("renders the neutral asset as an image with no geographical photograph claim", async () => {
    const photo = coverDestination("大同", "").photo;
    const bytes = await sharp(await readFile(path.join(process.cwd(), "public", photo.src))).png().toBuffer();
    expect((await sharp(bytes).metadata()).width).toBe(1600);
    expect(photo.alt).toContain("非目的地实景");
    await writeFile(path.join(process.env.SERENDIPITY_GOLDEN_ARTIFACT_DIR!, "m2-neutral-cover.png"), bytes);
  });
});
